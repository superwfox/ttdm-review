import { publicGet } from '../_lib/publicCache.js'
// GET /api/leaderboard — returns the current TOP 10 rows for every category.
// Categories are stable strings: 'avg_dmg:<titan>' and 'playtime:<titan>'.
// Nicknames are merged in JS from the existing `nicknames` table.

export const onRequestGet = publicGet(readBoards, () => 60, [])

async function readBoards(context) {
  const { env } = context
  const db = env.DB

  try {
    const lbRes = await db.prepare(
      `SELECT category, rank, player_name, value, sample_size
       FROM leaderboards
       ORDER BY category, rank`
    ).all()

    // Build a case-insensitive map: player_name → latest non-null nickname.
    // Ordered by id ASC so later (more recent) rows overwrite earlier ones.
    const nickRes = await db.prepare(
      `SELECT player_name, nickname
       FROM nicknames INDEXED BY nick_player
       WHERE player_name COLLATE NOCASE IN (SELECT player_name FROM leaderboards) AND nickname IS NOT NULL
       ORDER BY id ASC`
    ).all()

    const nickMap = Object.create(null)
    for (const n of (nickRes.results || [])) {
      if (n.player_name && n.nickname) {
        nickMap[n.player_name.toLowerCase()] = n.nickname
      }
    }

    const boards = {}
    for (const row of (lbRes.results || [])) {
      const list = boards[row.category] || (boards[row.category] = [])
      list.push({
        rank: row.rank,
        player_name: row.player_name,
        nickname: nickMap[row.player_name.toLowerCase()] || null,
        value: row.value,
        sample_size: row.sample_size
      })
    }

    return Response.json({ ok: true, boards })
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 })
  }
}
