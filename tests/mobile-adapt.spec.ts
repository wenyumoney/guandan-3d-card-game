/**
 * 移动端适配测试：华为 / 苹果手机。
 *
 * 运行：npx playwright test tests/mobile-adapt.spec.ts
 *
 * 覆盖：
 * - 竖屏剖面（iPhone 14 Pro / 华为 Mate 60 Pro 类 / iPhone SE）CSS 旋转强制横屏生效
 * - safe-area 轴映射（CDP 注入 insets，验证旋转态 --safe-left/right 源映射正确）
 * - 真横屏（iPhone 14 Pro 844×390）底部控件避开 Home 指示条、边缘元素不越界
 * - HUD 元素不越界 + 触控目标尺寸 ≥40px（竖屏旋转态设计下限）
 * - 触控（touchscreen.tap）驱动提示/出牌闭环
 *
 * 说明：headless 下 env() 安全区默认为 0，需 CDP 注入非零 insets 才能验证映射；
 * 这验证「映射逻辑 + calc 合成」，真实刘海/Home 数值以真机为准。
 */
import { test, expect } from '@playwright/test'

/** 注入安全区 insets（使用项目配套的 Chromium 和 CDP 接口） */
async function injectSafeArea(page: import('@playwright/test').Page, insets: { top: number; left: number; bottom: number; right: number }) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets })
}

/** 等待游戏就绪（首页挂载 + 钩子就位） */
async function waitReady(page: import('@playwright/test').Page) {
  await page.goto('/')
  await page.waitForFunction(() => (window as any).__READY__ === true, undefined, { timeout: 15_000 })
}

/** 关闭玩法说明并开始游戏 */
async function startGame(page: import('@playwright/test').Page) {
  const helpClose = page.locator('.menu-help-close')
  if (await helpClose.isVisible().catch(() => false)) await helpClose.click()
  await page.locator('.menu-start').click()
  await page.waitForTimeout(4_000)
}

/** 读取游戏诊断 */
async function diag(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const d = (window as any).__THREE_GAME_DIAGNOSTICS__
    return d ? d() : null
  })
}

/** 触摸点击元素中心（验证触摸→pointer→click 链路） */
async function tapCenter(page: import('@playwright/test').Page, sel: string) {
  const box = await page.locator(sel).boundingBox()
  if (!box) throw new Error(`no bounding box for ${sel}`)
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
}

/** 等人类回合（current===0 或对局结束） */
async function waitForHumanTurn(page: import('@playwright/test').Page, timeoutMs = 15_000) {
  await page.waitForFunction(
    () => {
      const g = (window as any).__THREE_GAME_DIAGNOSTICS__
      if (!g) return false
      const s = g().state
      return s.current === 0 || s.over === true
    },
    undefined,
    { timeout: timeoutMs },
  )
}

const PORTRAIT_PROFILES = [
  { name: 'iphone-14-pro', viewport: { width: 390, height: 844 }, dpr: 3 },
  { name: 'huawei-mate60', viewport: { width: 420, height: 906 }, dpr: 3 },
  { name: 'iphone-se', viewport: { width: 375, height: 667 }, dpr: 2 },
]

