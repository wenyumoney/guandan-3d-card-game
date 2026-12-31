import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { getCombos } from '../src/core/combos'
import { deal, type Seat } from '../src/core/deal'
import { computeTribute, moveCard, returnChoices } from '../src/core/scoring'
import type { ClientMessage, ReturnWindow, RoundDeal, ServerMessage } from '../src/net/protocol'

// 固定双贡牌局。客户端仍走真实网络消息处理、三维手牌命中与按钮事件。
// 独立的服务端集成测试另用四个 WebSocket 客户端验证发牌、校验和复原。
const seat = 1
const roomCode = '3412'
const resumeToken = 'test-table-ticket'
const previous: Seat[] = [1, 3, 0, 2]
function fixture(viewer: Seat = seat) {
  const { hands } = deal(14, previous)
  const tribute = computeTribute(previous, hands, '5')
  const choices = returnChoices(hands[seat], '5').map(card => card.id)
  const selected = hands[seat].find(card => card.rank === '4')!
  for (const t of tribute.transfers) moveCard(hands, t.from, t.to, t.card)
  const offer: ReturnWindow = { received: { suit: 'JOKER', rank: 'sj' }, offerId: 'second', remainingMs: 20_000, to: tribute.transfers[0].from, choices }
  function snapshot(): RoundDeal {
    return {
      seed: 0, localSeat: viewer, level: '5', matchLevels: ['2', '5'], banker: 1,
      hand: [...hands[viewer]], manualReturn: true,
      seatPlayers: hands.map((cards, i) => ({ playerId: 'p' + i, name: ['云杉','墨竹','白梅','青松'][i], cardCount: cards.length })),
    }
  }
  const prompt = snapshot()
  for (const t of tribute.returns) moveCard(hands, t.from, t.to, t.from === seat ? selected : t.card)
  const complete = snapshot()
  const payments = [...tribute.transfers, ...tribute.returns].map(({ from, to, card }, index) => {
    const { suit, rank } = index === 2 ? selected : card
    return { from, to, card: { suit, rank } }
  })
  return { choices, selected, prompt, offer, complete, payments }
}

async function connect(page: Page, legacy = false, viewer: Seat = seat) {
  let ws!: WebSocketRoute
  const sent: ClientMessage[] = []
  const send = (msg: ServerMessage) => ws.send(JSON.stringify(msg))
  const sync = (round: RoundDeal, returnWindow?: ReturnWindow) => send({
    ...round, type: 'game_sync', roomCode, playerId: 'p' + round.localSeat, currentTurn: 2, returnWindow,
    handCounts: round.seatPlayers.map(p => p!.cardCount), table: null, finished: [], trickPlays: [],
  })
  await page.addInitScript(({ code, token }) => sessionStorage.setItem('guandan-resume-' + code, token),
    { code: roomCode, token: resumeToken })
  await page.routeWebSocket(url => url.port === '8787', socket => {
    ws = socket
    socket.onMessage(frame => {
      const message: ClientMessage = JSON.parse(frame.toString())
      if (message.type === 'ping') send({ type: 'pong' })
      else sent.push(message)
    })
  })
  await page.goto('/?room=' + roomCode)
  await expect.poll(() => sent[0]).toMatchObject({ type: 'join_room', roomCode, resumeToken })
  sync({ ...fixture(viewer).complete, hand: deal(5).hands[viewer], level: '2', matchLevels: ['2', '2'],
    banker: 0, manualReturn: legacy ? undefined : false })
  await expect(page.locator('#hud-room-code')).toHaveText('房间 ' + roomCode)
  const drop = async () => {
    const attempts = sent.filter(m => m.type === 'join_room').length
    await ws.close({ code: 4010, reason: '测试断线' })
    await expect(page.locator('#hud-reconnect')).toBeVisible()
    await expect.poll(() => sent.filter(m => m.type === 'join_room')).toHaveLength(attempts + 1)
    expect(sent.at(-1)).toMatchObject({ type: 'join_room', roomCode, resumeToken })
  }
  return { send, sent, sync, drop, actions: () => sent.filter(m => m.type === 'player_action') }
}

test('旧服未声明手选还贡时不显示设置，不产生扩展消息', async ({ page }) => {
  const { sent } = await connect(page, true)
  await page.locator('#btn-settings').click()
  await expect(page.locator('#hud-settings')).toBeVisible()
  await expect(page.locator('#btn-return-mode')).toBeHidden()
  expect(sent.map(m => m.type)).toEqual(['join_room'])
})

