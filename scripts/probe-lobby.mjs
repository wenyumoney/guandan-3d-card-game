// 联机大厅连接诊断：打印 WS 状态、徽章文本、页面报错
import { chromium } from '@playwright/test'

const browser = await chromium.launch({ executablePath: 'D:/playwright-browsers/chromium-1228/chrome-win64/chrome.exe' })
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
page.on('console', (m) => console.log(`[console:${m.type()}]`, m.text()))
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
page.on('websocket', (ws) => {
  console.log('[ws open]', ws.url())
  ws.on('close', () => console.log('[ws close]', ws.url()))
  ws.on('socketerror', (e) => console.log('[ws error]', ws.url(), String(e)))
})

await page.goto('http://127.0.0.1:5173/')
await page.waitForFunction(() => window.__READY__ === true)
const help = page.locator('.menu-help-close')
if (await help.isVisible().catch(() => false)) await help.click()
await page.locator('.menu-online').click()
console.log('badge before:', await page.locator('#lobby-conn').textContent())
await page.locator('#btn-create').click()
for (let i = 0; i < 10; i++) {
  await page.waitForTimeout(500)
  const badge = await page.locator('#lobby-conn').textContent().catch(() => '<none>')
  const status = await page.locator('#lobby-status').textContent().catch(() => '<none>')
  const conn = await page.evaluate(() => {
    const t = window.__TRANSPORT__
    return t ? { hasWs: !!t.ws, state: t.ws?.readyState, url: t.url, reconnectDelay: t.reconnectDelay } : null
  })
  console.log(`t=${(i + 1) * 0.5}s badge=${badge} status=${status} transport=${JSON.stringify(conn)}`)
}
await browser.close()
