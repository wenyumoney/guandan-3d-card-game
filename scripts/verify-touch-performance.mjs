/** 本机触屏压力复测。只限制 Chromium 的 CPU，显卡依然是宿主机的显卡。 */
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'

const profiles = [
  // 宽、高、设备像素比、种子、画质、CPU 减速倍数、上/下/左/右安全区
  [568, 320, 2, 63, 'high',   1,  0,  0,  0,  0],
  [390, 844, 3,  5, 'medium', 1, 47, 34,  0,  0],
  [568, 320, 2, 63, 'low',    4,  0,  0,  0,  0],
  [844, 390, 3,  5, 'medium', 4,  0, 21, 47, 47],
  [390, 844, 3,  5, 'medium', 4, 59, 34,  0,  0],
]

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH })
try {
  for (const profile of profiles) await run(profile)
} finally {
  await browser.close()
}

async function run([width, height, deviceScaleFactor, seed, quality, cpu, top, bottom, left, right]) {
  const page = await browser.newPage({ viewport: {width, height}, isMobile: true, hasTouch: true, deviceScaleFactor })
  page.setDefaultTimeout(35_000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {top, bottom, left, right} })
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu })
  await page.addInitScript(quality => {
    localStorage.setItem('guandan.prefs', JSON.stringify({quality, rainVolume: .45}))
  }, quality)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  const tap = selector => page.locator(selector).tap()
  await page.goto('http://127.0.0.1:5173/')
  await page.waitForFunction(detail => {
    const d = window.__THREE_GAME_DIAGNOSTICS__?.()
    return window.__READY__ && d?.avatars.loaded && d.avatars.usingDetail === detail
  }, quality === 'high')
  await page.evaluate(n => window.__THREE_GAME_TEST_HOOKS__.seed(n), seed)
  await tap('.menu-start')
  await page.waitForFunction(() => {
    const d = window.__THREE_GAME_DIAGNOSTICS__()
    return !d.handDealing && d.audioMix.bank === 'ready' && d.audioMix.context === 'running' &&
      d.layout.hitPoints.length === 27 && document.querySelector('#btn-hint:enabled')
  })
  await page.waitForTimeout(840)
  const points = await page.evaluate(() => {
    const d = window.__THREE_GAME_DIAGNOSTICS__()
    const record = window.gestureSample = {
      frames: [], intervals: [], samples: d.audioMix.samples, active: true,
    }
    document.querySelector('canvas').addEventListener('pointerdown', event => {
      const start = event.timeStamp
      // 记录事件时间戳到下一次动画帧回调的间隔，不含屏幕输出的硬件延迟。
      requestAnimationFrame(() => record.intervals.push(performance.now() - start))
    })
    function recordFrame(time) {
      if (!record.active) return
      record.frames.push(time)
      requestAnimationFrame(recordFrame)
    }
    requestAnimationFrame(recordFrame)
    return d.layout.hitPoints
  })
  const row = ['10','J','Q','K'].map(rank => points.find(p => p.rank === rank))
  const column = points.filter(p => p.rank === (seed === 63 ? '2' : '6'))
  assert.equal(column.length, 3)
  const check = async targets => {
    const ids = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__().selectedIds)
    assert.deepEqual(ids.sort(), targets.map(c => c.id).sort())
  }
  const send = (type, point) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: point ? [{x: point.x, y: point.y, id: 1}] : [],
  })
  const swipe = async (from, to) => {
    await send('touchStart', from)
    await send('touchMove', to)
    await send('touchEnd')
  }
  for (let i = 0; i < 8; i++) {
    await swipe(row[0], row[3])
    await check(row)
    await page.waitForTimeout(80)
    await swipe(row[3], row[0])
    await check([])
    await page.waitForTimeout(185)
    await swipe(column[0], column[2])
    await check(column)
    await tap('#btn-clear')
    await check([])
    await page.waitForTimeout(144)
  }
  for (const index of [0,1,4,9,11,13,20,24,25,26]) {
    const point = points[index]
    await page.touchscreen.tap(point.x, point.y)
    await check([point])
    await tap('#btn-clear')
    await check([])
  }
  await page.waitForTimeout(400)
  const stats = await page.evaluate(() => {
    const record = window.gestureSample
    record.active = false
    const d = window.__THREE_GAME_DIAGNOSTICS__()
    const duration = record.frames.at(-1) - record.frames[0]
    const gaps = record.frames.slice(1).map((t, i) => t - record.frames[i])
    const p95 = a => +a.sort((a,b) => a-b)[Math.floor(a.length*.95)].toFixed(2)
    return {
      frameRate: +(1000 * gaps.length/duration).toFixed(1), frameP95ms: p95(gaps),
      over50ms: gaps.filter(t => t > 50.1).length, touches: record.intervals.length,
      nextFrameP95ms: p95(record.intervals), samples: d.audioMix.samples - record.samples,
      voices: d.audioMix.voices,
    }
  })
  assert.equal(stats.touches, 34)
  assert.ok(stats.samples > 0 && stats.voices === 0)
  await swipe(column[0], column[2])
  await check(column)
  await tap('#btn-play')
  await page.waitForFunction(() => window.__THREE_GAME_DIAGNOSTICS__().state.counts[0] === 24)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({width, height, cpu, quality, stats, afterPlay: 24}))
  await page.close()
}
