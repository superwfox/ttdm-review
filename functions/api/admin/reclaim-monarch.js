// POST /api/admin/reclaim-monarch
//
// One-time migration: historical Monarch samples were packed with titan byte 8
// because the client mapped Monarch's engine name "vanguard" to unknown. Byte 8
// decodes to 'unknown', which both the query page (live binary parse) and the
// recommend leaderboards (timeline_titan_stats) treat as not-a-real-titan, so
// historical Monarch play is invisible everywhere.
//
// This rewrites the stored binary: for every historical timeline it flips the
// titan byte of each sample from 8 (unknown) to 6 (Monarch) IN PLACE in
// timelines.sample_detail, then recomputes that timeline's timeline_titan_stats
// from the rewritten bytes. When the whole table is processed it recomputes
// every leaderboard category. Because the raw binary is fixed, the query-page
// match cards and the recommend leaderboards both become correct at once.
//
// Note: historical genuine-unknowns and Monarch are indistinguishable (both are
// byte 8), so this folds all historical byte-8 samples into Monarch. That is the
// accepted approximation. A cutoff (uploaded_at <= cutoff, locked on first call)
// ensures post-migration uploads from the fixed client are never touched.
//
// Auth: Bearer token matching env.ADMIN_TOKEN (same secret as backfill-history).
// Idempotent and chunked via a cursor in lb_state. Call repeatedly until the
// response contains "done": true.

import { parseBinaryTimeline, parseATTBinaryTimeline } from '../../_lib/timeline.js'
import { computeTitanStatsFromSamples, fullBackfill, getState, setState } from '../../_lib/leaderboard.js'

const CHUNK_SIZE = 100
const UNKNOWN_BYTE = 8
const MONARCH_BYTE = 6
const TITAN_OFFSET = 4 // titan byte position within every sample record (all formats)

const CURSOR_KEY = 'monarch_reclaim_cursor'
const CUTOFF_KEY = 'monarch_reclaim_cutoff'

// Detect the sample stride from the decoded byte length. ATT is always 14;
// TDM is 9 (with delta_damage/kills) or 7 (legacy). Returns null if the blob
// length matches none — those are left untouched.
function strideFor(isATT, len) {
  if (isATT) return len % 14 === 0 ? 14 : null
  if (len % 9 === 0) return 9
  if (len % 7 === 0) return 7
  return null
}

// Returns { changed, b64 } — the rewritten base64 with byte 8 -> 6 at each
// sample's titan offset, or changed=false when nothing matched.
function rewriteBinary(b64, stride) {
  const raw = atob(b64)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)

  let changed = false
  for (let i = TITAN_OFFSET; i < bytes.length; i += stride) {
    if (bytes[i] === UNKNOWN_BYTE) {
      bytes[i] = MONARCH_BYTE
      changed = true
    }
  }
  if (!changed) return { changed: false }

  let out = ''
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i])
  return { changed: true, b64: btoa(out) }
}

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
    // Lock the cutoff on first call so multi-chunk runs stay consistent and
    // post-migration uploads are excluded.
    let cutoff = await getState(db, CUTOFF_KEY)
    if (!cutoff) {
      cutoff = new Date().toISOString()
      await setState(db, CUTOFF_KEY, cutoff)
    }

    const cursor = parseInt((await getState(db, CURSOR_KEY)) || '0', 10)

    const res = await db.prepare(
      `SELECT t.id, t.match_id, t.uploader_name, t.sample_detail, m.mode
       FROM timelines t
       JOIN matches m ON m.id = t.match_id
       WHERE t.id > ? AND m.uploaded_at <= ?
       ORDER BY t.id
       LIMIT ${CHUNK_SIZE}`
    ).bind(cursor, cutoff).all()

    const batch = res.results || []

    // Empty batch → everything is processed. Final leaderboard recompute.
    if (!batch.length) {
      await fullBackfill(db)
      return Response.json({ ok: true, processed: 0, rewritten: 0, done: true })
    }

    let processed = 0
    let rewritten = 0
    let skipped = 0
    let maxId = cursor

    for (const tl of batch) {
      if (tl.id > maxId) maxId = tl.id
      try {
        if (!tl.sample_detail) { skipped++; continue }
        const isATT = tl.mode === 'att'
        const raw = atob(tl.sample_detail)
        const stride = strideFor(isATT, raw.length)
        if (!stride) { skipped++; continue }

        const { changed, b64 } = rewriteBinary(tl.sample_detail, stride)
        if (!changed) { skipped++; continue }

        // Recompute this timeline's per-titan stats from the rewritten bytes.
        const samples = isATT ? parseATTBinaryTimeline(b64) : parseBinaryTimeline(b64)
        const hasDamage = !isATT && samples[0] && 'delta_damage' in samples[0]
        const rows = computeTitanStatsFromSamples(samples, hasDamage)

        const insertStmt = db.prepare(
          `INSERT OR IGNORE INTO timeline_titan_stats
           (match_id, uploader_name, titan_type, sample_count, damage, deaths, has_damage_data)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        const ops = [
          // Persist the corrected binary so the query page parses Monarch too.
          db.prepare('UPDATE timelines SET sample_detail = ? WHERE id = ?').bind(b64, tl.id),
          // Replace the derived stat rows for this (match, uploader).
          db.prepare('DELETE FROM timeline_titan_stats WHERE match_id = ? AND uploader_name = ?')
            .bind(tl.match_id, tl.uploader_name)
        ]
        for (const r of rows) {
          ops.push(insertStmt.bind(
            tl.match_id, tl.uploader_name, r.titan_type,
            r.sample_count, r.damage, r.deaths, r.has_damage_data
          ))
        }
        await db.batch(ops)
        rewritten++
        processed++
      } catch (e) {
        skipped++
      }
    }

    await setState(db, CURSOR_KEY, String(maxId))

    return Response.json({
      ok: true,
      processed,
      rewritten,
      skipped,
      last_id: maxId,
      cutoff,
      done: false
    })
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 })
  }
}
