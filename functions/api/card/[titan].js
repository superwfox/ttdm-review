// GET /api/card/:titan(.png) — 单泰坦排行榜卡片图（PNG），供机器人 Markdown 图片内嵌引用。
// 渲染结果按版本号缓存在 R2：仅当排行榜重算（lb_ver 变化）后首次被拉取时才重新渲染。

import { getState } from '../../_lib/leaderboard.js'
import { renderLeaderboardCard } from '../../_lib/leaderboard-card.js'

const REAL_TITANS = ['legion', 'ronin', 'northstar', 'scorch', 'tone', 'monarch', 'ion']

// 渲染版本：渲染逻辑/分辨率变更时 +1，使 R2 里按旧逻辑生成的缓存图整体失效、下次拉取重渲。
const RENDER_VER = '2'

function imgHeaders() {
  return { 'content-type': 'image/png', 'cache-control': 'public, max-age=3600' }
}

// 取该泰坦两类榜单 + 合并昵称，整理成渲染所需的行数组。
async function fetchBoards(db, titan) {
  const cats = [`avg_dmg:${titan}`, `playtime:${titan}`]
  const lbRes = await db.prepare(
    `SELECT category, rank, player_name, value
     FROM leaderboards WHERE category IN (?, ?) ORDER BY category, rank`
  ).bind(cats[0], cats[1]).all()

  const nickRes = await db.prepare(
    `SELECT player_name, nickname FROM nicknames WHERE nickname IS NOT NULL ORDER BY id ASC`
  ).all()
  const nickMap = {}
  for (const n of (nickRes.results || [])) {
    if (n.player_name && n.nickname) nickMap[n.player_name.toLowerCase()] = n.nickname
  }

  const avgRows = [], playRows = []
  for (const row of (lbRes.results || [])) {
    const item = {
      rank: row.rank,
      player_name: row.player_name,
      nickname: nickMap[(row.player_name || '').toLowerCase()] || null,
      value: row.value
    }
    if (row.category === cats[0]) avgRows.push(item)
    else playRows.push(item)
  }
  return { avgRows, playRows }
}

export async function onRequestGet(context) {
  const { env, params, request } = context
  let titan = params.titan || ''
  if (titan.endsWith('.png')) titan = titan.slice(0, -4)
  if (!REAL_TITANS.includes(titan)) {
    return new Response('unknown titan', { status: 404 })
  }

  const db = env.DB
  const key = `lb/${titan}.png`

  try {
    const lbVer = (await getState(db, `lb_ver:${titan}`)) || '0'
    const ver = `${lbVer}.${RENDER_VER}` // 榜单数据版本 + 渲染版本，任一变化即重渲

    const cached = await env.CARDS.get(key)
    if (cached && cached.customMetadata && cached.customMetadata.ver === ver) {
      return new Response(cached.body, { headers: imgHeaders() })
    }

    const { avgRows, playRows } = await fetchBoards(db, titan)
    const origin = new URL(request.url).origin
    const png = await renderLeaderboardCard(env, origin, titan, avgRows, playRows)

    await env.CARDS.put(key, png, {
      httpMetadata: { contentType: 'image/png' },
      customMetadata: { ver }
    })
    return new Response(png, { headers: imgHeaders() })
  } catch (e) {
    return new Response('render error: ' + e.message, { status: 500 })
  }
}
