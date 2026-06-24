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

  // Commit the current run into its titan bucket. `ended` true means the run
  // closed mid-timeline (a death); the final run at end-of-timeline passes false.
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

export async function setState(db, key, value) {
  await db.prepare(
    `INSERT INTO lb_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).bind(key, value).run()
}

// ── SQL queries ──────────────────────────────────────────────────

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

  // 版本号 +1：排行榜卡片图接口据此判断需否重新渲染（详见 functions/api/card/[titan].js）
  await setState(db, `lb_ver:${t}`, String(Date.now()))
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
