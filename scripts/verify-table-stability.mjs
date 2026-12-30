/** 用生产入口和四个独立浏览器会话走完多副，核对同步和资源占用。
 * 本机已有依赖与 dist 时，使用 node --import tsx scripts/verify-table-stability.mjs [副数]。
 * 只连接本机临时端口。按钮由测试驱动，不改服务器、牌序和实际动作协议。
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createProductionServer } from '../server/prod.ts'
import { makeDeck } from '../src/core/cards.ts'

const rounds = Number(process.argv[2] ?? 8)
assert.ok(Number.isInteger(rounds) && rounds > 0, '请输入要测试的副数')
const server = createProductionServer(fileURLToPath(new URL('../dist/', import.meta.url)))
const players = []
const errors = []
const names = ['云杉', '翠竹', '青松', '白杨']
const screens = [[844, 390], [1180, 685], [390, 844], [960, 516]]
const deck = makeDeck().map(c => c.id).sort()
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

// 测量在浏览器中显式创建且未显式释放的 WebGL 对象数。无法反映驱动的显存分配。
function observe({ seat, rounds }) {
  localStorage.setItem('guandan.prefs', JSON.stringify({
    quality: seat < 2 ? 'medium' : 'low', musicVolume: .25, fxVolume: .65,
    rainVolume: .23, muted: seat >= 2,
  }))
  window.resources = {}
  const gl = WebGL2RenderingContext.prototype
  for (const type of ['Texture', 'Buffer', 'Program', 'Framebuffer', 'Renderbuffer', 'VertexArray']) {
    const create = gl['create' + type]
    const remove = gl['delete' + type]
    const live = new WeakSet()
    window.resources[type] = 0
    gl['create' + type] = function (...args) {
      const obj = create.apply(this, args)
      if (obj) {
        live.add(obj)
        window.resources[type]++
      }
      return obj
    }
    gl['delete' + type] = function (obj) {
      if (live.delete(obj)) window.resources[type]--
      return remove.call(this, obj)
    }
  }
  // 每次领出点一次提示并确认，跟牌一律点过。客户端仍须同步牌权、计算提示与合法出法。
  let deals = 0
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args)
      this.addEventListener('message', event => {
        const msg = JSON.parse(event.data)
        if (msg.type === 'game_start') deals++
        if (msg.type !== 'turn_notify' || msg.seat !== seat || deals > rounds) return
        const press = selector => {
          const button = document.querySelector(selector)
          if (!button || button.disabled) throw Error('按钮未能使用 ' + selector)
          button.click()
        }
        setTimeout(() => {
          if (msg.table) press('#btn-pass')
          else {
            press('#btn-hint')
            press('#btn-play')
          }
        }, 24)
      })
    }
  }
}

async function sit(browser, url, seat) {
  const mobile = seat % 2 === 0
  const [width, height] = screens[seat]
  const page = await browser.newPage({
    baseURL: url, viewport: {width, height},
    hasTouch: mobile, isMobile: mobile, deviceScaleFactor: mobile ? 2 : 1,
  })
  page.setDefaultTimeout(22000)
  const cdp = await page.context().newCDPSession(page)
  const press = selector => mobile ? page.locator(selector).tap() : page.locator(selector).click()
  const peer = { seat, page, cdp, press, sent: [], frames: [], starts: [], ended: [] }
  page.on('pageerror', err => errors.push([seat, err.message]))
  page.on('console', msg => {
    if (/GL_INVALID|invalid operation|shader error|contexts.*lost/i.test(msg.text())) {
      errors.push([seat, msg.text().slice(0, 160)])
    }
  })
  await page.addInitScript(observe, { seat, rounds })
  page.on('websocket', ws => {
    ws.on('framereceived', event => {
      const msg = JSON.parse(event.payload.toString())
      if (msg.type === 'error') errors.push([seat, msg.message])
      if (msg.type === 'action_broadcast') peer.frames.push(msg.action)
      if (msg.type === 'round_end') peer.ended.push(msg)
      if (msg.type === 'game_start') peer.starts.push(msg)
    })
    ws.on('framesent', event => {
      const msg = JSON.parse(event.payload.toString())
      if (msg.type === 'player_action') peer.sent.push(msg.action)
    })
  })
  await page.goto('/')
  await page.waitForFunction(() => window.__READY__)
  await press('.menu-online')
  await page.locator('#player-name').fill(names[seat])
  if (seat === 0) {
    await press('#btn-create')
    await page.waitForFunction(() => /^\d{4}$/.test(document.getElementById('room-code-display')?.textContent ?? ''))
  } else {
    const code = await players[0].page.locator('#room-code-display').innerText()
    await page.locator('#join-code').fill(code)
    await press('#btn-join')
    await page.waitForFunction(code => document.getElementById('room-code-display')?.textContent === code, code)
  }
  await press('#seat-' + seat)
  await page.locator('#seat-' + seat + '.mine').waitFor()
  return peer
}

async function allAt(test) {
  const deadline = Date.now() + 60_000
  while (!players.every(test) && Date.now() < deadline && !errors.length) await wait(80)
  assert.deepEqual(errors, [])
  assert.ok(players.every(test), '未能按时进入下一阶段')
}

function verifyDeal(index) {
  const hands = players.map(p => p.starts[index].hand.map(card => card.id))
  assert.deepEqual(hands.flat().sort(), deck)
  for (const hand of hands) assert.equal(hand.length, 27)
  return hands.map(ids => new Set(ids))
}

async function measure({ page, cdp, seat }, hands) {
  const state = await page.evaluate(() => ({
    counts: [0,1,2,3].map(v => Number(document.querySelector('#hud .seat[data-seat="' + v + '"] .cnt').textContent)),
    gpu: window.resources,
  }))
  assert.deepEqual(state.counts, [0,1,2,3].map(i => hands[(i + seat) % 4].size))
  await cdp.send('HeapProfiler.collectGarbage')
  const counters = await cdp.send('Memory.getDOMCounters')
  const mem = await cdp.send('Runtime.getHeapUsage')
  return { seat, heapMB: +(mem.usedSize / 1048576).toFixed(1), ...counters, ...state }
}

async function run(browser, url) {
  for (let seat = 0; seat < names.length; seat++) players.push(await sit(browser, url, seat))
  const host = players[0]
  await host.page.waitForFunction(() => document.querySelectorAll('.seat-slot.occupied').length === 4)
  await host.press('#btn-start')
  const started = Date.now()
  let last = 0
  for (let index = 0; index < rounds; index++) {
    await allAt(p => p.ended.length === index + 1)
    const hands = verifyDeal(index)
    const actions = host.frames.slice(last)
    for (const p of players) {
      assert.equal(p.starts.length, index + 1)
      assert.deepEqual(p.ended[index], host.ended[index])
      assert.deepEqual(p.frames.slice(last), actions)
      // 所有已生效的动作都必须来自对应座位的真实连接。
      assert.deepEqual(p.sent, p.frames.filter(m => m.seat === p.seat))
    }
    for (const a of actions) {
      if (a.kind === 'play') for (const id of a.cardIds) assert.ok(hands[a.seat].delete(id))
    }
    assert.ok(hands.filter(hand => hand.size === 0).length >= 2)
    await wait(1000)
    const views = await Promise.all(players.map(peer => measure(peer, hands)))
    const end = host.ended[index]
    console.log(JSON.stringify({
      round: index + 1, level: host.starts[index].level, actions: actions.length,
      finished: end.finished, levels: end.match.levels, winner: end.match.winner, views,
    }))
    last = host.frames.length
  }
  await allAt(p => p.starts.length === rounds + 1)
  verifyDeal(rounds)
  console.log(JSON.stringify({
    seconds: (Date.now() - started) / 1000, rounds, actions: last,
    bySeat: players.map(p => p.sent.length), nextLevel: host.starts[rounds].level, errors,
  }))
}

server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH })
  await run(browser, 'http://127.0.0.1:' + server.address().port)
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
