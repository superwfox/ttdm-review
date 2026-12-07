// Recommend-page leaderboards. Driven from upload.js / eaststar/upload.js via ctx.waitUntil().
// Categories: strength:<titan>, avg_dmg:<titan>, playtime:<titan> for the 7 real titans,
// plus strength:overall for the all-player composite relative strength ranking.

import { TITAN_TYPES } from './timeline.js'
import { REAL_TITANS, computeMatchStrengths, loadMatchupConfig } from './strength.js'

const MIN_MATCHES = 3
const TOP_N = 10
// A real titan runs in the thousands of HP; a pilot caps around ~125. When a
// titan is destroyed the player is briefly a pilot again, and the recorder's
// GetPetTitan() fallback mislabels that frame with the engine default
// titanCharacterName "vanguard" → monarch. So the byte at the exact moment of
// death is the titan that did NOT die, which is why naive health==0 attribution
// dumped every death onto a phantom "monarch". We instead work in runs of
// consecutive same-byte samples and only trust a real-titan run as a genuine
// titan life if its health ever reaches titan scale; phantom monarch runs never
// leave pilot HP and are dropped entirely.
const TITAN_HEALTH_FLOOR = 500
const MATCH_BATCH_SIZE = 200
// D1 allows at most 100 bound parameters per SQL statement; 15 rows × 6 cols = 90 <= 100.
const INSERT_CHUNK_SIZE = 15

// Folds a parsed timeline into per-titan { sample_count, damage, deaths }.
//   samples — output of upload.js' parseBinaryTimeline / parseATTBinaryTimeline
//             (each sample has numeric titan_type, health, optional delta_damage)
//   hasDamage — true only for 9-byte TDM, the only format with reliable delta_damage
//
// deaths = genuine titan lives that ended mid-match (run closed by ejecting to
// pilot / being destroyed / switching titan). A run still open when the timeline
// stops is the match ending, not a death, so it is not counted.
export function computeTitanStatsFromSamples(samples, hasDamage) {
  const stats = {}
  for (const t of REAL_TITANS) {
    stats[t] = { sample_count: 0, damage: 0, deaths: 0 }
  }

  let runTitan = null
  let runSamples = 0
  let runDamage = 0
  let runMaxHealth = 0

  const commitRun = (ended) => {
    if (runTitan && stats[runTitan] && runMaxHealth > TITAN_HEALTH_FLOOR) {
      const b = stats[runTitan]
      b.sample_count += runSamples
      b.damage += runDamage
      if (ended) b.deaths++
    }
    runSamples = 0
    runDamage = 0
    runMaxHealth = 0
  }

  let prevTitan = null
  for (const s of samples) {
    const titan = TITAN_TYPES[s.titan_type] || 'unknown'
    if (prevTitan !== null && titan !== prevTitan) {
      commitRun(true)
    }
    runTitan = titan
    runSamples++
    if (s.health > runMaxHealth) runMaxHealth = s.health
    if (hasDamage && (s.delta_damage || 0) > 0) runDamage += s.delta_damage
    prevTitan = titan
  }
  commitRun(false)

  const rows = []
  for (const t of REAL_TITANS) {
    const b = stats[t]
    if (b.sample_count > 0) {
      rows.push({
        titan_type: t,
        sample_count: b.sample_count,
        damage: b.damage,
        deaths: b.deaths,
        has_damage_data: hasDamage ? 1 : 0
      })
    }
  }
  return rows
}

export async function insertTitanStats(db, matchId, uploader, rows) {
  // Even when the player never piloted a real titan in this match, we must
  // still mark the (match, uploader) pair as processed — otherwise the admin
  // backfill's NOT EXISTS query keeps re-fetching it and the loop spins.
  // Sentinel titan_type='_none_' is not in REAL_TITANS so it's invisible to
  // every leaderboard SELECT.
  if (!rows.length) {
    await db.prepare(
      `INSERT OR IGNORE INTO timeline_titan_stats
       (match_id, uploader_name, titan_type, sample_count, damage, deaths, has_damage_data)
       VALUES (?, ?, '_none_', 0, 0, 0, 0)`
    ).bind(matchId, uploader).run()
    return
  }
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO timeline_titan_stats
     (match_id, uploader_name, titan_type, sample_count, damage, deaths, has_damage_data)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  await db.batch(rows.map(r =>
    stmt.bind(matchId, uploader, r.titan_type, r.sample_count, r.damage, r.deaths, r.has_damage_data)
  ))
}

