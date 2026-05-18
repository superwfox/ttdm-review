// Shared binary timeline parsers — used by both /api/upload and
// /api/admin/backfill-history. Sample objects keep numeric titan_type
// (the byte value); leaderboard.js maps it via TITAN_TYPES.

export const TITAN_TYPES = [
  'pilot', 'legion', 'ronin', 'northstar',
  'scorch', 'tone', 'monarch', 'ion', 'unknown'
]

// TDM: 9-byte (sampleNum2 + health2 + titan1 + doomed1 + dDamage2 + dKills1)
// or 7-byte legacy (no delta_damage / delta_kills).
export function parseBinaryTimeline(base64Str) {
  const raw = atob(base64Str)
  const len = raw.length
  const is9 = len % 9 === 0
  const is7 = len % 7 === 0
  if (!is9 && !is7) return null
  const step = is9 ? 9 : 7
  const samples = []
  for (let i = 0; i < len; i += step) {
    const b = idx => raw.charCodeAt(i + idx)
    const s = {
      sample_num: b(0) | (b(1) << 8),
      health: b(2) | (b(3) << 8),
      titan_type: b(4),
      is_doomed: b(5) === 1 ? 1 : 0
    }
    if (is9) {
      s.delta_damage = b(6) | (b(7) << 8)
      s.delta_kills = b(8)
    }
    samples.push(s)
  }
  return samples
}

// ATT: 14-byte (sampleNum2 + health2 + titan1 + doomed1 + dKills1 + dDeaths1
//                + dScore2 + teamScore2 + enemyScore2). No delta_damage.
export function parseATTBinaryTimeline(base64Str) {
  const raw = atob(base64Str)
  const len = raw.length
  if (len % 14 !== 0) return null
  const samples = []
  for (let i = 0; i < len; i += 14) {
    const b = idx => raw.charCodeAt(i + idx)
    samples.push({
      sample_num: b(0) | (b(1) << 8),
      health: b(2) | (b(3) << 8),
      titan_type: b(4),
      is_doomed: b(5) === 1 ? 1 : 0,
      delta_kills: b(6),
      delta_deaths: b(7),
      delta_score: b(8) | (b(9) << 8),
      team_score: b(10) | (b(11) << 8),
      enemy_score: b(12) | (b(13) << 8)
    })
  }
  return samples
}
