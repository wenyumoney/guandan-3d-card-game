import { expect, test } from '@playwright/test'
import { prepareRound } from '../src/core/scoring'

interface ReturnState {
  state: { phase: string; counts: number[] }
  layout: { hitPoints: Array<{ id: string; x: number; y: number }> }
  handDealing: boolean
  selectedIds: string[]
  transfers: { position: number[]; scale: number }[]
}

for (const [width, height] of [[1280, 720], [568, 320]] as const) {
  const mobile = width < 800
  test.describe(`进贡后的第 28 张牌 · ${width}`, () => {
    test.use({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 })
    test('只能还原手牌中的一张合法牌，确认后四家各 27 张', async ({ page }, info) => {
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', msg => {
        if (/GL_INVALID|INVALID_OPERATION|out of bounds|not big enough|Shader Error/i.test(msg.text())) errors.push(msg.text())
      })
      const press = (selector: string) => mobile ? page.locator(selector).tap() : page.locator(selector).click()
      const choose = ({x, y}: { x: number; y: number }) => mobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
      const current = () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!() as ReturnState)
      const ref = prepareRound(5, '3', [0, 1, 3, 2], 0)
      await page.goto('/')
      await page.waitForFunction(() => window.__READY__)
      await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__!.setState('tribute-return'))
      await press('.menu-start')
      const guide = page.locator('#return-guide')
      const submit = page.locator('#btn-play')
      await expect(guide).toHaveText('选一张不超过 10 的非级牌还给队友')
      await expect(guide).toBeVisible()
      await expect(page.locator('#return-received')).toHaveText('队友进贡给你 大王')
      await expect(page.locator('#tribute-log')).toBeEmpty()
      await expect(submit).toHaveText('还贡')
      await expect(submit).toBeDisabled()
      const before = await current()
      expect(before.handDealing).toBe(false)
      expect(before.state).toMatchObject({ phase: 'return', counts: [28, 27, 26, 27] })
      expect(before.layout.hitPoints.map(p => p.id).sort()).toEqual(ref.pending!.choices.map(c => c.id).sort())
      expect(before.layout.hitPoints.some(p => p.id === ref.tribute!.transfers[0].card.id)).toBe(false)
      await choose(before.layout.hitPoints[0])
      await expect(submit).toBeEnabled()
      if (!mobile) {
        await page.keyboard.press('Escape')
        await expect(submit).toBeDisabled()
        await page.keyboard.press('Enter')
        expect((await current()).selectedIds).toEqual([])
        await expect(guide).toBeVisible()
        await choose((await current()).layout.hitPoints[0])
        await expect(submit).toBeEnabled()
      }
      await choose((await current()).layout.hitPoints.at(-1)!)
      await expect(guide).toHaveText(/只能还一张/)
      await expect(submit).toBeDisabled()
      await press('#btn-clear')
      await press('#btn-sort')
      await expect(guide).toHaveText(/非级牌/)
      await expect.poll(async () => (await current()).layout.hitPoints.map(p => p.id).sort())
        .toEqual(ref.pending!.choices.map(c => c.id).sort())
      const card = (await current()).layout.hitPoints[0]
      await choose(card)
      await expect(submit).toBeEnabled()
      expect((await current()).selectedIds).toEqual([card.id])
      await page.screenshot({path: info.outputPath('tribute-' + width + '.png')})
      await press('#btn-play')
      // 还牌从本家的三维手牌飞向对家，取弧顶的一帧核对投影和可读性。
      await page.waitForFunction(() => {
        const flight = (window.__THREE_GAME_DIAGNOSTICS__!() as ReturnState).transfers[0]
        if (!flight || flight.scale < 1.64) return false
        window.__PAUSE__!(true)
        return true
      })
      const mid = await current()
      expect(mid.transfers).toHaveLength(1)
      expect(mid.transfers[0].position[1]).toBeGreaterThan(1.1)
      await page.screenshot({path:info.outputPath('return-flight-' + width + '.png')})
      await page.evaluate(() => window.__PAUSE__!(false))
      await expect.poll(async () => (await current()).transfers.length).toBe(0)
      await expect(guide).toBeHidden()
      const record = page.locator('#tribute-log')
      await expect(record.locator('strong')).toHaveText('单贡 · 队友先出')
      const [suit, rank] = card.id.split('-')
      const symbol = { S: '♠', H: '♥', D: '♦', C: '♣' }[suit]
      await expect(record.locator('.tribute-pair')).toHaveText('队友进贡大王你还贡' + symbol + rank)
      await expect(page.locator('#tribute-panel')).toBeHidden()
      await press('#btn-log-toggle')
      await expect(record).toBeVisible()
      await press('#btn-log-toggle')
      await expect(submit).toHaveText('出牌')
      const after = await current()
      expect(after.state.phase).toBe('play')
      expect(after.state.counts[0]).toBe(27)
      expect(after.state.counts[2]).toBeLessThanOrEqual(27)
      expect(after.selectedIds).toEqual([])
      expect(errors).toEqual([])
    })
  })
}
