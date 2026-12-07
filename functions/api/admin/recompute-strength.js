// POST /api/admin/recompute-strength
//
// Recompute `player_match_strength` across all TTDM matches using the current
// KV `config:matchup` rules and rebuild all strength/leaderboard tables.

import { recomputeAllMatchStrengths, fullBackfill, setState } from '../../_lib/leaderboard.js'

export async function onRequestPost(context) {
  const { env, request } = context
  const db = env.DB

  const auth = request.headers.get('Authorization') || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) {
    return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const stats = await recomputeAllMatchStrengths(env, { reset: true })
    await fullBackfill(db)
    await setState(db, 'strength_recomputed_at', new Date().toISOString())
    return Response.json({ ok: true, ...stats, done: true })
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 })
  }
}
