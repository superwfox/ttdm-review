export const TITAN_TYPES = [
  'pilot', 'legion', 'ronin', 'northstar',
  'scorch', 'tone', 'monarch', 'ion', 'unknown'
]

export const REAL_TITANS = [
  'legion', 'ronin', 'northstar', 'scorch', 'tone', 'monarch', 'ion'
]

export const DEFAULT_MATCHUP_CONFIG = {
  version: 1,
  advantage: 0.9,
  disadvantage: 1.1,
  dangerWindowSec: 5.0,
  dangerMultiplier: 1.15,
  matchups: [
    ['legion', 'monarch'],
    ['legion', 'northstar'],
    ['ronin', 'legion'],
    ['ion', 'legion'],
    ['tone', 'legion'],
    ['ronin', 'tone'],
    ['monarch', 'ronin'],
    ['ronin', 'scorch'],
    ['northstar', 'ronin'],
    ['tone', 'ion'],
    ['ion', 'scorch'],
    ['northstar', 'scorch'],
    ['monarch', 'tone'],
    ['monarch', 'scorch']
  ]
}

export function normalizeTitanName(name) {
  if (typeof name !== 'string') return 'unknown'
  const lower = name.trim().toLowerCase()
  if (lower === 'vanguard') return 'monarch'
  return TITAN_TYPES.includes(lower) ? lower : 'unknown'
}

export function getTitanIndex(name) {
  const normalized = normalizeTitanName(name)
  const idx = TITAN_TYPES.indexOf(normalized)
  return idx >= 0 ? idx : 8
}

function positiveFinite(value, fallback, allowZero = false) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  if (allowZero ? num < 0 : num <= 0) return fallback
  return num
}

export function normalizeMatchupConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ...DEFAULT_MATCHUP_CONFIG,
      matchups: DEFAULT_MATCHUP_CONFIG.matchups.map(pair => [...pair])
    }
  }

  const version = Number.isInteger(raw.version) && raw.version >= 1
    ? raw.version
    : (Number.isFinite(Number(raw.version)) && Number(raw.version) >= 1
      ? Math.floor(Number(raw.version))
      : DEFAULT_MATCHUP_CONFIG.version)

  const advantage = positiveFinite(raw.advantage, DEFAULT_MATCHUP_CONFIG.advantage)
  const disadvantage = positiveFinite(raw.disadvantage, DEFAULT_MATCHUP_CONFIG.disadvantage)
  const dangerWindowSec = positiveFinite(raw.dangerWindowSec, DEFAULT_MATCHUP_CONFIG.dangerWindowSec, true)
  const dangerMultiplier = positiveFinite(raw.dangerMultiplier, DEFAULT_MATCHUP_CONFIG.dangerMultiplier)

  let matchups = null
  if (Array.isArray(raw.matchups)) {
    const parsed = []
    let valid = true
    for (const pair of raw.matchups) {
      if (!Array.isArray(pair) || pair.length !== 2) {
        valid = false
        break
      }
      const adv = normalizeTitanName(pair[0])
      const disadv = normalizeTitanName(pair[1])
      if (!REAL_TITANS.includes(adv) || !REAL_TITANS.includes(disadv) || adv === disadv) {
        valid = false
        break
      }
      parsed.push([adv, disadv])
    }
    if (valid) matchups = parsed
  }

  if (!matchups) {
    matchups = DEFAULT_MATCHUP_CONFIG.matchups.map(pair => [...pair])
  }

  return {
    version,
    advantage,
    disadvantage,
    dangerWindowSec,
    dangerMultiplier,
    matchups
  }
}

export function expandMatchupMatrix(rawConfig) {
  const config = normalizeMatchupConfig(rawConfig)
  const size = TITAN_TYPES.length
  const matrix = Array.from({ length: size }, () => Array(size).fill(1.0))

  for (const [advName, disadvName] of config.matchups) {
    const advIdx = TITAN_TYPES.indexOf(advName)
    const disadvIdx = TITAN_TYPES.indexOf(disadvName)
    if (advIdx >= 1 && advIdx <= 7 && disadvIdx >= 1 && disadvIdx <= 7 && advIdx !== disadvIdx) {
      matrix[advIdx][disadvIdx] = config.advantage
      matrix[disadvIdx][advIdx] = config.disadvantage
    }
  }

  return matrix
}

export function getMatchupMultiplier(matrix, attacker, victim) {
  const atkIdx = typeof attacker === 'number' ? attacker : getTitanIndex(attacker)
  const vicIdx = typeof victim === 'number' ? victim : getTitanIndex(victim)
  if (!Array.isArray(matrix) || atkIdx < 0 || atkIdx >= matrix.length) return 1.0
  const row = matrix[atkIdx]
  if (!Array.isArray(row) || vicIdx < 0 || vicIdx >= row.length) return 1.0
  return row[vicIdx]
}

export async function loadMatchupConfig(env) {
  const kv = env?.MATCHUP_KV || env?.RATE_KV
  if (kv) {
    try {
      const raw = await kv.get('config:matchup', { type: 'json' })
      if (raw) return normalizeMatchupConfig(raw)
    } catch {}
  }
  return normalizeMatchupConfig(null)
}

export function computeEffectiveDeaths({ deaths = 0, health = 0, maxHealth = 0, isTitan = true, isDoomed = false }) {
  const d = Math.max(0, Number(deaths) || 0)
  let remainingRatio = 0
  if (isTitan && !isDoomed && Number(maxHealth) > 0) {
    const ratio = Number(health) / Number(maxHealth)
    if (Number.isFinite(ratio) && ratio > 0) {
      remainingRatio = Math.min(1, ratio)
    }
  }
  return Math.max(d + (1 - remainingRatio), 1.0)
}

