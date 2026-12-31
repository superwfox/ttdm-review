<script setup>
import { ref, computed, watch } from 'vue'
import { Line } from 'vue-chartjs'
import { computeMatchStrengths } from '../../functions/_lib/strength.js'

const props = defineProps({
  match: { type: Object, required: true },
  playerStat: { type: Object, default: null },
  usedTitans: { type: Array, default: () => [] },
  primaryTitan: { type: String, default: null },
  chartData: { type: Object, default: null },
  chartDataPerLife: { type: Object, default: null },
  titans: { type: Object, required: true },
  enrichedPlayers: { type: Array, default: null }
})

const expanded = ref(false)
const perLifeDamage = ref(false)
const chartExpanded = ref(false)
const metrics = ref(true)
const hasMetrics = computed(() => props.playerStat?.isLegacy === false)
watch(() => props.match.id, () => { metrics.value = true })

// Active chart data switches based on per-life toggle
const activeChartData = computed(() =>
  perLifeDamage.value && props.chartDataPerLife ? props.chartDataPerLife : props.chartData
)

// Read CSS theme variables for canvas-based rendering
const rootStyle = getComputedStyle(document.documentElement)
const fgRgb = rootStyle.getPropertyValue('--fg-rgb').trim() || '255,255,255'
const bgRgb = rootStyle.getPropertyValue('--bg-rgb').trim() || '0,0,0'

function formatTime(utcStr) {
  if (!utcStr) return ''
  const d = new Date(utcStr + 'Z')
  const beijing = new Date(d.getTime() + 8 * 3600000)
  return beijing.toISOString().slice(0, 16).replace('T', ' ')
}

const mapName = computed(() => {
  const raw = props.match.map || ''
  return raw.replace(/^mp_/, '').replace(/_/g, ' ').toUpperCase()
})

const resultLabel = computed(() => {
  const r = props.match.result
  if (r === 'win') return { text: '胜利', color: '#9eff9e' }
  if (r === 'loss') return { text: '失败', color: '#ff5252' }
  if (r === 'draw') return { text: '平局', color: '#ffeb3b' }
  return { text: '', color: 'inherit' }
})

const finalScoreText = computed(() => {
  const fs = props.match.final_score
  if (!Array.isArray(fs) || fs.length < 2 || fs[0] == null || fs[1] == null) return ''
  return `${fs[0]} : ${fs[1]}`
})

const localTeam = computed(() => {
  const me = props.match.local_player_name
  if (!me) return null
  const row = props.match.players?.find(p => p.name === me)
  return row?.team || null
})

function bandColor(team) {
  if (!localTeam.value || !team) return 'transparent'
  return team === localTeam.value ? 'rgba(120, 180, 255, 0.45)' : 'rgba(255, 120, 120, 0.45)'
}

// Pick a random banner on mount (stable per card instance)
const bannerUrl = (() => {
  if (!props.primaryTitan) return null
  const banners = props.titans[props.primaryTitan]?.banners
  if (!banners || !banners.length) return null
  return banners[Math.floor(Math.random() * banners.length)]
})()

function toggleExpand() {
  expanded.value = !expanded.value
}

const sortedPlayers = computed(() => {
  const weighted = hasMetrics.value && metrics.value
  // Recompute the team baseline as well as each player's average in raw mode.
  const rows = hasMetrics.value && !metrics.value
    ? computeMatchStrengths(props.match.players.map(p => ({ ...p, damage_breakdown: null, effective_deaths: null })))
    : props.enrichedPlayers || props.match.players
  return rows.map(p => weighted && !p.isLegacy
    ? { ...p, avg: Math.round(p.playerAvg), damage: Math.round(p.weightedDamage),
        deaths: Number(p.effectiveDeaths.toFixed(2)) }
    : { ...p, avg: p.rawAvg ?? p.avg }
  ).sort((a, b) => b.strength - a.strength || b.avg - a.avg)
})

