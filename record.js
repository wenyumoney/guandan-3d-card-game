import { chromium } from '@playwright/test'
import fs from 'fs'

const OUT = 'D:/guandan-video/footage'
const EXE = 'D:/playwright-browsers/chromium-1228/chrome-win64/chrome.exe'
fs.mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch({ headless: false, executablePath: EXE })
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  recordVideo: { dir: OUT, size: { width: 1920, height: 1080 } },
})
const page = await context.newPage()
const errors = []
page.on('pageerror', e => errors.push(e.message))

const diag = () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.() ?? null)

async function waitHumanTurn() {
  await page.waitForFunction(() => {
    const g = window.__THREE_GAME_DIAGNOSTICS__?.()
    return g ? (g.state.current === 0 || g.state.over === true) : false
  }, undefined, { timeout: 30000 }).catch(() => {})
}

async function playRound() {
  let turns = 0
  while (turns < 150) {
    const d = await diag()
    if (!d || d.state.over) break
    if (d.state.current === 0) {
      const hint = page.locator('#btn-hint')
      if (await hint.isVisible().catch(() => false)) { await hint.click().catch(() => {}); await page.waitForTimeout(400) }
      const play = page.locator('#btn-play')
      if (await play.isVisible().catch(() => false) && (await play.getAttribute('disabled')) === null) {
        await play.click().catch(() => {}); await page.waitForTimeout(700)
      }
      const d2 = await diag()
      if (d2?.state?.current === 0) {
        const pass = page.locator('#btn-pass')
        if (await pass.isVisible().catch(() => false) && (await pass.getAttribute('disabled')) === null) {
          await pass.click().catch(() => {}); await page.waitForTimeout(600)
        }
      }
      turns++
    }
    await waitHumanTurn()
  }
  return turns
}

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' })
await page.waitForFunction(() => window.__READY__ === true, undefined, { timeout: 25000 })
await page.waitForTimeout(2500) // 录菜单

const help = page.locator('.menu-help-close')
if (await help.isVisible().catch(() => false)) await help.click().catch(() => {})

await page.locator('.menu-start').click()
await page.waitForTimeout(2500)

const qHigh = page.locator('.topbar button[data-q="high"]')
if (await qHigh.isVisible().catch(() => false)) { await qHigh.click(); await page.waitForTimeout(500) }

const t1 = await playRound()
await page.waitForTimeout(3500)

const replay = page.locator('#btn-replay')
if (await replay.isVisible().catch(() => false)) { await replay.click().catch(() => {}); await page.waitForTimeout(2500) }

const t2 = await playRound()
await page.waitForTimeout(3500)

console.log('rounds:', t1, t2)
await context.close()
await browser.close()
console.log('RECORD DONE. pageerrors=', errors.filter(e => !e.includes('favicon')).length)