for (const p of PORTRAIT_PROFILES) {
  test.describe(`竖屏剖面 ${p.name} (${p.viewport.width}×${p.viewport.height})`, () => {
    test.use({ viewport: p.viewport, deviceScaleFactor: p.dpr, isMobile: true, hasTouch: true })

    test('CSS 旋转生效 + safe-area 轴映射正确', async ({ page }) => {
      await injectSafeArea(page, { top: 47, left: 0, bottom: 34, right: 0 })
      await waitReady(page)

      const s = await page.evaluate(() => {
        const el = document.getElementById('app')!
        const cs = getComputedStyle(el)
        const g = (n: string) => cs.getPropertyValue(n).trim()
        return {
          transform: cs.transform,
          w: parseFloat(cs.width),
          h: parseFloat(cs.height),
          safeTop: g('--safe-top'),
          safeBottom: g('--safe-bottom'),
          safeLeft: g('--safe-left'),
          safeRight: g('--safe-right'),
        }
      })
      expect(s.transform).not.toBe('none')
      expect(s.w).toBe(p.viewport.height) // width:100vh
      expect(s.h).toBe(p.viewport.width) // height:100vw
      // Chrome 会把 env() 解析成像素值。注入竖屏 insets {top:47,left:0,bottom:34,right:0} 后，
      // 旋转 90°（顺时针）轴映射：--safe-left←env(top)=47、--safe-right←env(bottom)=34、top/bottom←env(right/left)=0
      expect(parseFloat(s.safeTop)).toBe(0)
      expect(parseFloat(s.safeBottom)).toBe(0)
      expect(parseFloat(s.safeLeft)).toBe(47)
      expect(parseFloat(s.safeRight)).toBe(34)
    })

    test('HUD 不越界 + 触控目标 ≥40px', async ({ page }) => {
      await waitReady(page)
      await page.locator('.menu-start').tap()
      await expect(page.locator('#hud')).toBeVisible()

      const m = await page.evaluate(() => {
        const out: Record<string, { x: number; y: number; w: number; h: number }> = {}
        const rect = (el: Element) => {
          const r = el.getBoundingClientRect()
          return { x: r.x, y: r.y, w: r.width, h: r.height }
        }
        for (const sel of ['#btn-play', '#btn-hint', '#btn-pass', '#btn-sort', '#btn-clear', '.topbar', '.controls', '.msg', '.seat']) {
          const el = document.querySelector(sel)
          if (el) out[sel] = rect(el)
        }
        return { vw: innerWidth, vh: innerHeight, out }
      })

      for (const [sel, r] of Object.entries(m.out)) {
        expect(r.x, `${sel}.x`).toBeGreaterThanOrEqual(-1)
        expect(r.y, `${sel}.y`).toBeGreaterThanOrEqual(-1)
        expect(r.x + r.w, `${sel}.right`).toBeLessThanOrEqual(m.vw + 1)
        expect(r.y + r.h, `${sel}.bottom`).toBeLessThanOrEqual(m.vh + 1)
      }
      // 触控目标：出牌键 ≥48px（大按钮操作台），其余主键 ≥40px
      expect(Math.min(m.out['#btn-play'].w, m.out['#btn-play'].h), '#btn-play 触控高度').toBeGreaterThanOrEqual(48)
      for (const sel of ['#btn-hint', '#btn-pass', '#btn-sort']) {
        expect(Math.min(m.out[sel].w,m.out[sel].h), `${sel} 触控高度`).toBeGreaterThanOrEqual(40)
      }
    })

    test('移动端 canvas 非空 + 视觉有变化', async ({ page }) => {
      await waitReady(page)
      await page.locator('.menu-start').tap()
      // 等首帧真实渲染（draw calls > 0）
      await page.waitForFunction(
        () => {
          const d = (window as any).__THREE_GAME_DIAGNOSTICS__
          return d && d().renderer.calls > 0
        },
        undefined,
        { timeout: 15_000 },
      )

      const shot = await page.locator('canvas').first().screenshot()
      expect(shot.length).toBeGreaterThan(1000)
      // 截图 → 页内解码 → 统计像素方差与色桶数（无外部依赖）
      const stats = await page.evaluate(async (b64) => {
        const img = new Image()
        img.src = 'data:image/png;base64,' + b64
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.width
        c.height = img.height
        const ctx = c.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        const d = ctx.getImageData(0, 0, img.width, img.height).data
        let min = 255
        let max = 0
        const colors = new Set<string>()
        for (let i = 0; i < d.length; i += 64) {
          const r = d[i]
          const g = d[i + 1]
          const b = d[i + 2]
          min = Math.min(min, r, g, b)
          max = Math.max(max, r, g, b)
          colors.add(`${r >> 4},${g >> 4},${b >> 4}`)
        }
        return { w: img.width, h: img.height, variance: max - min, colorBuckets: colors.size }
      }, shot.toString('base64'))
      expect(stats.w).toBeGreaterThan(0)
      expect(stats.h).toBeGreaterThan(0)
      expect(stats.variance).toBeGreaterThan(8)
      expect(stats.colorBuckets).toBeGreaterThan(3)
    })

    test('触控出牌闭环（touchscreen 驱动按钮）', async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await waitReady(page)
      await startGame(page)
      await waitForHumanTurn(page)

      // 触摸点【提示】→ 若有可出组合则选中 ≥1
      await tapCenter(page, '#btn-hint')
      await page.waitForTimeout(400)
      const d = await diag(page)
      expect(d).not.toBeNull()

      if (d.selected > 0) {
        await tapCenter(page, '#btn-play')
      } else {
        // 无可用组合 → 触摸点【过】
        await tapCenter(page, '#btn-pass')
      }
      await page.waitForTimeout(800)

      // 回合推进：current 离开 0 或对局结束
      const advanced = await page.evaluate(() => {
        const g = (window as any).__THREE_GAME_DIAGNOSTICS__
        const s = g().state
        return s.current !== 0 || s.over === true
      })
      expect(advanced).toBe(true)
      expect(errors.filter((e) => !e.includes('favicon'))).toEqual([])
    })

    test('顶栏精简：难度/画质收进设置面板且可操作', async ({ page }) => {
      await waitReady(page)
      await startGame(page)

      const s = await page.evaluate(() => {
        const topbar = document.querySelector('.topbar')
        const settings = document.querySelector('.settings')
        const disp = (el: Element | null | undefined) => (el ? getComputedStyle(el).display : 'none')
        return {
          topbarDiff: disp(topbar?.querySelector('.diff')),
          topbarQual: disp(topbar?.querySelector('.qual')),
          settingsHasDiff: !!settings?.querySelector('.diff button[data-d]'),
          settingsHasQual: !!settings?.querySelector('.qual button[data-q]'),
        }
      })
      // 移动端顶栏隐藏难度/画质组（已移入设置）
      expect(s.topbarDiff).toBe('none')
      expect(s.topbarQual).toBe('none')
      expect(s.settingsHasDiff).toBe(true)
      expect(s.settingsHasQual).toBe(true)

      // 打开设置面板 → 设置内难度按钮可点且生效
      await page.locator('#btn-settings').click()
      await expect(page.locator('.settings')).toHaveClass(/show/)
      const hardBtn = page.locator('.settings .diff button[data-d="hard"]')
      await expect(hardBtn).toBeVisible()
      await hardBtn.click()
      await page.waitForTimeout(300)
      const d = await diag(page)
      expect(d?.state?.difficulty).toBe('hard')
      await page.locator('#btn-settings-close').click()
    })

    test('竖屏旋转提示出现后自动淡出', async ({ page }) => {
      await waitReady(page)
      await page.locator('.menu-start').tap()
      const hint = page.locator('#rotate-hint')
      await expect(hint).toBeVisible()
      // CSS 动画 4.5s 后 forwards 到 visibility:hidden
      await page.waitForTimeout(6500)
      const state = await hint.evaluate((el) => ({
        visibility: getComputedStyle(el).visibility,
        opacity: getComputedStyle(el).opacity,
      }))
      expect(state.visibility).toBe('hidden')
    })
  })
}

