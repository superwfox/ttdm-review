// 服务端渲染单泰坦排行榜卡（命均 TOP / 时长 TOP 两列），输出 PNG。
// 手写 SVG → resvg-wasm 光栅化。配色 / 布局对齐 KAMI 机器人里的 Java CardRenderer。
// 中文渲染依赖一份 CJK 字体：放在 R2 的 fonts/card.ttf（TTF/OTF；可自行子集化以减小体积）。

import { Resvg, initWasm } from '@resvg/resvg-wasm'
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm'

const W = 720
const PAD = 32
const ARC = 12
const TOP = 152
const ROW_H = 28
const ROW_GAP = 8
const STEP = ROW_H + ROW_GAP
const TOP_N = 10
const NAME_MAX_CHARS = 14

const TITAN_CN = {
  legion: '军团', ronin: '浪人', northstar: '北极星',
  scorch: '烈焰', tone: '强力', monarch: '帝王', ion: '离子'
}

let wasmReady
async function ensureWasm() {
  if (!wasmReady) wasmReady = initWasm(resvgWasm)
  await wasmReady
}

let fontCache
async function loadFont(env) {
  if (fontCache) return fontCache
  const obj = await env.CARDS.get('fonts/card.ttf')
  if (!obj) throw new Error('缺少渲染字体：请上传 CJK 字体到 R2 fonts/card.ttf')
  fontCache = new Uint8Array(await obj.arrayBuffer())
  return fontCache
}

async function fetchDataUri(url) {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const buf = new Uint8Array(await res.arrayBuffer())
    let bin = ''
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i])
    return 'data:image/png;base64,' + btoa(bin)
  } catch {
    return null
  }
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function displayName(r) {
  const name = r.player_name || ''
  const nick = r.nickname
  let s = (nick && nick !== name) ? `${nick}（${name}）` : name
  if (s.length > NAME_MAX_CHARS) s = s.slice(0, NAME_MAX_CHARS - 1) + '…'
  return s
}

function fmtInt(v) {
  return Math.round(v).toLocaleString('en-US')
}

function fmtDuration(seconds) {
  if (seconds < 0) return '—'
  const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}h${m}m` : `${m}m${s % 60}s`
}

function column(x, colW, title, rows, isTime) {
  const parts = [`<text x="${x}" y="138" font-size="12" fill="#DCD7C9" fill-opacity="0.6">${esc(title)}</text>`]
  if (!rows || rows.length === 0) {
    parts.push(`<text x="${x + colW / 2}" y="178" font-size="13" fill="#DCD7C9" fill-opacity="0.45" text-anchor="middle">敬请期待</text>`)
    return parts.join('')
  }
  const max = Math.max(1, rows[0].value)
  const count = Math.min(TOP_N, rows.length)
  for (let i = 0; i < count; i++) {
    const r = rows[i]
    const y = TOP + i * STEP
    const baseline = y + ROW_H / 2 + 4
    const fillW = Math.max(0.03, Math.min(1, r.value / max)) * colW
    const rank = r.rank || (i + 1)
    const valText = isTime ? fmtDuration(r.value) : fmtInt(r.value)
    parts.push(
      `<rect x="${x}" y="${y}" width="${colW}" height="${ROW_H}" rx="6" fill="#2C3639" fill-opacity="0.55"/>`,
      `<rect x="${x}" y="${y}" width="${fillW.toFixed(1)}" height="${ROW_H}" rx="6" fill="url(#fill)"/>`,
      `<text x="${x + 14}" y="${baseline}" font-size="12" font-weight="bold" fill="#DCD7C9" fill-opacity="0.55">${rank}</text>`,
      `<text x="${x + colW - 12}" y="${baseline}" font-size="12" font-weight="bold" fill="#DCD7C9" text-anchor="end">${esc(valText)}</text>`,
      `<text x="${x + 34}" y="${baseline}" font-size="12" fill="#DCD7C9">${esc(displayName(r))}</text>`
    )
  }
  return parts.join('')
}

function buildSvg(titan, avgRows, playRows, bannerUri, iconUri) {
  const cntA = avgRows ? Math.min(TOP_N, avgRows.length) : 0
  const cntB = playRows ? Math.min(TOP_N, playRows.length) : 0
  const rows = Math.max(2, Math.max(cntA, cntB))
  const H = TOP + rows * STEP + 16

  const bannerW = Math.round(H * 1.5) // banner 原始约 1536x1024 (3:2)
  const bannerX = W - bannerW
  const gap = 24
  const colW = (W - 2 * PAD - gap) / 2
  const name = TITAN_CN[titan] || titan

  const bannerLayer = bannerUri
    ? `<g clip-path="url(#card)"><image x="${bannerX}" y="0" width="${bannerW}" height="${H}" `
      + `href="${bannerUri}" mask="url(#bfade)" opacity="0.30"/></g>`
    : ''
  const iconLayer = iconUri
    ? `<image x="${PAD}" y="30" width="52" height="52" href="${iconUri}" clip-path="url(#ic)"/>`
    : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="card">
<defs>
  <clipPath id="card"><rect x="0" y="0" width="${W}" height="${H}" rx="${ARC}"/></clipPath>
  <clipPath id="ic"><rect x="${PAD}" y="30" width="52" height="52" rx="8"/></clipPath>
  <linearGradient id="bgrad" gradientUnits="userSpaceOnUse" x1="${bannerX}" y1="0" x2="${W}" y2="0">
    <stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/>
  </linearGradient>
  <mask id="bfade"><rect x="${bannerX}" y="0" width="${bannerW}" height="${H}" fill="url(#bgrad)"/></mask>
  <linearGradient id="fill" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#DCD7C9" stop-opacity="0.40"/>
    <stop offset="1" stop-color="#DCD7C9" stop-opacity="0.26"/>
  </linearGradient>
</defs>
<rect x="0" y="0" width="${W}" height="${H}" rx="${ARC}" fill="#3F4E4F"/>
${bannerLayer}
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="${ARC}" fill="none" stroke="#A27B5C" stroke-opacity="0.35"/>
${iconLayer}
<text x="${PAD + 52 + 14}" y="66" font-size="30" font-weight="bold" fill="#DCD7C9">${esc(name)}</text>
<text x="${PAD + 52 + 14}" y="88" font-size="13" fill="#DCD7C9" fill-opacity="0.5">命均 &amp; 时长排行榜</text>
${column(PAD, colW, '命均 TOP', avgRows, false)}
${column(PAD + colW + gap, colW, '时长 TOP', playRows, true)}
</svg>`
}

/** 渲染单泰坦排行榜卡，返回 PNG 字节（Uint8Array）。 */
export async function renderLeaderboardCard(env, origin, titan, avgRows, playRows) {
  await ensureWasm()
  const font = await loadFont(env)
  const banner = await fetchDataUri(`${origin}/titans/${titan}_b.png`)
  const icon = await fetchDataUri(`${origin}/titans/${titan}_s.png`)
  const svg = buildSvg(titan, avgRows, playRows, banner, icon)
  const r = new Resvg(svg, {
    font: { fontBuffers: [font], defaultFontFamily: 'card', loadSystemFonts: false },
    // 2 倍 DPI 光栅化：布局坐标不变，输出像素翻倍，文字/矢量更锐（视网膜清晰度）
    fitTo: { mode: 'zoom', value: 2 }
  })
  return r.render().asPng()
}
