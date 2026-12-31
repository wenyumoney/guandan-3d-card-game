import { once } from 'node:events'
import { chromium, expect, test, type BrowserContext } from '@playwright/test'
import { WebSocket } from 'ws'
import { singlePower, type Card } from '../src/core/cards'
import type { ClientMessage, ServerMessage } from '../src/net/protocol'
import { localChromium } from './localChromium'

function frames<T extends ServerMessage['type']>(log: ServerMessage[], type: T) {
  return log.filter((m): m is Extract<ServerMessage, {type: T}> => m.type === type)
}

// 真正退出浏览器再复用其磁盘目录，无刷新、存储注入或测试服专用回座接口。
test('微信关闭后从首页和同桌邀请确认续局，主动离桌后不再恢复', async ({ baseURL }, info) => {
  expect(baseURL).toBe('http://127.0.0.1:5173')
  const errors: string[] = []
  const guests: { ws: WebSocket; log: ServerMessage[] }[] = []
  let active: BrowserContext | undefined
  const open = async (path: string, profile = 'owner', dropFirstSync = false) => {
    active = await chromium.launchPersistentContext(info.outputPath(profile), {
      executablePath: localChromium, baseURL, headless: true,
      viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 12; HUAWEI; wv) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Version/4.0 Chrome/109.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0',
    })
    const page = active.pages()[0] ?? await active.newPage()
    const log: ServerMessage[] = []
    const joins: { code: string; authenticated: boolean }[] = []
    page.on('pageerror', e => errors.push(e.message))
    const recordJoin = (payload: string | Buffer) => {
      const m: ClientMessage = JSON.parse(payload.toString())
      if (m.type === 'join_room') joins.push({ code: m.roomCode, authenticated: !!m.resumeToken })
    }
    let dropped: ServerMessage | undefined
    if (dropFirstSync) {
      // 使用真实服务端已构造的快照触发一次断线，模拟客户端在确认回座前失去网络。
      await page.routeWebSocket(/:8787(?:\/|$)/, client => {
        const server = client.connectToServer()
        client.onMessage(payload => {
          recordJoin(payload)
          server.send(payload)
        })
        server.onMessage(async payload => {
          const m: ServerMessage = JSON.parse(payload.toString())
          if (m.type === 'game_sync' && !dropped) {
            dropped = m
            await client.close({ code: 1012 })
            return
          }
          log.push(m)
          client.send(payload)
        })
      })
    } else {
      page.on('websocket', ws => {
        if (new URL(ws.url()).port !== '8787') return
        ws.on('framesent', ({ payload }) => recordJoin(payload))
        ws.on('framereceived', ({ payload }) => log.push(JSON.parse(payload.toString())))
      })
    }
    await page.goto(path)
    return { page, log, joins, context: active, get dropped() { return dropped } }
  }

  const send = (ws: WebSocket, msg: ClientMessage) => ws.send(JSON.stringify(msg))
  try {
    let phone = await open('/')
    const host = phone.page
    await host.locator('.menu-online').tap()
    await host.locator('#player-name').fill('南风')
    await host.locator('#btn-create').tap()
    await expect(host.locator('#room-code-display')).toHaveText(/^\d{4}$/)
    const code = await host.locator('#room-code-display').innerText()
    const id = frames(phone.log, 'room_created')[0].playerId
    await host.locator('#seat-0').tap()
    await expect(host.locator('#seat-0')).toHaveClass(/mine/)

    // 其余三席各用独立真实 WS，测试期间不让 AI 接管轮次。
    for (const seat of [1, 2, 3] as const) {
      const ws = new WebSocket('ws://127.0.0.1:8787')
      const log: ServerMessage[] = []
      guests.push({ ws, log })
      ws.on('message', data => log.push(JSON.parse(data.toString())))
      await once(ws, 'open')
      send(ws, { type: 'join_room', roomCode: code, playerName: '牌友' + seat })
      await expect.poll(() => frames(log, 'room_joined').length).toBe(1)
      send(ws, { type: 'select_seat', seat })
      await expect(host.locator('#seat-' + seat)).toHaveClass(/occupied/)
    }
    await host.locator('#btn-start').tap()
    const logs = [phone.log, ...guests.map(g => g.log)]
    const turns = (log: ServerMessage[]) => frames(log, 'turn_notify')
    await expect.poll(() => logs.every(log => turns(log).length === 1), { timeout: 30_000 }).toBe(true)
    const deal = frames(phone.log, 'game_start')[0]
    const ids = [id, ...guests.map(g => frames(g.log, 'room_joined')[0].playerId)]
    expect(new Set(ids).size).toBe(4)
    for (const [seat, log] of logs.entries()) {
      const start = frames(log, 'game_start')[0]
      expect(start.localSeat).toBe(seat)
      expect(start.seatPlayers.map(p => p?.playerId)).toEqual(ids)
    }

    const first = turns(phone.log)[0].seat
    if (first === 0) {
      await host.locator('#btn-hint').tap()
      await host.locator('#btn-play').tap()
    } else {
      const { hand, level } = frames(logs[first], 'game_start')[0]
      const power = (c: typeof hand[number]) => singlePower(c as Card, level)
      const card = hand.reduce((a, b) => power(a) < power(b) ? a : b)
      send(guests[first - 1].ws, { type: 'player_action', action: {
        kind: 'play', seat: first, cardIds: [card.id], combo: { type: 'single', rank: power(card), length: 1 },
      } })
      if (first === 3) await host.locator('#btn-pass').tap()
    }
    const actions = first === 3 ? 2 : 1
    await expect.poll(() => logs.every(log => turns(log).length === actions + 1)).toBe(true)
    const next = turns(phone.log).at(-1)!
    expect(next.seat).not.toBe(0)
    const play = frames(phone.log, 'action_broadcast')[0].action
    if (play.kind !== 'play') throw new Error('首手必须出牌')
    const counts = [27, 27, 27, 27]
    counts[first] -= play.cardIds.length
    const hand = deal.hand.filter(c => first !== 0 || !play.cardIds.includes(c.id))
    const invitation = '/?room=' + code
    const hostStatus = (offline: boolean) => guests.every(({ log }) => {
      const room = frames(log, 'room_update').at(-1)
      return room?.seats.every((player, seat) => player === ids[seat]) &&
        room.players.some(p => p.id === id && p.seat === 0 && p.offline === offline)
    })

    for (const path of ['/', invitation]) {
      await phone.context.close()
      await expect.poll(() => hostStatus(true)).toBe(true)
      if (path === '/') {
        const outsider = await open(invitation, 'visitor')
        await expect(outsider.page.locator('#lobby-status')).toContainText('房间已满')
        await expect(outsider.page.locator('#front-rejoin')).toHaveCount(0)
        expect(outsider.joins).toEqual([{ code, authenticated: false }])
        expect(frames(outsider.log, 'game_sync')).toHaveLength(0)
        await outsider.context.close()
      }

      const dropFirstSync = path === '/'
      phone = await open(path, 'owner', dropFirstSync)
      const entry = phone.page.locator('#front-rejoin')
      await expect(entry).toContainText(code)
      expect(phone.joins).toEqual([])
      expect(hostStatus(true)).toBe(true)
      await entry.tap()
      if (dropFirstSync) await expect(phone.page.locator('#lobby-status')).toContainText('正在重试恢复原座位')
      await expect(phone.page.locator('#hud-room-code')).toHaveText('房间 ' + code)
      const expectedJoin = { code, authenticated: true }
      expect(phone.joins).toEqual(dropFirstSync ? [expectedJoin, expectedJoin] : [expectedJoin])
      await expect.poll(() => hostStatus(false)).toBe(true)
      const syncs = frames(phone.log, 'game_sync')
      expect(syncs).toHaveLength(1)
      expect(phone.dropped).toEqual(dropFirstSync ? syncs[0] : undefined)
      expect(syncs[0]).toMatchObject({
        roomCode: code, playerId: id, localSeat: 0, level: deal.level,
        currentTurn: next.seat, table: next.table, handCounts: counts,
        trickPlays: [{ seat: first, cardIds: play.cardIds, combo: play.combo }],
      })
      expect(syncs[0].seatPlayers.map(p => p?.playerId)).toEqual(ids)
      expect(syncs[0].hand.map(c => c.id).sort()).toEqual(hand.map(c => c.id).sort())
      await expect(phone.page.locator('#hud .seat .cnt')).toHaveText(counts.map(String))
    }

    const pass = { kind: 'pass', seat: next.seat } as const
    send(guests[next.seat - 1].ws, { type: 'player_action', action: pass })
    await expect.poll(() => [
      frames(phone.log, 'action_broadcast')[0]?.action,
      ...guests.map(g => frames(g.log, 'action_broadcast')[actions]?.action),
    ]).toEqual([pass, pass, pass, pass])

    await phone.page.locator('#btn-settings').tap()
    phone.page.once('dialog', dialog => dialog.accept())
    await phone.page.locator('#btn-leave-table').tap()
    await expect(phone.page.locator('.menu-online')).toBeVisible()
    await expect(phone.page.locator('#front-rejoin')).toHaveCount(0)
    await expect.poll(() => guests.every(({ log }) =>
      frames(log, 'room_update').at(-1)?.seats[0] === null)).toBe(true)
    await phone.context.close()
    phone = await open('/')
    await expect(phone.page.locator('.menu-online')).toBeVisible()
    await expect(phone.page.locator('#front-rejoin')).toHaveCount(0)
    expect(phone.joins).toEqual([])
    for (const { log } of guests) expect(frames(log, 'error')).toEqual([])
    expect(errors).toEqual([])
  } finally {
    for (const { ws } of guests) {
      if (ws.readyState === WebSocket.OPEN) send(ws, { type: 'leave_room' })
      ws.close()
    }
    await active?.close()
  }
})
