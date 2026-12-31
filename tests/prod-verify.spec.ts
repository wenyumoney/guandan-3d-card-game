/**
 * 生产构建验证：生产服务本机加载、零报错、调试钩子已移除。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { test, expect, chromium, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { makeDeck } from '../src/core/cards'
import type { ClientMessage, PlayerAction, ServerMessage } from '../src/net/protocol'

test('生产构建：加载、canvas 非空、调试钩子已移除', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))

  await page.goto('/')
  await page.waitForFunction(() => (window as any).__READY__ === true, undefined, { timeout: 15_000 })
  await page.waitForTimeout(2_000)

  // 调试钩子在生产构建应不存在
  const hasDiag = await page.evaluate(() => typeof (window as any).__THREE_GAME_DIAGNOSTICS__)
  expect(hasDiag).toBe('undefined')

  const hasFxTest = await page.evaluate(() => typeof (window as any).__FX_TEST__)
  expect(hasFxTest).toBe('undefined')

  // __READY__ 仍存在（非调试用）
  const hasReady = await page.evaluate(() => typeof (window as any).__READY__)
  expect(hasReady).toBe('boolean')

  // canvas 非空
  const canvas = page.locator('canvas')
  await expect(canvas).toBeVisible()

  const detail = page.waitForResponse(r=>r.url().endsWith('/models/guardians-detail.glb'))
  const bank = page.waitForResponse(r => r.url().endsWith('/audio/teahouse-foley.wav'))
  await page.locator('.menu-gallery-btn').click()
  await expect(page.locator('.gallery-tip')).toContainText('拖动')
  const model = await detail
  expect(model.headers()['content-type']).toBe('model/gltf-binary')
  expect((await model.body()).subarray(0,4).toString()).toBe('glTF')
  const wav = await bank
  expect(wav.headers()['content-type']).toBe('audio/wav')
  expect((await wav.body()).subarray(0,4).toString()).toBe('RIFF')
  await page.locator('.gallery-close').click()
  expect(errors.filter((e) => !e.includes('favicon'))).toEqual([])
})

for (const mode of ['manual', 'auto', 'delayed'] as const) test(mode === 'delayed'
  ? '生产入口双向延迟，出牌已被接受却未收到回执时断线，恢复后只扣一次牌'
  : mode === 'auto' ? '生产入口四席默认自动还贡，第二副首出前展示、回座可查'
  : '生产入口同端口四人联机，邀请链接、页面重载保座、丢失结算后的原位恢复与下一副', async ({browser, baseURL}, info) => {
  const delayed = mode === 'delayed'
  test.setTimeout(delayed ? 120_000 : 360_000)
  const errors: string[] = []
  const names = ['云杉', '翠竹', '青松', '白杨']
  // 可选第二个已安装的浏览器，每个进程各开一个桌面窗口和一个独立触屏会话。
  const peer = process.env.GUANDAN_PEER_BROWSER
    ? await chromium.launch({executablePath: process.env.GUANDAN_PEER_BROWSER, headless: true})
    : undefined
  const contexts: BrowserContext[] = []
  try {
    if (peer) console.log('混合浏览器版本', browser.version(), peer.version())
    for (let i = 0; i < names.length; i++) {
      const engine = i < 2 ? browser : peer ?? browser
      contexts.push(await engine.newContext({
        baseURL, viewport: i % 2 ? { width: 844, height: 390 } : { width: 1280, height: 720 },
        isMobile: !!(i % 2), hasTouch: !!(i % 2),
      }))
    }
    const players = await Promise.all(contexts.map(async (context, seat) => {
      const page = await context.newPage()
      const press = (selector: string) => seat % 2 ? page.locator(selector).tap() : page.locator(selector).click()
      const frames: TableFrame[] = []
      const sent: PlayerAction[] = []
      page.on('pageerror', err => errors.push(err.message))
      let dropped = false
      let plays = 0
      const record = (payload: string | Buffer) => {
        const m: ServerMessage = JSON.parse(payload.toString())
        if (m.type === 'error') errors.push(m.message)
        if (m.type === 'game_start' || m.type === 'game_sync' || m.type === 'return_prompt' || m.type === 'turn_notify' || m.type === 'action_broadcast' || m.type === 'round_end') frames.push(m)
        return m
      }
      // 一席在结算消息到达前断线，其余三席直接连接。另一场测试给四端双向加延时。
      const sentMessage = (payload: string | Buffer) => {
        const m: ClientMessage = JSON.parse(payload.toString())
        if (m.type === 'player_action') sent.push(m.action)
      }
      if (!delayed && seat !== 2) page.on('websocket', socket => {
        if (new URL(socket.url()).host !== new URL(baseURL!).host) errors.push('WS 未走同一主机端口')
        socket.on('framereceived', ({payload}) => record(payload))
        socket.on('framesent', ({payload}) => sentMessage(payload))
      })
      else await page.routeWebSocket('**/*', client => {
        const server = client.connectToServer()
        let disconnected = false
        client.onMessage(message => {
          if (disconnected) return
          sentMessage(message)
          if (!delayed) return server.send(message)
          const m = JSON.parse(message.toString())
          if (m.type === 'player_action' && m.action.kind === 'play') plays++
          setTimeout(() => { if (!disconnected) server.send(message) }, 130)
        })
        server.onMessage(message => {
          if (disconnected) return
          const m = record(message)
          const interrupt = delayed
            ? m.type === 'action_broadcast' && m.action.kind === 'play' && m.action.seat === seat
            : m.type === 'round_end'
          if (!dropped && interrupt) {
            // 此处只记录服务端发出的消息。断线的一席不会收到本条回执或结算。
            dropped = disconnected = true
            void server.close()
            void client.close({code: 4010, reason: '本机模拟中断'})
          } else if (delayed) {
            setTimeout(() => { if (!disconnected) client.send(message) }, 130)
          } else client.send(message)
        })
      })
      const model = page.waitForResponse(r => r.url().endsWith('/models/guardians.glb'))
      const bytes = async (path: string) => {
        const response = await page.waitForResponse(r => r.url().endsWith(path))
        return (await response.body()).length
      }
      const light = bytes('/art/teahouse-light.bin')
      const [glb, lightBytes] = await Promise.all([model, light, page.goto('/')])
      expect(glb.headers()['content-type']).toBe('model/gltf-binary')
      expect(glb.headers()['content-encoding']).toBe('br')
      expect(lightBytes).toBe(statSync('dist/art/teahouse-light.bin').size)
      if (seat === 0 || seat === 3) {
        const rain = bytes('/audio/rain.mp3')
        const bank = bytes('/audio/teahouse-foley.wav')
        const [rainBytes, bankBytes] = await Promise.all([rain, bank, press('#front-rain')])
        await expect(page.locator('#front-rain')).toHaveAttribute('aria-pressed','true')
        expect(rainBytes).toBe(statSync('dist/audio/rain.mp3').size)
        expect(bankBytes).toBe(statSync('dist/audio/teahouse-foley.wav').size)
        await page.waitForFunction(() => {
          const audio = document.querySelector<HTMLAudioElement>('#table-bgm')
          return audio?.currentSrc.endsWith('/audio/misty-bridge.mp3') && !audio.paused && audio.currentTime > 0
        }, undefined, {timeout: 12_000})
      }
      await press('.menu-online')
      await page.locator('#player-name').fill(names[seat])
      return {page, press, seat, frames, sent, lostAck: () => dropped, sentPlays: () => plays}
    }))
    const host = players[0]
    await host.press('#btn-create')
    await expect(host.page.locator('#room-code-display')).toHaveText(/^\d{4}$/)
    const code = await host.page.locator('#room-code-display').innerText()
    await Promise.all(players.map(async ({page, seat, press}) => {
      if (seat === 3) await page.goto('/?room=' + code)
      else if (seat !== 0) {
        await page.locator('#join-code').fill(code)
        await press('#btn-join')
      }
      await expect(page.locator('#room-code-display')).toHaveText(code)
      await press('#seat-' + seat)
      await expect(page.locator('#seat-' + seat)).toHaveClass(/mine/)
    }))
    await expect(host.page.locator('.seat-slot.occupied')).toHaveCount(4)
    if (!delayed) await players[1].page.screenshot({ path: info.outputPath('phone-room.png') })
    await host.press('#btn-start')
    await expect.poll(() => players.every(p => p.frames.some(m => m.type === 'turn_notify')), {timeout: 25000}).toBe(true)
    const first = host.frames.find(m => m.type === 'turn_notify')!.seat
    const visitor = players[first === 1 ? 3 : 1]
    const start = visitor.frames.find(m => m.type === 'game_start')!
    expect(start.seatPlayers.map(s => s?.name)).toEqual(names)
    expect(new Set(start.seatPlayers.map(s => s?.playerId).filter(Boolean)).size).toBe(4)
    // 新版封面可以直接回座，同时保留原来的手输房号入口。
    await visitor.page.reload()
    const shortcut = visitor.page.locator('#front-rejoin')
    await expect(shortcut).toContainText(code)
    expect(new URL(visitor.page.url()).search).toBe('')
    expect(visitor.frames.filter(m => m.type === 'game_sync')).toHaveLength(0)
    if (delayed) {
      await visitor.press('.menu-online')
      await visitor.page.locator('#join-code').fill(code)
      await visitor.press('#btn-join')
    } else {
      await visitor.page.screenshot({ path: info.outputPath('phone-shortcut.png') })
      await visitor.press('#front-rejoin')
    }
    await expect(visitor.page.locator('#hud-room-code')).toContainText(code)
    const sync = visitor.frames.find(m => m.type === 'game_sync')!
    expect(sync).toMatchObject({localSeat: visitor.seat, currentTurn: first, playerId: start.seatPlayers[visitor.seat]!.playerId})
    expect(sync.hand).toEqual(start.hand)
    if (mode === 'manual') {
      await Promise.all(players.map(async p => {
        await p.press('#btn-settings')
        const button = p.page.locator('#btn-return-mode')
        await expect(button).toHaveAttribute('aria-pressed', 'false')
        await p.press('#btn-return-mode')
        await expect(button).toHaveAttribute('aria-pressed', 'true')
        await p.press('#btn-settings-close')
      }))
    }
    await players[first].press('#btn-hint')
    await players[first].press('#btn-play')
    await expect.poll(() => players.every(p => p.frames.some(m => m.type === 'action_broadcast'))).toBe(true)
    const played = host.frames.find(m => m.type === 'action_broadcast')!.action
    if (played.kind !== 'play') throw new Error('首手未出牌')
    if (delayed) {
      const player = players[first]
      expect(player.lostAck()).toBe(true)
      await expect.poll(() => player.frames.some(m => m.type === 'game_sync'), {timeout: 18000}).toBe(true)
      const restored = player.frames.find(m => m.type === 'game_sync')!
      const original = player.frames.find(m => m.type === 'game_start')!
      expect(restored.playerId).toBe(original.seatPlayers[first]!.playerId)
      expect(restored.localSeat).toBe(first)
      expect(restored.hand).toEqual(original.hand.filter(c => !played.cardIds.includes(c.id)))
      expect(restored.handCounts[first]).toBe(27 - played.cardIds.length)
      await expect(player.page.locator('#hud-reconnect')).toBeHidden()
      expect(player.sentPlays()).toBe(1)
    }
    for (const {seat, page, frames} of players) {
      expect(frames.find(m => m.type === 'action_broadcast')!.action).toEqual(played)
      await expect(page.locator('#hud .seat[data-seat="' + (first-seat+4)%4 + '"] .cnt')).toHaveText(String(27 - played.cardIds.length))
    }
    // 冷启动时可能先收到同步消息。四个画面都必须能离开准备页，冷启动的手机也要能操作。
    await Promise.all(players.map(async ({page}) => {
      await page.waitForFunction(() => window.__READY__ === true, undefined, {timeout: 20_000})
      await expect(page.locator('#preparing')).toHaveCount(0)
      await expect(page.locator('canvas')).toBeVisible()
      await expect(page.locator('#hud-room-code')).toContainText(code)
    }))
    await visitor.press('#btn-settings')
    await expect(visitor.page.locator('#set-fx')).toBeVisible()
    await visitor.press('#btn-settings-close')
    await expect(visitor.page.locator('#set-fx')).toBeHidden()
    if (delayed) {
      expect(players[first].sentPlays()).toBe(1)
      expect(errors).toEqual([])
      return
    }
    // 给最后一张落牌动画和设置层收起留出时间。
    await visitor.page.waitForTimeout(850)
    await visitor.page.screenshot({ path: info.outputPath('phone-resumed.png') })
    await host.page.screenshot({ path: info.outputPath('pc-online.png') })
    await completeRound(players, info, errors, mode === 'manual')
    expect(errors).toEqual([])
  } finally {
    try {
      await Promise.all(contexts.map(context => context.close()))
    } finally {
      await peer?.close()
    }
  }
})

