import { test, expect, type Page } from '@playwright/test'

async function interrupt(page: Page, initial: boolean) {
  await page.goto('/')
  await page.waitForFunction(() => window.__READY__)
  return page.evaluate(async beforeStart => {
    const path = '/src/audio/Foley.ts'
    const { Foley } = await import(path) as typeof import('../src/audio/Foley')
    const ctx = new AudioContext()
    const output = ctx.createGain()
    output.gain.value = 0
    output.connect(ctx.destination)
    // 等待 statechange 监听器处理完成，避免仅等 suspend/resume 的 Promise 造成竞争。
    const change = async (state: 'running' | 'suspended') => {
      if (ctx.state === state) return
      const event = new Promise<void>(resolve => {
        const check = () => {
          if (ctx.state !== state) return
          ctx.removeEventListener('statechange', check)
          resolve()
        }
        ctx.addEventListener('statechange', check)
      })
      await Promise.all([event, state === 'running' ? ctx.resume() : ctx.suspend()])
    }
    try {
      await change(beforeStart ? 'suspended' : 'running')
      const bus = new Foley(ctx, output)
      bus.mix(.63, true)
      const end = performance.now() + 8000
      while (bus.getState().bank !== 'ready' && performance.now() < end) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      if (bus.getState().bank !== 'ready') throw Error('拟音未准备好')
      const visible = !document.hidden
      if (!beforeStart) {
        bus.finish(true, true)
        bus.select()
      }
      const before = bus.getState()
      await change('suspended')
      let phase = .05
      if (beforeStart) {
        bus.deal(1, () => phase)
        phase = .74
      } else {
        // 手机来电时网页仍在前台，服务器继续广播多轮动作。
        for (let i = 0; i < 10; i++) {
          bus.play(1, 4, 4)
          bus.land(1, 4)
          bus.bomb(4, 1)
        }
        bus.finish(false)
        bus.select()
      }
      const paused = bus.getState()
      await change('running')
      const resumed = bus.getState()
      bus.select()
      return { visible, before, paused, resumed, next: bus.getState() }
    } finally {
      await ctx.close()
    }
  }, initial)
}

test('前台音频中断清空已排程的拟音，恢复只播新操作', async ({ page }) => {
  const result = await interrupt(page, false)
  expect(result.visible).toBe(true)
  expect(result.before).toMatchObject({ samples: 5 })
  expect(result.before.voices).toBeGreaterThan(0)
  for (const state of [result.paused, result.resumed]) {
    expect(state).toMatchObject({ samples: 5, voices: 0 })
  }
  expect(result.next).toMatchObject({ samples: 7 })
  expect(result.next.fx).toBeCloseTo(.63, 2)
})

test('初次音频解锁略晚于动画时，按进度只保留尚未发生的收牌声', async ({ page }) => {
  const result = await interrupt(page, true)
  expect(result.paused).toMatchObject({ samples: 0, voices: 0 })
  expect(result.resumed).toMatchObject({ samples: 1, lastCue: 'square' })
  expect(result.next.samples).toBe(3)
})
