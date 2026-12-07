// POST /api/admin/backfill-history
//
// Walk unprocessed `timelines`, fold per-titan stats into `timeline_titan_stats`,
// populate `player_match_strength`, and recompute all leaderboards.
// Passing `?recompute=1` or `{"recompute":true}` forces a full site-wide strength
// recalculation from KV `config:matchup` across all matches and leaderboards.

import { parseBinaryTimeline, parseATTBinaryTimeline } from '../../_lib/timeline.js'
import {
  computeTitanStatsFromSamples,
  insertTitanStats,
  recomputeAllMatchStrengths,
  fullBackfill,
  setState
} from '../../_lib/leaderboard.js'

const CHUNK_SIZE = 100

export async function onRequestPost(context) {
  const { env, request } = context
  const db = env.DB

  const auth = request.headers.get('Authorization') || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const url = new URL(request.url)
    let forceRecompute = url.searchParams.get('recompute') === '1' || url.searchParams.get('recompute') === 'true'
    if (!forceRecompute) {
      try {
        const body = await request.clone().json()
        if (body && body.recompute) forceRecompute = true
      } catch {}
    }

    if (forceRecompute) {
      const stats = await recomputeAllMatchStrengths(env, { reset: true })
      await fullBackfill(db)
      await setState(db, 'strength_recomputed_at', new Date().toISOString())
      return Response.json({ ok: true, recomputed: true, ...stats, done: true })
    }

    const res = await db.prepare(
      `SELECT t.match_id, t.uploader_name, t.sample_detail, m.mode
       FROM timelines t
       JOIN matches m ON m.id = t.match_id
       WHERE NOT EXISTS (
         SELECT 1 FROM timeline_titan_stats tts
         WHERE tts.match_id = t.match_id
           AND tts.uploader_name COLLATE NOCASE = t.uploader_name COLLATE NOCASE
       )
       LIMIT ${CHUNK_SIZE}`
    ).all()

    const batch = res.results || []
    let processed = 0
    let skipped = 0

    for (const tl of batch) {
      try {
        if (!tl.sample_detail) { skipped++; continue }
        const isATT = tl.mode === 'att'
        const samples = isATT
          ? parseATTBinaryTimeline(tl.sample_detail)
          : parseBinaryTimeline(tl.sample_detail)
        if (!samples || !samples.length) { skipped++; continue }

        const hasDamage = !isATT && samples[0] && 'delta_damage' in samples[0]
        const stats = computeTitanStatsFromSamples(samples, hasDamage)
        await insertTitanStats(db, tl.match_id, tl.uploader_name, stats)
        processed++
      } catch {
        skipped++
      }
    }

    const remainRow = await db.prepare(
      `SELECT COUNT(*) AS n FROM timelines t
       WHERE NOT EXISTS (
         SELECT 1 FROM timeline_titan_stats tts
         WHERE tts.match_id = t.match_id
           AND tts.uploader_name COLLATE NOCASE = t.uploader_name COLLATE NOCASE
       )`
    ).first()
    const remaining = remainRow?.n ?? 0

    let done = false
    let strengthStats = null
    if (remaining === 0) {
      strengthStats = await recomputeAllMatchStrengths(env, { reset: false })
      await fullBackfill(db)
      await setState(db, 'backfilled', '1')
      done = true
    }

    return Response.json({ ok: true, processed, skipped, remaining, strength: strengthStats, done })
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 })
  }
}
