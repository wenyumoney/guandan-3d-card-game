/**
 * 断线重连端到端测试：主动中断开发环境的 WS 连接（重连遮罩出现） →
 * 客户端自动重连 + 重新加入 + 自动接管原座位 → game_sync 恢复游戏。
 *
 * 运行：npx playwright test tests/online-reconnect.spec.ts
 */
import { test, expect } from '@playwright/test'

test('断线重连：保座时显示遮罩，重连恢复后可继续游戏', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  // 进入联机，建房，选座 0，开局
  await page.goto('/')
  await page.waitForFunction(() => (window as any).__READY__ === true)
  const helpClose = page.locator('.menu-help-close')
  if (await helpClose.isVisible().catch(() => false)) await helpClose.click()
  await page.locator('.menu-online').click()
  await page.locator('#player-name').fill('QA')
  await page.locator('#btn-create').click()
  await page.locator('#seat-0').click()
  await page.locator('#btn-start').click()
  // 等联机会话激活（顶部房间码出现 = OnlineSession 已注册连接监听）
  await expect(page.locator('#hud-room-code')).toHaveText(/房间 \d{4}/, { timeout: 15000 })

  // 强制掉线（dev 测试钩子）→ WS 关闭 → 重连遮罩出现
  await page.evaluate(() => (window as any).__TRANSPORT__?.forceDrop())
  await expect(page.locator('#hud-reconnect')).toBeVisible({ timeout: 8000 })
  await expect(page.locator('#hud-conn-status')).toBeVisible()
  await expect(page.locator('#btn-stop-reconnect')).toBeVisible()
  const settingsBlocked = () => page.locator('#btn-settings').evaluate(button => {
    const r = button.getBoundingClientRect()
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
    return !!top?.closest('#hud-reconnect') && !!button.closest('[inert]')
  })
  expect(await settingsBlocked()).toBe(true)

  // 客户端自动重连 + 重新加入 + 接管原座位 → 重连遮罩消失（回到已连接）
  await expect(page.locator('#hud-reconnect')).toBeHidden({ timeout: 15000 })
  await expect(page.locator('#hud-conn-status')).toBeHidden()

  expect(await settingsBlocked()).toBe(false)
  await page.locator('#btn-settings').click()
  await expect(page.locator('#btn-settings')).toHaveAttribute('aria-expanded','true')
  await page.keyboard.press('Escape')

  // 对局 UI 仍在（回合提示存在），无报错
  const turn = await page.locator('#hud-turn').textContent()
  expect(turn?.trim().length).toBeGreaterThan(0)
  // 恢复后连接角标保持隐藏
  await expect(page.locator('#hud-conn-status')).toBeHidden()
  expect(errors.filter((e) => !e.includes('favicon'))).toEqual([])
})

