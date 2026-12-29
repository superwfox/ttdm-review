import { computeTitanStatsFromSamples, publishBoards } from './leaderboard.js'
import { computeMatchStrengths, loadMatchupConfig } from './strength.js'
import { parseATTBinaryTimeline, parseBinaryTimeline } from './timeline.js'

// Select a bounded group inside the same transaction as promotion. Any failed
// statement leaves the buffer intact. Timeline triggers enqueue durable work.
async function promote(db) {
  const cutoff = Math.floor(Date.now()/1000)
  const due = `SELECT match_id FROM match_buffer WHERE due<=? ORDER BY due,match_id LIMIT 4`
  await db.batch([
    db.prepare(`UPDATE timelines AS t SET (sample_detail,score_rank)=(
      SELECT b.sample_detail,b.score_rank FROM match_buffer b WHERE b.match_id=t.match_id AND b.uploader_name=t.uploader_name)
      WHERE t.match_id IN (${due}) AND EXISTS(SELECT 1 FROM match_buffer b
        WHERE b.match_id=t.match_id AND b.uploader_name=t.uploader_name)`).bind(cutoff),
    db.prepare(`INSERT INTO timelines(match_id,uploader_name,sample_detail,score_rank)
      SELECT match_id,uploader_name,sample_detail,score_rank FROM match_buffer b WHERE match_id IN (${due})
      AND NOT EXISTS(SELECT 1 FROM timelines t WHERE t.match_id=b.match_id AND t.uploader_name=b.uploader_name COLLATE NOCASE)`).bind(cutoff),
    db.prepare(`DELETE FROM match_buffer WHERE match_id IN (${due})`).bind(cutoff)
  ])
}

async function settle(env, id, revision) {
  const db = env.DB
  const [match, players, timelines] = await db.batch([
    db.prepare('SELECT mode FROM matches WHERE id=?').bind(id),
    db.prepare('SELECT * FROM players WHERE match_id=? ORDER BY id').bind(id),
    db.prepare('SELECT uploader_name,sample_detail FROM timelines WHERE match_id=?').bind(id)
  ])
  if (!match.results.length) return
  const att = match.results[0].mode === 'att'
  const strengths = att ? [] : computeMatchStrengths(players.results, await loadMatchupConfig(env))
    .map(p => [p.name,p.weightedDamage,p.effectiveDeaths,p.strength,Number(!!p.isLegacy)])
  const stats = []
  for (const t of timelines.results) {
    const samples = (att ? parseATTBinaryTimeline : parseBinaryTimeline)(t.sample_detail)
    if (!samples?.length) throw new Error('Invalid timeline for match '+id)
    const rows = computeTitanStatsFromSamples(samples, !att && 'delta_damage' in samples[0])
    if (!rows.length) stats.push([t.uploader_name,'_none_',0,0,0,0])
    for (const r of rows) stats.push([t.uploader_name,r.titan_type,r.sample_count,r.damage,r.deaths,r.has_damage_data])
  }
  // A newer upload or a concurrent worker invalidates this snapshot.
  const current = 'EXISTS(SELECT 1 FROM ranking_job WHERE match_id=? AND revision=?)'
  const replace = (table, columns, data) => db.prepare(`INSERT INTO ${table}(match_id,${columns})
    SELECT ?,${columns.split(',').map((_,i)=>'value->>'+i).join(',')} FROM json_each(?) WHERE ${current}`)
    .bind(id,JSON.stringify(data),id,revision)
  await db.batch([
    ...['contribution','timeline_titan_stats','player_match_strength'].map(table =>
      db.prepare(`DELETE FROM ${table} WHERE match_id=? AND ${current}`).bind(id,id,revision)),
    replace('player_match_strength','player_name,weighted_damage,effective_deaths,strength,is_legacy',strengths),
    replace('timeline_titan_stats','uploader_name,titan_type,sample_count,damage,deaths,has_damage_data',stats),
    db.prepare(`INSERT INTO contribution SELECT * FROM match_amounts WHERE match_id=? AND ${current}
      ON CONFLICT DO NOTHING`).bind(id,id,revision),
    db.prepare('DELETE FROM ranking_job WHERE match_id=? AND revision=?').bind(id,revision)
  ])
}

async function drain(env, priority) {
  const db = env.DB
  await promote(db)
  const jobs = await db.prepare(`SELECT * FROM ranking_job WHERE match_id=?
    UNION ALL SELECT * FROM (SELECT * FROM ranking_job WHERE match_id<>? ORDER BY match_id LIMIT 4)`)
    .bind(priority,priority).all()
  for (const job of jobs.results) {
    try { await settle(env,job.match_id,job.revision) }
    catch (error) { console.error('Settlement pending', job.match_id, error.message) }
  }
  await publishBoards(db)
}

export function scheduleSettlement(context, priority = -1) {
  context.waitUntil(drain(context.env,priority).catch(error => console.error('Settlement failed',error.message)))
}