type Point = { id: string; x: number; y: number }
interface Diagnostics {
  handDealing: boolean
  layout: { hitPoints: Point[] }
  selectedIds: string[]
}
test('联机首出通知早于发牌末帧时能立刻用鼠标选牌并通过回车出牌', async ({page}) => {
  const { send, actions } = await connect(page)
  await page.evaluate(() => window.__PAUSE__!(true))
  send({ ...fixture().complete, type: 'game_start' })
  await expect(page.locator('#hud-turn')).toHaveText('发牌中…')
  const read = () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!() as Diagnostics)
  expect((await read()).handDealing).toBe(true)
  await page.keyboard.press('h')
  await page.keyboard.press('Enter')
  expect((await read()).selectedIds).toEqual([])
  expect(actions()).toHaveLength(0)
  send({type: 'turn_notify', seat, table: null})
  await expect(page.locator('#hud-turn')).toHaveText('轮到你')
  const state = await read()
  expect(state.handDealing).toBe(false)
  expect(state.layout.hitPoints).toHaveLength(27)
  const last = state.layout.hitPoints.at(-1)!
  await page.mouse.click(last.x, last.y)
  await expect(page.locator('#btn-play')).toBeEnabled()
  expect((await read()).selectedIds).toEqual([last.id])
  await page.evaluate(() => window.__PAUSE__!(false))
  await page.keyboard.press('Enter')
  await expect.poll(actions).toHaveLength(1)
  expect(actions()[0]).toMatchObject({ type: 'player_action', action: { kind: 'play', seat, cardIds: [last.id] } })
})

test.describe('手机联机的首轮手牌', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  test('发牌迟滞且另一席先出时，自己也必须看到整手牌', async ({ page }, info) => {
    const { send, actions } = await connect(page)
    await page.evaluate(() => window.__PAUSE__!(true))
    send({ ...fixture().complete, type: 'game_start' })
    await expect(page.locator('#hud-turn')).toHaveText('发牌中…')
    const read = () => page.evaluate(() => {
      const state = window.__THREE_GAME_DIAGNOSTICS__!() as {
        handDealing: boolean; layout: {hand: {valid:boolean}; handCard: {h: number}}
      }
      return { dealing: state.handDealing, visible: state.layout.hand.valid, height: state.layout.handCard.h }
    })
    expect(await read()).toMatchObject({dealing:true, visible:false})
    send({ type: 'turn_notify', seat: 2, table: null })
    await expect(page.locator('#hud-turn')).toContainText('白梅')
    expect(await read()).toMatchObject({dealing:false, visible:true})
    expect((await read()).height).toBeGreaterThan(45)
    await expect(page.locator('#btn-hint')).toBeDisabled()
    expect(actions()).toEqual([])
    await page.evaluate(() => window.__PAUSE__!(false))
    await page.waitForFunction(() => window.__READY__ === true)
    await page.screenshot({path:info.outputPath('phone-nonleader.png')})
  })
})

test('进贡方握有 26 张时等待，收齐后恢复首出权', async ({ page }) => {
  const { send, actions } = await connect(page, false, 2)
  const { prompt, offer, complete } = fixture(2)
  send({ ...prompt, type: 'return_prompt', returnWindow: { offerId: offer.offerId, remainingMs: 20_000 } })
  await expect(page.locator('#hud .seat .cnt')).toHaveText(['26', '28', '26', '28'])
  await expect(page.locator('#btn-hint')).toBeDisabled()
  await expect(page.locator('#btn-play')).toBeDisabled()
  await expect(page.locator('#btn-pass')).toBeDisabled()
  await page.keyboard.press('Space')
  await page.keyboard.press('h')
  await page.keyboard.press('Enter')
  send({ ...complete, type: 'game_start' })
  send({ type: 'turn_notify', seat: 2, table: null })
  await expect(page.locator('#btn-hint')).toBeEnabled()
  await expect.poll(() => page.evaluate(() => {
    const d = window.__THREE_GAME_DIAGNOSTICS__!() as Diagnostics
    return d.handDealing ? 0 : d.layout.hitPoints.length
  })).toBe(27)
  expect(actions()).toEqual([])
})

