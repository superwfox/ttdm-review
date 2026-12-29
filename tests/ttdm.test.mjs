import { scheduleSettlement } from '../functions/_lib/settlement.js'
import { onRequestGet as boards } from '../functions/api/leaderboard.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { clientStart, identity, saveClient } from '../functions/_lib/ttdm.js'
import { onRequestPost } from '../functions/api/eaststar/upload.js'
import { onRequestGet } from '../functions/api/query.js'

function database() {
  const sql = new DatabaseSync(':memory:')
  for (const file of ['schema.sql', 'schema_recommend.sql', 'schema_d1.sql']) sql.exec(readFileSync(file, 'utf8'))
  return {
    sql,
    prepare(text) {
      const stmt = sql.prepare(text)
      return {
        bind(...params) {
          return {
            all: () => ({ results: stmt.all(...params) }),
            first: () => stmt.get(...params),
            run: () => stmt.run(...params)
          }
        },
        all: () => ({ results: stmt.all() })
      }
    },
    batch(stmts) {
      sql.exec('BEGIN')
      try {
        const out = stmts.map(s => s.all())
        sql.exec('COMMIT')
        return out
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    }
  }
}

const players = [
  { name: 'Alpha', team: 'imc', kills: 3, deaths: 2, damage: 20000 },
  { name: 'Bravo', team: 'mlt', kills: 2, deaths: 3, damage: 21000 }
]
const meta = { map: 'mp_test', final_score: [2, 3], local_player_name: 'Bravo', result: 'loss' }
function client(db, start, change = {}, info = meta, hash = 'client') {
  const roster = [{ ...players[1], ...change }, players[0]]
  return saveClient(db, hash, roster, info, 'Bravo', 'AAAA', identity(roster, info, start, 'Bravo'))
}

async function server(db, id = 'a') {
  const buf = Buffer.alloc(900 * 9)
  for (let i = 0; i < 900; i++) {
    buf.writeUInt16LE(i + 1, i * 9)
    buf.writeUInt16LE(5000, i * 9 + 2)
    buf[i * 9 + 4] = 1
  }
  const pending = []
  const res = await onRequestPost({
    env: { DB: db, EASTSTAR_AUTH: { fetch: async () => Response.json({ success: true }) } },
    waitUntil: p => pending.push(p),
    request: new Request('https://example.test/', {
      method: 'POST',
      headers: { 'X-EastStar-Server': 'b'.repeat(32), Authorization: 'Bearer ' + 'c'.repeat(64) },
      body: JSON.stringify({
        source_match_id: id.repeat(32), mode: 'ttdm', duration_seconds: 450, map: meta.map,
        final_score: [3, 2], players,
        timelines: [{ player: 'Alpha', timeline_bin: buf.toString('base64') }]
      })
    })
  })
  await Promise.all(pending)
  return res.json()
}

test('migration and UTC filename formats', () => {
  const sql = new DatabaseSync(':memory:')
  sql.exec("CREATE TABLE matches(id INTEGER PRIMARY KEY, players_hash TEXT, mode TEXT); INSERT INTO matches VALUES(1,'old',NULL)")
  sql.exec(readFileSync('schema_ttdm_identity.sql', 'utf8'))
  assert.equal(sql.prepare('SELECT ttdm_start FROM matches').get().ttdm_start, null)
  assert.equal(clientStart('a_2026-01-02_01-02-03_players.txt'), Date.UTC(2026,0,2,1,2,3)/1000)
  assert.equal(clientStart('a_2026-01-02_01-02_timeline.bin'), Date.UTC(2026,0,2,1,2)/1000)
  assert.equal(clientStart('a_2026-02-31_01-02_players.txt'), null)
})

test('client first: server removes client children and query follows the viewed team', async () => {
  const db = database()
  const local = await client(db, Math.floor(Date.now()/1000)-450, { kills: 4 })
  db.sql.exec(`INSERT INTO timeline_titan_stats VALUES(1,'Bravo','ion',90,1,0,1);
    INSERT INTO player_match_strength(match_id,player_name) VALUES(1,'Bravo')`)
  assert.equal(db.sql.prepare('SELECT count(*) n FROM match_buffer').get().n, 1)
  assert.equal(db.sql.prepare('SELECT count(*) n FROM timelines').get().n, 0)
  const result = await server(db)
  assert.ok(result.match_id > local.id)
  for (const table of ['matches','players','match_buffer','timelines','att_meta','timeline_titan_stats','player_match_strength']) {
    const col = table === 'matches' ? 'id' : 'match_id'
    assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM '+table+' WHERE '+col+'=?').get(local.id).n, 0)
  }
  assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM player_match_strength').get().n, 2)
  assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM timeline_titan_stats').get().n, 1)
  for (const [name, score, outcome] of [['Alpha',[3,2],'win'],['Bravo',[2,3],'loss']]) {
    const res = await onRequestGet({ env: { DB: db }, request: new Request('https://example.test/?name='+name.toLowerCase()) })
    const { matches } = await res.json()
    assert.equal(matches.length, 1)
    assert.equal(matches[0].local_player_name, name)
    assert.deepEqual(matches[0].final_score, score)
    assert.equal(matches[0].result, outcome)
  }
})

test('server first: inclusive boundary, delayed retry, conflicting roster, score and map', async () => {
  const db = database()
  const { match_id } = await server(db)
  const start = db.sql.prepare('SELECT ttdm_start FROM matches').get().ttdm_start
  for (const [delta, change] of [[-60,{deaths:5}],[60,{damage:23000}],[-7200,{}]]) {
    assert.deepEqual(await client(db, start+delta, change), { id: match_id, inserted: false })
  }
  assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM timelines').get().n, 1)
  assert.ok((await client(db, start+61, {kills:9})).inserted)
  assert.ok((await client(db, start, {}, {...meta,map:'mp_other'}, 'map')).inserted)
  assert.ok((await client(db, start, {}, {...meta,final_score:[3,2]}, 'score')).inserted)
  assert.ok((await client(db, start, {team:'imc'}, meta, 'team')).inserted)
  assert.equal((await server(db)).match_id, match_id)
  assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM matches').get().n, 5)
  assert.notEqual((await server(db,'d')).match_id, match_id)
})

test('delayed server still supersedes identical totals, with rollback on cleanup failure', async () => {
  const db = database()
  await client(db, 1000000)
  db.sql.exec("CREATE TRIGGER fail BEFORE DELETE ON matches BEGIN SELECT RAISE(ABORT, 'test rollback'); END")
  assert.equal((await server(db)).ok, false)
  assert.equal(db.sql.prepare('SELECT players_hash FROM matches').get().players_hash, 'client')
  assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM players').get().n, 2)
  db.sql.exec('DROP TRIGGER fail')
  assert.ok((await server(db)).match_id > 0)
  assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM matches').get().n, 1)
})

test('buffer visible immediately, cursor remains stable and promotion is idempotent', async () => {
  const db = database()
  const env = { DB:db }
  const raw = Buffer.alloc(900*9)
  for (let i=0;i<900;i++) {
    raw.writeUInt16LE(i+1,i*9)
    raw.writeUInt16LE(5000,i*9+2)
    raw[i*9+4]=1
  }
  const add = i => saveClient(db,'local'+i,players,meta,'Bravo',raw.toString('base64'),
    identity(players,meta,1000*i,'Bravo'),null,900)
  for (let i=1;i<=9;i++) await add(i)
  const read = async (cursor='') => (await onRequestGet({env,
    request:new Request('https://example.test/api/query?name=bravo&cursor='+encodeURIComponent(cursor))})).json()
  const first = await read()
  assert.equal(first.matches.length,8)
  assert.equal(first.matches[0].timeline.length,900)
  await add(10)
  assert.deepEqual((await read(first.next_cursor)).matches.map(m=>m.id),[1])
  const drain = async () => {
    let pending
    scheduleSettlement({env,waitUntil:p=>{ pending=p }})
    await pending
  }
  await drain()
  assert.equal(db.sql.prepare('SELECT count(*) n FROM contribution').get().n,0)
  db.sql.exec('UPDATE match_buffer SET due=0')
  for(let i=0;i<4;i++) await drain()
  assert.equal(db.sql.prepare('SELECT count(*) n FROM match_buffer').get().n,0)
  assert.equal(db.sql.prepare('SELECT count(*) n FROM ranking_job').get().n,0)
  const games = () => db.sql.prepare("SELECT games FROM ranking_total WHERE category='playtime:legion'").get().games
  assert.equal(games(),10)
  await server(db)
  assert.equal(games(),1)
})

test('leaderboard caches only public results and resolves the latest matching nickname', async () => {
  const db=database()
  db.sql.exec("INSERT INTO leaderboards VALUES('test',1,'Bravo',10,3); INSERT INTO nicknames(player_name,nickname,ip) VALUES('bravo','early','1'),('BRAVO','latest','2'),('Alpha','other','3')")
  const res=await boards({env:{DB:db},request:new Request('https://example.test/api/leaderboard')})
  assert.match(res.headers.get('cache-control'),/s-maxage=60/)
  assert.equal((await res.json()).boards.test[0].nickname,'latest')
})

test('public edge cache hits avoid D1 and refresh bypasses a cached result',async t=>{
  const saved = globalThis.caches
  t.after(()=>{ if (saved) globalThis.caches=saved; else delete globalThis.caches })
  const entries = new Map()
  globalThis.caches={default:{
    match:async key=>entries.get(key)?.clone(),
    put:async (key,response)=>entries.set(key,response)
  }}
  const db=database()
  const read=async (suffix,DB)=>boards({env:{DB},request:new Request('https://example.test/api/leaderboard'+suffix),waitUntil:()=>{}})
  await read('',db)
  db.sql.exec("INSERT INTO leaderboards VALUES('new',1,'Bravo',1,3)")
  assert.deepEqual((await (await read('',null)).json()).boards,{})
  assert.equal((await (await read('?refresh=1',db)).json()).boards.new.length,1)
})

test('history cache merges requests and does not reuse a result after expiration',async t=>{
  const {historyPage,clearHistory}=await import('../src/historyCache.js')
  const saved=globalThis.fetch
  t.after(()=>{globalThis.fetch=saved;clearHistory()})
  let n=0
  globalThis.fetch=async ()=>Response.json({ok:true,n:++n},{headers:{'x-expires':String(Date.now()+(n===1?15000:-1))}})
  await Promise.all([historyPage('A'),historyPage('A')])
  assert.equal((await historyPage('A')).n,1)
  assert.equal((await historyPage('A',null,true)).n,2)
  assert.equal((await historyPage('A')).n,3)
})