type TableFrame = Extract<ServerMessage, { type: 'game_start'|'game_sync'|'return_prompt'|'turn_notify'|'action_broadcast'|'round_end' }>
interface Screen {
  seat: number
  page: Page
  frames: TableFrame[]
  sent: PlayerAction[]
}

/** 操作生产包界面打完整副。浏览器无测试钩子，消息只读，不通过脚本写牌局状态。 */
async function completeRound(players: Screen[], info: TestInfo, errors: string[], manual: boolean) {
  const host = players[0]
  const turns = () => host.frames.filter(m => m.type === 'turn_notify')
  const broadcasts = (p: Screen) => p.frames.filter(m => m.type === 'action_broadcast').map(m => m.action)
  const ended = (p: Screen) => p.frames.find(m => m.type === 'round_end')
  const deals = (p: Screen) => p.frames.filter(m => m.type === 'game_start')
  const checkDeck = (index: number) => {
    expect(players.flatMap(p => deals(p)[index].hand.map(c => c.id)).sort()).toEqual(makeDeck().map(c=>c.id).sort())
    for (const p of players) {
      const start = deals(p)[index]
      expect(start.localSeat).toBe(p.seat)
      expect(start.hand).toHaveLength(27)
      expect(start.seatPlayers).toEqual(deals(host)[0].seatPlayers)
    }
  }
  checkDeck(0)
  for (let step = 1; step < 420; step++) {
    await expect.poll(() => !!ended(host) || !!turns()[step] || !!errors.length, {intervals:[40,80,150]}).toBe(true)
    expect(errors).toEqual([])
    if (ended(host)) break
    const turn = turns()[step]
    const actor = players[turn.seat]
    if (broadcasts(host).length > step) continue
    // 无可压的牌时客户端会自行过牌，等待本轮的新广播，避免重按下一轮的按钮。
    const press = async (button: string) => {
      const node = actor.page.locator(button)
      const options = { timeout: 1700 }
      if (actor.seat % 2) await node.tap(options)
      else await node.click(options)
    }
    try {
      if (turn.table && step % 7 === 0) await press('#btn-pass')
      else {
        await press('#btn-hint')
        if (await actor.page.locator('#btn-play').isEnabled()) await press('#btn-play')
      }
    } catch (e) {
      const automatic = broadcasts(host)[step]
      if (automatic?.seat !== turn.seat || automatic.kind !== 'pass') throw e
    }
    await expect.poll(() => broadcasts(host).length, {intervals:[35,70,130]}).toBeGreaterThan(step)
    if (step % 40 === 0) console.log('四端已完成操作',step)
  }
  await expect.poll(() => players.every(ended)).toBe(true)
  const history = broadcasts(host)
  const hands = players.map(p => new Set(deals(p)[0].hand.map(c => c.id)))
  const order = turns()
  expect(order).toHaveLength(history.length)
  for (const [i, action] of history.entries()) {
    expect(action.seat).toBe(order[i].seat)
    if (action.kind === 'play') {
      for (const id of action.cardIds) expect(hands[action.seat].delete(id)).toBe(true)
    } else expect(action.kind).toBe('pass')
  }
  await Promise.all(players.map(async p => {
    expect(broadcasts(p)).toEqual(history)
    expect(p.sent).toEqual(history.filter(m => m.seat === p.seat))
    expect(ended(p)).toEqual(ended(host))
    await expect(p.page.locator('#hud-banner')).toContainText('本局名次')
  }))
  await Promise.all(players.map(async p => {
    const banner = p.page.locator('#hud-banner .result-card')
    await expect(banner).toContainText('即将自动发下一副')
    await expect(banner.locator('#btn-replay')).toHaveText('收起')
    await banner.evaluate(async el => { await Promise.all(el.getAnimations().map(a=>a.finished)) })
    const winner = ended(host)!.finished[0] % 2
    await expect(banner.locator('h2')).toHaveText(winner === p.seat%2 ? '你方获胜' : '对方获胜')
  }))
  const restored = players[2].frames.find(m=>m.type==='game_sync' && m.settling)
  expect(restored).toMatchObject({
    localSeat: 2, finished: ended(host)!.finished, settlement: { previous: '2', match: ended(host)!.match },
  })
  // 同队两人的结算文字和名次完全一致，断线席仅从快照恢复。
  const panel = (p: Screen) => p.page.locator('#hud-banner .result-card')
  expect(await panel(players[2]).textContent()).toEqual(await panel(host).textContent())
  await players[1].page.screenshot({path:info.outputPath('phone-result.png')})
  await host.page.screenshot({path:info.outputPath('pc-result.png')})
  const prompt = (p: Screen) => p.frames.find(m => m.type === 'return_prompt')
  await expect.poll(() => players.every(p => prompt(p) || deals(p).length === 2), {timeout: 14000}).toBe(true)
  if (!manual) {
    for (const p of players) {
      expect(prompt(p)).toBeUndefined()
      expect(p.sent.some(a => a.kind === 'tributeReturn')).toBe(false)
    }
  } else if (prompt(host)) {
    const receivers = players.filter(p => prompt(p)!.returnWindow.choices?.length)
    const winners = ended(host)!.finished
    expect(receivers).toHaveLength(winners[0] % 2 === winners[1] % 2 ? 2 : 1)
    expect(players.flatMap(p => prompt(p)!.hand.map(c => c.id)).sort()).toEqual(makeDeck().map(c=>c.id).sort())
    await Promise.all(receivers.map(async p => {
      const { page, seat } = p
      const offer = prompt(p)!.returnWindow
      const play = page.locator('#btn-play')
      await expect(page.locator('#return-guide')).toBeVisible()
      await expect(play).toHaveText('还贡')
      await expect(page.locator('#hud .seat[data-seat="0"] .cnt')).toHaveText('28')
      await page.waitForTimeout(1550)
      // 生产入口没有选牌坐标钩子。从手牌左侧向右点按，确认确实点中一张可还的牌。
      const { width, height } = page.viewportSize()!
      for (let i=0; i<17 && !await play.isEnabled(); i++) {
        const x = width * (.079 + i * .034), y = height * .788
        if (seat % 2) await page.touchscreen.tap(x,y)
        else await page.mouse.click(x,y)
      }
      await expect(play).toBeEnabled()
      await page.screenshot({path:info.outputPath('return-seat-' + seat + '.png')})
      if (seat % 2) await play.tap()
      else await play.click()
      await expect.poll(() => p.sent.filter(a => a.kind === 'tributeReturn').length).toBe(1)
      const sent = p.sent.find(a => a.kind === 'tributeReturn')!
      expect(offer.choices).toContain(sent.cardId)
      expect(sent.offerId).toBe(offer.offerId)
    }))
    await expect.poll(() => players.every(p => deals(p).length === 2), {timeout: 8000}).toBe(true)
    for (const p of receivers) {
      const card = p.sent.find(a => a.kind === 'tributeReturn')!.cardId
      const target = players[prompt(p)!.returnWindow.to!]
      expect(deals(target)[1].hand.some(c => c.id === card)).toBe(true)
      expect(deals(p)[1].hand.some(c => c.id === card)).toBe(false)
    }
    expect(deals(host)[1].tribute).toHaveLength(2 * receivers.length)
    console.log('生产入口手选还贡座位',receivers.map(p=>p.seat))
  } else {
    expect(deals(host)[1].openingNotice).toContain('抗贡')
    console.log('生产入口抗贡，无需还牌')
  }
  expect(players.map(p => deals(p)[1].manualReturn)).toEqual([manual, manual, manual, manual])
  const infoBySeat = deals(host)[1].tributeInfo!
  const pairs = infoBySeat.kang ? 0 : infoBySeat.double ? 2 : 1
  const actualTransfers = deals(host)[1].tribute ?? []
  expect(actualTransfers).toHaveLength(2 * pairs)
  expect(infoBySeat.automatic).toEqual(manual ? [] : actualTransfers.slice(pairs).map(t => t.from))
  await Promise.all(players.map(async p => {
    expect(deals(p)[1].tributeInfo).toEqual(infoBySeat)
    const summary = p.page.locator('#tribute-panel')
    await expect(summary).toBeVisible()
    const lead = ['你','下家','队友','上家'][(infoBySeat.firstSeat - p.seat + 4) % 4]
    await expect(summary.locator('strong')).toContainText(lead + '先出')
    await expect(summary.locator('.tribute-pair')).toHaveCount(pairs)
    await expect(summary.locator('.tribute-pair').filter({hasText: '自动还贡'})).toHaveCount(manual ? 0 : pairs)
    await expect(summary).toHaveCSS('opacity', '1')
  }))
  await players[1].page.screenshot({path:info.outputPath('phone-tribute.png')})
  checkDeck(1)
  await expect.poll(() => turns().length,{timeout: 10000}).toBe(history.length+1)
  await Promise.all(players.map(async p => {
    await expect(p.page.locator('#hud-banner')).toBeHidden()
    await expect(p.page.locator('#hud .seat .cnt')).toHaveText(['27','27','27','27'])
  }))
  expect(turns().at(-1)!.seat).toBe(infoBySeat.firstSeat)
  await host.page.screenshot({path:info.outputPath('pc-next.png')})
  await players[1].page.locator('#btn-log-toggle').tap()
  await expect(players[1].page.locator('#tribute-panel')).toBeHidden()
  await expect(players[1].page.locator('#tribute-log')).toBeVisible()
  if (!manual) {
    const phone = players[1]
    const record = await phone.page.locator('#tribute-log').innerText()
    const syncCount = phone.frames.filter(m => m.type === 'game_sync').length
    await phone.page.reload()
    await phone.page.locator('#front-rejoin').tap()
    await expect.poll(() => phone.frames.filter(m => m.type === 'game_sync').length).toBe(syncCount + 1)
    const restored = phone.frames.filter(m => m.type === 'game_sync').at(-1)!
    expect(restored.tributeInfo).toEqual(infoBySeat)
    expect(restored.tribute ?? []).toEqual(actualTransfers)
    expect(restored.hand).toEqual(deals(phone)[1].hand)
    await expect(phone.page.locator('#tribute-panel')).toBeHidden()
    await phone.page.locator('#btn-log-toggle').tap()
    await expect(phone.page.locator('#tribute-log')).toBeVisible()
    expect(await phone.page.locator('#tribute-log').innerText()).toBe(record)
  }
  console.log('生产界面完整对局',JSON.stringify({
    actions:history.length, plays:history.filter(m => m.kind==='play').length,
    bySeat:players.map(p=>p.sent.filter(a => a.kind !== 'tributeReturn').length), finished:ended(host)!.finished, nextLevel:deals(host)[1].level,
  }))
}

