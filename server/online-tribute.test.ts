// 只固定本文件新建的房间洗牌源。四个客户端使用真实回环 WebSocket、房间管理和计时器。
import { on, once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import { expect, it, vi } from 'vitest'
import { makeDeck, singlePower, type Card } from '../src/core/cards'
import { deal, SEATS, type Seat } from '../src/core/deal'
import { returnChoices } from '../src/core/scoring'
import type { ClientMessage, PlayerAction, ServerMessage } from '../src/net/protocol'
import { GameCoordinator } from './room'
import { attachGameServer } from './socket'

vi.mock('./room', async importOriginal => {
  const actual = await importOriginal<typeof import('./room')>()
  return { ...actual, RoomManager: class extends actual.RoomManager { constructor() { super(1) } } }
})

type EventName = ServerMessage['type']
type Message<T extends EventName> = Extract<ServerMessage, { type: T }>
const ids = (cards: { id: string }[]) => cards.map(c => c.id).sort()
const single = (seat: Seat, card: Card, level: '2' | '5'): PlayerAction => ({
  kind: 'play', seat, cardIds: [card.id], combo: { type: 'single', rank: singlePower(card, level), length: 1 },
})

it.each([false, true])('四人联机双贡、选牌中断线和自主还牌，二游也手选 %s', async manualSecond => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  const sockets = new Set<WebSocket>()
  const ai = vi.spyOn(GameCoordinator.prototype, 'aiDecide')
  attachGameServer(server)
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('本机监听失败')
    const endpoint = 'ws://127.0.0.1:' + address.port
    const connect = async () => {
      const socket = new WebSocket(endpoint)
      sockets.add(socket)
      const stream = on(socket, 'message')
      await once(socket, 'open')
      // 只允许房间名单更新穿插，不跳过意外的发牌、牌权、其他席的回执或错误。
      const read = async <T extends EventName>(type: T): Promise<Message<T>> => {
        for (;;) {
          const frame = await stream.next()
          if (frame.done) throw new Error('等待 ' + type + ' 时连接已结束')
          const msg: ServerMessage = JSON.parse(frame.value[0].toString())
          if (msg.type === type) return msg as Message<T>
          if (msg.type !== 'room_update') throw new Error('等待 ' + type + ' 却收到 ' + JSON.stringify(msg))
        }
      }
      return { socket, read, send: (m: ClientMessage) => socket.send(JSON.stringify(m)) }
    }
    const peers = await Promise.all(SEATS.map(connect))
    const all = <T extends EventName>(type: T) => Promise.all(peers.map(peer => peer.read(type)))
    const same = async <T extends EventName>(type: T) => {
      const events = await all(type)
      for (const event of events.slice(1)) expect(event).toEqual(events[0])
      return events[0]
    }
    const identities: { playerId: string; resumeToken: string }[] = []
    let roomCode = ''
    for (const seat of SEATS) {
      const peer = peers[seat]
      const playerName = '牌手' + seat
      peer.send(seat === 0 ? { type: 'create_room', playerName, resumable: true }
        : { type: 'join_room', roomCode, playerName, resumable: true })
      const joined = await peer.read(seat === 0 ? 'room_created' : 'room_joined')
      expect(joined.resumeToken).toBeTruthy()
      identities.push({ playerId: joined.playerId, resumeToken: joined.resumeToken! })
      roomCode = joined.roomCode
      peer.send({ type: 'select_seat', seat })
      while ((await peer.read('room_update')).seats[seat] !== joined.playerId) { /* 等待座位确认 */ }
    }
    peers[0].send({ type: 'start_game' })
    const first = await all('game_start')
    expect(first.map(m => m.manualReturn)).toEqual([false, false, false, false])
    for (const message of first) expect(message).not.toHaveProperty('tribute')
    const manual = [manualSecond, false, true, false]
    for (const seat of SEATS) {
      if (!manual[seat]) continue
      peers[seat].send({ type: 'set_return_mode', manual: true })
      expect((await peers[seat].read('return_mode')).manual).toBe(true)
    }

    // 固定牌序由北家首出，每手领单张，三家过牌。北家走完后南家接风，形成双下。
    const hands = first.map(m => m.hand as Card[])
    for (let i = 0; i < 187; i++) {
      const { seat, table } = await same('turn_notify')
      const action: PlayerAction = table ? { kind: 'pass', seat } : single(seat, hands[seat].shift()!, '2')
      peers[seat].send({ type: 'player_action', action })
      expect((await same('action_broadcast')).action).toEqual(action)
    }
    const end = await same('round_end')
    expect(end.finished).toEqual([2, 0, 1, 3])
    expect(end.match.levels[0]).toBe('5')

    // 1 贡大王给 2，3 贡方块 5 给 0。未手选时两席的自动还牌都是 2。
    const originals = deal(1, end.finished).hands
    const expected = originals.map(hand => new Set(ids(hand)))
    const transfer = (from: Seat, to: Seat, id: string) => {
      expect(expected[from].delete(id)).toBe(true)
      expected[to].add(id)
    }
    transfer(1, 2, 'JOKER-bj-0')
    transfer(3, 0, 'D-5-1')
    if (!manualSecond) transfer(0, 3, 'D-2-0')
    const prompts = await all('return_prompt')
    const counts = manualSecond ? [28, 26, 28, 26] : [27, 26, 28, 27]
    expect(ids(prompts.flatMap(p => p.hand))).toEqual(ids(makeDeck()))
    for (const seat of SEATS) {
      const { hand, localSeat, returnWindow: offer, seatPlayers } = prompts[seat]
      expect(localSeat).toBe(seat)
      expect(prompts[seat]).not.toHaveProperty('tribute')
      expect(prompts[seat]).not.toHaveProperty('tributeInfo')
      expect(prompts[seat].openingNotice).toBeUndefined()
      expect(hand).toHaveLength(counts[seat])
      expect(ids(hand)).toEqual([...expected[seat]].sort())
      expect(seatPlayers.map(s => s?.cardCount)).toEqual(counts)
      if (manual[seat]) {
        expect(offer.received).toEqual(seat === 2 ? { suit: 'JOKER', rank: 'bj' } : { suit: 'D', rank: '5' })
        expect(offer.offerId).toBeTruthy()
        expect(offer.to).toBe(seat === 2 ? 1 : 3)
        expect(offer.choices?.slice().sort()).toEqual(ids(returnChoices(originals[seat], '5')))
        expect(offer.remainingMs).toBeGreaterThan(0)
      } else {
        expect(offer.choices).toBeUndefined()
        expect(offer.to).toBeUndefined()
        expect(offer.received).toBeUndefined()
      }
    }

    const reconnect = async (seat: Seat) => {
      peers[seat].socket.terminate()
      for (const other of SEATS) {
        if (other !== seat) expect((await peers[other].read('player_disconnected')).seat).toBe(seat)
      }
      const resumed = peers[seat] = await connect()
      resumed.send({ type: 'join_room', roomCode, playerName: '牌手' + seat, resumable: true,
        resumeToken: identities[seat].resumeToken })
      const sync = await resumed.read('game_sync')
      expect(sync).toMatchObject({ playerId: identities[seat].playerId, localSeat: seat, manualReturn: true, handCounts: counts })
      expect(sync).not.toHaveProperty('tribute')
      expect(ids(sync.hand)).toEqual(ids(prompts[seat].hand))
      expect(sync.returnWindow?.offerId).toBe(prompts[seat].returnWindow.offerId)
      expect(sync.returnWindow?.remainingMs).toBeGreaterThan(0)
      expect(sync.returnWindow?.remainingMs).toBeLessThanOrEqual(prompts[seat].returnWindow.remainingMs)
      return sync.returnWindow!
    }
    const submit = (seat: Seat, cardId: string, offerId = prompts[seat].returnWindow.offerId): PlayerAction =>
      ({ kind: 'tributeReturn', seat, cardId, offerId })
    const reject = async (seat: Seat, action: PlayerAction) => {
      peers[seat].send({ type: 'player_action', action })
      expect((await peers[seat].read('error')).message.length).toBeGreaterThan(0)
    }
    const opening = single(1, prompts[1].hand[0] as Card, '5')
    await reject(1, opening)
    await reject(1, submit(2, 'H-10-0'))
    await reject(2, { kind: 'tributeReturn', seat: 2, cardId: 'H-10-0' })
    await reject(2, submit(2, 'H-10-0', '旧副'))
    await reject(2, submit(2, 'JOKER-bj-0'))
    await reject(2, submit(2, 'C-5-0'))
    const restored = await reconnect(2)
    expect(restored.choices).toEqual(prompts[2].returnWindow.choices)
    expect(restored.submitted).not.toBe(true)

    for (const seat of [2, 0] as const) {
      if (!manual[seat]) continue
      const selected = seat === 2 ? 'H-10-0' : 'S-10-1'
      transfer(seat, seat === 2 ? 1 : 3, selected)
      peers[seat].send({ type: 'player_action', action: submit(seat, selected) })
      expect((await peers[seat].read('return_ack')).offerId).toBe(prompts[seat].returnWindow.offerId)
      if (seat === 2 && manualSecond) {
        await reject(2, submit(2, 'D-9-1'))
        expect((await reconnect(2)).submitted).toBe(true)
      }
    }
    const deals = await all('game_start')
    expect(ids(deals.flatMap(p => p.hand))).toEqual(ids(makeDeck()))
    // 等两席都确认后才公开牌面。公共消息没有物理牌号，也不能用预选最小牌覆盖手选结果。
    const publicTribute = [
      { from: 1, to: 2, card: { suit: 'JOKER', rank: 'bj' } },
      { from: 3, to: 0, card: { suit: 'D', rank: '5' } },
      { from: 2, to: 1, card: { suit: 'H', rank: '10' } },
      { from: 0, to: 3, card: manualSecond ? { suit: 'S', rank: '10' } : { suit: 'D', rank: '2' } },
    ]
    for (const seat of SEATS) {
      expect(deals[seat].localSeat).toBe(seat)
      expect(deals[seat]).toHaveProperty('tribute', publicTribute)
      expect(deals[seat].tributeInfo).toEqual({ firstSeat: 1, double: true, kang: false, automatic: manualSecond ? [] : [0] })
      expect(deals[seat].openingNotice).toContain('♥10')
      expect(deals[seat].hand).toHaveLength(27)
      expect(ids(deals[seat].hand)).toEqual([...expected[seat]].sort())
      expect(deals[seat].manualReturn).toBe(manual[seat])
    }
    expect(await same('turn_notify')).toMatchObject({ seat: 1, table: null })
    await reject(2, submit(2, 'D-9-1'))
    peers[1].send({ type: 'player_action', action: opening })
    expect((await same('action_broadcast')).action).toEqual(opening)
    expect((await same('turn_notify')).seat).toBe(2)
    expect(ai).not.toHaveBeenCalled()
  } finally {
    ai.mockRestore()
    for (const socket of sockets) socket.terminate()
    for (const socket of server.clients) socket.terminate()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}, 25_000)