// ── State helpers ────────────────────────────────────────────────

export async function getState(db, key) {
  const row = await db.prepare('SELECT value FROM lb_state WHERE key = ?').bind(key).first()
  return row?.value ?? null
}

function prepareSetState(db, key, value) {
  return db.prepare(
    `INSERT INTO lb_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).bind(key, value)
}

export async function setState(db, key, value) {
  await prepareSetState(db, key, value).run()
}

// ── Per-match strength persistence ───────────────────────────────

async function upsertMatchStrengthRows(db, rows) {
  if (!rows.length) return
  const ops = []
  for (let i = 0; i < rows.length; i += INSERT_CHUNK_SIZE) {
    const chunk = rows.slice(i, i + INSERT_CHUNK_SIZE)
    const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')
    const bindings = []
    for (const r of chunk) {
      bindings.push(
        r.match_id,
        r.player_name,
        r.weighted_damage,
        r.effective_deaths,
        r.strength,
        r.is_legacy ? 1 : 0
      )
    }
    ops.push(
      db.prepare(
        `INSERT INTO player_match_strength
         (match_id, player_name, weighted_damage, effective_deaths, strength, is_legacy)
         VALUES ${placeholders}
         ON CONFLICT(match_id, player_name) DO UPDATE SET
           weighted_damage = excluded.weighted_damage,
           effective_deaths = excluded.effective_deaths,
           strength = excluded.strength,
           is_legacy = excluded.is_legacy`
      ).bind(...bindings)
    )
  }
  await db.batch(ops)
}

export async function computeAndSaveMatchStrengths(env, matchId, matchupConfig = null) {
  const db = env.DB
  const match = await db.prepare('SELECT id, mode FROM matches WHERE id = ?').bind(matchId).first()
  if (!match || (match.mode && match.mode !== 'tdm')) return []

  const config = matchupConfig || await loadMatchupConfig(env)
  const playerRes = await db.prepare(
    `SELECT name, kills, deaths, damage, team, effective_deaths, damage_breakdown
     FROM players WHERE match_id = ? ORDER BY id`
  ).bind(matchId).all()
  const players = playerRes.results || []
  if (!players.length) return []

  const computed = computeMatchStrengths(players, config)
  const rows = computed.map(p => ({
    match_id: matchId,
    player_name: p.name,
    weighted_damage: p.weightedDamage,
    effective_deaths: p.effectiveDeaths,
    strength: p.strength,
    is_legacy: p.isLegacy
  }))
  await upsertMatchStrengthRows(db, rows)
  return computed
}

export async function recomputeAllMatchStrengths(env, { reset = false } = {}) {
  const db = env.DB
  const config = await loadMatchupConfig(env)
  let lastMatchId = 0
  let processedMatches = 0
  let processedPlayers = 0

  while (true) {
    const missingClause = reset
      ? ''
      : 'AND NOT EXISTS (SELECT 1 FROM player_match_strength pms WHERE pms.match_id = m.id)'
    const [matchRes, playersRes] = await db.batch([
      db.prepare(
        `SELECT m.id
         FROM matches m
         WHERE m.id > ?
           AND (m.mode IS NULL OR m.mode = 'tdm')
           ${missingClause}
         ORDER BY m.id
         LIMIT ${MATCH_BATCH_SIZE}`
      ).bind(lastMatchId),
      db.prepare(
        `SELECT p.match_id, p.name, p.kills, p.deaths, p.damage, p.team, p.effective_deaths, p.damage_breakdown
         FROM players p
         JOIN (
           SELECT m.id
           FROM matches m
           WHERE m.id > ?
             AND (m.mode IS NULL OR m.mode = 'tdm')
             ${missingClause}
           ORDER BY m.id
           LIMIT ${MATCH_BATCH_SIZE}
         ) sub ON sub.id = p.match_id
         ORDER BY p.match_id, p.id`
      ).bind(lastMatchId)
    ])

    const matchIds = (matchRes.results || []).map(r => r.id)
    if (!matchIds.length) break

    lastMatchId = matchIds[matchIds.length - 1]
    const byMatch = new Map()
    for (const row of (playersRes.results || [])) {
      if (!byMatch.has(row.match_id)) byMatch.set(row.match_id, [])
      byMatch.get(row.match_id).push(row)
    }

    const strengthRows = []
    for (const [matchId, matchPlayers] of byMatch) {
      const computed = computeMatchStrengths(matchPlayers, config)
      for (const p of computed) {
        strengthRows.push({
          match_id: matchId,
          player_name: p.name,
          weighted_damage: p.weightedDamage,
          effective_deaths: p.effectiveDeaths,
          strength: p.strength,
          is_legacy: p.isLegacy
        })
      }
      processedMatches++
    }

    await upsertMatchStrengthRows(db, strengthRows)
    processedPlayers += strengthRows.length
    if (matchIds.length < MATCH_BATCH_SIZE) break
  }

  return { processedMatches, processedPlayers }
}

// ── SQL queries ──────────────────────────────────────────────────

const STRENGTH_TITAN_TOP_SQL = `
  WITH ranked AS (
    SELECT match_id, uploader_name, titan_type,
           ROW_NUMBER() OVER (
             PARTITION BY match_id, uploader_name COLLATE NOCASE
             ORDER BY sample_count DESC
           ) AS rn
    FROM timeline_titan_stats
    WHERE titan_type <> '_none_'
  )
  SELECT
    r.uploader_name AS player_name,
    AVG(pms.strength) AS value,
    COUNT(*) AS sample_size
  FROM ranked r
  JOIN player_match_strength pms ON pms.match_id = r.match_id
                                 AND pms.player_name COLLATE NOCASE = r.uploader_name COLLATE NOCASE
  JOIN players  pl ON pl.match_id = r.match_id
                  AND pl.name COLLATE NOCASE = r.uploader_name COLLATE NOCASE
  JOIN matches  m  ON m.id = r.match_id
  JOIN att_meta am ON am.match_id = r.match_id
  WHERE r.rn = 1
    AND r.titan_type = ?
    AND (m.mode IS NULL OR m.mode = 'tdm')
    AND am.final_score_a IS NOT NULL
    AND am.final_score_b IS NOT NULL
    AND ABS(am.final_score_a - am.final_score_b) <= 4
    AND NOT (pms.weighted_damage = 0 AND pl.deaths = 0)
  GROUP BY r.uploader_name COLLATE NOCASE
  HAVING COUNT(*) >= ${MIN_MATCHES}
  ORDER BY value DESC
  LIMIT ${TOP_N}
`

const STRENGTH_OVERALL_TOP_SQL = `
  SELECT
    pms.player_name AS player_name,
    AVG(pms.strength) AS value,
    COUNT(*) AS sample_size
  FROM player_match_strength pms
  JOIN players  pl ON pl.match_id = pms.match_id
                  AND pl.name COLLATE NOCASE = pms.player_name COLLATE NOCASE
  JOIN matches  m  ON m.id = pms.match_id
  JOIN att_meta am ON am.match_id = pms.match_id
  WHERE (m.mode IS NULL OR m.mode = 'tdm')
    AND am.final_score_a IS NOT NULL
    AND am.final_score_b IS NOT NULL
    AND ABS(am.final_score_a - am.final_score_b) <= 4
    AND NOT (pms.weighted_damage = 0 AND pl.deaths = 0)
    AND (
      pl.damage >= 15000
      OR EXISTS (
        SELECT 1 FROM timeline_titan_stats tts
        WHERE tts.match_id = pms.match_id
          AND tts.uploader_name COLLATE NOCASE = pms.player_name COLLATE NOCASE
          AND tts.titan_type <> '_none_'
      )
    )
    AND pl.damage <= 250000
  GROUP BY pms.player_name COLLATE NOCASE
  HAVING COUNT(*) >= ${MIN_MATCHES}
  ORDER BY value DESC
  LIMIT ${TOP_N}
`

// avg_dmg = average of each qualifying match's "命均" (the exact figure the match
// card shows: deaths>0 ? scoreboard damage/deaths : damage — a flawless one-life
// game scores its full damage). The timeline is used ONLY to pick that match's
// primary titan (the real titan with the most samples), so the fragile per-titan
// death reconstruction is gone entirely. ATT is excluded via the mode filter;
// only close matches (final score gap <= 4) count. AFK games never reach here —
// upload.js drops any match where the uploader did < 15000 damage.
const AVG_DMG_TOP_SQL = `
  WITH ranked AS (
    SELECT match_id, uploader_name, titan_type,
           ROW_NUMBER() OVER (
             PARTITION BY match_id, uploader_name COLLATE NOCASE
             ORDER BY sample_count DESC
           ) AS rn
    FROM timeline_titan_stats
    WHERE titan_type <> '_none_'
  )
  SELECT
    r.uploader_name AS player_name,
    AVG(CASE WHEN pl.deaths > 0 THEN CAST(pl.damage AS REAL) / pl.deaths ELSE pl.damage END) AS value,
    COUNT(*) AS sample_size
  FROM ranked r
  JOIN players  pl ON pl.match_id = r.match_id
                  AND pl.name COLLATE NOCASE = r.uploader_name COLLATE NOCASE
  JOIN matches  m  ON m.id = r.match_id
  JOIN att_meta am ON am.match_id = r.match_id
  WHERE r.rn = 1
    AND r.titan_type = ?
    AND (m.mode IS NULL OR m.mode = 'tdm')
    AND am.final_score_a IS NOT NULL
    AND am.final_score_b IS NOT NULL
    AND ABS(am.final_score_a - am.final_score_b) <= 4
  GROUP BY r.uploader_name COLLATE NOCASE
  HAVING COUNT(*) >= ${MIN_MATCHES}
  ORDER BY value DESC
  LIMIT ${TOP_N}
`

const PLAYTIME_TOP_SQL = `
  SELECT
    tts.uploader_name AS player_name,
    SUM(tts.sample_count) * 0.5 AS value,
    COUNT(DISTINCT tts.match_id) AS sample_size
  FROM timeline_titan_stats tts
  WHERE tts.titan_type = ?
  GROUP BY tts.uploader_name COLLATE NOCASE
  HAVING COUNT(DISTINCT tts.match_id) >= ${MIN_MATCHES}
  ORDER BY value DESC
  LIMIT ${TOP_N}
`

// ── Backfill writer ──────────────────────────────────────────────

function buildRebuildCategoryOps(db, category, rows) {
  const ops = [db.prepare('DELETE FROM leaderboards WHERE category = ?').bind(category)]
  rows.forEach((r, i) => {
    ops.push(
      db.prepare(
        `INSERT INTO leaderboards (category, rank, player_name, value, sample_size)
         VALUES (?, ?, ?, ?, ?)`
      ).bind(category, i + 1, r.player_name, r.value, r.sample_size)
    )
  })
  return ops
}

async function recomputeTitan(db, t) {
  const [str, avg, pt] = await db.batch([
    db.prepare(STRENGTH_TITAN_TOP_SQL).bind(t),
    db.prepare(AVG_DMG_TOP_SQL).bind(t),
    db.prepare(PLAYTIME_TOP_SQL).bind(t)
  ])
  await db.batch([
    ...buildRebuildCategoryOps(db, `strength:${t}`, str.results || []),
    ...buildRebuildCategoryOps(db, `avg_dmg:${t}`, avg.results || []),
    ...buildRebuildCategoryOps(db, `playtime:${t}`, pt.results || []),
    prepareSetState(db, `lb_ver:${t}`, String(Date.now()))
  ])
}

export async function recomputeOverallStrength(db) {
  const overall = await db.prepare(STRENGTH_OVERALL_TOP_SQL).all()
  await db.batch([
    ...buildRebuildCategoryOps(db, 'strength:overall', overall.results || []),
    prepareSetState(db, 'lb_ver:overall', String(Date.now()))
  ])
}

export async function fullBackfill(db) {
  for (const t of REAL_TITANS) {
    await recomputeTitan(db, t)
  }
  await recomputeOverallStrength(db)
}

// ── Public entrypoint ────────────────────────────────────────────

export async function refreshLeaderboard(env, titans) {
  const db = env.DB
  const touched = [...new Set((titans || []).filter(t => REAL_TITANS.includes(t)))]
  for (const t of touched) {
    await recomputeTitan(db, t)
  }
  await recomputeOverallStrength(db)
}
