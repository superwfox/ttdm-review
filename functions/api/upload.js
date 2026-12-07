import { computeAndSaveMatchStrengths, computeTitanStatsFromSamples, insertTitanStats, refreshLeaderboard } from '../_lib/leaderboard.js'
import { parseBinaryTimeline, parseATTBinaryTimeline } from '../_lib/timeline.js'

function parseUploaderName(filename) {
  const base = filename.replace(/\.(csv|bin|dat|txt)$/i, '')
  // Match both HH-MM and HH-MM-SS timestamp formats; optional _att infix; players/timeline/meta slot
  const match = base.match(/^(.+)_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}(?:-\d{2})?(?:_att)?_(players|timeline|meta)$/i)
  return match ? match[1] : null
}

function isATTFilename(filename) {
  return /_att_(players|timeline|meta)\.(csv|bin|dat|txt)$/i.test(filename || '')
}

function parseCSV(text) {
  const lines = text.trim().split('\n')
  const headers = lines[0].split(',').map(h => h.trim())
  return lines.slice(1).filter(l => l.trim()).map(line => {
    const values = line.split(',').map(v => v.trim())
    const obj = {}
    headers.forEach((h, i) => { obj[h] = values[i] })
    return obj
  })
}

async function hashPlayers(playersText) {
  const normalized = playersText.trim().split('\n').map(l => l.trim()).sort().join('\n')
  const data = new TextEncoder().encode(normalized)
  const buf = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

// ── Signature verification ──────────────────────────────────────
const _KA = 0x5A3C
const _KB = 0x7F12
const _KC = 0x4E8D
const _KD = 0xA1B7
function _deriveKey() {
  return ((_KA << 16) | _KB) ^ ((_KC << 16) | _KD)
}

function ttdmHash(str, seed) {
  let h = seed >>> 0
  for (let i = 0; i < str.length; i++) {
    h = (h ^ str.charCodeAt(i)) >>> 0
    h = (Math.imul(h, 0x5bd1e995)) >>> 0
    h = (h ^ (h >>> 15)) >>> 0
  }
  h = (Math.imul(h, 0x27d4eb2d)) >>> 0
  h = (h ^ (h >>> 13)) >>> 0
  return h >>> 0
}

function verifySig(payload, ts, sig) {
  const key = _deriveKey()
  const h1 = ttdmHash(payload, key)
  const h2 = ttdmHash(String(ts), h1)
  const expected = ((h2 ^ key) >>> 0).toString(16)
  return expected === sig
}

// ── XOR decode ──────────────────────────────────────────────────
function xorDecode(encoded) {
  const key = _deriveKey()
  const bytes = atob(encoded)
  let result = ''
  for (let i = 0; i < bytes.length; i++) {
    const k = (key >>> ((i % 4) * 8)) & 0xFF
    result += String.fromCharCode(bytes.charCodeAt(i) ^ k)
  }
  return result
}

// ── IP rate limiting ────────────────────────────────────────────
async function checkIpRate(kv, ip) {
  const banKey = `ban:${ip}`
  // In cooldown: reject early WITHOUT touching the sliding window. This means
  // uploads attempted during the cooldown don't count (no hit recorded) and
  // don't extend the ban — the cooldown always lasts a fixed 0.5h from trigger.
  if (await kv.get(banKey)) return false

  const rateKey = `rate:${ip}`
  const raw = await kv.get(rateKey)
  const now = Date.now()
  let hits = raw ? JSON.parse(raw) : []
  hits = hits.filter(t => now - t < 1200000)
  hits.push(now)

  if (hits.length > 6) {
    await kv.put(banKey, '1', { expirationTtl: 1800 }) // 0.5h cooldown
    return false
  }

  await kv.put(rateKey, JSON.stringify(hits), { expirationTtl: 1200 })
  return true
}

export async function onRequestPost(context) {
  const { env } = context
  const db = env.DB

  // ── IP rate limit ──
  const ip = context.request.headers.get('cf-connecting-ip') || 'unknown'
  if (env.RATE_KV) {
    const allowed = await checkIpRate(env.RATE_KV, ip)
    if (!allowed) {
      return Response.json({ ok: false, error: 'Rate limited' }, { status: 403 })
    }
  }

  try {
    const json = await context.request.json()
    const { sig, ts, payload } = json

    // ── Signature check ──
    if (!sig || !ts || !payload) {
      return Response.json({ ok: false, error: 'Missing signature' }, { status: 403 })
    }

    // ±5min tolerance: the signature + per-match dedup are the real protection;
    // this window is just a weak replay gate, so we keep it loose enough to
    // survive ordinary client clock drift (was ±30s, which rejected any player
    // whose system clock was off by more than half a minute).
    const now = Math.floor(Date.now() / 1000)
    if (Math.abs(now - ts) > 300) {
      return Response.json({ ok: false, error: 'Request expired' }, { status: 403 })
    }

    if (!verifySig(payload, ts, sig)) {
      return Response.json({ ok: false, error: 'Invalid signature' }, { status: 403 })
    }

    // ── Decode payload ──
    const decoded = JSON.parse(xorDecode(payload))
    const {
      players_filename, timeline_filename, meta_filename,
      players_csv, timeline_bin, meta_json
    } = decoded

    if (!players_csv || !timeline_bin) {
      return Response.json({ ok: false, error: 'Need both players_csv and timeline_bin' }, { status: 400 })
    }

    const uploaderFromPlayers = parseUploaderName(players_filename || '')
    const uploaderFromTimeline = parseUploaderName(timeline_filename || '')
    const uploader = uploaderFromPlayers || uploaderFromTimeline

    if (!uploader) {
      return Response.json({ ok: false, error: 'Cannot parse uploader name from filename' }, { status: 400 })
    }

    // ── ATT branch: persist with mode='att' ──
    const isATT = isATTFilename(players_filename) || isATTFilename(timeline_filename) || isATTFilename(meta_filename)
    if (isATT) {
      const attTimeline = parseATTBinaryTimeline(timeline_bin)
      if (!attTimeline || !attTimeline.length) {
        return Response.json({ ok: true, match_id: -1, uploader, dropped: true, mode: 'att' })
      }
      // ATT matches run up to ~15min @ 0.5s sampling → 1800 samples max
      const attLastIndex = attTimeline[attTimeline.length - 1]?.sample_num || 0
      if (attLastIndex < 1440 || attLastIndex > 1800) {
        return Response.json({ ok: true, match_id: -1, uploader, dropped: true, mode: 'att' })
      }

      const attPlayers = parseCSV(players_csv)
      if (!attPlayers.length) {
        return Response.json({ ok: false, error: 'ATT players data malformed' }, { status: 400 })
      }

      let metaParsed = null
      try { metaParsed = meta_json ? JSON.parse(meta_json) : null } catch {}

      const attHash = await hashPlayers(players_csv)
      let attMatch = await db.prepare('SELECT id FROM matches WHERE players_hash = ?').bind(attHash).first()

      if (!attMatch) {
        const insertAttMatch = await db.prepare(
          "INSERT INTO matches (players_hash, mode) VALUES (?, 'att')"
        ).bind(attHash).run()
        const attMatchId = insertAttMatch.meta.last_row_id

        const attPlayerStmt = db.prepare(
          'INSERT INTO players (match_id, name, kills, deaths, damage, team, score) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        const attPlayerBatch = attPlayers.map(p =>
          attPlayerStmt.bind(
            attMatchId,
            p.name,
            parseInt(p.kills) || 0,
            parseInt(p.deaths) || 0,
            0,
            p.team || null,
            parseInt(p.score) || 0
          )
        )
        await db.batch(attPlayerBatch)

        if (metaParsed) {
          const fs = Array.isArray(metaParsed.final_score) ? metaParsed.final_score : [null, null]
          await db.prepare(
            'INSERT INTO att_meta (match_id, map, match_duration, final_score_a, final_score_b, result, local_player_name) VALUES (?, ?, ?, ?, ?, ?, ?)'
          ).bind(
            attMatchId,
            metaParsed.map || null,
            parseInt(metaParsed.match_duration) || null,
            fs[0] != null ? parseInt(fs[0]) : null,
            fs[1] != null ? parseInt(fs[1]) : null,
            metaParsed.result || null,
            metaParsed.local_player_name || null
          ).run()
        }

        attMatch = { id: attMatchId }
      }

      const attExisting = await db.prepare(
        'SELECT 1 FROM timelines WHERE match_id = ? AND uploader_name = ? LIMIT 1'
      ).bind(attMatch.id, uploader).first()

      if (!attExisting) {
        const scoreRank = metaParsed && metaParsed.score_rank != null ? parseInt(metaParsed.score_rank) : null
        await db.prepare(
          'INSERT INTO timelines (match_id, uploader_name, sample_detail, score_rank) VALUES (?, ?, ?, ?)'
        ).bind(attMatch.id, uploader, timeline_bin, scoreRank).run()

        try {
          const stats = computeTitanStatsFromSamples(attTimeline, false)
          await insertTitanStats(db, attMatch.id, uploader, stats)
          context.waitUntil(refreshLeaderboard(env, stats.map(r => r.titan_type)))
        } catch (e) {
          // Leaderboard maintenance must not break uploads
          console.error('Leaderboard post-write (ATT) failed:', e)
        }
      }

      const attExistingNick = await db.prepare(
        'SELECT id FROM nicknames WHERE ip = ? LIMIT 1'
      ).bind(ip).first()
      if (!attExistingNick) {
        await db.prepare(
          'INSERT INTO nicknames (player_name, ip) VALUES (?, ?)'
        ).bind(uploader, ip).run()
      }

      return Response.json({ ok: true, match_id: attMatch.id, uploader, mode: 'att' })
    }

    const playersData = parseCSV(players_csv)
    const timelineData = parseBinaryTimeline(timeline_bin)

    if (!playersData.length) {
      return Response.json({ ok: false, error: 'Data is empty or malformed' }, { status: 400 })
    }
    if (!timelineData || !timelineData.length) {
      return Response.json({ ok: true, match_id: -1, uploader, dropped: true })
    }

    // ── Data validation: drop invalid but return success ──
    const uploaderRow = playersData.find(p => p.name.toLowerCase() === uploader.toLowerCase())
    if (uploaderRow) {
      const damage = parseInt(uploaderRow.damage) || 0
      if (damage < 15000 || damage > 250000) {
        return Response.json({ ok: true, match_id: -1, uploader, dropped: true })
      }
    }

    const lastSample = timelineData[timelineData.length - 1]
    const lastIndex = lastSample?.sample_num || 0
    if (lastIndex < 900 || lastIndex > 1200) {
      return Response.json({ ok: true, match_id: -1, uploader, dropped: true })
    }

    const hash = await hashPlayers(players_csv)

    let metaParsedTdm = null
    try { metaParsedTdm = meta_json ? JSON.parse(meta_json) : null } catch {}

    let match = await db.prepare('SELECT id FROM matches WHERE players_hash = ?').bind(hash).first()

    if (!match) {
      const insertMatch = await db.prepare('INSERT INTO matches (players_hash) VALUES (?)').bind(hash).run()
      const matchId = insertMatch.meta.last_row_id

      const playerStmt = db.prepare(
        'INSERT INTO players (match_id, name, kills, deaths, damage, team) VALUES (?, ?, ?, ?, ?, ?)'
      )
      const playerBatch = playersData.map(p =>
        playerStmt.bind(
          matchId,
          p.name,
          parseInt(p.kills) || 0,
          parseInt(p.deaths) || 0,
          parseInt(p.damage) || 0,
          p.team || null
        )
      )
      await db.batch(playerBatch)

      if (metaParsedTdm) {
        const fs = Array.isArray(metaParsedTdm.final_score) ? metaParsedTdm.final_score : [null, null]
        await db.prepare(
          'INSERT INTO att_meta (match_id, map, match_duration, final_score_a, final_score_b, result, local_player_name) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).bind(
          matchId,
          metaParsedTdm.map || null,
          parseInt(metaParsedTdm.match_duration) || null,
          fs[0] != null ? parseInt(fs[0]) : null,
          fs[1] != null ? parseInt(fs[1]) : null,
          metaParsedTdm.result || null,
          metaParsedTdm.local_player_name || null
        ).run()
      }

      match = { id: matchId }
    }

    const existing = await db.prepare(
      'SELECT 1 FROM timelines WHERE match_id = ? AND uploader_name = ? LIMIT 1'
    ).bind(match.id, uploader).first()

    if (!existing) {
      await db.prepare(
        'INSERT INTO timelines (match_id, uploader_name, sample_detail) VALUES (?, ?, ?)'
      ).bind(match.id, uploader, timeline_bin).run()

      try {
        const hasDamage = timelineData.length > 0 && 'delta_damage' in timelineData[0]
        const stats = computeTitanStatsFromSamples(timelineData, hasDamage)
        await insertTitanStats(db, match.id, uploader, stats)
        context.waitUntil((async () => {
          await computeAndSaveMatchStrengths(env, match.id)
          await refreshLeaderboard(env, stats.map(r => r.titan_type))
        })())
      } catch (e) {
        console.error('Leaderboard post-write (TDM) failed:', e)
      }
    }

    // Record IP -> playerName mapping for nickname system
    const existingNick = await db.prepare(
      'SELECT id FROM nicknames WHERE ip = ? LIMIT 1'
    ).bind(ip).first()
    if (!existingNick) {
      await db.prepare(
        'INSERT INTO nicknames (player_name, ip) VALUES (?, ?)'
      ).bind(uploader, ip).run()
    }

    return Response.json({ ok: true, match_id: match.id, uploader })
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 })
  }
}
