// Scores are IMC first on the server, uploader first on the client.
const side = team => team === 'imc' || team === 'mlt'
const byName = (players, name) => players.find(p => p.name.toLowerCase() === name?.toLowerCase())
const scorePair = scores => Array.isArray(scores) && scores.length === 2 &&
  scores.every(n => Number.isSafeInteger(n) && n >= 0)

export function clientStart(filename) {
  const m = /_(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)(?:-(\d\d))?(?:_att)?_(?:players|timeline)\.(?:txt|bin|dat|csv)$/i.exec(filename)
  if (!m) return null
  const iso = m[1] + 'T' + m[2] + ':' + m[3] + ':' + (m[4] || '00') + 'Z'
  const ms = Date.parse(iso)
  return Number.isFinite(ms) && new Date(ms).toISOString() === iso.replace('Z', '.000Z') ? ms / 1000 : null
}

export function identity(players, meta, start, uploader = null) {
  const empty = [null, null, null]
  if (!/^[a-z0-9_]{1,63}$/i.test(meta?.map || '') || !scorePair(meta.final_score) ||
      !players.length || players.length > 64) return empty
  const rows = []
  const names = new Set()
  for (const p of players) {
    const name = p.name?.trim().toLowerCase()
    if (!name || names.has(name) || !side(p.team)) return empty
    names.add(name)
    rows.push([name, p.team, p.kills, p.deaths, p.damage])
  }
  rows.sort((a, b) => a[0] < b[0] ? -1 : 1)
  const scores = [...meta.final_score]
  if (uploader !== null) {
    const me = byName(players, uploader)
    if (!me || (meta.local_player_name && me.name.toLowerCase() !== String(meta.local_player_name).toLowerCase())) return empty
    if (me.team === 'mlt') scores.reverse()
  }
  const roster = JSON.stringify([meta.map.toLowerCase(), scores, rows.map(r => r.slice(0, 2))])
  const totals = rows.map(r => r.slice(2))
  const valid = totals.flat().every(n => /^\d+$/.test(String(n)) && Number.isSafeInteger(Number(n)))
  return [start, roster, valid ? JSON.stringify(totals.map(row => row.map(Number))) : null]
}

export function applyPerspective(match, actualName, server) {
  const me = byName(match.players, actualName)
  if (!me || !side(me.team)) return
  const first = server ? 'imc' : byName(match.players, match.local_player_name)?.team
  match.local_player_name = me.name
  if (!scorePair(match.final_score) || !side(first)) return
  if (me.team !== first) match.final_score.reverse()
  const [ours, theirs] = match.final_score
  match.result = ours === theirs ? 'draw' : ours > theirs ? 'win' : 'loss'
}

// Match only opposite sources. A NULL roster never matches. Reuse the original
// server timestamp and totals on retries, never the retry's arrival time.
const sameMatch = `coalesce(c.mode,'tdm')=coalesce(s.mode,'tdm') AND c.ttdm_roster = s.ttdm_roster
  AND (c.ttdm_start BETWEEN s.ttdm_start - 60 AND s.ttdm_start + 60 OR c.ttdm_stats = s.ttdm_stats)`
const duplicate = `SELECT c.id FROM matches c JOIN matches s ON ${sameMatch}
  WHERE s.players_hash = ? AND s.players_hash GLOB 'eaststar:*'
    AND c.players_hash NOT GLOB 'eaststar:*'`

export function cleanupClient(db, key) {
  // Appended to the server insert batch. Keep identity columns until all children are gone.
  return [
    ...['match_buffer', 'contribution', 'ranking_job', 'player_match_strength', 'timeline_titan_stats', 'timelines', 'players', 'att_meta'].map(table =>
      db.prepare(`DELETE FROM ${table} WHERE match_id IN (${duplicate})`).bind(key)),
    db.prepare(`DELETE FROM matches WHERE id IN (${duplicate})`).bind(key)
  ]
}

export async function saveClient(db, hash, players, meta, uploader, timeline, keys, mode = null, samples = 0) {
  const server = `SELECT s.id FROM matches s JOIN (SELECT ? AS ttdm_start, ? AS ttdm_roster, ? AS ttdm_stats, ? AS mode) c
    ON ${sameMatch} WHERE s.players_hash GLOB 'eaststar:*'
    ORDER BY abs(s.ttdm_start - c.ttdm_start), s.id LIMIT 1`
  const args = [...keys, mode]
  const data = players.map(p => [p.name, parseInt(p.kills)||0, parseInt(p.deaths)||0,
    mode ? 0 : parseInt(p.damage)||0, p.team || null, mode ? parseInt(p.score)||0 : null])
  const scores = scorePair(meta?.final_score) ? meta.final_score : [null, null]
  const rank = parseInt(meta?.score_rank) || null
  // Keep a single identity and scoreboard across staging and promotion.
  const [preferred, , local, , , written] = await db.batch([
    db.prepare(server).bind(...args),
    db.prepare(`INSERT OR IGNORE INTO matches(players_hash,ttdm_start,ttdm_roster,ttdm_stats,mode)
      SELECT ?,?,?,?,? WHERE NOT EXISTS (${server})`).bind(hash,...args,...args),
    db.prepare('SELECT id FROM matches WHERE players_hash=?').bind(hash),
    db.prepare(`INSERT INTO players(match_id,name,kills,deaths,damage,team,score)
      SELECT m.id,j.value->>0,j.value->>1,j.value->>2,j.value->>3,j.value->>4,j.value->>5
      FROM matches m JOIN json_each(?) j WHERE m.players_hash=?
      AND NOT EXISTS(SELECT 1 FROM players WHERE match_id=m.id) AND NOT EXISTS (${server})`)
      .bind(JSON.stringify(data),hash,...args),
    db.prepare(`INSERT OR IGNORE INTO att_meta(match_id,map,match_duration,final_score_a,final_score_b,result,local_player_name)
      SELECT id,?,?,?,?,?,? FROM matches WHERE players_hash=? AND ? AND NOT EXISTS (${server})`)
      .bind(meta?.map||null,parseInt(meta?.match_duration)||null,...scores,meta?.result||null,
        meta?.local_player_name||uploader,hash,meta?1:0,...args),
    db.prepare(`INSERT INTO match_buffer(match_id,uploader_name,sample_detail,score_rank,samples,due)
      SELECT id,?,?,?,?,unixepoch(uploaded_at)+600 FROM matches WHERE players_hash=?
        AND NOT EXISTS (${server})
        AND NOT EXISTS(SELECT 1 FROM timelines WHERE match_id=matches.id
          AND uploader_name=? COLLATE NOCASE AND
          (length(sample_detail)/4*3 - (length(sample_detail)-length(rtrim(sample_detail,'=')))) /
          CASE WHEN matches.mode='att' THEN 14 WHEN (length(sample_detail)/4*3 -
          (length(sample_detail)-length(rtrim(sample_detail,'='))))%9=0 THEN 9 ELSE 7 END >= ?)
      ON CONFLICT(match_id,uploader_name) DO UPDATE SET sample_detail=excluded.sample_detail,
        score_rank=excluded.score_rank,samples=excluded.samples WHERE excluded.samples>match_buffer.samples
      RETURNING match_id`).bind(uploader,timeline,rank,samples,hash,...args,uploader,samples)
  ])
  return { id: (preferred.results[0] || local.results[0]).id, inserted: !!written.results.length }
}
