// POST /api/admin/backfill-history
//
// One-time-ish: walk all historical `timelines`, parse each, and write its
// per-titan stats into `timeline_titan_stats`. When everything is in,
// compute initial leaderboards and flip lb_state.backfilled = 1.
//
// Auth: Bearer token matching env.ADMIN_TOKEN. Set the secret with:
//   wrangler pages secret put ADMIN_TOKEN --project-name=ttdm-review
//
// Idempotent and chunked: each call processes up to CHUNK_SIZE unprocessed
// timelines (via NOT EXISTS) so that large backlogs don't blow the per-request
// CPU budget. Call repeatedly until the response contains `"done": true`.

import { parseBinaryTimeline, parseATTBinaryTimeline } from '../../_lib/timeline.js'
import {
  computeTitanStatsFromSamples,
  insertTitanStats,
  fullBackfill,
  setState
} from '../../_lib/leaderboard.js'

const CHUNK_SIZE = 100

export async function onRequestPost(context) {
  const { env, request } = context
  const db = env.DB

  // ── Auth ──
  const auth = request.headers.get('Authorization') || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  try {
    // Pull a chunk of timelines that haven't been folded into timeline_titan_stats yet.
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
      } catch (e) {
        skipped++
      }
    }

    // How many still unprocessed after this chunk?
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
    if (remaining === 0) {
      // Final pass: compute every leaderboard category once, flip the flag.
      await fullBackfill(db)
      await setState(db, 'backfilled', '1')
      done = true
    }

    return Response.json({ ok: true, processed, skipped, remaining, done })
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 })
  }
}
