// Recommend-page leaderboards. Driven from upload.js via ctx.waitUntil().
// Categories: avg_dmg:<titan> and playtime:<titan> for the 7 real titans.
//
// Lifecycle:
//   1. Fresh deploy → schema_recommend.sql applied → lb_state.backfilled=0
//   2. Admin runs /api/admin/backfill-history once → parses all existing
//      timelines into timeline_titan_stats, runs fullBackfill, sets backfilled=1
//   3. Every upload writes its per-titan rows to timeline_titan_stats and then
//      immediately recomputes only the categories for the titans that appeared
//      in that match, so the recommend page reflects each upload right away.

import { TITAN_TYPES } from './timeline.js'

const REAL_TITANS = ['legion', 'ronin', 'northstar', 'scorch', 'tone', 'monarch', 'ion']
const MIN_MATCHES = 3
const TOP_N = 10

// Folds a parsed timeline into per-titan { sample_count, damage, deaths }.
//   samples — output of upload.js' parseBinaryTimeline / parseATTBinaryTimeline
//             (each sample has numeric titan_type, health, optional delta_damage)
//   hasDamage — true only for 9-byte TDM, the only format with reliable delta_damage
export function computeTitanStatsFromSamples(samples, hasDamage) {
  const stats = {}
  for (const t of REAL_TITANS) {
    stats[t] = { sample_count: 0, damage: 0, deaths: 0 }
  }

  let prevHealth = null
  for (const s of samples) {
    const titan = TITAN_TYPES[s.titan_type] || 'unknown'
    const bucket = stats[titan]

    if (bucket) {
      bucket.sample_count++
      if (hasDamage && (s.delta_damage || 0) > 0) {
        bucket.damage += s.delta_damage
      }
      // Death edge: prev health > 0 -> current 0, attribute to titan at this sample
      if (prevHealth !== null && prevHealth > 0 && s.health === 0) {
        bucket.deaths++
      }
    }
    prevHealth = s.health
  }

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

export async function setState(db, key, value) {
  await db.prepare(
    `INSERT INTO lb_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).bind(key, value).run()
}

// ── SQL queries ──────────────────────────────────────────────────

const AVG_DMG_TOP_SQL = `
  SELECT
    tts.uploader_name AS player_name,
    CAST(SUM(tts.damage) AS REAL) / NULLIF(SUM(tts.deaths), 0) AS value,
    COUNT(DISTINCT tts.match_id) AS sample_size
  FROM timeline_titan_stats tts
  JOIN matches m  ON m.id = tts.match_id
  JOIN att_meta am ON am.match_id = tts.match_id
  WHERE tts.titan_type = ?
    AND tts.has_damage_data = 1
    AND (m.mode IS NULL OR m.mode = 'tdm')
    AND am.final_score_a IS NOT NULL
    AND am.final_score_b IS NOT NULL
    AND ABS(am.final_score_a - am.final_score_b) <= 4
  GROUP BY tts.uploader_name COLLATE NOCASE
  HAVING SUM(tts.deaths) > 0 AND COUNT(DISTINCT tts.match_id) >= ${MIN_MATCHES}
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

async function rebuildCategory(db, category, rows) {
  const ops = [db.prepare('DELETE FROM leaderboards WHERE category = ?').bind(category)]
  rows.forEach((r, i) => {
    ops.push(
      db.prepare(
        `INSERT INTO leaderboards (category, rank, player_name, value, sample_size)
         VALUES (?, ?, ?, ?, ?)`
      ).bind(category, i + 1, r.player_name, r.value, r.sample_size)
    )
  })
  await db.batch(ops)
}

// Recompute both categories (avg_dmg + playtime) for a single titan.
async function recomputeTitan(db, t) {
  const avg = await db.prepare(AVG_DMG_TOP_SQL).bind(t).all()
  await rebuildCategory(db, `avg_dmg:${t}`, avg.results || [])

  const pt = await db.prepare(PLAYTIME_TOP_SQL).bind(t).all()
  await rebuildCategory(db, `playtime:${t}`, pt.results || [])
}

export async function fullBackfill(db) {
  for (const t of REAL_TITANS) {
    await recomputeTitan(db, t)
  }
}

// ── Public entrypoint ────────────────────────────────────────────

// Called from upload.js via ctx.waitUntil() after every successful timeline
// insert. `titans` is the list of titan_types that appeared in the just-uploaded
// match (from computeTitanStatsFromSamples' rows). We recompute only those
// categories so the recommend page updates immediately on every upload, without
// re-running all 14 categories each time. Initial historical fill is handled
// separately by /api/admin/backfill-history.
export async function refreshLeaderboard(env, titans) {
  const db = env.DB
  const touched = [...new Set((titans || []).filter(t => REAL_TITANS.includes(t)))]
  for (const t of touched) {
    await recomputeTitan(db, t)
  }
}
