// Recommend-page leaderboards. Driven from upload.js / eaststar/upload.js via ctx.waitUntil().
// Categories: strength:<titan>, avg_dmg:<titan>, playtime:<titan> for the 7 real titans,
// plus strength:overall for the all-player composite relative strength ranking.

import { TITAN_TYPES } from './timeline.js'
import { REAL_TITANS, computeMatchStrengths, loadMatchupConfig } from './strength.js'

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
    const missingClause = `AND NOT (EXISTS (SELECT 1 FROM match_buffer b WHERE b.match_id=m.id)
      AND NOT EXISTS (SELECT 1 FROM timelines tl WHERE tl.match_id=m.id)) ` + (reset
      ? ''
      : 'AND NOT EXISTS (SELECT 1 FROM player_match_strength pms WHERE pms.match_id = m.id)')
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

// Read the indexed top ten and publish changes in the same D1 transaction.
export async function publishBoards(db) {
  const { results } = await db.prepare('SELECT category FROM dirty_board').all()
  const ops = []
  for (const { category } of results) {
    const top = `SELECT player_name,games,
      CASE WHEN category='strength:overall' THEN (total+5.0)/(games+5)
        WHEN category LIKE 'playtime:%' THEN total ELSE total/games END AS value
      FROM ranking_total WHERE category=? AND games >= CASE WHEN category='strength:overall' THEN 5 ELSE 3 END
      ORDER BY value DESC,player_name LIMIT 10`
    ops.push(
      db.prepare(`INSERT INTO leaderboards(category,rank,player_name,value,sample_size)
        SELECT ?,row_number() OVER (ORDER BY value DESC,player_name COLLATE NOCASE),player_name,value,games
        FROM (${top}) WHERE true
        ON CONFLICT(category,rank) DO UPDATE SET player_name=excluded.player_name,value=excluded.value,
        sample_size=excluded.sample_size WHERE player_name<>excluded.player_name
        OR value<>excluded.value OR sample_size<>excluded.sample_size`).bind(category,category),
      db.prepare(`DELETE FROM leaderboards WHERE category=? AND rank>(SELECT count(*) FROM (${top}))`)
        .bind(category,category),
      db.prepare('DELETE FROM dirty_board WHERE category=?').bind(category)
    )
  }
  if (ops.length) await db.batch(ops)
}

export async function fullBackfill(db) {
  await db.batch([
    db.prepare('INSERT OR IGNORE INTO dirty_board SELECT DISTINCT category FROM leaderboards'),
    db.prepare('DELETE FROM contribution'),
    db.prepare('DELETE FROM ranking_total'),
    db.prepare('INSERT INTO contribution SELECT * FROM match_amounts WHERE true ON CONFLICT DO NOTHING')
  ])
  await publishBoards(db)
}