const personal = computed(() => props.playerStat &&
  sortedPlayers.value.find(p => p.name === props.playerStat.name))

function formatStat(value) {
  return Number(value || 0).toLocaleString('en-US')
}

// Total samples for tooltip display
const totalSamples = computed(() => {
  if (!props.match.timeline || !props.match.timeline.length) return 0
  return props.match.timeline.length
})

// Crosshair plugin (vertical line on hover)
const crosshairPlugin = {
  id: 'crosshair',
  afterDraw(chart) {
    const active = chart.tooltip?.getActiveElements?.()?.[0] || chart.tooltip?._active?.[0]
    if (!active) return

    const { x, y } = active.element
    const yAxis = chart.scales.y
    const ctx = chart.ctx

    ctx.save()
    ctx.beginPath()
    ctx.moveTo(x, yAxis.top)
    ctx.lineTo(x, yAxis.bottom)
    ctx.lineWidth = 1
    ctx.strokeStyle = `rgba(${fgRgb},0.24)`
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(x, y, 6, 0, Math.PI * 2)
    ctx.fillStyle = `rgb(${bgRgb})`
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = '#00e5ff'
    ctx.stroke()
    ctx.restore()
  }
}

// Reactive chart options — y1Max adapts when toggling per-life mode
const chartOptions = computed(() => {
  const data = activeChartData.value
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: {
      mode: 'nearest',
      axis: 'x',
      intersect: false
    },
    elements: {
      point: {
        radius: 0,
        hoverRadius: 0,
        hitRadius: 14
      }
    },
    plugins: {
      tooltip: {
        enabled: false,
        external: function(context) {
          let tooltipEl = context.chart.canvas.parentNode.querySelector('.chart-tooltip')
          if (!tooltipEl) {
            tooltipEl = document.createElement('div')
            tooltipEl.className = 'chart-tooltip'
            context.chart.canvas.parentNode.appendChild(tooltipEl)
          }

          const tooltipModel = context.tooltip
          if (tooltipModel.opacity === 0) {
            tooltipEl.style.opacity = '0'
            return
          }

          const dataPoint = tooltipModel.dataPoints?.[0]
          if (!dataPoint) return

          const raw = dataPoint.raw
          const hp = raw.y
          const executed = raw.executed
          const titanType = raw.titanType || 'unknown'
          const sampleNum = raw.sampleNum || (raw.x + 1)
          const titanCfg = props.titans[titanType]
          const hpColor = executed ? '#ff1744' : hp < 1500 ? '#ff9100' : `rgb(${fgRgb})`

          const iconHtml = titanCfg?.icon
            ? `<img src="${titanCfg.icon}" style="width:32px;height:32px;object-fit:cover;display:block;margin:0 auto 4px;">`
            : ''

          const hpText = executed
            ? `<div style="font-size:14px;font-weight:bold;color:${hpColor};text-align:center;">处决</div>`
            : `<div style="font-size:14px;font-weight:bold;color:${hpColor};text-align:center;">${formatStat(hp)}</div>`

          // Damage tooltip: per-life shows lifeDmg/lifeMaxDmg, normal shows cumDeltaDmg
          let dmgHtml = ''
          if (raw.lifeDmg !== undefined) {
            // Per-life mode
            if (raw.lifeDmg > 0 || raw.lifeMaxDmg > 0) {
              const killHtml = raw.deltaKills > 0 ? ` <span style="color:rgb(${fgRgb});font-weight:bold;">☆${raw.deltaKills}</span>` : ''
              dmgHtml = `<div style="font-size:12px;color:#FF9ECF;text-align:center;margin-top:2px;">${formatStat(raw.lifeDmg)} / ${formatStat(raw.lifeMaxDmg)}${killHtml}</div>`
            }
          } else if (raw.cumDeltaDmg > 0) {
            // Normal mode
            dmgHtml = `<div style="font-size:12px;color:#FF9ECF;text-align:center;margin-top:2px;">${formatStat(raw.cumDeltaDmg)}${raw.deltaKills > 0 ? ` <span style="color:rgb(${fgRgb});font-weight:bold;">☆` + raw.deltaKills + '</span>' : ''}</div>`
          }

          tooltipEl.innerHTML = `
            <div style="font-size:11px;color:rgba(${fgRgb},0.53);text-align:center;margin-bottom:4px;">${sampleNum} / ${totalSamples.value}</div>
            ${iconHtml}
            ${hpText}
            ${dmgHtml}
          `

          tooltipEl.style.opacity = '1'
          const tooltipWidth = tooltipEl.offsetWidth || 80
          const maxLeft = context.chart.width - tooltipWidth
          const left = Math.max(0, Math.min(tooltipModel.caretX - tooltipWidth / 2, maxLeft))
          const top = Math.max(0, tooltipModel.caretY - tooltipEl.offsetHeight - 10)
          tooltipEl.style.left = left + 'px'
          tooltipEl.style.top = top + 'px'
        }
      },
      legend: { display: false }
    },
    scales: {
      x: {
        type: 'linear',
        display: false,
        min: 0,
        max: (data?.totalPoints || 1) - 1
      },
      y: {
        beginAtZero: true,
        ticks: { color: `rgba(${fgRgb},0.27)`, font: { size: 10 } },
        grid: { color: `rgba(${fgRgb},0.04)` },
        border: { color: `rgba(${fgRgb},0.08)` }
      },
      y1: {
        display: false,
        min: 0,
        max: data?.y1Max || 4000,
        position: 'right'
      }
    }
  }
})

