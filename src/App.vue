<script setup>
import { historyPage, clearHistory } from './historyCache.js'
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import {
  Chart as ChartJS,
  LineElement,
  PointElement,
  LinearScale,
  CategoryScale,
  BarElement,
  BarController,
  LineController,
  Filler,
  Tooltip
} from 'chart.js'
import ScanlineBackground from './components/ScanlineBackground.vue'
import BrandLabel from './components/BrandLabel.vue'
import DotMatrix from './components/DotMatrix.vue'
import SearchLine from './components/SearchLine.vue'
import MatchCard from './components/MatchCard.vue'
import ATTMatchCard from './components/ATTMatchCard.vue'
import SummaryCard from './components/SummaryCard.vue'
import NicknameModal from './components/NicknameModal.vue'
import RecommendView from './components/RecommendView.vue'
import { TITANS } from './titans.js'
import { DEFAULT_MATCHUP_CONFIG, normalizeMatchupConfig, computeMatchStrengths } from '../functions/_lib/strength.js'

ChartJS.register(LineElement, PointElement, LinearScale, CategoryScale, BarElement, BarController, LineController, Filler, Tooltip)
ChartJS.defaults.font.family = "'ZhuoKai', sans-serif"

const VIEW_OPTIONS = [
  { value: 'query', label: '查询' },
  { value: 'recommend', label: '推荐' }
]
const currentView = ref('recommend')

function getTitanColor(type) {
  return TITANS[type]?.color || '#ffffff'
}

const searchName = ref('')
const matches = ref([])
const loading = ref(false)
const loadingMore = ref(false)
const error = ref('')
const searched = ref(false)
const hasMore = ref(false)

const showNicknameModal = ref(false)
const nicknamePlayerName = ref('')
const currentNickname = ref('')
const hasNicknameRecord = ref(false)

const scrollerRef = ref(null)
const matchupConfig = ref(normalizeMatchupConfig(DEFAULT_MATCHUP_CONFIG))

const matchStrengthsById = computed(() => {
  const map = new Map()
  for (const m of matches.value) {
    if (m && !isATT(m) && Array.isArray(m.players)) {
      map.set(m.id, computeMatchStrengths(m.players, matchupConfig.value))
    }
  }
  return map
})

function getMatchPlayers(match) {
  return matchStrengthsById.value.get(match.id) || match.players || []
}

async function loadMatchupConfig() {
  try {
    const res = await fetch('/api/config/matchup')
    if (res.ok) {
      const cfg = await res.json()
      matchupConfig.value = normalizeMatchupConfig(cfg)
    }
  } catch {}
}

// Most-used titan across all loaded matches — drives DotMatrix on the right.
// Returns null when no real-titan samples are found (e.g. timelines all empty
// or pilot-only) so the dot matrix + name suffix can be hidden entirely.
const dominantTitan = computed(() => {
  const counts = {}
  for (const m of matches.value) {
    if (!m.timeline) continue
    for (const t of m.timeline) {
      const tt = t.titan_type
      if (tt && tt !== 'pilot' && tt !== 'unknown') {
        counts[tt] = (counts[tt] || 0) + 1
      }
    }
  }
  let max = 0, top = null
  for (const [k, v] of Object.entries(counts)) {
    if (v > max) { max = v; top = k }
  }
  return top
})

onMounted(async () => { const configPromise = loadMatchupConfig();
  try {
    const res = await fetch('/api/nickname')
    const data = await res.json()
    if (data.ok && data.has_record) {
      nicknamePlayerName.value = data.player_name
      hasNicknameRecord.value = true
      searchName.value = data.player_name
      if (data.has_nickname) currentNickname.value = data.nickname
      else showNicknameModal.value = true
      await search()
    }
  } catch {}; await configPromise
})

function onNicknameSaved(nick) {
  clearHistory()
  currentNickname.value = nick
  showNicknameModal.value = false
}

function openNicknameModal() {
  showNicknameModal.value = true
}

let activeName = ''
let cursor = null
let sequence = 0
async function search() {
  const name = searchName.value.trim()
  if (!name) return

  const fresh = !!activeName && searchName.value.trim().toUpperCase() === activeName.toUpperCase() && !loading.value
  const token = ++sequence
  activeName = name
  cursor = null
  loadingMore.value = false
  loading.value = true
  error.value = ''
  matches.value = []
  searched.value = true
  hasMore.value = false

  try {
    const data = await historyPage(name,null,fresh)
    if (token !== sequence) return
    cursor = data.next_cursor
    if (!data.ok) {
      error.value = data.error || 'Query failed'
      return
    }
    matches.value = data.matches
    hasMore.value = data.has_more
    if (data.redirected_from && data.actual_name) {
      searchName.value = data.actual_name.toUpperCase()
    } else {
      searchName.value = name.toUpperCase()
    }
  } catch (e) {
    if (token === sequence) error.value = e.message
  } finally {
    if (token !== sequence) return
    loading.value = false
    nextTick(updateFocus)
  }
}

