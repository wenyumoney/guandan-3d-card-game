/**
 * 布局测量测试：读取 dev 诊断的 layout（手牌/打出牌/角色在屏幕上的真实像素 bbox），
 * 两阶段测量：①发牌完成测满手牌 ②人类出牌后测打出牌/重叠/角色。运行后看 LAYOUT 输出调参。
 *
 * 运行：npx playwright test tests/layout-measure.spec.ts
 */
import { test, expect } from '@playwright/test'

interface Box { w: number; h: number; cx: number; cy: number; valid: boolean }
interface CardSize { w: number; h: number; valid: boolean }
interface Layout {
  viewport: { w: number; h: number }
  hand: Box
  handCard: CardSize
  played: { best: CardSize; worst: CardSize }
  playedArea: Box
  avatars: (Box | null)[]
}

async function layout(page: import('@playwright/test').Page): Promise<Layout> {
  return page.evaluate(() => {
    const { viewport, hand, handCard, played, playedArea, avatars } = (window as any).__THREE_GAME_DIAGNOSTICS__().layout
    return { viewport, hand, handCard, played, playedArea, avatars }
  }) as Promise<Layout>
}

async function startLocal(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/')
  await page.waitForFunction(() => (window as any).__READY__ === true)
  const helpClose = page.locator('.menu-help-close')
  if (await helpClose.isVisible().catch(() => false)) await helpClose.click()
  await page.evaluate(() => (window as any).__THREE_GAME_TEST_HOOKS__.seed(5)) // 翻牌后人类首领
  await page.locator('.menu-start').click()
  // 等发牌完成（counts[0]===27 且 handDealing=false 才同时成立，不依赖捕捉瞬时 dealing=true）
  await page.waitForFunction(
    () => {
      const d = (window as any).__THREE_GAME_DIAGNOSTICS__?.()
      return d?.state?.counts?.[0] === 27 && d?.handDealing === false
    },
    undefined,
    { timeout: 20000 },
  )
  // 等 AI 形象加载
  await page.waitForFunction(() => (window as any).__THREE_GAME_DIAGNOSTICS__?.().avatars?.loaded === true, undefined, { timeout: 15000 })
}