const chartPlugins = [crosshairPlugin]

// Force chart key to trigger re-render when toggling modes
const chartKey = computed(() =>
  `${perLifeDamage.value ? 'life' : 'cum'}-${chartExpanded.value ? 'exp' : 'col'}`
)
</script>

<template>
  <Teleport to="body" :disabled="!chartExpanded">
    <div v-if="chartExpanded" class="expand-backdrop" @click="chartExpanded = false"></div>
  </Teleport>
  <Teleport to="body" :disabled="!chartExpanded">
  <div class="glass-card card" :class="{ 'chart-expanded': chartExpanded }">
    <!-- Banner background -->
    <div
      v-if="bannerUrl"
      class="card-banner"
      :style="{
        backgroundImage: `url(${bannerUrl})`,
      }"
    ></div>

    <div class="card-content">
      <div class="card-header">
        <span class="match-time">{{ formatTime(match.uploaded_at) }}</span>
        <span v-if="mapName" class="match-map">{{ mapName }}</span>
        <span v-if="resultLabel.text" class="match-result" :style="{ color: resultLabel.color }">{{ resultLabel.text }}</span>
        <span v-if="finalScoreText" class="match-score">{{ finalScoreText }}</span>
      </div>

      <template v-if="personal">
        <div class="stat-main">
          <div class="stat-main-left">
            <span class="avg">{{ personal.strengthPct }}%</span><span class="avg-raw">({{ formatStat(personal.avg) }})</span>
            <span class="avg-label">相对强度</span><span v-if="playerStat.isLegacy" class="old-badge" title="旧对局兼容算法">OLD</span>
          </div>
          <div class="titan-icons" v-if="match.timeline">
            <img
              v-for="tt in usedTitans"
              :key="tt"
              :src="titans[tt]?.icon"
              :alt="titans[tt]?.name"
              :title="titans[tt]?.name"
              class="titan-icon"
              :style="{ borderColor: titans[tt]?.color }"
            />
          </div>
        </div>
        <div class="stat-row">
          <div class="stat-item">
            <span class="stat-value">{{ personal.kills }}</span>
            <span class="stat-label">KILLS</span>
          </div>
          <div class="stat-item">
            <span class="stat-value">{{ personal.deaths }}</span>
            <span class="stat-label">DEATHS</span>
          </div>
          <div class="stat-item">
            <span class="stat-value">
              {{ personal.damage }}<template v-if="playerStat.damageTaken > 0"><span class="damage-taken" :class="{ 'damage-higher': personal.damage > playerStat.damageTaken, 'damage-lower': personal.damage < playerStat.damageTaken }">{{ personal.damage > playerStat.damageTaken ? '>' : personal.damage < playerStat.damageTaken ? '<' : '=' }}{{ formatStat(playerStat.damageTaken) }}</span></template>
            </span>
            <span class="stat-label">DAMAGE</span>
          </div>
        </div>
      </template>

      <div v-if="activeChartData" class="chart-wrap">
        <Line :key="chartKey" :data="activeChartData" :options="chartOptions" :plugins="chartPlugins" />
      </div>
      <div v-else class="no-timeline">该玩家未上传 Timeline</div>

      <!-- Card toggles area -->
      <div class="card-toggles">
        <button
          v-if="hasMetrics"
          type="button"
          class="toggle-checkbox toggle-metrics"
          :class="{ checked: metrics }"
          :aria-pressed="metrics"
          aria-label="Metrics 数据"
          :title="metrics ? '切换至原版数据' : '切换至 Metrics 数据'"
          @click="metrics = !metrics"
        >
          <svg viewBox="0 0 24 24" class="check-svg" aria-hidden="true">
            <path d="M2 12h5l3-9 4 18 3-9h5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <!-- Per-life damage toggle -->
        <div
          v-if="chartData"
          class="toggle-checkbox"
          :class="{ checked: perLifeDamage }"
          @click="perLifeDamage = !perLifeDamage"
          title="每条生命伤害"
        >
          <svg viewBox="0 0 16 16" class="check-svg">
            <polyline points="3.5 8 6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>

        <!-- Expand chart toggle -->
        <div
          v-if="chartData"
          class="toggle-expand-chart"
          :class="{ active: chartExpanded }"
          @click="chartExpanded = !chartExpanded"
          title="展开图表"
        >
          <svg viewBox="0 0 16 16" class="expand-svg">
            <path d="M10 2h4v4M6 14H2v-4" stroke="currentColor" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            <line x1="14" y1="2" x2="9" y2="7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
            <line x1="2" y1="14" x2="7" y2="9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
        </div>

        <!-- Expand player list toggle (hamburger) -->
        <div class="hamburger-icon" :class="{ active: expanded }" @click="toggleExpand">
          <span></span>
          <span></span>
          <span></span>
        </div>
      </div>

      <!-- Expanded player list -->
      <div class="expand-panel" :class="{ open: expanded }">
        <div class="player-list">
          <div class="player-row player-head">
            <span class="player-name">PLAYER</span>
            <span class="player-avg">STR(AVG)</span>
            <span class="player-kills">KILLS</span>
            <span class="player-deaths">DEATHS</span>
            <span class="player-damage">DAMAGE</span>
          </div>
          <div
            v-for="p in sortedPlayers"
            :key="p.name"
            class="player-row"
            :style="{ '--band-color': bandColor(p.team) }"
          >
            <span class="player-name" :title="p.name">{{ p.name }}</span>
            <span class="player-avg">{{ p.strengthPct }}%({{ formatStat(p.avg) }})</span>
            <span class="player-kills">{{ formatStat(p.kills) }}</span>
            <span class="player-deaths">{{ formatStat(p.deaths) }}</span>
            <span class="player-damage">{{ formatStat(p.damage) }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
.card {
  position: relative;
  transition: border-radius 0.35s cubic-bezier(0.4, 0, 0.2, 1);
}

/* Expanded card: float to top layer as a modal, with dark blur backdrop */
.card.chart-expanded {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%) !important;
  width: min(90vw, 1200px);
  max-height: 90vh;
  overflow-y: auto;
  z-index: 100;
  border-radius: 12px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.75);
}