function onRecommendSearch(playerName) {
  if (!playerName) return
  searchName.value = playerName
  currentView.value = 'query'
  search()
}

async function loadMore() {
  const token = sequence
  const name = activeName
  if (!cursor || !name || loadingMore.value) return

  loadingMore.value = true

  try {
    const data = await historyPage(name,cursor)
    if (token !== sequence) return
    cursor = data.next_cursor
    if (!data.ok) {
      error.value = data.error || 'Load more failed'
      return
    }
    const ids = new Set(matches.value.map(m => m.id))
    matches.value.push(...data.matches.filter(m => !ids.has(m.id)))
    hasMore.value = data.has_more
  } catch (e) {
    if (token === sequence) error.value = e.message
  } finally {
    if (token !== sequence) return
    loadingMore.value = false
    nextTick(updateFocus)
  }
}

function adjustHealth(t) {
  let hp = t.health
  if (!t.is_doomed && t.titan_type !== 'pilot' && t.titan_type !== 'unknown') {
    hp += 2500
  }
  if (hp > 65000) return 0
  return hp
}

function calcDamageTaken(timeline) {
  if (!timeline || timeline.length < 2) return 0
  let total = 0
  for (let i = 1; i < timeline.length; i++) {
    const prev = adjustHealth(timeline[i - 1])
    const curr = adjustHealth(timeline[i])
    if (curr < prev) total += prev - curr
  }
  return total
}

function getPlayerStat(match, name) {
  const list = isATT(match) ? match.players : getMatchPlayers(match); const p = list.find(p => p.name.toLowerCase() === name.toLowerCase())
  if (!p) return null
  const avg = p.rawAvg ?? (p.deaths > 0 ? Math.round(p.damage / p.deaths) : p.damage)
  const damageTaken = calcDamageTaken(match.timeline)
  return { ...p, avg, damageTaken }
}

function getUsedTitans(timeline) {
  if (!timeline || !timeline.length) return []
  const types = new Set()
  for (const t of timeline) {
    const tt = t.titan_type
    if (tt && tt !== 'pilot' && tt !== 'unknown') types.add(tt)
  }
  return [...types]
}

function getPrimaryTitan(timeline) {
  if (!timeline || !timeline.length) return null
  const counts = {}
  for (const t of timeline) {
    const tt = t.titan_type
    if (tt && tt !== 'pilot' && tt !== 'unknown') {
      counts[tt] = (counts[tt] || 0) + 1
    }
  }
  let max = 0, primary = null
  for (const [k, v] of Object.entries(counts)) {
    if (v > max) { max = v; primary = k }
  }
  return primary
}

