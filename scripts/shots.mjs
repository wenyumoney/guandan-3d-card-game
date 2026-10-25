// 视觉与体检截图：菜单 / 对局 / 移动端横屏
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

mkdirSync('docs/shots', { recursive: true })
const browser = await chromium.launch({ executablePath: 'D:/playwright-browsers/chromium-1228/chrome-win64/chrome.exe' })

async function shoot(page, tag) {
  const d = await page.evaluate(() => {
    const g = window.__THREE_GAME_DIAGNOSTICS__?.()
    if (!g) return null
    return {
      fps: Math.round(g.fps), quality: g.quality, avatars: g.avatars, handDealing: g.handDealing,
      hand: g.layout?.hand, handCard: g.layout?.handCard, played: g.layout?.played,
      handCount: g.handCount, current: g.current, turnText: document.querySelector('#hud-turn')?.textContent,
      banner: document.querySelector('#hud-banner')?.textContent, msg: document.querySelector('#hud-msg')?.textContent,
      errors: g.errors,
    }
  })
  console.log(tag, JSON.stringify(d))
  await page.screenshot({ path: `docs/shots/${tag}.png` })
}

// 桌面
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  page.on('console', (m) => { if (m.type() === 'error') console.log('[console error]', m.text()) })
  await page.goto('http://127.0.0.1:5173/')
  await page.waitForFunction(() => window.__READY__ === true)
  await page.waitForTimeout(700)
  const hc = page.locator('.menu-help-close')
  if (await hc.isVisible().catch(() => false)) await hc.click()
  await page.waitForTimeout(300)
  await shoot(page, 'v2-menu')
  await page.locator('.menu-start').click()
  await page.waitForTimeout(2200)
  await shoot(page, 'v2-deal')
  await page.waitForTimeout(5000)
  await shoot(page, 'v2-play-5s')
  await page.waitForTimeout(8000)
  await shoot(page, 'v2-play-13s')
  await page.close()
}

// 移动端横屏（华为尺寸）
{
  const page = await browser.newPage({ viewport: { width: 906, height: 420 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
  page.on('pageerror', (e) => console.log('[m pageerror]', e.message))
  await page.goto('http://127.0.0.1:5173/')
  await page.waitForFunction(() => window.__READY__ === true)
  await page.waitForTimeout(700)
  const hc = page.locator('.menu-help-close')
  if (await hc.isVisible().catch(() => false)) await hc.click()
  await page.waitForTimeout(300)
  await shoot(page, 'v2-mobile-menu')
  await page.locator('.menu-start').click()
  await page.waitForTimeout(5000)
  await shoot(page, 'v2-mobile-game')
  await page.close()
}

await browser.close()
