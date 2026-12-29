import { publicGet } from '../_lib/publicCache.js'
import { applyPerspective } from '../_lib/ttdm.js'
const TITAN_TYPES = ['pilot','legion','ronin','northstar','scorch','tone','monarch','ion','unknown']
const PAGE_SIZE = 8

function parseBinaryTimeline(base64Str) {
  const raw = atob(base64Str)
  const len = raw.length
  const is9 = len % 9 === 0
  const is7 = len % 7 === 0
  if (!is9 && !is7) return []
  const step = is9 ? 9 : 7
  const samples = []
  for (let i = 0; i < len; i += step) {
    const b = idx => raw.charCodeAt(i + idx)
    const s = {
      sample_num: b(0) | (b(1) << 8),
      health: b(2) | (b(3) << 8),
      titan_type: TITAN_TYPES[b(4)] || 'unknown',
      is_doomed: b(5) === 1
    }
    if (is9) {
      s.delta_damage = b(6) | (b(7) << 8)
      s.delta_kills = b(8)
    }
    samples.push(s)
  }
  return samples
}

function parseATTBinaryTimeline(base64Str) {
  const raw = atob(base64Str)
  const len = raw.length
  if (len % 14 !== 0) return []
  const samples = []
  for (let i = 0; i < len; i += 14) {
    const b = idx => raw.charCodeAt(i + idx)
    samples.push({
      sample_num: b(0) | (b(1) << 8),
      health: b(2) | (b(3) << 8),
      titan_type: TITAN_TYPES[b(4)] || 'unknown',
      is_doomed: b(5) === 1,
      delta_kills: b(6),
      delta_deaths: b(7),
      delta_score: b(8) | (b(9) << 8),
      team_score: b(10) | (b(11) << 8),
      enemy_score: b(12) | (b(13) << 8)
    })
  }
  return samples
}

export const onRequestGet = publicGet(query, p => p.get('cursor') ? 600 : 15, ['name','cursor','offset'])

async function query(context) {
  const { env } = context
  const db = env.DB
  const url = new URL(context.request.url)
  const name = url.searchParams.get('name')
  const offset = Math.max(0, parseInt(url.searchParams.get('offset')) || 0)

  if (!name) {
    return Response.json({ ok: false, error: 'Missing name parameter' }, { status: 400 })
  }

  try {
    let actualName = name
    let redirectedFrom = null
    const nickRow = await db.prepare(
      'SELECT player_name FROM nicknames WHERE nickname COLLATE NOCASE = ? COLLATE NOCASE LIMIT 1'
    ).bind(name).first()
    if (nickRow) {
      actualName = nickRow.player_name
      redirectedFrom = name
    }

    const cursor = url.searchParams.get('cursor')
    const parts = cursor?.match(/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\|(\d+)$/)
    if (cursor && (!parts || !Number.isSafeInteger(Number(parts[2])) || offset)) {
      return Response.json({ok:false,error:'Invalid cursor'}, {status:400})
    }
    const matchRows = await db.prepare(
      `SELECT p.match_id,p.uploaded_at,m.mode,m.players_hash GLOB 'eaststar:*' AS is_server
       FROM player_match_index p JOIN matches m ON m.id=p.match_id
       WHERE p.player_name=? ${parts ? 'AND (p.uploaded_at,p.match_id)<(?,?)' : ''}
       ORDER BY p.uploaded_at DESC,p.match_id DESC LIMIT ? OFFSET ?`
    ).bind(actualName,...(parts ? [parts[1],Number(parts[2])] : []),PAGE_SIZE+1,offset).all()

    if (!matchRows.results.length) {
      return Response.json({ ok: true, matches: [], has_more: false, next_cursor: null })
    }

    const has_more = matchRows.results.length > PAGE_SIZE
    const pageRows = has_more ? matchRows.results.slice(0, PAGE_SIZE) : matchRows.results
    const ids = pageRows.map(row => row.match_id)
    const slots = ids.map(() => '?').join(',')
    const [players, timelines, matchMetadata] = await db.batch([
      db.prepare(`SELECT match_id, name, kills, deaths, damage, team, score, effective_deaths, damage_breakdown FROM players
        WHERE match_id IN (${slots}) ORDER BY id`).bind(...ids),
      db.prepare(`SELECT match_id, sample_detail, score_rank FROM match_buffer
        WHERE match_id IN (${slots}) AND uploader_name = ? UNION ALL
        SELECT match_id,sample_detail,score_rank FROM timelines
        WHERE match_id IN (${slots}) AND uploader_name COLLATE NOCASE=?`).bind(...ids,actualName,...ids,actualName),
      db.prepare(`SELECT match_id, map, match_duration, final_score_a, final_score_b, result, local_player_name
        FROM att_meta WHERE match_id IN (${slots})`).bind(...ids)
    ])
    const playersByMatch = new Map()
    for (const { match_id, damage_breakdown, ...player } of players.results) {
      if (!playersByMatch.has(match_id)) playersByMatch.set(match_id, [])
      let parsedBreakdown = null; if (typeof damage_breakdown === 'string' && damage_breakdown) { try { const parsed = JSON.parse(damage_breakdown); if (Array.isArray(parsed)) parsedBreakdown = parsed } catch {} }; playersByMatch.get(match_id).push({ ...player, damage_breakdown: parsedBreakdown })
    }
    const timelinesByMatch = new Map()
    for (const row of timelines.results) {
      if (!timelinesByMatch.has(row.match_id)) timelinesByMatch.set(row.match_id, row)
    }
    const metadataByMatch = new Map(matchMetadata.results.map(row => [row.match_id, row]))

    const matches = []
    for (const row of pageRows) {
      const matchId = row.match_id
      const isATT = row.mode === 'att'

      const timelineRow = timelinesByMatch.get(matchId)

      let timeline = []
      if (timelineRow && timelineRow.sample_detail) {
        timeline = isATT
          ? parseATTBinaryTimeline(timelineRow.sample_detail)
          : parseBinaryTimeline(timelineRow.sample_detail)
      }

      const matchObj = {
        id: matchId,
        uploaded_at: row.uploaded_at,
        mode: row.mode || 'tdm',
        players: playersByMatch.get(matchId) || [],
        timeline
      }

      const meta = metadataByMatch.get(matchId)
      if (meta) {
        matchObj.map = meta.map
        matchObj.match_duration = meta.match_duration
        matchObj.final_score = [meta.final_score_a, meta.final_score_b]
        matchObj.result = meta.result
        matchObj.local_player_name = meta.local_player_name
      }
      if (!isATT || row.is_server) applyPerspective(matchObj, actualName, !!row.is_server)
      if (isATT && timelineRow && timelineRow.score_rank != null) {
        matchObj.score_rank = timelineRow.score_rank
      }

      matches.push(matchObj)
    }

    const last = pageRows.at(-1)
    const result = { ok: true, matches, has_more, next_cursor: has_more ? `${last.uploaded_at}|${last.match_id}` : null }
    if (redirectedFrom) {
      result.redirected_from = redirectedFrom
      result.actual_name = actualName
    }
    return Response.json(result)
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 })
  }
}