test('生产入口按浏览器能力压缩脚本、样式和角色，旧浏览器与续传仍读原件', async ({baseURL}) => {
  const paths = [
    ...readdirSync('dist/assets').filter(f => /\.(js|css)$/.test(f)).map(f => '/assets/' + f),
    '/models/guardians.glb',
    '/models/guardians-detail.glb',
  ]
  let original = 0, transferred = 0
  for (const path of paths) {
    const url = new URL(path,baseURL)
    const expected = readFileSync('dist' + path)
    const encoded = await fetch(url, {headers:{'Accept-Encoding':'gzip, br'}})
    expect(encoded.status).toBe(200)
    expect(encoded.headers.get('content-encoding')).toBe('br')
    expect(encoded.headers.get('vary')).toContain('Accept-Encoding')
    expect(encoded.headers.get('accept-ranges')).toBe('none')
    const bytes = Number(encoded.headers.get('content-length'))
    expect(bytes).toBe(statSync('dist' + path + '.br').size)
    expect(bytes).toBeLessThan(expected.byteLength)
    expect(Buffer.from(await encoded.arrayBuffer()).equals(expected)).toBe(true)
    transferred += bytes
    original += expected.byteLength
    const uncompressed = await fetch(url, {headers:{'Accept-Encoding':'br;q=0, gzip, *;q=1'}})
    expect(uncompressed.headers.get('content-encoding')).toBeNull()
    expect(uncompressed.headers.get('vary')).toContain('Accept-Encoding')
    expect(Buffer.from(await uncompressed.arrayBuffer()).equals(expected)).toBe(true)
    const tag = encoded.headers.get('etag')!
    const cached = await fetch(url, {headers:{'Accept-Encoding':'br','If-None-Match':tag}})
    expect(cached.status).toBe(304)
    expect(cached.headers.get('vary')).toContain('Accept-Encoding')
    expect((await cached.arrayBuffer()).byteLength).toBe(0)
    const range = await fetch(url, {headers:{'Accept-Encoding':'br', Range:'bytes=128-511'}})
    expect(range.status).toBe(206)
    expect(range.headers.get('content-encoding')).toBeNull()
    expect(Buffer.from(await range.arrayBuffer()).equals(expected.subarray(128,512))).toBe(true)
  }
  console.log('脚本、样式和角色传输量', {files:paths.length,original,transferred})
})

