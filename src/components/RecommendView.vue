<script setup>
import { ref, computed, onMounted } from 'vue'
import { TITANS, RECOMMEND_TITAN_ORDER } from '../titans.js'

const emit = defineEmits(['search'])

const loading = ref(true)
const boards = ref({})
const activeTitan = ref(null)
const overallBoard = computed(() => (boards.value['strength:overall'] || []).slice(0, 10))

const modLinks = [
  {
    name: 'ATTRecorder',
    href: 'https://thunderstore.io/c/northstar/p/Sudark/ATTRecorder/'
  },
  {
    name: 'TTDMRecorder',
    href: 'https://thunderstore.io/c/northstar/p/Sudark/TTDMRecorder/'
  }
]

function toggleStrip(t) {
  activeTitan.value = activeTitan.value === t ? null : t
}

function formatTime(seconds) {
  if (seconds == null || seconds < 0) return '—'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (h > 0) return `${h}h${m}m`
  const s = Math.floor(seconds % 60)
  return `${m}m${s}s`
}

function formatStrength(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  return `${Math.round(Number(value) * 100)}%`
}

function displayName(r) {
  if (r.nickname && r.nickname !== r.player_name) {
    return `${r.nickname}（${r.player_name}）`
  }
  return r.player_name
}

function topStrength(titan) {
  return (boards.value[`strength:${titan}`] || []).slice(0, 5)
}

function topPlaytime(titan) {
  return (boards.value[`playtime:${titan}`] || []).slice(0, 5)
}

function pct(value, max) {
  if (!max) return '0%'
  return Math.max(3, Math.min(100, (value / max) * 100)) + '%'
}

function jumpToQuery(playerName) {
  emit('search', playerName)
}

onMounted(async () => {
  try {
    const res = await fetch('/api/leaderboard')
    const data = await res.json()
    if (data.ok) boards.value = data.boards || {}
  } catch {
    // Leave boards empty → "敬请期待" shows
  }
  loading.value = false
})
</script>

