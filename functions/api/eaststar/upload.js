import { identity, cleanupClient } from '../../_lib/ttdm.js'
import { parseATTBinaryTimeline, parseBinaryTimeline } from '../../_lib/timeline.js'
import { computeAndSaveMatchStrengths, computeTitanStatsFromSamples, insertTitanStats, refreshLeaderboard } from '../../_lib/leaderboard.js'
import { validateDamageBreakdown } from '../../_lib/strength.js'

const maxBytes = 2 * 1024 * 1024
const origin = 'https://eaststar.top'
const result = (status, error) => Response.json({ ok: false, error }, { status })
const integer = value => Number.isInteger(value) && value >= 0 && value <= 1000000
const effDeathsValid = value => typeof value === 'number' && Number.isFinite(value) && value >= 1.0 && value <= 1000000
const name = value => typeof value === 'string' && value.length >= 1 && value.length <= 63 &&
  !/[\x00-\x1f\x7f]/.test(value)

async function readMatch(request) {
  if (Number(request.headers.get('Content-Length')) > maxBytes || !request.body) return null
  let size = 0
  const parts = []
  for await (const part of request.body) {
    size += part.byteLength
    if (size > maxBytes) return null
    parts.push(part)
  }
  return JSON.parse(await new Blob(parts).text())
}

function timelineOf(timeline, isATT) {
  let base64 = timeline.timeline_bin
  if (typeof timeline.timeline_hex === 'string' && timeline.timeline_hex.length <= 50400 &&
      /^(?:[0-9a-f]{2})+$/.test(timeline.timeline_hex)) {
    let raw = ''
    for (let offset = 0; offset < timeline.timeline_hex.length; offset += 2) {
      raw += String.fromCharCode(parseInt(timeline.timeline_hex.slice(offset, offset + 2), 16))
    }
    base64 = btoa(raw)
  }
  if (typeof base64 !== 'string' || base64.length > 33600) return null
  let samples
  try { samples = (isATT ? parseATTBinaryTimeline : parseBinaryTimeline)(base64) } catch { return null }
  const last = samples?.at(-1)?.sample_num
  const minimum = isATT ? 1440 : 900
  const maximum = isATT ? 1800 : 1200
  if (last < minimum || last > maximum || !samples?.length || samples.length > maximum ||
      samples.some(({ sample_num }, index) => sample_num !== index + 1)) return null
  return { base64, samples }
}