// 刷新时不自动抢位。玩家选择恢复后才发送 join_room，主动离开会清掉这个入口。
for (const [width,height] of [[1280,720],[568,320],[390,844]] as const) {
  const touch = width < 800
  test.describe(`原页回座 ${width} × ${height}`, () => {
    test.use({ viewport: {width,height}, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1 })
    test('快捷入口可点、留在原座、主动离桌后移除', async ({page}, info) => {
      const errors: string[] = []
      const ids: string[] = []
      const joins: { code: string; authenticated: boolean }[] = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('websocket', ws => {
        if (new URL(ws.url()).port !== '8787') return
        ws.on('framesent', frame => {
          const msg = JSON.parse(frame.payload.toString())
          if (msg.type === 'join_room') joins.push({code: msg.roomCode, authenticated: !!msg.resumeToken})
        })
        ws.on('framereceived', frame => {
          const msg = JSON.parse(frame.payload.toString())
          if (msg.type === 'room_created' || msg.type === 'game_sync') ids.push(msg.playerId)
        })
      })
      const press = (selector: string) => touch ? page.locator(selector).tap() : page.locator(selector).click()
      const shortcut = page.locator('#front-rejoin')
      await page.goto('/')
      await page.locator('.menu-online').waitFor()
      await expect(shortcut).toHaveCount(0)
      await press('.menu-online')
      await press('#btn-create')
      await press('#seat-0')
      await press('#btn-start')
      const label = page.locator('#hud-room-code')
      await expect(label).toHaveText(/房间 \d{4}/)
      const code = (await label.innerText()).slice(-4)
      await page.reload()
      await expect(shortcut).toHaveText('回到 ' + code + ' 桌')
      await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__ &&
        (window.__THREE_GAME_DIAGNOSTICS__() as {avatars:{loaded:boolean}}).avatars.loaded)
      await expect(page.locator('#menu')).toHaveClass(/live/)
      expect(joins).toEqual([])
      expect(ids).toHaveLength(1)
      expect(new URL(page.url()).search).toBe('')
      expect(await shortcut.evaluate(button => {
        const rect = button.getBoundingClientRect()
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        return button.contains(hit) && rect.width >= 40 && rect.height >= 40 &&
          rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
      })).toBe(true)
      await page.screenshot({path:info.outputPath('shortcut-'+width+'.png')})
      if (width === 568) {
        await press('.menu-gallery-btn')
        await expect(shortcut).toBeHidden()
        await press('.gallery-close')
        await expect(shortcut).toBeVisible()
      }
      await press('#front-rejoin')
      await expect(label).toHaveText('房间 ' + code)
      await expect(shortcut).toHaveCount(0)
      expect(joins).toEqual([{code,authenticated:true}])
      expect(ids).toHaveLength(2)
      expect(ids[0]).toBe(ids[1])
      await press('#btn-settings')
      page.once('dialog', async dialog => { await dialog.accept() })
      await press('#btn-leave-table')
      await expect(page.locator('.menu-online')).toBeVisible()
      await expect(shortcut).toHaveCount(0)
      expect(await page.evaluate(c => sessionStorage.getItem('guandan-resume-'+c) === null, code)).toBe(true)
      expect(errors).toEqual([])
    })
  })
}

// 模拟切前台后旧套接字仍然 OPEN，但对端消息已无法到达。使用本机实际 WS 服务。
test('前台探测无回应时保留凭证，等待座位快照，连续唤醒只重连一次', async ({page}) => {
  const events: string[] = []
  let links = 0, silent = false, code = '', id = ''
  let answer: (() => void) | undefined
  let synced = false
  await page.routeWebSocket(/:8787(?:\/|$)/, client => {
    const server = client.connectToServer()
    const index = ++links
    client.onMessage(payload => {
      const msg = JSON.parse(payload.toString())
      if (msg.type === 'ping' || msg.type === 'leave_room') events.push(msg.type)
      if (msg.type === 'join_room') events.push(msg.roomCode === code && msg.resumeToken ? 'resume' : 'join')
      if (index !== 1 || !silent) server.send(payload)
    })
    server.onMessage(payload => {
      if (index === 1 && silent) return
      const msg = JSON.parse(payload.toString())
      if (msg.type === 'room_created') { id = msg.playerId; code = msg.roomCode }
      if (msg.type === 'pong') events.push('pong')
      if (msg.type === 'game_sync') {
        synced = msg.playerId === id && msg.localSeat === 0 && msg.roomCode === code
        answer = () => client.send(payload)
      } else client.send(payload)
    })
  })
  await page.goto('/')
  for (const sel of ['.menu-online','#btn-create','#seat-0','#btn-start']) await page.locator(sel).click()
  const overlay = page.locator('#hud-reconnect')
  await expect(page.locator('#hud-room-code')).toHaveText(/房间 \d{4}/)
  const foreground = () => page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('online'))
  })
  await foreground()
  await expect.poll(() => events).toEqual(['ping','pong'])
  await expect(overlay).toBeHidden()
  silent = true
  await foreground()
  await expect(overlay).toBeVisible({timeout:5000})
  await expect(overlay).toContainText(code)
  await expect.poll(() => synced).toBe(true)
  await expect(overlay).toBeVisible()
  await expect(page.locator('#btn-hint')).toBeDisabled()
  expect(links).toBe(2)
  expect(events).toEqual(['ping','pong','ping','resume'])
  answer!()
  await expect(overlay).toBeHidden()
  await expect(page.locator('#hud-room-code')).toHaveText('房间 ' + code)
  await expect(page.locator('#hud-turn')).not.toContainText('恢复')
})