<template>
  <div class="recommend-view">
    <div class="strip-row">
      <div
        v-for="t in RECOMMEND_TITAN_ORDER"
        :key="t"
        class="strip"
        :class="{ 'is-active': activeTitan === t }"
        :style="{ backgroundImage: `url(${TITANS[t].banners[0]})` }"
        @click="toggleStrip(t)"
      >
        <div class="strip-mask"></div>
        <div class="strip-blur"></div>
        <div class="strip-content">
          <div class="strip-head">
            <img :src="TITANS[t].icon" :alt="TITANS[t].name" class="strip-icon" />
            <div class="strip-name">{{ TITANS[t].name }}</div>
          </div>
          <div class="strip-body">
            <div v-if="loading" class="strip-empty">加载中…</div>
            <template v-else>
              <div class="strip-section">
                <div class="strip-section-title">相对强度 TOP 5</div>
                <div v-if="topStrength(t).length" class="bar-list">
                  <div
                    v-for="r in topStrength(t)"
                    :key="`a${r.rank}`"
                    class="bar-row"
                    title="点击查看详细战绩"
                    @click.stop="jumpToQuery(r.player_name)"
                  >
                    <div class="bar-card">
                      <div
                        class="bar-fill"
                        :style="{ width: pct(r.value, topStrength(t)[0].value) }"
                      ></div>
                      <div class="bar-label">
                        <span class="bar-rank">{{ r.rank }}</span>
                        <span class="bar-name">{{ displayName(r) }}</span>
                        <span class="bar-value">{{ formatStrength(r.value) }}</span>
                      </div>
                    </div>
                  </div>
                </div>
                <div v-else class="strip-empty">敬请期待</div>
              </div>
              <div class="strip-section">
                <div class="strip-section-title">时长 TOP 5</div>
                <div v-if="topPlaytime(t).length" class="bar-list">
                  <div
                    v-for="r in topPlaytime(t)"
                    :key="`p${r.rank}`"
                    class="bar-row"
                    title="点击查看详细战绩"
                    @click.stop="jumpToQuery(r.player_name)"
                  >
                    <div class="bar-card">
                      <div
                        class="bar-fill"
                        :style="{ width: pct(r.value, topPlaytime(t)[0].value) }"
                      ></div>
                      <div class="bar-label">
                        <span class="bar-rank">{{ r.rank }}</span>
                        <span class="bar-name">{{ displayName(r) }}</span>
                        <span class="bar-value">{{ formatTime(r.value) }}</span>
                      </div>
                    </div>
                  </div>
                </div>
                <div v-else class="strip-empty">敬请期待</div>
              </div>
            </template>
          </div>
        </div>
      </div>
    </div>
    <div class="below-section">
      <div class="below-card overall-card">
        <div class="overall-head">
          <div class="below-meta">OVERALL&nbsp;·&nbsp;RELATIVE STRENGTH</div>
          <div class="below-title">全玩家综合平均强度总榜</div>
          <div class="below-sub">近分局（分差 ≤ 4、伤害 ≥ 15,000）且 ≥ 5 场（贝叶斯平滑）· 点击行查看详细战绩</div>
        </div>
        <div v-if="loading" class="strip-empty">加载中…</div>
        <div v-else-if="overallBoard.length" class="overall-list">
          <div
            v-for="r in overallBoard"
            :key="`o${r.rank}`"
            class="bar-row"
            title="点击查看详细战绩"
            @click="jumpToQuery(r.player_name)"
          >
            <div class="bar-card">
              <div
                class="bar-fill"
                :style="{ width: pct(r.value, overallBoard[0].value) }"
              ></div>
              <div class="bar-label overall-bar-label">
                <span class="bar-rank">{{ r.rank }}</span>
                <span class="bar-name">{{ displayName(r) }}</span>
                <span class="bar-matches">{{ r.sample_size }} 场</span>
                <span class="bar-value">{{ formatStrength(r.value) }}</span>
              </div>
            </div>
          </div>
        </div>
        <div v-else class="strip-empty">敬请期待</div>
      </div>

      <div class="below-cards">
        <div class="below-card community-card">
          <img src="/qrcode.png" alt="入群二维码" class="below-qr" />
          <div class="below-copy">
            <div class="below-meta">JOIN&nbsp;·&nbsp;COMMUNITY</div>
            <div class="below-title">核电池技术与研究学院</div>
            <div class="below-sub">加群反馈问题 / 加群结识更多大佬</div>
            <a
              href="https://qm.qq.com/q/ywbm1cT1p6"
              target="_blank"
              rel="noopener noreferrer"
              class="below-link"
            >qm.qq.com/q/ywbm1cT1p6</a>
          </div>
        </div>

        <div class="below-card mod-card">
          <div class="mod-mark">MOD</div>
          <div class="below-copy">
            <div class="below-meta">DOWNLOAD&nbsp;·&nbsp;NORTHSTAR</div>
            <div class="below-title">下载记录器 MOD</div>
            <div class="below-sub">从 Thunderstore 获取最新版本</div>
            <div class="mod-links">
              <a
                v-for="mod in modLinks"
                :key="mod.name"
                :href="mod.href"
                target="_blank"
                rel="noopener noreferrer"
                class="mod-link"
              >
                <span>{{ mod.name }}</span>
                <span class="mod-link-arrow">↗</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.recommend-view {
  width: 100%;
  height: 100vh;
  padding-top: 140px;
  box-sizing: border-box;
  overflow-y: auto;
  scrollbar-width: none;
  display: flex;
  flex-direction: column;
}

.recommend-view::-webkit-scrollbar {
  display: none;
}

.strip-row {
  display: flex;
  height: 600px;
  gap: 4px;
  padding: 0 28px;
  flex-shrink: 0;
}

