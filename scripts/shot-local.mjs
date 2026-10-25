// 本地视觉抽查：菜单 → 开局 → 3s 牌桌（看形象材质/接触阴影/菜单按钮对比度）
// 用法: node scripts/shot-local.mjs [url] [outDir]
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

const URL = process.argv[2] ?? 'http://127.0.0.1:5173/'
const OUT = process.argv[3] ?? 'docs/shots/local'
mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch({
  headless: true,
  executablePath: 'D:/playwright-browsers/chromium-1228/chrome-win64/chrome.exe',
})
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.on('pageerror', (e) => console.log('[pageerror]', String(e)))

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60_000 })
await page.waitForFunction(() => window.__READY__ === true, undefined, { timeout: 60_000 })
await page.waitForTimeout(1200)
// 首次进游戏会自动弹玩法说明（localStorage 标记），先关掉再看菜单
if (await page.locator('#menu .menu-help.show').count()) {
  await page.screenshot({ path: `${OUT}/help-firstrun.png` })
  await page.locator('#menu .menu-help-close').click()
  await page.waitForTimeout(300)
}
await page.screenshot({ path: `${OUT}/menu.png` })

await page.locator('#menu .menu-start').click()
await page.waitForTimeout(3500)
await page.screenshot({ path: `${OUT}/table.png` })

const info = await page.evaluate(() => ({
  avatarSeats: document.querySelectorAll('#hud .seat').length,
  topbar: document.querySelector('#hud .topbar')?.getBoundingClientRect().width ?? 0,
  diag: typeof window.__THREE_GAME_DIAGNOSTICS__,
}))
console.log(JSON.stringify(info))
await browser.close()