/* Backdrop behind the expanded card */
.expand-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  z-index: 99;
}

.card-banner {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 320px;
  background-size: auto 100%;
  background-position: right top;
  background-repeat: no-repeat;
  /* Fade spans the full card width; blend-mode drops the black bg of the PNG */
  mask-image: linear-gradient(to left, rgba(0,0,0,0.35) 0%, transparent 100%);
  -webkit-mask-image: linear-gradient(to left, rgba(0,0,0,0.35) 0%, transparent 100%);
  mix-blend-mode: screen;
  pointer-events: none;
  border-radius: 12px;
  transition: mask-image 0.35s, -webkit-mask-image 0.35s, border-radius 0.35s;
}

.card.chart-expanded .card-banner {
  mask-image: linear-gradient(to left, rgba(0,0,0,0.4) 0%, transparent 100%);
  -webkit-mask-image: linear-gradient(to left, rgba(0,0,0,0.4) 0%, transparent 100%);
}

.card-content {
  position: relative;
  z-index: 1;
  padding: 24px;
}

.card-header {
  display: flex;
  align-items: baseline;
  gap: 16px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

.match-time {
  color: rgba(var(--fg-rgb), 0.55);
  font-size: 13px;
}

.match-map {
  color: rgba(var(--fg-rgb), 0.85);
  font-size: 13px;
  letter-spacing: 1px;
}

.match-result {
  font-size: 14px;
  font-weight: 700;
}

.match-score {
  font-size: 13px;
  color: rgba(var(--fg-rgb), 0.75);
  font-variant-numeric: tabular-nums;
}

/* Stats */
.stat-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.stat-main-left {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.avg {
  font-size: 48px;
  line-height: 1;
}

.avg-label {
  font-size: 14px;
  color: rgba(var(--fg-rgb), 0.33);
}

.avg-raw { font-size: 18px; color: rgba(var(--fg-rgb), 0.65); font-variant-numeric: tabular-nums; }
.old-badge { font-size: 10px; font-weight: 700; letter-spacing: 0.8px; padding: 2px 6px; border-radius: 4px; border: 1px solid rgba(255, 193, 7, 0.55); background: rgba(255, 193, 7, 0.14); color: #ffd54f; align-self: center; }
.titan-icons {
  display: flex;
  gap: 6px;
  align-items: center;
}

.titan-icon {
  width: 64px;
  height: 64px;
  object-fit: cover;
  opacity: 1;
}

.stat-row {
  display: flex;
  gap: 32px;
  margin-bottom: 20px;
}

.stat-item {
  display: flex;
  flex-direction: column;
}

.stat-value {
  font-size: 20px;
}

.stat-label {
  font-size: 11px;
  color: rgba(var(--fg-rgb), 0.27);
  letter-spacing: 1px;
}

.damage-taken {
  font-size: 13px;
  color: rgba(var(--fg-rgb), 0.3);
  margin-left: 2px;
}

/* Chart */
.chart-wrap {
  height: 150px;
  margin-top: 8px;
  position: relative;
}

.no-timeline {
  color: rgba(var(--fg-rgb), 0.2);
  font-size: 13px;
  margin-top: 8px;
}

/* Custom tooltip */
.chart-wrap :deep(.chart-tooltip) {
  position: absolute;
  pointer-events: none;
  background: rgba(var(--bg-rgb), 0.85);
  border: 1px solid rgba(var(--fg-rgb), 0.15);
  border-radius: 6px;
  padding: 6px 10px;
  transition: opacity 0.15s;
  z-index: 10;
}

/* Card toggles area — flow-based, right-aligned */
.card-toggles {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 10px;
  z-index: 2;
}

/* Shared toggle button base — off = dark bg (#2C3639), on = light bg (#DCD7C9) */
.toggle-checkbox,
.toggle-expand-chart,
.hamburger-icon {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid rgba(var(--fg-rgb), 0.15);
  background: rgb(var(--bg-rgb));
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.2s, border-color 0.2s;
  box-sizing: border-box;
}

.toggle-checkbox:hover,
.toggle-expand-chart:hover,
.hamburger-icon:hover {
  border-color: rgba(var(--fg-rgb), 0.4);
}

/* Active / checked state — light fill */
.toggle-checkbox.checked,
.toggle-expand-chart.active,
.hamburger-icon.active {
  background: rgb(var(--fg-rgb));
  border-color: rgb(var(--fg-rgb));
}

/* Per-life damage checkbox */
.toggle-metrics {
  padding: 4px;
}

.toggle-checkbox .check-svg {
  width: 14px;
  height: 14px;
  color: rgba(var(--fg-rgb), 0.5);
  transition: color 0.2s;
}

.toggle-checkbox.checked .check-svg {
  color: rgb(var(--bg-rgb));
}

/* Expand chart toggle */
.toggle-expand-chart .expand-svg {
  width: 14px;
  height: 14px;
  color: rgba(var(--fg-rgb), 0.5);
  transition: color 0.2s;
}

.toggle-expand-chart.active .expand-svg {
  color: rgb(var(--bg-rgb));
}

/* Hamburger (expand player list) */
.hamburger-icon {
  flex-direction: column;
  gap: 3px;
}

.hamburger-icon span {
  display: block;
  width: 14px;
  height: 1.5px;
  background: rgba(var(--fg-rgb), 0.5);
  border-radius: 1px;
  transition: background 0.2s;
}

.hamburger-icon.active span {
  background: rgb(var(--bg-rgb));
}

/* Expand panel with animation */
.expand-panel {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 0.35s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.35s cubic-bezier(0.4, 0, 0.2, 1);
  opacity: 0;
  margin-top: 16px;
  border-top: 1px solid rgba(var(--fg-rgb), 0.06);
}

.expand-panel.open {
  grid-template-rows: 1fr;
  opacity: 1;
}

.expand-panel > .player-list {
  overflow: hidden;
  padding-top: 12px;
}

.player-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.player-row {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(105px, 1.2fr) repeat(3, minmax(46px, 0.68fr));
  gap: 12px;
  align-items: center;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  padding: 6px 8px;
  border-radius: 4px;
  background: linear-gradient(to right, var(--band-color, transparent) 0%, transparent 70%);
}

.player-head {
  background: none;
}

.player-name {
  min-width: 0;
  color: rgba(var(--fg-rgb), 0.7);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.player-avg {
  font-weight: bold;
  color: rgb(var(--fg-rgb)); white-space: nowrap;
}

.player-avg,
.player-kills,
.player-deaths,
.player-damage {
  text-align: right;
}

.player-kills,
.player-deaths,
.player-damage {
  color: rgba(var(--fg-rgb), 0.58);
}

.player-head {
  padding-top: 0;
  padding-bottom: 8px;
  border-bottom: 1px solid rgba(var(--fg-rgb), 0.08);
  color: rgba(var(--fg-rgb), 0.35);
  font-size: 11px;
  letter-spacing: 0.8px;
}

.player-head .player-name,
.player-head .player-avg,
.player-head .player-kills,
.player-head .player-deaths,
.player-head .player-damage {
  color: inherit;
  font-weight: 500;
}

@media (max-width: 640px) {
  .card {
    max-width: 100%;
  }

  .card-content {
    padding: 18px 14px;
  }

  .card-banner {
    height: 220px;
  }

  .avg {
    font-size: 36px;
  }

  .titan-icon {
    width: 44px;
    height: 44px;
  }

  .stat-row {
    gap: 18px;
  }

  .stat-value {
    font-size: 17px;
  }

  .player-row {
    grid-template-columns: minmax(0, 1.2fr) minmax(88px, 1.15fr) repeat(3, minmax(36px, 0.62fr));
    gap: 8px;
    font-size: 12px;
  }

  .player-head {
    font-size: 10px;
  }
}
</style>