.strip {
  position: relative;
  flex: 1;
  min-width: 0;
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
  transition:
    flex-grow 0.45s cubic-bezier(0.5, 0, 0.2, 1),
    filter 0.3s ease;
  filter: brightness(0.78) saturate(0.9);
}

.strip:hover,
.strip.is-active {
  flex-grow: 2.4;
  filter: brightness(1.05) saturate(1);
}

.strip-mask {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    180deg,
    rgba(0, 0, 0, 0.55) 0%,
    rgba(0, 0, 0, 0.15) 30%,
    rgba(0, 0, 0, 0.45) 70%,
    rgba(0, 0, 0, 0.78) 100%
  );
  pointer-events: none;
}

/* Blur layer that activates on hover for legibility */
.strip-blur {
  position: absolute;
  inset: 0;
  backdrop-filter: blur(7px) brightness(0.85);
  -webkit-backdrop-filter: blur(7px) brightness(0.85);
  opacity: 0;
  transition: opacity 0.35s ease;
  pointer-events: none;
}

.strip:hover .strip-blur,
.strip.is-active .strip-blur {
  opacity: 1;
}

.strip-content {
  position: relative;
  z-index: 1;
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: 18px 14px 22px;
  color: rgb(var(--fg-rgb));
  overflow: hidden;
  box-sizing: border-box;
}

.strip-head {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  transition: gap 0.35s cubic-bezier(0.5, 0, 0.2, 1);
}

.strip-icon {
  width: 48px;
  height: 48px;
  object-fit: cover;
  border-radius: 6px;
  transition:
    width 0.35s cubic-bezier(0.5, 0, 0.2, 1),
    height 0.35s cubic-bezier(0.5, 0, 0.2, 1);
}

.strip-name {
  font-size: 16px;
  font-weight: 700;
  letter-spacing: 2px;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.6);
  transition:
    font-size 0.35s cubic-bezier(0.5, 0, 0.2, 1),
    letter-spacing 0.35s cubic-bezier(0.5, 0, 0.2, 1);
}

.strip:hover .strip-icon,
.strip.is-active .strip-icon {
  width: 60px;
  height: 60px;
}

.strip:hover .strip-name,
.strip.is-active .strip-name {
  font-size: 19px;
  letter-spacing: 3px;
}

.strip:hover .strip-head,
.strip.is-active .strip-head {
  gap: 10px;
}

.strip-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 18px;
  opacity: 0;
  transform: translateY(8px);
  transition: opacity 0.32s ease 0.05s, transform 0.32s ease 0.05s;
  overflow: hidden;
}

.strip:hover .strip-body,
.strip.is-active .strip-body {
  opacity: 1;
  transform: translateY(0);
}

.strip-section-title {
  font-size: 10px;
  letter-spacing: 2px;
  color: rgba(var(--fg-rgb), 0.6);
  margin-bottom: 8px;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7);
}

.strip-empty {
  font-size: 11px;
  color: rgba(var(--fg-rgb), 0.45);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7);
  text-align: center;
  padding: 8px 0;
}

/* ── Bar chart rows ───────────────────────────────────────────── */
/* Each row is a pill that wraps the text; bar-fill is the proportional */
/* highlight behind the label.                                          */

.bar-list {
  display: flex;
  flex-direction: column;
  gap: 0; /* gap is implicit via .bar-row's vertical padding */
}

/* Outer hit area — extended above/below the visible card so neighbouring
   rows' hit areas touch (no dead zone in the gap → no hover flicker).     */
.bar-row {
  --hermes: 243, 112, 33;
  position: relative;
  padding: 4px 0;
  cursor: pointer;
  transition:
    opacity 0.25s ease,
    transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}

/* Visible card — the actual rounded rectangle that wraps the text. */
.bar-card {
  position: relative;
  height: 28px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.55);
  border: 1px solid rgba(var(--fg-rgb), 0.08);
  overflow: hidden;
  transition: border-color 0.25s, box-shadow 0.25s;
}