function getChartData(timeline, perLife = false) {
  if (!timeline || !timeline.length) return null

  function adjustHealthChart(t) {
    const hp = adjustHealth(t)
    return { hp, executed: hp === 0 && t.health > 0 }
  }

  let indexToLifeMaxDmg = null
  if (perLife) {
    const spans = []
    let lifeStart = 0, dmg = 0
    for (let i = 0; i < timeline.length; i++) {
      const { hp } = adjustHealthChart(timeline[i])
      if (hp === 0) {
        spans.push({ start: lifeStart, end: i, totalDmg: dmg })
        lifeStart = i + 1
        dmg = 0
      } else {
        dmg += (timeline[i].delta_damage || 0)
      }
    }
    spans.push({ start: lifeStart, end: timeline.length - 1, totalDmg: dmg })
    indexToLifeMaxDmg = new Array(timeline.length)
    for (const span of spans) {
      for (let j = span.start; j <= span.end; j++) {
        indexToLifeMaxDmg[j] = span.totalDmg
      }
    }
  }

  const segments = []
  let runDmg = 0, lifeDmg = 0, maxLifeDmg = 0

  function makePoint(t, i) {
    const { hp, executed } = adjustHealthChart(t)
    const delta = t.delta_damage || 0
    runDmg += delta
    if (perLife) {
      if (hp === 0) lifeDmg = 0
      else lifeDmg += delta
      maxLifeDmg = Math.max(maxLifeDmg, lifeDmg)
    }
    const point = { x: i, y: hp, executed, titanType: t.titan_type, sampleNum: t.sample_num, deltaKills: t.delta_kills || 0 }
    if (perLife) {
      point.lifeDmg = lifeDmg
      point.lifeMaxDmg = indexToLifeMaxDmg[i]
    } else {
      point.cumDeltaDmg = runDmg
    }
    return point
  }

  const firstPoint = makePoint(timeline[0], 0)
  let cur = { type: timeline[0].titan_type, points: [firstPoint] }

  for (let i = 1; i < timeline.length; i++) {
    const t = timeline[i]
    const point = makePoint(t, i)
    if (t.titan_type !== cur.type) {
      cur.points.push(point)
      segments.push(cur)
      cur = { type: t.titan_type, points: [point] }
    } else {
      cur.points.push(point)
    }
  }
  segments.push(cur)

  const datasets = segments.map(seg => {
    const color = getTitanColor(seg.type)
    const r = parseInt(color.slice(1, 3), 16) || 0
    const g = parseInt(color.slice(3, 5), 16) || 0
    const b = parseInt(color.slice(5, 7), 16) || 0
    return {
      data: seg.points,
      borderColor: color,
      borderWidth: 1.5,
      pointRadius: 0,
      fill: { target: 'origin', above: `rgba(${r},${g},${b},0.06)` },
      tension: 0.1,
      parsing: { xAxisKey: 'x', yAxisKey: 'y' },
      spanGaps: true
    }
  })

  const hasDelta = timeline.some(t => t.delta_damage > 0)
  let cumDmg = 0
  if (hasDelta) {
    if (perLife) {
      let lDmg = 0
      const dmgPoints = timeline.map((t, i) => {
        const { hp } = adjustHealthChart(t)
        if (hp === 0) lDmg = 0
        else lDmg += (t.delta_damage || 0)
        return { x: i, y: lDmg }
      })
      const killRadii = timeline.map(t => (t.delta_kills > 0 ? 4 : 0))
      datasets.push({
        data: dmgPoints, borderColor: '#FF9ECF', borderWidth: 1.5,
        pointRadius: killRadii, pointBackgroundColor: '#FF9ECF', pointBorderColor: '#FF9ECF',
        hoverRadius: 0, fill: false, tension: 0.1, yAxisID: 'y1',
        parsing: { xAxisKey: 'x', yAxisKey: 'y' }, spanGaps: true
      })
    } else {
      const dmgPoints = timeline.map((t, i) => { cumDmg += (t.delta_damage || 0); return { x: i, y: cumDmg } })
      const killRadii = timeline.map(t => (t.delta_kills > 0 ? 4 : 0))
      datasets.push({
        data: dmgPoints, borderColor: '#FF9ECF', borderWidth: 1.5,
        pointRadius: killRadii, pointBackgroundColor: '#FF9ECF', pointBorderColor: '#FF9ECF',
        hoverRadius: 0, fill: false, tension: 0.1, yAxisID: 'y1',
        parsing: { xAxisKey: 'x', yAxisKey: 'y' }, spanGaps: true
      })
    }
  }

  return {
    datasets,
    y1Max: hasDelta ? (perLife ? Math.ceil(maxLifeDmg / 0.75) : Math.ceil(cumDmg / 0.75)) : undefined,
    totalPoints: timeline.length,
    perLife: !!perLife
  }
}

// ── ATT-specific helpers ──
function isATT(match) {
  return match?.mode === 'att'
}

