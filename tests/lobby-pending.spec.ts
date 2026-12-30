import { expect, test } from '@playwright/test'

test('邀请和手动加入均等待房间回执，拒绝后可重试，等待时可返回', async ({ page }) => {
  const sent: string[] = []
  let reject!: () => void
  await page.routeWebSocket(url => url.port === '8787', socket => {
    reject = () => socket.send(JSON.stringify({type: 'error', message: '房间已满'}))
    socket.onMessage(frame => sent.push(JSON.parse(frame.toString()).type))
  })
  await page.goto('/?room=3412')
  const join = page.locator('#btn-join')
  const create = page.locator('#btn-create')
  await expect.poll(() => sent).toEqual(['join_room'])
  await expect(join).toBeDisabled()
  await expect(create).toBeDisabled()
  reject()
  await expect(page.locator('#lobby-status')).toContainText('房间已满')
  await expect(page.locator('#join-code')).toHaveValue('3412')
  await join.click()
  await expect.poll(() => sent).toEqual(['join_room', 'join_room'])
  // 回执迟于旧版的 400ms 按钮动画，手动触发的重复事件也不能再发一次。
  await page.waitForTimeout(600)
  await expect(join).toBeDisabled()
  await expect(create).toBeDisabled()
  await create.dispatchEvent('click')
  await join.dispatchEvent('click')
  await page.locator('#btn-back').click()
  await expect(page.locator('.menu-online')).toBeVisible()
  await expect.poll(() => sent).toEqual(['join_room', 'join_room', 'leave_room'])
})

test('无效邀请不会连接，建房无回执或断线后仍能重新创建真实房间', async ({ page }) => {
  await page.clock.install()
  let attempts = 0
  const sent: string[] = []
  await page.routeWebSocket(url => url.port === '8787', socket => {
    const attempt = ++attempts
    if (attempt >= 3) { socket.connectToServer(); return }
    socket.onMessage(frame => {
      sent.push(JSON.parse(frame.toString()).type)
      if (attempt === 2) void socket.close({code: 4010, reason: '测试断线'})
    })
  })
  await page.goto('/?room=invalid')
  await expect(page.locator('#lobby-status')).toContainText('4 位数字')
  expect(attempts).toBe(0)
  const create = page.locator('#btn-create')
  await create.click()
  await expect.poll(() => sent).toEqual(['create_room'])
  await page.clock.fastForward(16_000)
  await expect(page.locator('#lobby-status')).toContainText('超时')
  await expect.poll(() => sent).toEqual(['create_room', 'leave_room'])
  await create.click()
  await expect(page.locator('#lobby-status')).toContainText('已断开')
  await create.click()
  await expect(page.locator('#room-code-display')).toHaveText(/^\d{4}$/)
  expect(attempts).toBe(3)
  await page.clock.fastForward(16_000)
  await page.locator('#seat-0').click()
  await expect(page.locator('#seat-0')).toHaveClass(/mine/)
  await page.locator('#btn-leave').click()
})
