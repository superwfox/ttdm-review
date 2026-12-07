import test from 'node:test'
import assert from 'node:assert/strict'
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