export async function onRequestPost(context) {
  const { request, env } = context
  const received = Math.floor(Date.now() / 1000)
  const id = request.headers.get('X-EastStar-Server')
  const authorization = request.headers.get('Authorization')
  if (!/^[a-f0-9]{32}$/.test(id ?? '') || !/^Bearer [a-f0-9]{64}$/.test(authorization ?? '')) {
    return result(403, 'Invalid EastStar credentials')
  }

  const requestId = crypto.randomUUID()
  const service = env.EASTSTAR_AUTH
  const unavailable = (stage, status = null) => {
    console.error('EastStar authorization failed', {
      requestId, transport: service ? 'binding' : 'http', stage, status
    })
    return Response.json({ ok: false, error: 'EastStar authorization is unavailable', request_id: requestId }, { status: 503 })
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const url = new URL('/server/ttdm_authorize', service ? origin : env.EASTSTAR_AUTH_ORIGIN || origin)
    const authRequest = new Request(url, {
      method: 'POST', redirect: 'manual', signal: controller.signal,
      headers: { Authorization: authorization, 'X-EastStar-Server': id, 'X-TTDM-Request-Id': requestId }
    })
    // Never retry over HTTP after a bound call: it may already have consumed quota.
    const authorized = await (service ? service.fetch(authRequest) : fetch(authRequest))
    if (authorized.status === 429) return result(429, 'Server upload limit reached')
    if (authorized.status === 403) return result(403, 'Invalid EastStar credentials')
    if (!authorized.ok) return unavailable('upstream_status', authorized.status)
    const reply = await authorized.json().catch(() => null)
    if (reply?.success !== true) return unavailable('invalid_reply', authorized.status)
  } catch {
    return unavailable(controller.signal.aborted ? 'timeout' : 'request_failed')
  } finally {
    clearTimeout(timer)
  }

  let body
  try { body = await readMatch(request) } catch { return result(400, 'Invalid JSON') }
  if (!body || !/^[a-f0-9]{32}$/.test(body.source_match_id ?? '') ||
      !['ttdm', 'attdm'].includes(body.mode) || !/^[a-z0-9_]{1,63}$/.test(body.map ?? '') ||
      !integer(body.duration_seconds) || !Array.isArray(body.final_score) || body.final_score.length !== 2 ||
      !body.final_score.every(integer) || !Array.isArray(body.players) || !body.players.length ||
      body.players.length > 64 || !Array.isArray(body.timelines) || body.timelines.length > body.players.length) {
    return result(400, 'Invalid EastStar match')
  }
  const isATT = body.mode === 'attdm'
  const players = new Map()
  const normalizedPlayers = []
  for (const player of body.players) {
    if (!name(player?.name) || players.has(player.name.toLowerCase()) || !['imc', 'mlt'].includes(player.team) ||
        ![player.kills, player.deaths, player.damage].every(integer)) return result(400, 'Invalid players')

    let effectiveDeaths = null
    if (player.effective_deaths !== undefined && player.effective_deaths !== null) {
      if (!effDeathsValid(player.effective_deaths)) return result(400, 'Invalid players')
      effectiveDeaths = Math.round(player.effective_deaths * 10000) / 10000
    }

    let damageBreakdown = null
    if (player.damage_breakdown !== undefined && player.damage_breakdown !== null) {
      const validated = validateDamageBreakdown(player.damage_breakdown)
      if (!validated) return result(400, 'Invalid players')
      damageBreakdown = JSON.stringify(validated)
    }

    const normalized = {
      name: player.name,
      team: player.team,
      kills: player.kills,
      deaths: player.deaths,
      damage: player.damage,
      effective_deaths: isATT ? null : effectiveDeaths,
      damage_breakdown: isATT ? null : damageBreakdown
    }
    players.set(player.name.toLowerCase(), normalized)
    normalizedPlayers.push(normalized)
  }
  const timelines = new Map()
  for (const timeline of body.timelines) {
    if (!name(timeline?.player)) return result(400, 'Invalid timeline player')
    const player = players.get(timeline.player.toLowerCase())
    if (!player || timelines.has(player.name)) return result(400, 'Invalid timeline player')
    const data = timelineOf(timeline, isATT)
    if (data && (isATT || (player.damage >= 15000 && player.damage <= 250000))) timelines.set(player.name, data)
  }
  if (!timelines.size) return Response.json({ ok: true, dropped: true, match_id: -1 })

  const db = env.DB
  const matchKey = `eaststar:${id}:${body.source_match_id}`
  try {
    const keys = isATT ? [null, null, null] : identity(normalizedPlayers, body, received - body.duration_seconds)
    const [, match, , , inserted, removed] = await db.batch([
      db.prepare('INSERT OR IGNORE INTO matches (players_hash, mode, ttdm_start, ttdm_roster, ttdm_stats) VALUES (?, ?, ?, ?, ?)')
        .bind(matchKey, isATT ? 'att' : null, ...keys),
      db.prepare('SELECT id FROM matches WHERE players_hash = ?').bind(matchKey),
      db.prepare(`INSERT INTO players (match_id, name, kills, deaths, damage, team, score, effective_deaths, damage_breakdown)
        SELECT m.id, entry.value->>'name', entry.value->>'kills', entry.value->>'deaths',
          CASE WHEN m.mode = 'att' THEN 0 ELSE entry.value->>'damage' END, entry.value->>'team',
          CASE WHEN m.mode = 'att' THEN entry.value->>'damage' END,
          CAST(entry.value->>'effective_deaths' AS REAL),
          entry.value->>'damage_breakdown'
        FROM matches m JOIN json_each(?) entry WHERE m.players_hash = ?
        AND NOT EXISTS (SELECT 1 FROM players WHERE match_id = m.id)`).bind(JSON.stringify(normalizedPlayers), matchKey),
      db.prepare(`INSERT OR IGNORE INTO att_meta (match_id, map, match_duration, final_score_a, final_score_b)
        SELECT id, ?, ?, ?, ? FROM matches WHERE players_hash = ?`)
        .bind(body.map, body.duration_seconds, ...body.final_score, matchKey),
      db.prepare(`INSERT OR IGNORE INTO timelines (match_id, uploader_name, sample_detail)
        SELECT m.id, entry.key, entry.value FROM matches m JOIN json_each(?) entry WHERE m.players_hash = ?
        AND EXISTS (SELECT 1 FROM players WHERE match_id = m.id AND name = entry.key)
        RETURNING uploader_name`).bind(JSON.stringify(Object.fromEntries(
        [...timelines].map(([player, info]) => [player, info.base64]))), matchKey),
      ...(!isATT && keys[1] ? cleanupClient(db, matchKey) : [])
    ])
    const matchId = match.results[0].id
    if (inserted.results.length || removed?.results.length) context.waitUntil((async () => {
      if (!isATT) await computeAndSaveMatchStrengths(env, matchId)
      const touched = new Set(removed?.results.map(row => row.titan_type) || [])
      for (const { uploader_name } of inserted.results) {
        const { samples } = timelines.get(uploader_name)
        const stats = computeTitanStatsFromSamples(samples, !isATT && 'delta_damage' in samples[0])
        await insertTitanStats(db, matchId, uploader_name, stats)
        for (const stat of stats) touched.add(stat.titan_type)
      }
      await refreshLeaderboard(env, [...touched])
    })().catch(error => console.error('EastStar leaderboard update failed', error.message)))
    return Response.json({ ok: true, match_id: matchId })
  } catch (error) {
    console.error('EastStar match write failed', error.message)
    return result(503, 'Match storage failed')
  }
}
