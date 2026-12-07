import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_MATCHUP_CONFIG,
  TITAN_TYPES,
  computeEffectiveDeaths,
  computeMatchStrengths,
  computeWeightedDamage,
  expandMatchupMatrix,
  getMatchupMultiplier,
  getTitanIndex,
  normalizeMatchupConfig,
  normalizeTitanName,
  parseDamageBreakdown,
  validateDamageBreakdown
} from '../functions/_lib/strength.js'
import {
  fullBackfill,
  recomputeAllMatchStrengths,
  recomputeOverallStrength
} from '../functions/_lib/leaderboard.js'

const approx = (actual, expected, eps = 1e-9) => {
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} ≈ ${expected}`)
}

test('all 14 matchup edges apply 0.9 forward, 1.1 reverse, and 1.0 for mirror/unrelated', () => {
  assert.equal(DEFAULT_MATCHUP_CONFIG.matchups.length, 14)
  const matrix = expandMatchupMatrix(DEFAULT_MATCHUP_CONFIG)
  const pairs = new Map()

  for (const [adv, disadv] of DEFAULT_MATCHUP_CONFIG.matchups) {
    pairs.set(`${adv}->${disadv}`, 0.9)
    pairs.set(`${disadv}->${adv}`, 1.1)
  }

  const titans = ['legion', 'ronin', 'northstar', 'scorch', 'tone', 'monarch', 'ion']
  for (const atk of titans) {
    for (const vic of titans) {
      const expected = atk === vic ? 1.0 : (pairs.get(`${atk}->${vic}`) ?? 1.0)
      approx(getMatchupMultiplier(matrix, atk, vic), expected)
    }
  }

  // Pilot and unknown always take/deal 1.0x
  approx(getMatchupMultiplier(matrix, 'pilot', 'legion'), 1.0)
  approx(getMatchupMultiplier(matrix, 'legion', 'unknown'), 1.0)
})

test('engine vanguard maps to monarch index 6 consistent with TITAN_TYPES', () => {
  assert.equal(TITAN_TYPES[6], 'monarch')
  assert.equal(normalizeTitanName('vanguard'), 'monarch')
  assert.equal(getTitanIndex('vanguard'), 6)
  assert.equal(getTitanIndex('monarch'), 6)

  const matrix = expandMatchupMatrix(DEFAULT_MATCHUP_CONFIG)
  // legion -> monarch (vanguard) is advantaged (0.9); monarch -> legion is disadvantaged (1.1)
  approx(getMatchupMultiplier(matrix, 'legion', 'vanguard'), 0.9)
  approx(getMatchupMultiplier(matrix, 'vanguard', 'legion'), 1.1)
})

test('5s danger window applies dangerMultiplier 1.15 on weighted damage', () => {
  const legionIdx = TITAN_TYPES.indexOf('legion')
  const monarchIdx = TITAN_TYPES.indexOf('monarch')
  const roninIdx = TITAN_TYPES.indexOf('ronin')

  const breakdown = [
    [legionIdx, monarchIdx, 0, 10000], // 10000 * 0.9 * 1.0 = 9000
    [legionIdx, monarchIdx, 1, 10000], // 10000 * 0.9 * 1.15 = 10350
    [roninIdx, legionIdx, 1, 10000]    // 10000 * 0.9 * 1.15 = 10350
  ]
  approx(computeWeightedDamage(breakdown, DEFAULT_MATCHUP_CONFIG), 29700)

  // Disadvantaged + danger: monarch -> legion while in danger
  approx(computeWeightedDamage([[monarchIdx, legionIdx, 1, 10000]], DEFAULT_MATCHUP_CONFIG), 10000 * 1.1 * 1.15)
})

test('effective_deaths formula and doomed / non-titan zero-remaining-HP rule', () => {
  // 2 deaths + (1 - 7500/10000) = 2.25
  approx(computeEffectiveDeaths({ deaths: 2, health: 7500, maxHealth: 10000, isTitan: true, isDoomed: false }), 2.25)

  // 0 deaths at full health -> clamped to 1.0
  approx(computeEffectiveDeaths({ deaths: 0, health: 10000, maxHealth: 10000, isTitan: true, isDoomed: false }), 1.0)

  // 0 deaths at 50% health -> 0.5 clamped to 1.0
  approx(computeEffectiveDeaths({ deaths: 0, health: 5000, maxHealth: 10000, isTitan: true, isDoomed: false }), 1.0)

  // Doomed titan: remaining HP ratio treated as 0 -> deaths + 1
  approx(computeEffectiveDeaths({ deaths: 2, health: 1500, maxHealth: 10000, isTitan: true, isDoomed: true }), 3.0)
  approx(computeEffectiveDeaths({ deaths: 0, health: 2000, maxHealth: 10000, isTitan: true, isDoomed: true }), 1.0)

  // Non-titan (!player.IsTitan()): remaining HP ratio treated as 0 -> deaths + 1
  approx(computeEffectiveDeaths({ deaths: 3, health: 100, maxHealth: 100, isTitan: false, isDoomed: false }), 4.0)
})

test('same-team baseline cancels team-wide matchup bias and ignores 0-damage 0-death AFKs', () => {
  const legionIdx = TITAN_TYPES.indexOf('legion')
  const roninIdx = TITAN_TYPES.indexOf('ronin')

  // IMC: two players playing advantaged matchup (0.9x), plus an AFK (0 dmg, 0 deaths)
  // MLT: two players playing disadvantaged matchup (1.1x)
  // Both teams should have identical relative strength split when scaled to their own team baseline.
  const players = [
    {
      name: 'ImcStar',
      team: 'imc',
      kills: 5,
      deaths: 1,
      damage: 60000,
      effective_deaths: 2.0,
      damage_breakdown: [[roninIdx, legionIdx, 0, 60000]] // weighted = 54000 -> avg = 27000
    },
    {
      name: 'ImcWing',
      team: 'imc',
      kills: 2,
      deaths: 1,
      damage: 40000,
      effective_deaths: 2.0,
      damage_breakdown: [[roninIdx, legionIdx, 0, 40000]] // weighted = 36000 -> avg = 18000
    },
    {
      name: 'ImcAfk',
      team: 'imc',
      kills: 0,
      deaths: 0,
      damage: 0,
      effective_deaths: 1.0,
      damage_breakdown: [] // 0 dmg & 0 deaths -> 0 weight on teamBaseline, strength = 0
    },
    {
      name: 'MltStar',
      team: 'mlt',
      kills: 5,
      deaths: 1,
      damage: 60000,
      effective_deaths: 2.0,
      damage_breakdown: [[legionIdx, roninIdx, 0, 60000]] // weighted = 66000 -> avg = 33000
    },
    {
      name: 'MltWing',
      team: 'mlt',
      kills: 2,
      deaths: 1,
      damage: 40000,
      effective_deaths: 2.0,
      damage_breakdown: [[legionIdx, roninIdx, 0, 40000]] // weighted = 44000 -> avg = 22000
    },
    {
      name: 'MltFeeder',
      team: 'mlt',
      kills: 0,
      deaths: 2,
      damage: 0,
      effective_deaths: 2.0,
      damage_breakdown: [] // 0 dmg with deaths > 0 -> DOES contribute effective_deaths to baseline
    }
  ]

  const res = computeMatchStrengths(players, DEFAULT_MATCHUP_CONFIG)
  const byName = Object.fromEntries(res.map(p => [p.name, p]))

  // IMC baseline excludes ImcAfk: (54000 + 36000) / (2 + 2) = 22500
  approx(byName.ImcStar.teamBaseline, 22500)
  approx(byName.ImcStar.strength, 27000 / 22500) // 1.2
  approx(byName.ImcWing.strength, 18000 / 22500) // 0.8
  assert.equal(byName.ImcAfk.strength, 0)
  assert.equal(byName.ImcStar.isLegacy, false)
  assert.equal(byName.ImcAfk.isLegacy, false)

  // MLT baseline includes MltFeeder: (66000 + 44000 + 0) / (2 + 2 + 2) = 110000 / 6
  approx(byName.MltStar.teamBaseline, 110000 / 6)
  approx(byName.MltStar.strength, 33000 / (110000 / 6)) // 1.8
  approx(byName.MltFeeder.strength, 0)

  // Without MltFeeder, MltStar vs ImcStar would be identical 1.20 vs 1.20 despite 1.1 vs 0.9!
  const noFeeder = computeMatchStrengths(players.filter(p => p.name !== 'MltFeeder'), DEFAULT_MATCHUP_CONFIG)
  const nfMap = Object.fromEntries(noFeeder.map(p => [p.name, p]))
  approx(nfMap.ImcStar.strength, 1.2)
  approx(nfMap.MltStar.strength, 1.2)
})

test('legacy match fallback uses team baseline when team exists, or full-match baseline without team, and marks isLegacy', () => {
  // Legacy with team
  const withTeams = [
    { name: 'A', team: 'imc', kills: 4, deaths: 2, damage: 60000, effective_deaths: null, damage_breakdown: null }, // avg 30000
    { name: 'B', team: 'imc', kills: 2, deaths: 2, damage: 20000 }, // avg 10000
    { name: 'C', team: 'mlt', kills: 3, deaths: 0, damage: 40000 }  // eff = max(0,1)=1, avg 40000
  ]
  const resWithTeams = computeMatchStrengths(withTeams, DEFAULT_MATCHUP_CONFIG)
  const m1 = Object.fromEntries(resWithTeams.map(p => [p.name, p]))
  // IMC baseline = (60000 + 20000) / (2 + 2) = 20000
  approx(m1.A.strength, 1.5)
  approx(m1.B.strength, 0.5)
  // MLT baseline = 40000 / 1 = 40000
  approx(m1.C.strength, 1.0)
  assert.equal(m1.A.isLegacy, true)
  assert.equal(m1.C.isLegacy, true)

  // Legacy without team -> full-match baseline
  const noTeams = [
    { name: 'A', kills: 4, deaths: 2, damage: 60000 },
    { name: 'B', kills: 2, deaths: 2, damage: 20000 },
    { name: 'C', kills: 3, deaths: 0, damage: 40000 }
  ]
  const resNoTeams = computeMatchStrengths(noTeams, DEFAULT_MATCHUP_CONFIG)
  const m2 = Object.fromEntries(resNoTeams.map(p => [p.name, p]))
  // Whole match baseline = (60000 + 20000 + 40000) / (2 + 2 + 1) = 24000
  approx(m2.A.teamBaseline, 24000)
  approx(m2.A.strength, 30000 / 24000)
  approx(m2.B.strength, 10000 / 24000)
  approx(m2.C.strength, 40000 / 24000)
  assert.equal(m2.A.isLegacy, true)
})

test('validateDamageBreakdown and normalizeMatchupConfig guard invalid inputs', () => {
  assert.deepEqual(validateDamageBreakdown([[1, 6, 0, 2400], [2, 1, 1, 1500]]), [[1, 6, 0, 2400], [2, 1, 1, 1500]])
  assert.equal(validateDamageBreakdown([[1, 6, 0, 0]]), null) // zero rawDamage disallowed
  assert.equal(validateDamageBreakdown([[9, 6, 0, 100]]), null) // invalid titan index
  assert.equal(validateDamageBreakdown([[1, 6, 2, 100]]), null) // invalid danger flag
  assert.equal(validateDamageBreakdown([[1, 6, 0, 100], [1, 6, 0, 200]]), null) // duplicate bucket
  assert.deepEqual(parseDamageBreakdown('[[1,6,1,500]]'), [[1, 6, 1, 500]])
  assert.equal(parseDamageBreakdown(null), null)

  const fallback = normalizeMatchupConfig({ version: 'bad', matchups: [['unknown', 'ion']] })
  assert.equal(fallback.version, DEFAULT_MATCHUP_CONFIG.version)
  assert.equal(fallback.matchups.length, 14)
})

test('recomputeAllMatchStrengths and fullBackfill stay within D1 100-variable limit across multi-batch datasets', async () => {
  const raw = new DatabaseSync(':memory:')
  raw.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'))
  raw.exec(`
    CREATE TABLE IF NOT EXISTS timeline_titan_stats (
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      uploader_name TEXT NOT NULL,
      titan_type TEXT NOT NULL,
      sample_count INTEGER NOT NULL DEFAULT 0,
      damage INTEGER NOT NULL DEFAULT 0,
      deaths INTEGER NOT NULL DEFAULT 0,
      has_damage_data INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (match_id, uploader_name, titan_type)
    );
    CREATE TABLE IF NOT EXISTS leaderboards (
      category TEXT NOT NULL,
      rank INTEGER NOT NULL,
      player_name TEXT NOT NULL,
      value REAL NOT NULL,
      sample_size INTEGER NOT NULL,
      PRIMARY KEY (category, rank)
    );
    CREATE TABLE IF NOT EXISTS lb_state (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS player_match_strength (
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      player_name TEXT NOT NULL,
      weighted_damage REAL NOT NULL DEFAULT 0,
      effective_deaths REAL NOT NULL DEFAULT 1,
      strength REAL NOT NULL DEFAULT 0,
      is_legacy INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (match_id, player_name)
    );
  `)

  let maxParamsSeen = 0
  const db = {
    prepare(sql) {
      const makeStmt = (params = []) => ({
        bind(...args) {
          if (args.length > 100) {
            throw new Error(`D1_ERROR: too many SQL variables (${args.length} > 100)`)
          }
          if (args.length > maxParamsSeen) maxParamsSeen = args.length
          return makeStmt(args)
        },
        async first() { return raw.prepare(sql).get(...params) ?? null },
        async all() { return { results: raw.prepare(sql).all(...params) } },
        async run() {
          const info = raw.prepare(sql).run(...params)
          return { meta: { last_row_id: Number(info.lastInsertRowid) } }
        }
      })
      return makeStmt()
    },
    async batch(stmts) {
      const out = []
      for (const s of stmts) out.push(await s.all())
      return out
    }
  }

  const insMatch = raw.prepare('INSERT INTO matches (players_hash, mode) VALUES (?, ?)')
  const insPlayer = raw.prepare(
    'INSERT INTO players (match_id, name, kills, deaths, damage, team, effective_deaths, damage_breakdown) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  )
  const insMeta = raw.prepare('INSERT INTO att_meta (match_id, final_score_a, final_score_b) VALUES (?, ?, ?)')
  const insTts = raw.prepare(
    'INSERT INTO timeline_titan_stats (match_id, uploader_name, titan_type, sample_count, damage, deaths, has_damage_data) VALUES (?, ?, ?, ?, ?, ?, ?)'
  )

  const legionIdx = TITAN_TYPES.indexOf('legion')
  const monarchIdx = TITAN_TYPES.indexOf('monarch')
  const breakdownJson = JSON.stringify([[legionIdx, monarchIdx, 0, 50000]])

  // Seed 250 populated TDM matches + 1 empty match (id=251) to span >1 MATCH_BATCH_SIZE and >130 INSERT chunks.
  raw.exec('BEGIN')
  for (let m = 1; m <= 250; m++) {
    insMatch.run(`hash-${m}`, 'tdm')
    insMeta.run(m, 30, 28)
    for (let p = 0; p < 8; p++) {
      const name = `Player${p}`
      const team = p < 4 ? 'imc' : 'mlt'
      const dmg = 30000 + p * 5000
      const isLegacy = m % 2 === 0
      insPlayer.run(m, name, 3, 2, dmg, team, isLegacy ? null : 2.5, isLegacy ? null : breakdownJson)
    }
    insTts.run(m, 'Player0', 'legion', 100, 30000, 2, 1)
  }
  insMatch.run('hash-empty', 'tdm')
  raw.exec('COMMIT')

  const env = {
    DB: db,
    RATE_KV: {
      async get(key) {
        return key === 'config:matchup' ? DEFAULT_MATCHUP_CONFIG : null
      }
    }
  }

  const stats = await recomputeAllMatchStrengths(env, { reset: true })
  assert.equal(stats.processedMatches, 250)
  assert.equal(stats.processedPlayers, 2000)
  assert.ok(maxParamsSeen <= 90, `expected max bound params <= 90, got ${maxParamsSeen}`)

  await fullBackfill(db)
  const overallRows = raw.prepare("SELECT player_name, sample_size FROM leaderboards WHERE category = 'strength:overall'").all()
  assert.equal(overallRows.length, 8)
  const legionRows = raw.prepare("SELECT player_name, sample_size FROM leaderboards WHERE category = 'strength:legion'").all()
  assert.equal(legionRows.length, 1)
  assert.equal(legionRows[0].player_name, 'Player0')
  assert.equal(legionRows[0].sample_size, 250)

  const noop = await recomputeAllMatchStrengths(env, { reset: false })
  assert.equal(noop.processedMatches, 0)
  assert.equal(noop.processedPlayers, 0)
})

test('recomputeOverallStrength enforces >=15k damage, >=5 matches, and Bayesian shrinkage ranking', async () => {
  const raw = new DatabaseSync(':memory:')
  raw.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'))
  raw.exec(`
    CREATE TABLE IF NOT EXISTS timeline_titan_stats (
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      uploader_name TEXT NOT NULL,
      titan_type TEXT NOT NULL,
      sample_count INTEGER NOT NULL DEFAULT 0,
      damage INTEGER NOT NULL DEFAULT 0,
      deaths INTEGER NOT NULL DEFAULT 0,
      has_damage_data INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (match_id, uploader_name, titan_type)
    );
    CREATE TABLE IF NOT EXISTS leaderboards (
      category TEXT NOT NULL,
      rank INTEGER NOT NULL,
      player_name TEXT NOT NULL,
      value REAL NOT NULL,
      sample_size INTEGER NOT NULL,
      PRIMARY KEY (category, rank)
    );
    CREATE TABLE IF NOT EXISTS lb_state (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS player_match_strength (
      match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      player_name TEXT NOT NULL,
      weighted_damage REAL NOT NULL DEFAULT 0,
      effective_deaths REAL NOT NULL DEFAULT 1,
      strength REAL NOT NULL DEFAULT 0,
      is_legacy INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (match_id, player_name)
    );
  `)

  const db = {
    prepare(sql) {
      const makeStmt = (params = []) => ({
        bind(...args) { return makeStmt(args) },
        async first() { return raw.prepare(sql).get(...params) ?? null },
        async all() { return { results: raw.prepare(sql).all(...params) } },
        async run() {
          const info = raw.prepare(sql).run(...params)
          return { meta: { last_row_id: Number(info.lastInsertRowid) } }
        }
      })
      return makeStmt()
    },
    async batch(stmts) {
      const out = []
      for (const s of stmts) out.push(await s.all())
      return out
    }
  }

  const insMatch = raw.prepare('INSERT INTO matches (players_hash, mode) VALUES (?, ?)')
  const insMeta = raw.prepare('INSERT INTO att_meta (match_id, final_score_a, final_score_b) VALUES (?, ?, ?)')
  const insPlayer = raw.prepare('INSERT INTO players (match_id, name, kills, deaths, damage, team) VALUES (?, ?, ?, ?, ?, ?)')
  const insStrength = raw.prepare(
    'INSERT INTO player_match_strength (match_id, player_name, weighted_damage, effective_deaths, strength, is_legacy) VALUES (?, ?, ?, ?, ?, 0)'
  )
  const insTts = raw.prepare(
    'INSERT INTO timeline_titan_stats (match_id, uploader_name, titan_type, sample_count, damage, deaths, has_damage_data) VALUES (?, ?, ?, ?, ?, ?, ?)'
  )

  let matchId = 0
  const seedPlayer = (name, count, damage, strength, withTimeline = false) => {
    for (let i = 0; i < count; i++) {
      matchId++
      insMatch.run(`hash-${matchId}`, 'tdm')
      insMeta.run(matchId, 30, 28)
      insPlayer.run(matchId, name, 2, 1, damage, 'imc')
      insStrength.run(matchId, name, damage, 1.0, strength)
      if (withTimeline) insTts.run(matchId, name, 'ronin', 80, damage, 1, 1)
    }
  }

  // 20-match veteran: raw avg 1.60 -> Bayes (20*1.60 + 5)/(20 + 5) = 1.48
  seedPlayer('Veteran', 20, 50000, 1.60)
  // 5-match hot streak: higher raw avg 1.80, but Bayes (5*1.80 + 5)/(5 + 5) = 1.40 < Veteran
  seedPlayer('HotStreak5', 5, 50000, 1.80)
  // 4-match small sample: excluded by HAVING COUNT(*) >= 5
  seedPlayer('ShortSample4', 4, 60000, 3.00)
  // 6-match <15k damage with timeline entry: excluded by pl.damage >= 15000
  seedPlayer('LowDamageCheeser', 6, 8000, 2.50, true)

  await recomputeOverallStrength(db)
  const rows = raw.prepare("SELECT rank, player_name, value, sample_size FROM leaderboards WHERE category = 'strength:overall' ORDER BY rank").all()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].player_name, 'Veteran')
  assert.equal(rows[0].sample_size, 20)
  approx(rows[0].value, 1.48)
  assert.equal(rows[1].player_name, 'HotStreak5')
  assert.equal(rows[1].sample_size, 5)
  approx(rows[1].value, 1.40)
})