test.describe('移动端布局测量', () => {
  test.describe('华为真横屏 906×420', () => {
    test.use({ viewport: { width: 906, height: 420 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    test('手牌/打出牌/角色布局合理且不重叠', async ({ page }) => {
      await startLocal(page)
      await page.waitForTimeout(4500) // 发牌动画完成

      // ① 发牌完成：满手牌（27 张）应足够大
      const pre = await layout(page)
      console.log('LAYOUT-PRE', JSON.stringify(pre))
      expect(pre.hand.valid).toBe(true)
      expect(pre.handCard.h).toBeGreaterThan(pre.viewport.h * 0.20) // 单张牌可读高 ≥20% 屏高（主要指标）
      // 扇形宽随随机发牌列数波动（11~27 列），下限放宽容许任意牌型
      expect(pre.hand.w).toBeGreaterThan(pre.viewport.w * 0.55)

      // ② 人类先出（首局领出），等桌上有牌
      const hint = page.locator('#btn-hint')
      if (await hint.isVisible().catch(() => false)) { await hint.click(); await page.waitForTimeout(350) }
      const playBtn = page.locator('#btn-play')
      const disabled = await playBtn.getAttribute('disabled').catch(() => null)
      if (disabled === null) { await playBtn.click() }
      await page.waitForFunction(() => (window as any).__THREE_GAME_DIAGNOSTICS__?.().state?.shownCards > 0, undefined, { timeout: 15000 })
      await page.waitForTimeout(1500)
      const post = await layout(page)
      console.log('LAYOUT-POST', JSON.stringify(post))
      const vh = post.viewport.h
      const vw = post.viewport.w

      // 打出的牌：最大张可读（≥12% 屏高）、小于手牌（主次分明）；最小张（远槽）也可辨（≥6%）
      expect(post.played.best.valid).toBe(true)
      expect(post.played.best.h).toBeGreaterThan(vh * 0.12)
      expect(post.played.best.h).toBeLessThan(post.hand.h)
      expect(post.played.worst.h).toBeGreaterThan(vh * 0.06)
      // 出牌区底部最多压手牌顶部 2% 屏高（近槽自家出牌被手牌轻微遮挡属正常视差）
      const playedBottom = post.playedArea.cy + post.playedArea.h / 2
      const handTop = post.hand.cy - post.hand.h / 2
      expect(playedBottom - handTop).toBeLessThanOrEqual(vh * 0.02)
      // 三个角色可见、侧座 ≥24% 屏高、不出左右边界
      const vis = post.avatars.filter((b): b is Box => !!b && b.valid)
      expect(vis.length).toBe(3)
      for (const b of vis) {
        expect(b.h).toBeGreaterThan(vh * 0.20)
        expect(b.cx).toBeGreaterThan(-10)
        expect(b.cx).toBeLessThan(vw + 10)
      }
      const sorted = [...vis].sort((a, b) => b.h - a.h)
      expect(sorted[0].h).toBeGreaterThan(vh * 0.24)
    })
  })

  test.describe('iPhone 真横屏 844×390', () => {
    test.use({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    test('满手牌足够大', async ({ page }) => {
      await startLocal(page)
      await page.waitForTimeout(4500)
      const l = await layout(page)
      console.log('LAYOUT-IP', JSON.stringify(l))
      expect(l.hand.valid).toBe(true)
      expect(l.handCard.h).toBeGreaterThan(l.viewport.h * 0.20)
      expect(l.hand.w).toBeGreaterThan(l.viewport.w * 0.55)
    })
  })

  test.describe('竖屏旋转态 420×906（CSS 旋转，画布逻辑 906×420）', () => {
    test.use({ viewport: { width: 420, height: 906 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    test('旋转态 3D 布局同样合理', async ({ page }) => {
      await startLocal(page)
      await page.waitForTimeout(4500)
      const pre = await layout(page)
      console.log('LAYOUT-ROT', JSON.stringify(pre))
      expect(pre.viewport.w).toBeGreaterThan(pre.viewport.h) // 画布为旋转后横屏
      expect(pre.handCard.h).toBeGreaterThan(pre.viewport.h * 0.20)
      expect(pre.hand.w).toBeGreaterThan(pre.viewport.w * 0.55)

      const hint = page.locator('#btn-hint')
      if (await hint.isVisible().catch(() => false)) { await hint.click(); await page.waitForTimeout(350) }
      const playBtn = page.locator('#btn-play')
      const disabled = await playBtn.getAttribute('disabled').catch(() => null)
      if (disabled === null) { await playBtn.click() }
      await page.waitForFunction(() => (window as any).__THREE_GAME_DIAGNOSTICS__?.().state?.shownCards > 0, undefined, { timeout: 15000 })
      await page.waitForTimeout(1500)
      const post = await layout(page)
      console.log('LAYOUT-ROT-POST', JSON.stringify(post))
      expect(post.played.best.h).toBeGreaterThan(post.viewport.h * 0.12)
      const pb = post.playedArea.cy + post.playedArea.h / 2
      const ht = post.hand.cy - post.hand.h / 2
      expect(pb - ht).toBeLessThanOrEqual(post.viewport.h * 0.02)
    })
  })

  test.describe('桌面 1280×720（回归：打出牌 1.9× 不越界）', () => {
    test.use({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    test('桌面布局不回归', async ({ page }) => {
      await startLocal(page)
      await page.waitForTimeout(4500)
      const hint = page.locator('#btn-hint')
      if (await hint.isVisible().catch(() => false)) { await hint.click(); await page.waitForTimeout(350) }
      const playBtn = page.locator('#btn-play')
      const disabled = await playBtn.getAttribute('disabled').catch(() => null)
      if (disabled === null) { await playBtn.click() }
      await page.waitForFunction(() => (window as any).__THREE_GAME_DIAGNOSTICS__?.().state?.shownCards > 0, undefined, { timeout: 15000 })
      await page.waitForTimeout(1500)
      const l = await layout(page)
      console.log('LAYOUT-DESKTOP', JSON.stringify(l))
      expect(l.played.best.valid).toBe(true)
      expect(l.played.best.h).toBeGreaterThan(30)
      expect(l.played.best.h).toBeLessThan(l.viewport.h * 0.5)
      expect(l.handCard.h).toBeGreaterThan(l.viewport.h * 0.10) // 桌面手牌也可读
    })
  })
})
