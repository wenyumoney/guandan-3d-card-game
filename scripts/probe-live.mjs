// 线上站点体检：加载时序、控制台错误、首屏/开局截图、HUD 状态
// 用法: node scripts/probe-live.mjs [url] [outDir]
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

const URL = process.argv[2] ?? 'https://guandan3d.top/'
const OUT = process.argv[3] ?? 'docs/shots/live'
mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch({
  headless: true,
  executablePath: 'D:/playwright-browsers/chromium-1228/chrome-win64/chrome.exe',
})
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })

const consoleErrors = []
const pageErrors = []
const failedReqs = []
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
page.on('pageerror', (e) => pageErrors.push(String(e)))
page.on('requestfailed', (r) => failedReqs.push(`${r.url()} :: ${r.failure()?.errorText}`))

const t0 = Date.now()
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60_000 })
const tDom = Date.now() - t0
await page.waitForFunction(() => window.__READY__ === true, undefined, { timeout: 60_000 }).catch(() => {})
const tReady = Date.now() - t0
await page.waitForTimeout(2500)

const nav = await page.evaluate(() => {
  const n = performance.getEntriesByType('navigation')[0]
  const res = performance.getEntriesByType('resource').map((r) => ({
    name: r.name.split('/').pop(),
    ttfb: Math.round(r.responseStart),
    dur: Math.round(r.duration),
    bytes: r.transferSize,
    enc: r.encodedBodySize,
    dec: r.decodedBodySize,
  }))
  return {
    dcl: Math.round(n.domContentLoadedEventEnd),
    load: Math.round(n.loadEventEnd),
    resources: res,
  }
})

const shot1 = `${OUT}/live-01-menu.png`
await page.screenshot({ path: shot1, timeout: 30_000 })

// 诊断（dev 才有）或退化为 DOM 状态
const state = await page.evaluate(() => ({
  diag: typeof window.__THREE_GAME_DIAGNOSTICS__ === 'function' ? window.__THREE_GAME_DIAGNOSTICS__() : null,
  text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 240),
}))

// 开局：点「开始游戏」
let started = false
try {
  await page.getByRole('button', { name: '开始游戏' }).click({ timeout: 8000 })
  started = true
} catch (e) {
  // 退化为文本匹配
  try { await page.getByText('开始游戏').first().click({ timeout: 5000 }); started = true } catch { /* 忽略 */ }
}
await page.waitForTimeout(3500)
const shot2 = `${OUT}/live-02-deal.png`
await page.screenshot({ path: shot2, timeout: 30_000 })

const after = await page.evaluate(() => ({
  diag: typeof window.__THREE_GAME_DIAGNOSTICS__ === 'function' ? window.__THREE_GAME_DIAGNOSTICS__() : null,
  text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 300),
  canvas: (() => { const c = document.querySelector('canvas'); return c ? { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight } : null })(),
  fpsProbe: 0,
}))

// 采样 2 秒绘制帧（用页面自身 rAF）
const fpsSample = await page.evaluate(() => new Promise((res) => {
  let n = 0
  const t = performance.now()
  const step = () => { n++; if (performance.now() - t < 2000) requestAnimationFrame(step); else res(+(n / ((performance.now() - t) / 1000)).toFixed(1)) }
  requestAnimationFrame(step)
}))

console.log(JSON.stringify({
  url: URL,
  tDom, tReady,
  nav,
  started,
  state,
  after,
  fpsSample,
  consoleErrors, pageErrors, failedReqs,
  shots: [shot1, shot2],
}, null, 2))

await browser.close()