for (const chunk of ['index', 'vendor-three']) {
  test(`生产构建中 ${chunk} 脚本中断后，可原址重新加载`, async ({ page }) => {
    const path = chunk === 'index' ? '/' : '/?room=4321'
    const pattern = `**/assets/${chunk}-*.js`
    await page.route(pattern, route => route.abort())
    await page.goto(path)
    const retry = page.getByRole('button', {name:'重新加载'})
    await expect(retry).toBeVisible()
    await expect(page.locator('#preparing')).toContainText('牌桌加载失败')
    await expect(page.locator('canvas')).toHaveCount(0)
    await page.unroute(pattern)
    const requested = page.waitForRequest(r => r.isNavigationRequest())
    await retry.click()
    const url = new URL((await requested).url())
    expect(url.pathname + url.search).toBe(path)
    await expect(page.locator(chunk === 'index' ? '.menu-start' : '#lobby')).toBeVisible()
    await expect(retry).toHaveCount(0)
  })
}

for (const manual of [false, true]) test(manual
  ? '手机生产入口在配乐、音效及备用地址均失败时，在原房间手动恢复'
  : '手机生产入口在模型、配乐和音效的常规地址均失败时，自动切换备用资源', async ({ browser, baseURL }, info) => {
  test.setTimeout(60_000)
  const context = await browser.newContext({
    baseURL, viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 12; HUAWEI; wv) AppleWebKit/537.36 Chrome/109.0 Mobile Safari/537.36 MicroMessenger/8.0',
  })
  const errors: string[] = []
  const requests: string[] = []
  try {
    const page = await context.newPage()
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', r => {
      const path = new URL(r.url()).pathname
      if (path.startsWith('/compat/')) requests.push(path)
    })
    await page.route(/\.(glb|wav|mp3)(\?|$)/, route => route.fulfill({status: 503, body: ''}))
    let outage = manual
    await page.route('**/compat/*.bin', route => outage && !route.request().url().endsWith('guardians.bin')
      ? route.fulfill({ status: 503, body: '' }) : route.continue())
    // 从实际扬声器前的输出节点取样，不依赖开发版接口或“正在播放”文案。
    await page.addInitScript(() => {
      const connect = AudioNode.prototype.connect
      const meters: AnalyserNode[] = []
      AudioNode.prototype.connect = new Proxy(connect, {
        apply(fn, source: AudioNode, args) {
          if (args[0] === source.context.destination) {
            const meter = source.context.createAnalyser()
            Reflect.apply(fn, source, [meter])
            meters.push(meter)
          }
          return Reflect.apply(fn, source, args)
        },
      })
      Object.assign(window, { audioRms: () => meters.filter(m => m.context.state === 'running').map(m => {
        const data = new Float32Array(m.fftSize)
        m.getFloatTimeDomainData(data)
        return Math.sqrt(data.reduce((s, v) => s + v * v, 0) / data.length)
      }) })
    })
    const levels = () => page.evaluate(() => (window as unknown as {audioRms(): number[]}).audioRms())
    await page.goto('/')
    await page.locator('.menu-online').tap()
    await page.locator('#btn-create').tap()
    await page.locator('#seat-0').tap()
    await page.locator('#btn-start').tap()
    const room = page.locator('#hud-room-code')
    await expect(room).toHaveText(/\d{4}/)
    const original = await room.innerText()
    await page.locator('#btn-settings').tap()
    await expect(page.locator('#mobile-model-state')).toHaveText('标准模型')
    if (manual) {
      await expect(page.locator('#mobile-sound-state')).toHaveText('配乐待重试 · 音效待重试')
      expect((await levels()).every(n => n === 0)).toBe(true)
      const recover = page.getByRole('button', { name: '恢复声音并试听' })
      await expect(recover).toBeInViewport()
      outage = false
      await recover.tap()
    }
    await expect(page.locator('#mobile-sound-state')).toHaveText('备用配乐 · 音效就绪')
    await expect(page.locator('#table-bgm')).toHaveCount(0)
    // 关闭游戏音效，独立测量配乐。随后总静音，确认没有残留播放器。
    await page.locator('#set-fx').fill('0')
    await expect.poll(async () => (await levels()).filter(v => v > .0002).length).toBe(1)
    await page.screenshot({path: info.outputPath('mobile-sound.png')})
    await page.locator('#btn-settings-close').tap()
    await page.locator('#btn-mute').tap()
    await expect.poll(async () => (await levels()).every(n => n === 0)).toBe(true)
    await expect(room).toHaveText(original)
    await expect(page.locator('#hud-reconnect')).toBeHidden()
    await expect(page.locator('#hud .seat[data-seat="0"] .cnt')).toHaveText('27')
    await page.screenshot({path: info.outputPath('mobile-recovered.png')})
    const audio = ['/compat/misty-bridge-mobile.bin', '/compat/teahouse-foley.bin']
    expect(requests.sort()).toEqual(['/compat/guardians.bin', ...audio, ...(manual ? audio : [])].sort())
    expect(errors).toEqual([])
    await page.locator('#btn-settings').tap()
    page.once('dialog', dialog => dialog.accept())
    await page.locator('#btn-leave-table').tap()
    await expect(page.locator('.menu-online')).toBeVisible()
  } finally {
    await context.close()
  }
})
