import { expect, test, type Page } from '@playwright/test'

const selected = (page: Page) => page.evaluate(() =>
  (window.__THREE_GAME_DIAGNOSTICS__!() as { selectedIds: string[] }).selectedIds)

async function checkKeys(page: Page) {
  const play = page.locator('#btn-play')
  const settings = page.locator('#hud-settings')
  const count = page.locator('#hud .seat[data-seat="0"] .cnt')
  await expect(page.locator('#btn-hint')).toBeEnabled()
  await page.waitForFunction(() => !(window.__THREE_GAME_DIAGNOSTICS__!() as { handDealing: boolean }).handDealing)
  await page.locator('#btn-hint').click()
  await expect(play).toBeEnabled()
  const initial = await selected(page)
  expect(initial.length).toBeGreaterThan(0)
  await page.locator('#btn-settings').click()
  await expect(settings).toBeVisible()
  // 方向键仍可调整滑块，关闭设置并不等于取消选牌。
  const volume = page.locator('#set-vol')
  const before = Number(await volume.inputValue())
  await volume.press('ArrowLeft')
  await expect(volume).toHaveValue(String(before - 1))
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  expect(await selected(page)).toEqual(initial)

  // 从鼠标打开设置，焦点回到 body，牌桌仍不能接收快捷键。
  await page.locator('#btn-settings').click()
  await expect(settings).toBeVisible()
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  const message = await page.locator('#hud-msg').innerText()
  await page.keyboard.press('Space')
  await page.keyboard.press('h')
  expect(await page.locator('#hud-msg').innerText()).toBe(message)
  await page.keyboard.down('Enter')
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await page.keyboard.down('Enter') // 长按时，关闭面板后仍有按键重复事件
  await page.keyboard.up('Enter')
  await page.keyboard.press('Shift+Enter')
  await expect(play).toBeEnabled()
  expect(await selected(page)).toEqual(initial)
  await expect(count).toHaveText('27')

  // 正常的 Esc、H 和 Enter 仍生效。
  await page.keyboard.press('Escape')
  expect(await selected(page)).toEqual([])
  await page.keyboard.press('h')
  await expect(play).toBeEnabled()
  const chosen = await selected(page)
  await page.keyboard.press('Enter')
  await expect(count).toHaveText(String(27 - chosen.length))
}

test('单机键盘操作不穿透设置，关闭后可继续出牌', async ({ page }) => {
  await page.goto('/')
  await page.locator('.menu-start').waitFor()
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.seed(5))
  await page.locator('.menu-start').click()
  await checkKeys(page)
})

test('四人联机设置保护手牌，关闭后才发送出牌', async ({ page, context }) => {
  const players = [page, ...await Promise.all([1, 2, 3].map(() => context.newPage()))]
  const actions: string[] = []
  await Promise.all(players.map(async (p, i) => {
    p.on('websocket', ws => {
      if (new URL(ws.url()).port !== '8787') return
      ws.on('framesent', frame => {
        const msg = JSON.parse(frame.payload.toString())
        if (msg.type === 'player_action') actions.push(msg.action.kind)
      })
    })
    await p.goto('/')
    await p.locator('.menu-online').click()
    await p.locator('#player-name').fill('键盘' + i)
  }))
  await page.locator('#btn-create').click()
  const code = page.locator('#room-code-display')
  await expect(code).toHaveText(/^\d{4}$/)
  const room = await code.innerText()
  await Promise.all(players.map(async (p, i) => {
    if (i) {
      await p.locator('#join-code').fill(room)
      await p.locator('#btn-join').click()
    }
    await p.locator('#seat-' + i).click()
    await expect(p.locator('#seat-' + i)).toHaveClass(/mine/)
  }))
  await expect(page.locator('.seat-slot.occupied')).toHaveCount(4)
  await page.locator('#btn-start').click()
  const turns = () => Promise.all(players.map(p => p.locator('#btn-hint').isEnabled()))
  await expect.poll(turns).toContain(true)
  const leader = players[(await turns()).indexOf(true)]
  await leader.bringToFront()
  await checkKeys(leader)
  // 下一家如果无牌可压可能自动过牌，只核对实际出牌次数。
  expect(actions.filter(action => action === 'play')).toHaveLength(1)
})
