import { test, expect, type Page } from '@playwright/test'
import { interruptGraphics } from './interruptGraphics'
import { makeDeck } from '../src/core/cards'
import type { ClientMessage, PlayerAction, ServerMessage } from '../src/net/protocol'

type Frame<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>
type TestWindow = Omit<typeof window, '__THREE_GAME_DIAGNOSTICS__'> & {
  __TRANSPORT__: { forceDrop(): void }
  __THREE_GAME_DIAGNOSTICS__(): { handDealing: boolean; audioMix: {bank: string;lastCue: string;pan: number}; selected: number; avatars: {visible: boolean; loaded: boolean; usingDetail: boolean}; layout: {avatars: ({valid:boolean}|null)[]} }
}
const profiles = [
  { name: '南风', width: 960, height: 540, touch: false },
  { name: '东风', width: 740, height: 360, touch: true },
  { name: '北风', width: 920, height: 540, touch: false },
  { name: '西风', width: 375, height: 667, touch: true },
]

// 只读记录开发服的实际消息，排除 Vite 热更新连接。房间重连凭证不进入记录。
function observe(page: Page, seat: number, errors: string[]) {
  const starts: Frame<'game_start'>[] = []
  const turns: Frame<'turn_notify'>[] = []
  const syncs: Frame<'game_sync'>[] = []
  const drops: number[] = []
  const sent: PlayerAction[] = []
  const submittedTurnIds: (string | undefined)[] = []
  const received: PlayerAction[] = []
  const { touch, name } = profiles[seat]
  page.on('pageerror', (err) => errors.push(`${name}: ${err.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.location().url.endsWith('/favicon.ico')) errors.push(`${name}: ${msg.text()}`)
  })
  page.on('websocket', (ws) => {
    if (new URL(ws.url()).port !== '8787') return
    ws.on('framesent', ({ payload }) => {
      const m: ClientMessage = JSON.parse(payload.toString())
      if (m.type === 'player_action') {
        sent.push(m.action)
        submittedTurnIds.push(m.turnId)
      }
    })
    ws.on('framereceived', ({ payload }) => {
      const m: ServerMessage = JSON.parse(payload.toString())
      switch (m.type) {
        case 'game_start': starts.push(m); break
        case 'turn_notify': turns.push(m); break
        case 'action_broadcast': received.push(m.action); break
        case 'player_disconnected': drops.push(m.seat); break
        case 'game_sync': syncs.push(m); break
        case 'error': errors.push(`${name}: ${m.message}`); break
      }
    })
  })
  const press = (selector: string) => touch ? page.locator(selector).tap() : page.locator(selector).click()
  return { seat, page, name, press, starts, turns, syncs, drops, sent, submittedTurnIds, received }
}

test('四人跨设备建房、出牌、断线续局，四端牌量、相对座位与轮次一致', async ({ browser, baseURL }) => {
  test.setTimeout(180_000)
  const errors: string[] = []
  const contexts = await Promise.all(profiles.map(({ width, height, touch }) =>
    browser.newContext({ baseURL, viewport: { width, height }, isMobile: touch, hasTouch: touch, deviceScaleFactor: 1 })))
  try {
    const players = await Promise.all(contexts.map(async (ctx, seat) => {
      const page = await ctx.newPage()
      const player = observe(page, seat, errors)
      // 同一牌桌上的四个浏览器独立选择模型精度和画质，不共享本机偏好。
      await page.addInitScript(quality => localStorage.setItem('guandan.prefs',
        JSON.stringify({ quality, speed: 1.5, muted: false, musicVolume: 0, volume: .1 })), ['high','low','medium','medium'][seat])
      await page.goto('/')
      await player.press('.menu-online')
      await page.locator('#player-name').fill(player.name)
      return player
    }))
    const host = players[0]
    await host.press('#btn-create')
    const codeLabel = host.page.locator('#room-code-display')
    await expect(codeLabel).toHaveText(/^\d{4}$/)
    const code = await codeLabel.innerText()
    await Promise.all(players.map(async ({ page, seat, press }) => {
      if (seat !== 0) {
        await page.locator('#join-code').fill(code)
        await press('#btn-join')
        await expect(page.locator('#room-code-display')).toHaveText(code)
      }
      await press(`#seat-${seat}`)
      await expect(page.locator(`#seat-${seat}`)).toHaveClass(/mine/)
      await expect.poll(() => page.evaluate(() =>
        (window as TestWindow).__THREE_GAME_DIAGNOSTICS__().audioMix.lastCue)).toBe('jade')
      if (seat !== 0) await expect(page.locator('#btn-start')).toBeDisabled()
    }))
    await expect(host.page.locator('.seat-slot.occupied')).toHaveCount(4)
    await expect(host.page.locator('#btn-start')).toHaveText('开始游戏')
    await host.press('#btn-start')

    await expect.poll(() => players.map((p) => p.turns.length), { timeout: 30_000 }).toEqual([1, 1, 1, 1])
    const roster = host.starts[0].seatPlayers
    expect(roster.map((p) => p?.name)).toEqual(players.map((p) => p.name))
    expect(new Set(roster.map((p) => p?.playerId).filter(Boolean)).size).toBe(4)
    const hands = players.map(({ starts, seat }) => {
      expect(starts).toHaveLength(1)
      expect(starts[0]).toMatchObject({ localSeat: seat, level: '2', seatPlayers: roster })
      expect(starts[0].hand).toHaveLength(27)
      return new Set(starts[0].hand.map((c) => c.id))
    })
    expect(hands.flatMap((h) => [...h]).sort()).toEqual(makeDeck().map((c) => c.id).sort())
    await Promise.all(players.map(({ page }) => page.waitForFunction(
      () => !(window as TestWindow).__THREE_GAME_DIAGNOSTICS__().handDealing,
      undefined, { timeout: 40_000, polling: 200 },
    )))

    const first = host.turns[0].seat
    const history: PlayerAction[] = []
    let table: Frame<'turn_notify'>['table'] = null
    const checkTurn = async (current: number) => {
      await expect.poll(() => players.map((p) => p.turns.length)).toEqual(players.map(() => history.length + 1))
      const turnId = host.turns.at(-1)!.turnId
      expect(turnId).toEqual(expect.any(String))
      await Promise.all(players.map(async ({ seat, page, turns, received, sent }) => {
        expect(turns.at(-1)).toEqual({ type: 'turn_notify', seat: current, table, turnId })
        expect(received).toEqual(history)
        expect(sent).toEqual(history.filter((a) => a.seat === seat))
        // WS 用绝对座位，每端只在显示时将自己映射到 0。
        const expected = players.map((_, view) => {
          const absolute = (seat + view) % 4
          return {
            count: hands[absolute].size, active: absolute === current,
            role: ['', '下家', '队友', '上家'][view], name: view ? players[absolute].name : '你',
          }
        })
        await expect.poll(() => page.evaluate(() => [0, 1, 2, 3].map((view) => {
          const node = document.querySelector(`#hud .seat[data-seat="${view}"]`)!
          return {
            count: Number(node.querySelector('.cnt')!.textContent), active: node.classList.contains('active'),
            role: node.querySelector('.role')!.textContent, name: node.querySelector('.sname')!.textContent,
          }
        }))).toEqual(expected)
        await expect(page.locator('#btn-hint')).toBeEnabled({ enabled: current === seat })
        await expect(page.locator('#btn-pass')).toBeEnabled({ enabled: current === seat && !!table })
      }))
      expect(errors).toEqual([])
    }
    await checkTurn(first)
    // 真人远端也要持有可见的三维角色，而非只有 AI 桌才展示模型。
    for (const {page,seat} of players) {
      await page.waitForFunction(detailed => {
        const state = (window as TestWindow).__THREE_GAME_DIAGNOSTICS__()
        return state.avatars.visible && state.avatars.loaded && state.avatars.usingDetail === detailed &&
          state.layout.avatars.filter(box => box?.valid).length === 3
      }, seat === 0)
    }

    const act = async (seat: number, kind: 'play' | 'pass') => {
      const p = players[seat]
      const index = p.sent.length
      const turnId = p.turns.at(-1)!.turnId
      if (kind === 'play') {
        // 首手偶有 AAA222 等低点数组合，循环到最小单张，给后续玩家留出跟牌机会。
        for (let i = 0; i < 10; i++) {
          await p.press('#btn-hint')
          if (await p.page.evaluate(() => (window as TestWindow).__THREE_GAME_DIAGNOSTICS__().selected === 1)) break
        }
        await p.press('#btn-play')
      } else await p.press('#btn-pass')
      await expect.poll(() => p.sent.length).toBe(index + 1)
      const action = p.sent[index]
      expect(p.submittedTurnIds[index]).toBe(turnId)
      expect(action).toMatchObject({ seat, kind })
      if (action.kind === 'play') {
        expect(action.combo).toMatchObject({ type: 'single', length: 1 })
        if (table) expect(action.combo.rank).toBeGreaterThan(table.rank)
        expect(action.cardIds).toHaveLength(1)
        expect(hands[seat].delete(action.cardIds[0])).toBe(true)
        table = action.combo
      }
      history.push(action)
      if (history.slice(-3).every((a) => a.kind === 'pass')) table = null
      await checkTurn((seat + 1) % 4)
      if (history.length === 1) {
        // 同一个出牌动作在四个客户端的声像须分别对应自己、上家、对家和下家。
        await Promise.all(players.map(async viewer => {
          const relative = (seat + 4 - viewer.seat) % 4
          await expect.poll(() => viewer.page.evaluate(() => {
            const {bank,lastCue,pan} = (window as TestWindow).__THREE_GAME_DIAGNOSTICS__().audioMix
            return {bank,lastCue,pan}
          })).toEqual({bank:'ready', lastCue:'tap2', pan: [0,.52,0,-.52][relative] * .64})
        }))
      }
    }
    for (let i = 0; i < 4; i++) await act((first + i) % 4, 'play')
    await act(first, 'pass')

    // 在已有人过牌时让本墩最后出牌者掉线，当前选手暂停操作。
    const last = players[(first + 3) % 4]
    const current = (first + 1) % 4
    const log = last.page.locator('.tlog-entry')
    await expect(log).toHaveCount(history.length)
    const savedLog = await log.allTextContents()
    expect(savedLog.at(-1)).toMatch(/过$/)
    // 手机切后台时，图形上下文和网络可能同时失效。先恢复房间，再恢复绘制。
    const restore = await interruptGraphics(last.page)
    await last.page.evaluate(() => (window as TestWindow).__TRANSPORT__.forceDrop())
    await expect.poll(() => last.syncs.length, { timeout: 20_000 }).toBe(1)
    const sync = last.syncs[0]
    expect(sync).toMatchObject({
      roomCode: code, localSeat: last.seat, playerId: roster[last.seat]!.playerId,
      handCounts: [26, 26, 26, 26], currentTurn: current, table,
      turnId: host.turns.at(-1)!.turnId,
    })
    expect(sync.hand.map((c) => c.id).sort()).toEqual([...hands[last.seat]].sort())
    expect(sync.trickPlays).toEqual(history.filter(a => a.kind === 'play').map(({ kind: _, ...play }) => play))
    expect(sync.trickPasses).toEqual([{ seat: first, afterPlays: 4 }])
    for (const peer of players) if (peer !== last) expect(peer.drops).toEqual([last.seat])
    if (restore) {
      await expect(last.page.locator('.graphics-status')).toBeVisible()
      await restore()
    }
    await expect(last.page.locator('#hud-reconnect')).toBeHidden()
    await expect(log).toHaveText(savedLog)
    await checkTurn(current)
    for (let i = 1; i < 3; i++) await act((first + i) % 4, 'pass')
    await act(last.seat, 'play')
    expect(hands[last.seat].size).toBe(25)
    for (const {seat,page} of players) {
      expect(await page.evaluate(() => (window as TestWindow).__THREE_GAME_DIAGNOSTICS__().avatars.usingDetail)).toBe(seat === 0)
    }
  } finally {
    await Promise.all(contexts.map((ctx) => ctx.close()))
  }
})