for (const [width, height] of [[1280, 720], [568, 320]] as const) {
  const touch = width < 800
  test.describe(`联机手选还贡 · ${width}`, () => {
    test.use({ viewport: { width, height }, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1 })
    test('自动双贡、抗贡在首出前可见，清墩和重连仍能查，换场清除', async ({page}, info) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const { send, sync, drop, actions } = await connect(page)
      const press = () => touch ? page.locator('#btn-log-toggle').tap() : page.locator('#btn-log-toggle').click()
      const panel = page.locator('#tribute-panel')
      const record = page.locator('#tribute-log')
      const { complete } = fixture()
      const prepared = deal(14, previous)
      const auto = computeTribute(previous, prepared.hands, '5')
      for (const t of [...auto.transfers, ...auto.returns]) moveCard(prepared.hands, t.from, t.to, t.card)
      const next: RoundDeal = { ...complete, manualReturn: false, hand: prepared.hands[seat],
        tribute: [...auto.transfers, ...auto.returns],
        tributeInfo: { double: true, kang: false, firstSeat: 2, automatic: [1, 3] } }
      send({ type: 'game_start', ...next })
      await expect(panel).toBeVisible()
      await expect(panel.locator('strong')).toHaveText('双贡 · 下家先出')
      await expect(panel.locator('.tribute-pair')).toHaveText(['下家进贡小王你自动还贡♦2', '上家进贡♣A队友自动还贡♠2'])
      await expect(page.locator('#btn-hint')).toBeDisabled()
      await expect(page.locator('#btn-play')).toBeDisabled()
      await expect(page.locator('#hud .seat .cnt')).toHaveText(['27','27','27','27'])
      await page.waitForTimeout(1250)
      const inBounds = (el: Element) => {
        const r = el.getBoundingClientRect()
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom < innerHeight * .68
      }
      expect(await panel.evaluate(inBounds)).toBe(true)
      await page.screenshot({path: info.outputPath('auto-' + width + '.png')})
      send({ type: 'turn_notify', seat: 2, table: null })
      await expect(panel).toBeHidden()
      await press()
      await expect(record).toBeVisible()
      await expect(record.locator('.tribute-pair')).toHaveCount(2)
      await press()
      await drop()
      sync(next)
      await expect(page.locator('#hud-reconnect')).toBeHidden()
      await expect(panel).toBeHidden()
      await press()
      await expect(record).toBeVisible()
      await expect(record).toContainText('队友自动还贡♠2')
      expect(await record.evaluate(inBounds)).toBe(true)
      await page.screenshot({path: info.outputPath('log-' + width + '.png')})
      await press()
      send({ ...complete, type: 'game_start', tributeInfo: { double: false, kang: true, firstSeat: 3, automatic: [] } })
      await expect(panel.locator('strong')).toHaveText('单贡 · 抗贡 · 队友先出')
      await expect(panel).toContainText('双大王')
      await expect(panel.locator('.tribute-pair')).toHaveCount(0)
      send({ ...complete, type: 'game_start', openingNotice: '翻到 ♠2 · 你先出' })
      await expect(panel).toBeHidden()
      await expect(record).toBeEmpty()
      expect(actions()).toEqual([])
    })
    test('设置、双贡、断线恢复、只交一次、继续跟牌', async ({ page }, info) => {
      const errors: string[] = []
      page.on('pageerror', e => errors.push(e.message))
      const press = (selector: string) => touch ? page.locator(selector).tap() : page.locator(selector).click()
      const choose = ({ x, y }: Point) => touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
      const read = () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__!() as Diagnostics)
      const { send, sent, sync, drop, actions } = await connect(page)
      const { prompt, offer, selected, choices, complete, payments } = fixture()
      const mode = page.locator('#btn-return-mode')
      const play = page.locator('#btn-play')
      const guide = page.locator('#return-guide')
      const counts = page.locator('#hud .seat .cnt')
      await press('#btn-settings')
      await expect(mode).toHaveAttribute('aria-pressed', 'false')
      await press('#btn-return-mode')
      await expect.poll(() => sent.at(-1)).toEqual({ type: 'set_return_mode', manual: true })
      send({ type: 'return_mode', manual: true })
      await expect(mode).toHaveAttribute('aria-pressed', 'true')
      expect(await mode.evaluate(el => {
        const r = el.getBoundingClientRect()
        return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth &&
          el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      })).toBe(true)
      await page.screenshot({ path: info.outputPath('return-mode-' + width + '.png') })
      await press('#btn-settings-close')
      send({ type: 'return_prompt', ...prompt, returnWindow: offer })
      const ready = async () => {
        await expect(guide).toBeVisible()
        await expect(page.locator('#return-received')).toHaveText('下家进贡给你 小王')
        await expect(page.locator('#tribute-log')).toBeEmpty()
        await expect(play).toHaveText('还贡')
        await expect(play).toBeDisabled()
        await expect(page.locator('#btn-pass')).toBeDisabled()
        await expect(page.locator('#btn-hint')).toBeDisabled()
        await expect(counts).toHaveText(['28', '26', '28', '26'])
        await expect.poll(async () => {
          const d = await read()
          return d.handDealing ? [] : d.layout.hitPoints.map(p => p.id).sort()
        }).toEqual([...choices].sort())
      }
      await ready()
      await drop()
      sync(prompt, { ...offer, remainingMs: 17_000 })
      await expect(page.locator('#hud-reconnect')).toBeHidden()
      await ready()
      const points = (await read()).layout.hitPoints
      await choose(points[0])
      await expect(play).toBeEnabled()
      await choose((await read()).layout.hitPoints.at(-1)!)
      await expect(play).toBeDisabled()
      await press('#btn-clear')
      await choose((await read()).layout.hitPoints.find(p => p.id === selected.id)!)
      await expect(play).toBeEnabled()
      expect((await read()).selectedIds).toEqual([selected.id])
      await page.screenshot({ path: info.outputPath('online-tribute-' + width + '.png') })
      await press('#btn-play')
      await expect.poll(actions).toEqual([{ type: 'player_action', action: {
        kind: 'tributeReturn', seat, cardId: selected.id, offerId: offer.offerId,
      } }])
      await expect(play).toBeDisabled()
      send({ type: 'return_ack', offerId: offer.offerId })
      if (touch) {
        await drop()
        sync(prompt, { offerId: offer.offerId, remainingMs: 12_000, submitted: true })
        await expect(page.locator('#hud-reconnect')).toBeHidden()
      }
      await page.keyboard.press('Enter')
      await play.dispatchEvent('click')
      await expect(play).toBeDisabled()
      await expect(page.locator('#btn-pass')).toBeDisabled()
      await expect(page.locator('#btn-hint')).toBeDisabled()

      // 下家用收到的还牌首出，其余两家过，本家应能正常跟牌。
      send({ type: 'game_start', ...complete, tribute: payments,
        tributeInfo: { double: true, kang: false, firstSeat: 2, automatic: [3] } })
      await expect(page.locator('#tribute-panel')).toBeVisible()
      await expect(page.locator('#tribute-panel')).toHaveCSS('opacity', '1')
      await expect(page.locator('#tribute-panel .tribute-pair').first()).toHaveText(/^下家进贡小王你还贡.4$/)
      send({ type: 'turn_notify', seat: 2, table: null })
      await expect(counts).toHaveText(['27', '27', '27', '27'])
      await expect(guide).toBeHidden()
      await expect(play).toHaveText('出牌')
      await expect.poll(async () => (await read()).handDealing).toBe(false)
      expect(actions()).toHaveLength(1)
      const table = getCombos([selected], '5')[0]
      send({ type: 'action_broadcast', action: { kind: 'play', cardIds: [selected.id], combo: table, seat: 2 } })
      for (const next of [3, 0] as const) {
        send({ type: 'turn_notify', seat: next, table })
        send({ type: 'action_broadcast', action: { kind: 'pass', seat: next } })
      }
      send({ type: 'turn_notify', seat, table })
      await expect(page.locator('#btn-hint')).toBeEnabled()
      await press('#btn-log-toggle')
      await expect(page.locator('#tribute-log')).toBeVisible()
      await expect(page.locator('#hud-log .tlog-entry')).toHaveCount(3)
      expect(await page.locator('#hud-log .tlog-entry.latest').evaluate(el => {
        const r = el.getBoundingClientRect(), log = el.parentElement!.getBoundingClientRect()
        return r.top >= log.top - 1 && r.bottom <= log.bottom + 1
      })).toBe(true)
      await page.screenshot({path: info.outputPath('played-log-' + width + '.png')})
      await press('#btn-log-toggle')
      await press('#btn-hint')
      await press('#btn-play')
      await expect.poll(actions).toHaveLength(2)
      expect(actions()[1]).toMatchObject({ type: 'player_action', action: { kind: 'play', seat } })
      expect(errors).toEqual([])
    })
  })
}
