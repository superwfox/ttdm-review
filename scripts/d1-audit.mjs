// Offline review only. Never contacts Cloudflare or emits player names / IPs.
import { DatabaseSync } from 'node:sqlite'
import { basename } from 'node:path'
import { identity } from '../functions/_lib/ttdm.js'
import { parseATTBinaryTimeline, parseBinaryTimeline } from '../functions/_lib/timeline.js'

if (!process.argv[2]) throw Error('Expected a local SQLite snapshot path')
const db = new DatabaseSync(process.argv[2], { readOnly: true })
db.exec('PRAGMA query_only=ON; BEGIN')
const all = (sql,...args) => db.prepare(sql).all(...args)
const tables = all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
const counts = {}
const orphans = {}
for (const {name} of tables) {
  const table = '"'+name.replaceAll('"','""')+'"'
  counts[name] = all('SELECT count(*) n FROM '+table)[0].n
  if (all('PRAGMA table_info('+table+')').some(c=>c.name==='match_id')) {
    const n = all(`SELECT count(*) n FROM ${table} t WHERE NOT EXISTS(SELECT 1 FROM matches m WHERE m.id=t.match_id)`)[0].n
    if (n) orphans[name] = n
  }
}
const report = {snapshot:basename(process.argv[2]),counts,orphans,missingIdentity:[],review:[],
  attScoreMismatch:[],invalidTimelines:[],candidates:[],dropTables:[]}
const groups = new Map()
for (const m of all('SELECT * FROM matches ORDER BY id')) {
  const server = m.players_hash.startsWith('eaststar:')
  const att = m.mode==='att'
  const meta = 'att_meta' in counts && all('SELECT * FROM att_meta WHERE match_id=?',m.id)[0]
  const players = all('SELECT * FROM players WHERE match_id=?',m.id)
  if (att) for (const p of players) p.damage=p.score
  const keys = meta && (server || meta.local_player_name) && identity(players,
    {...meta,final_score:[meta.final_score_a,meta.final_score_b]},null,server ? null : meta.local_player_name)
  const roster = m.ttdm_roster || keys?.[1]
  const totals = m.ttdm_stats || keys?.[2]
  const lines = []
  for (const t of all('SELECT * FROM timelines WHERE match_id=?',m.id)) {
    let samples
    try { samples = (att ? parseATTBinaryTimeline : parseBinaryTimeline)(t.sample_detail) } catch {}
    const valid = samples?.length && samples.every((s,i)=>s.sample_num===i+1)
    if (!valid) report.invalidTimelines.push(t.id)
    if (att && valid && meta) {
      const end = samples.at(-1)
      if ([end.team_score,end.enemy_score].sort().join() !== [meta.final_score_a,meta.final_score_b].sort().join())
        report.attScoreMismatch.push({match:m.id,timeline:t.id})
    }
    lines.push({id:t.id,who:t.uploader_name.toLowerCase(),n:valid?samples.length:0})
  }
  if (!roster || !totals) { report.missingIdentity.push(m.id); continue }
  const key = JSON.stringify([att,roster])
  if (!groups.has(key)) groups.set(key,[])
  groups.get(key).push({id:m.id,server,totals,lines,start:m.ttdm_start})
}
for (const group of groups.values()) {
  const lines = group.flatMap(m=>m.lines)
  const winners = new Map()
  const servers = group.filter(m=>m.server)
  if (group.length===1 && new Set(lines.map(l=>l.who)).size===lines.length) continue
  const starts = group.map(m=>m.start).filter(Number.isFinite)
  if (servers.length>1 || lines.some(l=>!l.n) || new Set(group.map(m=>m.totals)).size>1 ||
      Math.max(...starts)-Math.min(...starts)>60) {
    report.review.push(group.map(m=>m.id))
    continue
  }
  const keep = servers[0] || group[0]
  for (const line of (servers.length ? keep.lines : lines)) {
    if (!winners.has(line.who) || winners.get(line.who).n<line.n) winners.set(line.who,line)
  }
  const retain = [...winners.values()].map(l=>l.id)
  report.candidates.push({keep:keep.id,server:keep.server,removeMatches:group.filter(m=>m!==keep).map(m=>m.id),
    retainTimelines:retain,removeTimelines:lines.filter(l=>!retain.includes(l.id)).map(l=>l.id),
    clientOnlyLost:servers.length?lines.filter(l=>!winners.has(l.who)).map(l=>l.id):[]})
}
db.close()
console.log(JSON.stringify(report,null,2))