test.describe('真横屏剖面 iphone-14-pro (844×390)', () => {
  test.use({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })

  test('底部控件避开 Home 指示条 + 边缘元素不越界', async ({ page }) => {
    await injectSafeArea(page, { top: 0, left: 44, bottom: 21, right: 0 })
    await waitReady(page)
    await page.locator('.menu-start').tap()
    await expect(page.locator('#hud')).toBeVisible()

    const m = await page.evaluate(() => {
      const controls = document.querySelector('.controls')!.getBoundingClientRect()
      const conn = document.querySelector('.conn-status') as HTMLElement
      conn.style.display = 'flex'
      const cr = conn.getBoundingClientRect()
      conn.style.display = 'none'
      const log = document.querySelector('.tricklog') as HTMLElement
      log.style.display = 'block'
      log.classList.add('show-mobile')
      const lr = log.getBoundingClientRect()
      log.style.display = 'none'
      log.classList.remove('show-mobile')
      const app = document.getElementById('app')!
      const cs = getComputedStyle(app)
      const safeBottom = cs.getPropertyValue('--safe-bottom').trim()
      const topbar = document.querySelector('.topbar')
      const disp = (sel: string) => {
        const el = topbar?.querySelector(sel)
        return el ? getComputedStyle(el).display : 'none'
      }
      return {
        vw: innerWidth,
        vh: innerHeight,
        controlsBottom: controls.bottom,
        conn: { x: cr.x, y: cr.y, w: cr.width, h: cr.height },
        log: { x: lr.x, y: lr.y, w: lr.width, h: lr.height },
        safeBottom,
        topbarDiff: disp('.diff'),
        topbarQual: disp('.qual'),
      }
    })

    // 真横屏未旋转 → 走 :root 定义，--safe-bottom←env(bottom)；注入 bottom:21 后应解析为 21px
    expect(parseFloat(m.safeBottom)).toBe(21)
    // 底部控件距视口底 ≥21px（避开 iPhone 横屏 Home 指示条）
    expect(m.vh - m.controlsBottom).toBeGreaterThanOrEqual(21)
    // 大横屏手机顶栏同样精简（宽度>768 命中 max-height:600 紧凑断点）
    expect(m.topbarDiff).toBe('none')
    expect(m.topbarQual).toBe('none')
    // 边缘元素（连接角标 / 出牌记录）在视口内
    for (const r of [m.conn, m.log]) {
      expect(r.x).toBeGreaterThanOrEqual(0)
      expect(r.y).toBeGreaterThanOrEqual(0)
      expect(r.x + r.w).toBeLessThanOrEqual(m.vw + 1)
      expect(r.y + r.h).toBeLessThanOrEqual(m.vh + 1)
    }
  })
})