/* Dim every bar across BOTH lists (命均 + 时长) when any bar is hovered,
   except the one being hovered. :not(:hover) prevents the hovered row from
   being matched by this higher-specificity rule.                          */
.strip-body:has(.bar-row:hover) .bar-row:not(:hover) {
  opacity: 0.4;
}

.bar-row:hover .bar-card {
  border-color: rgba(var(--hermes), 0.85);
  box-shadow:
    0 0 0 1px rgba(var(--hermes), 0.4),
    0 4px 18px rgba(var(--hermes), 0.45);
}

/* Push neighbours apart via transform — no reflow, no cursor-edge bounce. */
.bar-row:has(+ .bar-row:hover) {
  transform: translateY(-4px);
}
.bar-row:hover + .bar-row {
  transform: translateY(4px);
}

.bar-fill {
  position: absolute;
  top: 0;
  left: 0;
  bottom: 0;
  background: linear-gradient(
    90deg,
    rgba(var(--fg-rgb), 0.4) 0%,
    rgba(var(--fg-rgb), 0.26) 100%
  );
  transition:
    width 0.5s cubic-bezier(0.4, 0, 0.2, 1),
    background 0.25s;
}

.bar-row:hover .bar-fill {
  background: linear-gradient(
    90deg,
    rgba(var(--hermes), 0.95) 0%,
    rgba(var(--hermes), 0.55) 100%
  );
}

.bar-label {
  position: relative;
  height: 100%;
  display: grid;
  grid-template-columns: 16px 1fr auto;
  gap: 8px;
  align-items: center;
  padding: 0 13px;
  font-size: 12px;
  color: rgb(var(--fg-rgb));
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
  letter-spacing: 0.3px;
  z-index: 1;
  pointer-events: none;
}

.bar-rank {
  color: rgba(var(--fg-rgb), 0.55);
  font-variant-numeric: tabular-nums;
  text-align: right;
  font-weight: 600;
}

.bar-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  transition: font-weight 0.2s;
}

.bar-row:hover .bar-name {
  font-weight: 700;
}