export function parseDamageBreakdown(value) {
  if (value == null) return null
  let arr = value
  if (typeof value === 'string') {
    if (!value.trim()) return null
    try {
      arr = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (!Array.isArray(arr)) return null

  const normalized = []
  for (const item of arr) {
    if (!Array.isArray(item) || item.length < 4) return null
    const atkIdx = Number(item[0])
    const vicIdx = Number(item[1])
    const inDanger = item[2] ? 1 : 0
    const rawDamage = Number(item[3])
    if (
      !Number.isInteger(atkIdx) || atkIdx < 0 || atkIdx >= TITAN_TYPES.length ||
      !Number.isInteger(vicIdx) || vicIdx < 0 || vicIdx >= TITAN_TYPES.length ||
      !Number.isFinite(rawDamage) || rawDamage < 0
    ) {
      return null
    }
    if (rawDamage > 0) {
      normalized.push([atkIdx, vicIdx, inDanger, rawDamage])
    }
  }
  return normalized
}

export function validateDamageBreakdown(value) {
  if (!Array.isArray(value) || value.length > 128) return null
  const seen = new Set()
  const out = []
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 4) return null
    const [atkIdx, vicIdx, inDanger, rawDamage] = item
    if (
      !Number.isInteger(atkIdx) || atkIdx < 0 || atkIdx >= TITAN_TYPES.length ||
      !Number.isInteger(vicIdx) || vicIdx < 0 || vicIdx >= TITAN_TYPES.length ||
      (inDanger !== 0 && inDanger !== 1) ||
      !Number.isInteger(rawDamage) || rawDamage <= 0 || rawDamage > 10000000
    ) {
      return null
    }
    const key = `${atkIdx}:${vicIdx}:${inDanger}`
    if (seen.has(key)) return null
    seen.add(key)
    out.push([atkIdx, vicIdx, inDanger, rawDamage])
  }
  return out
}

export function computeWeightedDamage(breakdown, rawConfig) {
  const config = normalizeMatchupConfig(rawConfig)
  const matrix = expandMatchupMatrix(config)
  let total = 0
  for (const [atkIdx, vicIdx, inDanger, rawDamage] of breakdown) {
    const mult = getMatchupMultiplier(matrix, atkIdx, vicIdx)
    const danger = inDanger ? config.dangerMultiplier : 1.0
    total += rawDamage * mult * danger
  }
  return total
}

export function computeMatchStrengths(players, rawConfig) {
  if (!Array.isArray(players) || players.length === 0) return []
  const config = normalizeMatchupConfig(rawConfig)
  const matrix = expandMatchupMatrix(config)
  const hasTeams = players.some(p => typeof p?.team === 'string' && p.team.trim() !== '')

  const entries = players.map(player => {
    const deaths = Math.max(0, Number(player?.deaths) || 0)
    const damage = Math.max(0, Number(player?.damage) || 0)
    const rawAvg = deaths > 0 ? Math.round(damage / deaths) : Math.round(damage)

    const breakdown = parseDamageBreakdown(player?.damage_breakdown)
    const effRaw = player?.effective_deaths
    const hasEff = effRaw !== null && effRaw !== undefined && Number.isFinite(Number(effRaw))
    const isLegacy = !(breakdown !== null && hasEff)

    let weightedDamage
    let effectiveDeaths
    if (!isLegacy) {
      weightedDamage = 0
      for (const [atkIdx, vicIdx, inDanger, rawDamage] of breakdown) {
        const mult = getMatchupMultiplier(matrix, atkIdx, vicIdx)
        const danger = inDanger ? config.dangerMultiplier : 1.0
        weightedDamage += rawDamage * mult * danger
      }
      effectiveDeaths = Math.max(Number(effRaw), 1.0)
    } else {
      weightedDamage = damage
      effectiveDeaths = Math.max(deaths, 1)
    }

    const isZeroParticipant = weightedDamage === 0 && deaths === 0
    const playerAvg = weightedDamage / effectiveDeaths
    const groupKey = hasTeams
      ? ((typeof player?.team === 'string' && player.team.trim() !== '') ? player.team.trim().toLowerCase() : '__none__')
      : '__all__'

    return {
      player,
      deaths,
      damage,
      rawAvg,
      weightedDamage,
      effectiveDeaths,
      playerAvg,
      isLegacy,
      isZeroParticipant,
      groupKey
    }
  })

  const groupTotals = new Map()
  for (const entry of entries) {
    if (!groupTotals.has(entry.groupKey)) {
      groupTotals.set(entry.groupKey, { weightedDamage: 0, effectiveDeaths: 0 })
    }
    if (!entry.isZeroParticipant) {
      const bucket = groupTotals.get(entry.groupKey)
      bucket.weightedDamage += entry.weightedDamage
      bucket.effectiveDeaths += entry.effectiveDeaths
    }
  }

  return entries.map(entry => {
    const bucket = groupTotals.get(entry.groupKey)
    const teamBaseline = bucket && bucket.effectiveDeaths > 0
      ? bucket.weightedDamage / bucket.effectiveDeaths
      : 0
    const strength = (!entry.isZeroParticipant && teamBaseline > 0)
      ? entry.playerAvg / teamBaseline
      : 0

    return {
      ...entry.player,
      rawAvg: entry.rawAvg,
      avg: entry.rawAvg,
      weightedDamage: entry.weightedDamage,
      effectiveDeaths: entry.effectiveDeaths,
      playerAvg: entry.playerAvg,
      teamBaseline,
      strength,
      strengthPct: Math.round(strength * 100),
      isLegacy: entry.isLegacy
    }
  })
}