function formatTTFT(seconds) {
  if (seconds == null || seconds < 0) return null
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}m${s.toString().padStart(2, '0')}s`
}

function computeATTMetrics(match, name) {
  if (!match || !isATT(match)) return {}
  const tl = match.timeline || []
  const me = match.players?.find(p => p.name.toLowerCase() === (name || '').toLowerCase())

  // Rank
  const rank = match.score_rank || null

  // PvP ratio = kills * 5 / score
  let pvpRatio = null
  if (me && me.score > 0) pvpRatio = (me.kills * 5) / me.score

  // TTFT — first sample with titan_type != pilot, sample_num × 0.5s
  let ttft = null
  for (const t of tl) {
    if (t.titan_type && t.titan_type !== 'pilot' && t.titan_type !== 'unknown') {
      ttft = formatTTFT((t.sample_num || 0) * 0.5)
      break
    }
  }

  // Titan uptime % = titan samples / total
  let uptime = null
  if (tl.length) {
    const titanCount = tl.filter(t => t.titan_type && t.titan_type !== 'pilot' && t.titan_type !== 'unknown').length
    uptime = (titanCount / tl.length) * 100
  }

  // Doom→survive: each contiguous doomed run that ends with a non-doomed alive sample = survive
  let doomSurvive = null
  if (tl.length) {
    let inDoom = false
    let doomEvents = 0
    let survives = 0
    for (let i = 0; i < tl.length; i++) {
      const t = tl[i]
      if (t.is_doomed && !inDoom) {
        inDoom = true
        doomEvents++
      } else if (inDoom && !t.is_doomed && (t.health || 0) > 0 && t.titan_type !== 'pilot') {
        survives++
        inDoom = false
      } else if (inDoom && t.titan_type === 'pilot') {
        // doom ended in death
        inDoom = false
      }
    }
    doomSurvive = doomEvents > 0 ? (survives / doomEvents) * 100 : null
  }

  // Score velocity: bucket dScore per minute, take peak (score/min)
  let scoreVelocity = null
  if (tl.length) {
    const buckets = {}
    for (const t of tl) {
      const minute = Math.floor(((t.sample_num || 0) * 0.5) / 60)
      buckets[minute] = (buckets[minute] || 0) + (t.delta_score || 0)
    }
    const vals = Object.values(buckets)
    if (vals.length) scoreVelocity = Math.max(...vals)
  }

  return { rank, pvpRatio, ttft, titanUptime: uptime, doomSurvive, scoreVelocity }
}

// Scroller focus — compute scale/opacity per slot based on distance to viewport center
let rafPending = false
function updateFocus() {
  const scroller = scrollerRef.value
  if (!scroller) return
  if (rafPending) return
  rafPending = true
  requestAnimationFrame(() => {
    rafPending = false
    const viewMid = scroller.scrollTop + scroller.clientHeight / 2
    const slots = scroller.querySelectorAll('.slot')
    for (const s of slots) {
      const off = s.offsetTop + s.offsetHeight / 2
      const d = Math.abs(off - viewMid) / s.offsetHeight
      const scale = Math.max(0.7, 1 - d * 0.22).toFixed(3)
      const opacity = Math.max(0.35, 1 - d * 0.55).toFixed(3)
      s.style.setProperty('--card-scale', scale)
      s.style.setProperty('--card-opacity', opacity)
    }
  })
}

function onScroll() { updateFocus() }
function onResize() { updateFocus() }

onMounted(() => {
  window.addEventListener('resize', onResize)
  nextTick(updateFocus)
})
onUnmounted(() => {
  window.removeEventListener('resize', onResize)
})

watch(matches, () => nextTick(updateFocus), { deep: false })
</script>

<template>
  <div class="app-root">
    <ScanlineBackground />
    <BrandLabel v-model:view="currentView" :viewOptions="VIEW_OPTIONS" />

    <main v-if="currentView === 'query'" class="layout">
      <!-- Left region — scroller -->
      <section class="left-col">
        <div
          ref="scrollerRef"
          class="scroller"
          @scroll.passive="onScroll"
        >
          <div v-if="matches.length > 0" class="slot">
            <SummaryCard
              :matches="matches"
              :searchName="searchName.trim()"
              :titans="TITANS"
              :getPlayerStat="getPlayerStat"
            />
          </div>

          <div
            v-for="match in matches"
            :key="match.id"
            class="slot"
          >
            <ATTMatchCard
              v-if="isATT(match)"
              :match="match"
              :playerStat="getPlayerStat(match, searchName.trim())"
              :metrics="computeATTMetrics(match, searchName.trim())"
              :primaryTitan="getPrimaryTitan(match.timeline)"
              :titans="TITANS"
            />
            <MatchCard
              v-else
              :match="match"
              :playerStat="getPlayerStat(match, searchName.trim())"
              :usedTitans="getUsedTitans(match.timeline)"
              :primaryTitan="getPrimaryTitan(match.timeline)"
              :chartData="getChartData(match.timeline)"
              :chartDataPerLife="getChartData(match.timeline, true)"
              :enrichedPlayers="getMatchPlayers(match)"
              :titans="TITANS"
            />
          </div>

          <p v-if="!loading && searched && matches.length === 0" class="empty">无数据</p>
          <p v-if="error" class="error">{{ error }}</p>

          <div v-if="hasMore || hasNicknameRecord" class="footer-actions">
            <button v-if="hasMore" class="load-more-btn" :disabled="loadingMore" @click="loadMore">
              {{ loadingMore ? '...' : '加载更多' }}
            </button>
            <button v-if="hasNicknameRecord" class="nickname-edit-btn" @click="openNicknameModal">
              {{ currentNickname ? '修改别名' : '设置别名' }}
            </button>
          </div>
        </div>
      </section>

      <!-- Right region — fixed dot matrix + search line -->
      <aside class="right-col">
        <div class="dot-wrap">
          <DotMatrix v-if="dominantTitan" :titanType="dominantTitan" />
        </div>
        <div class="search-wrap">
          <SearchLine
            v-model="searchName"
            :loading="loading"
            :titanName="dominantTitan ? (TITANS[dominantTitan]?.name || '') : ''"
            @search="search"
          />
        </div>
      </aside>
    </main>
    <RecommendView v-else @search="onRecommendSearch" />

    <NicknameModal
      v-if="showNicknameModal"
      :playerName="nicknamePlayerName"
      :currentNickname="currentNickname"
      @close="showNicknameModal = false"
      @save="onNicknameSaved"
    />
  </div>
</template>

<style>
.app-root {
  position: relative;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
}

/* Solid card base */
.glass-card {
  background: rgb(var(--o-mid));
  border: 1px solid rgba(var(--o-bright), 0.35);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5);
}

.layout {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: minmax(380px, 44%) 1fr;
  width: 100%;
  height: 100vh;
}

/* Left scroller — cards slide under the brand bar, blur handles the fade */
.left-col {
  position: relative;
  height: 100vh;
  box-sizing: border-box;
}

.scroller {
  height: 100%;
  overflow-y: auto;
  scroll-snap-type: y mandatory;
  scroll-snap-stop: always;
  padding: 0 28px 40vh 28px;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.scroller::-webkit-scrollbar { display: none; width: 0; height: 0; }

.scroller::before {
  content: '';
  display: block;
  height: 28vh;
}

.slot {
  --card-scale: 0.75;
  --card-opacity: 0.4;
  scroll-snap-align: center;
  padding: 12px 0;
  transform: scale(var(--card-scale));
  opacity: var(--card-opacity);
  transform-origin: center center;
  transition: transform 0.35s cubic-bezier(.5,0,.2,1), opacity 0.35s cubic-bezier(.5,0,.2,1);
  will-change: transform, opacity;
}

.error {
  color: #f44;
  text-align: center;
  margin-top: 16px;
}

.empty {
  color: rgba(var(--fg-rgb), 0.4);
  text-align: center;
  margin-top: 40px;
}

.footer-actions {
  display: flex;
  justify-content: center;
  gap: 12px;
  margin-top: 24px;
  padding-bottom: 12px;
}

.load-more-btn,
.nickname-edit-btn {
  background: rgb(var(--fg-rgb));
  color: rgb(var(--bg-rgb));
  border: none;
  border-radius: 8px;
  padding: 10px 36px;
  font-size: 14px;
  font-family: inherit;
  cursor: pointer;
  transition: opacity 0.2s;
}

.load-more-btn:hover,
.nickname-edit-btn:hover { opacity: 0.85; }
.load-more-btn:disabled { opacity: 0.4; cursor: not-allowed; }

/* Right column — dot matrix + search line */
.right-col {
  position: relative;
  height: 100vh;
  display: flex;
  flex-direction: column;
  padding: 24px 36px 24px 12px;
  box-sizing: border-box;
}

.dot-wrap {
  flex: 1;
  min-height: 0;
  position: relative;
}

.search-wrap {
  flex-shrink: 0;
  padding-top: 12px;
}

/* Responsive — stack on narrow viewports */
@media (max-width: 900px) {
  .app-root { height: auto; overflow-x: hidden; overflow-y: auto; max-width: 100vw; }
  .layout { grid-template-columns: 1fr; height: auto; max-width: 100%; }
  .left-col { height: auto; padding-top: 100px; max-width: 100%; overflow-x: hidden; }
  .scroller {
    height: auto;
    overflow-x: hidden;
    overflow-y: visible;
    scroll-snap-type: none;
    padding-left: 16px;
    padding-right: 16px;
    padding-bottom: 24px;
    max-width: 100%;
    box-sizing: border-box;
  }
  .scroller::before { display: none; }
  .slot { transform: none; opacity: 1; }
  .right-col { height: 60vh; padding: 12px 20px 20px 20px; max-width: 100%; }
}
</style>