.bar-value {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

/* ── Below section — gradient to black + group invite link ────── */

.below-section {
  position: relative;
  z-index: 1;
  flex: 1 0 auto;
  width: 100%;
  padding: 56px 24px 48px;
  flex-direction: column;
  gap: 24px;
  background: linear-gradient(
    180deg,
    rgb(var(--bg-rgb)) 0%,
    #000 55%,
    #000 100%
  );
  display: flex;
  align-items: center;
  justify-content: flex-start;
  text-align: center;
  box-sizing: border-box;
}

.overall-card {
  width: min(100%, 980px);
  flex: 0 0 auto;
  flex-direction: column;
  align-items: stretch;
  gap: 14px;
  padding: 22px 28px;
}

.overall-head {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  text-align: left;
  gap: 4px;
}

.overall-list {
  display: flex;
  flex-direction: column;
}

.overall-list:has(.bar-row:hover) .bar-row:not(:hover) {
  opacity: 0.4;
}

.overall-bar-label {
  grid-template-columns: 18px 1fr auto auto;
}

.bar-matches {
  font-size: 11px;
  color: rgba(var(--fg-rgb), 0.55);
  font-variant-numeric: tabular-nums;
}

.below-cards {
  display: flex;
  align-items: stretch;
  justify-content: center;
  gap: 18px;
  width: min(100%, 980px);
  flex-shrink: 0;
}

.below-card {
  display: flex;
  align-items: center;
  gap: 26px;
  padding: 22px 30px 22px 22px;
  border: 1px solid rgba(var(--fg-rgb), 0.1);
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  box-sizing: border-box;
}

.community-card {
  flex: 1 1 560px;
  max-width: 560px;
}

.mod-card {
  flex: 0 1 380px;
  padding-left: 26px;
}

.below-qr {
  width: 120px;
  height: auto;
  border-radius: 8px;
  flex-shrink: 0;
  display: block;
}

.below-copy {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  text-align: left;
  gap: 4px;
}

.below-meta {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 4px;
  color: rgba(var(--fg-rgb), 0.38);
}

.below-title {
  color: rgb(var(--fg-rgb));
  font-size: 17px;
  font-weight: 700;
  letter-spacing: 1.5px;
  margin-top: 2px;
}

.below-sub {
  color: rgba(var(--fg-rgb), 0.48);
  font-size: 11px;
  letter-spacing: 0.6px;
  margin-top: 6px;
}

.below-link {
  margin-top: 2px;
  color: rgba(243, 112, 33, 0.95);
  font-size: 12px;
  letter-spacing: 0.4px;
  text-decoration: none;
  border-bottom: 1px dashed rgba(243, 112, 33, 0.5);
  padding-bottom: 1px;
  transition: color 0.2s, border-color 0.2s;
}

.below-link:hover {
  color: rgb(243, 112, 33);
  border-bottom-color: rgb(243, 112, 33);
}

.mod-mark {
  width: 84px;
  height: 84px;
  border-radius: 8px;
  border: 1px solid rgba(243, 112, 33, 0.45);
  background:
    linear-gradient(135deg, rgba(243, 112, 33, 0.28), rgba(243, 112, 33, 0.05)),
    rgba(0, 0, 0, 0.38);
  color: rgba(var(--fg-rgb), 0.92);
  display: grid;
  place-items: center;
  font-size: 18px;
  font-weight: 800;
  letter-spacing: 2px;
  flex-shrink: 0;
  box-shadow: inset 0 0 18px rgba(243, 112, 33, 0.18);
}

.mod-links {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 8px;
  width: 100%;
}

.mod-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  min-width: 220px;
  padding: 9px 12px;
  border: 1px solid rgba(var(--fg-rgb), 0.1);
  border-radius: 7px;
  background: rgba(var(--fg-rgb), 0.055);
  color: rgba(var(--fg-rgb), 0.9);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.5px;
  text-decoration: none;
  box-sizing: border-box;
  transition: border-color 0.2s, background 0.2s, color 0.2s;
}

.mod-link:hover {
  border-color: rgba(243, 112, 33, 0.7);
  background: rgba(243, 112, 33, 0.14);
  color: rgb(var(--fg-rgb));
}

.mod-link-arrow {
  color: rgba(243, 112, 33, 0.95);
  font-size: 13px;
  flex-shrink: 0;
}

@media (max-width: 900px) {
  .recommend-view {
    height: auto;
    min-height: 100vh;
    padding-top: 128px;
    overflow-y: visible;
  }

  .strip-row {
    overflow-x: auto;
    height: 580px;
    padding: 0 16px;
    scrollbar-width: none;
  }

  .strip-row::-webkit-scrollbar {
    display: none;
  }

  .strip {
    flex: 0 0 200px;
  }

  .strip:hover,
  .strip.is-active {
    flex-grow: 0;
    flex-basis: 360px;
  }

  .strip-body {
    margin-top: 14px;
    gap: 12px;
  }

  .below-section {
    padding: 40px 16px 36px;
    gap: 16px;
  }

  .below-cards {
    flex-direction: column;
    align-items: stretch;
    gap: 14px;
  }

  .below-card {
    flex-direction: column;
    gap: 18px;
    padding: 22px 22px 24px;
  }

  .overall-card {
    align-items: stretch;
    padding: 18px 14px;
    gap: 12px;
  }

  .overall-bar-label {
    grid-template-columns: 16px 1fr auto auto;
    gap: 6px;
    padding: 0 10px;
    font-size: 11px;
  }

  .community-card,
  .mod-card {
    flex: none;
    max-width: none;
    width: 100%;
  }

  .below-copy {
    align-items: center;
    text-align: center;
  }

  .below-qr {
    width: 120px;
  }

  .below-title {
    font-size: 16px;
  }

  .mod-links {
    align-items: stretch;
  }

  .mod-link {
    min-width: 0;
    width: 100%;
  }
}
</style>
