// 真实回环 WebSocket + 与网页相同的传输层。四个席位均由各自客户端发牌或过，服务端不代打。
import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClientTransport } from '../src/net/ClientTransport'
import type { ClientMessage, PlayerAction, ServerMessage } from '../src/net/protocol'
import { singlePower, type Card } from '../src/core/cards'
import { initMatch } from '../src/core/scoring'
import { SEATS, partnerOf, teamOf } from '../src/core/deal'
import { attachGameServer } from './socket'
import { GameCoordinator, RoomManager } from './room'

type Message<K extends ServerMessage['type']> = Extract<ServerMessage, { type: K }>

class Peer {
  readonly client: ClientTransport
  private queue: ServerMessage[] = []
  private wake?: () => void

  constructor(url: string, readonly name: string) {
    this.client = new ClientTransport(url)
    this.client.setPlayerName(name)
    this.client.onMessage(msg => { this.queue.push(msg); this.wake?.() })
  }

  send(msg: ClientMessage): void { this.client.send(msg) }

  async next<K extends ServerMessage['type']>(type: K, accept?: (m: Message<K>) => boolean): Promise<Message<K>> {
    for (;;) {
      const idx = this.queue.findIndex(m => m.type === 'error' || (m.type === type && (!accept || accept(m as Message<K>))))
      if (idx >= 0) {
        const [m] = this.queue.splice(idx, 1)
        if (m.type === 'error' && type !== 'error') throw new Error(this.name + '：' + m.message)
        return m as Message<K>
      }
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(this.name + ' 未收到 ' + type)), 8500)
        this.wake = () => { clearTimeout(timeout); this.wake = undefined; resolve() }
      })
    }
  }
}

describe('联机实测', () => {
  let wss: WebSocketServer
  let rooms: RoomManager
  let url: string
  let peers: Peer[]

  beforeEach(async () => {
    vi.stubGlobal('WebSocket', WebSocket)
    vi.stubGlobal('sessionStorage', undefined)
    peers = []
    wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    rooms = attachGameServer(wss)
    await once(wss, 'listening')
    const address = wss.address()
    if (typeof address === 'string' || !address) throw new Error('未获得本地监听端口')
    url = 'ws://127.0.0.1:' + address.port
  })

  afterEach(async () => {
    for (const peer of peers) peer.client.disconnect()
    for (const ws of wss.clients) ws.terminate()
    await new Promise<void>(resolve => wss.close(() => resolve()))
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function connect(name: string): Promise<Peer> {
    const peer = new Peer(url, name)
    peers.push(peer)
    await peer.client.connect()
    return peer
  }

  async function same<K extends ServerMessage['type']>(players: Peer[], type: K): Promise<Message<K>> {
    const all = await Promise.all(players.map(p => p.next(type)))
    for (const msg of all.slice(1)) expect(msg).toEqual(all[0])
    return all[0]
  }

  it('四客户端建房、选座、每手同步、原位重连、整副结算与下一副进贡', async () => {
    const ai = vi.spyOn(GameCoordinator.prototype, 'aiDecide')
    const host = await connect('南家')
    host.send({ type: 'create_room', playerName: host.name })
    const { roomCode, resumeToken } = await host.next('room_created')
    expect(roomCode).toMatch(/^\d{4}$/)
    expect(resumeToken).toBeTruthy()
    const players = [host]
    for (const seat of SEATS) {
      if (seat !== 0) {
        const guest = await connect(['南家', '东家', '北家', '西家'][seat])
        players.push(guest)
        guest.send({ type: 'join_room', roomCode, playerName: guest.name })
        const joined = await guest.next('room_joined')
        expect(joined.players).toHaveLength(seat + 1)
        expect(JSON.stringify(joined)).not.toContain(resumeToken)
        guest.send({ type: 'select_seat', seat: 0 })
        expect((await guest.next('error')).message).toContain('占用')
      }
      const who = players[seat]
      who.send({ type: 'select_seat', seat })
      if (seat !== 3) await who.next('room_update', m => m.seats[seat] === who.client.playerId)
    }
    const ids = players.map(p => p.client.playerId)
    for (const p of players) {
      expect((await p.next('room_update', m => m.seats.every(Boolean))).seats).toEqual(ids)
    }
    const extra = await connect('第五人')
    extra.send({ type: 'join_room', roomCode, playerName: extra.name })
    expect((await extra.next('error')).message).toContain('已满')
    players[2].send({ type: 'start_game' })
    expect((await players[2].next('error')).message).toContain('房主')
    host.send({ type: 'start_game' })
    const deals = await Promise.all(players.map(p => p.next('game_start')))
    const hands = deals.map((m, s) => {
      expect(m.localSeat).toBe(s)
      expect(m.hand).toHaveLength(27)
      expect(m.seatPlayers.map(p => p?.playerId)).toEqual(ids)
      expect(m.seed).toBe(0)
      return m.hand as Card[]
    })
    expect(new Set(hands.flat().map(c => c.id)).size).toBe(108)
    let turn = await same(players, 'turn_notify')
    const head = turn.seat
    const partner = partnerOf(head)
    const other = players[(head + 1) % 4]
    other.send({ type: 'player_action', action: { kind: 'pass', seat: head } })
    expect((await other.next('error')).message).toContain('还没轮到你')
    players[head].send({ type: 'player_action', action: { kind: 'play', seat: head,
      cardIds: [hands[head][0].id, hands[head][0].id], combo: { type: 'pair', rank: 2, length: 2 } } })
    expect((await players[head].next('error')).message).toContain('无效手牌')

    // 自由出牌打单张，后手均选择过；首家打完后应由对家接风，再打完形成双下。
    let firstPass: Extract<PlayerAction, { kind: 'pass' }> | undefined
    let firstPassTurnId: string | undefined
    let steps = 0
    do {
      const seat = turn.seat
      let action: PlayerAction = { kind: 'pass', seat }
      if (!turn.table) {
        expect(seat).toBe(hands[head].length ? head : partner)
        const card = hands[seat].shift()!
        action = { kind: 'play', seat, cardIds: [card.id], combo: { type: 'single', rank: singlePower(card, '2'), length: 1 } }
      }
      if (steps === 1 && action.kind === 'pass') {
        firstPass = action
        firstPassTurnId = turn.turnId
      }
      if (steps === 5) {
        // 同一座位在下一墩再次轮到，网络或客户端迟发上一墩的过牌。
        expect(firstPass?.seat).toBe(seat)
        const received: ServerMessage['type'][] = []
        const unsub = players[seat].client.onMessage(message => received.push(message.type))
        players[seat].send({ type: 'player_action', action: firstPass!, turnId: firstPassTurnId ?? 'old-turn' })
        players[seat].send({ type: 'ping' })
        await vi.waitFor(() => expect(received).toContain('pong'))
        unsub()
        expect(received).toEqual(['error', 'pong'])
        expect((await players[seat].next('error')).message).toContain('本次出牌机会已结束')
        await players[seat].next('pong')
        expect(firstPassTurnId).toBeTruthy()
        expect(turn.turnId).not.toBe(firstPassTurnId)
      }
      players[seat].send({ type: 'player_action', action, turnId: turn.turnId })
      expect((await same(players, 'action_broadcast')).action).toEqual(action)
      steps++
      if (hands[partner].length === 0) break
      turn = await same(players, 'turn_notify')
      if (steps === 1) {
        const lost = players[turn.seat]
        lost.client.forceDrop()
        expect((await players[head].next('player_disconnected')).seat).toBe(turn.seat)
        extra.send({ type: 'join_room', roomCode, playerName: lost.name })
        expect((await extra.next('error')).message).toContain('已满')
        const sync = await lost.next('game_sync')
        expect(sync.localSeat).toBe(turn.seat)
        expect(sync.playerId).toBe(ids[turn.seat])
        expect(sync.hand).toEqual(hands[turn.seat])
        expect(sync.handCounts).toEqual(hands.map(h => h.length))
        expect(sync.currentTurn).toBe(turn.seat)
        expect(sync.table).toEqual(turn.table)
        expect(sync.trickPlays).toEqual([{ seat, cardIds: action.kind === 'play' ? action.cardIds : [], combo: turn.table }])
        expect(lost.client.connected).toBe(true)
      }
    } while (steps < 220)
    expect(steps).toBe(187)
    const end = await same(players, 'round_end')
    expect(end.finished.slice(0, 2)).toEqual([head, partner])
    expect(end.match.levels[teamOf(head)]).toBe('5')
    host.client.forceDrop()
    const sync = await host.next('game_sync')
    expect(sync.settling).toBe(true)
    expect(sync.finished).toEqual(end.finished)
    expect(sync.settlement).toEqual({ previous: '2', match: end.match })
    const next = await Promise.all(players.map(p => p.next('game_start')))
    expect(new Set(next.flatMap(m => m.hand.map(c => c.id))).size).toBe(108)
    for (const [i, deal] of next.entries()) {
      expect(deal.localSeat).toBe(i)
      expect(deal.hand).toHaveLength(27)
      expect(deal.level).toBe('5')
      expect(deal.openingNotice).toMatch(/贡/)
    }
    const opening = await same(players, 'turn_notify')
    for (const deal of next) {
      expect(deal.tributeInfo?.firstSeat).toBe(opening.seat)
      expect(deal.tributeInfo?.automatic).toEqual(deal.tribute?.slice(2).map(t => t.from) ?? [])
    }
    host.client.forceDrop()
    const restored = await host.next('game_sync')
    expect(restored.tributeInfo).toEqual(next[0].tributeInfo)
    expect(restored.tribute).toEqual(next[0].tribute)
    expect(restored.currentTurn).toBe(opening.seat)
    expect(ai).not.toHaveBeenCalled()
  }, 25000)

  it.each([true, false])('旧服重选期间不消费牌桌广播，抢座失败主动退房（抢座成功 %s）', async (ok) => {
    // 用旧版生产协议复现：先以未就座身份进房，下一条请求才选座。
    wss.removeAllListeners('connection')
    const incoming: ClientMessage['type'][] = []
    const roomCode = '1234'
    const deal: Omit<Message<'game_start'>, 'type' | 'seed' | 'openingNotice'> = {
      level: '2', localSeat: 0, banker: 0, hand: [], seatPlayers: [], matchLevels: ['2', '2'],
    }
    wss.on('connection', ws => {
      const send = (message: ServerMessage) => ws.send(JSON.stringify(message))
      ws.on('message', raw => {
        const msg = JSON.parse(raw.toString()) as ClientMessage
        incoming.push(msg.type)
        if (msg.type === 'create_room') {
          send({ type: 'room_created', roomCode, playerId: 'old' })
          send({ type: 'game_start', ...deal, seed: 1 })
        } else if (msg.type === 'join_room') {
          send({ type: 'room_joined', roomCode, playerId: 'new', isMidGame: true, availableSeats: [0],
            seats: [null, 'other', null, null], players: [] })
          send({ type: 'action_broadcast', action: { kind: 'pass', seat: 2 } })
          send({ type: 'turn_notify', seat: 0, table: null })
          send({ type: 'round_end', finished: [1, 3, 0, 2], match: initMatch(), tributePreview: '' })
        } else if (msg.type === 'select_seat') {
          if (!ok) return send({ type: 'error', message: '该座位已被占用' })
          send({ type: 'game_sync', ...deal, roomCode, playerId: 'new', currentTurn: 1, table: null,
            handCounts: [27, 27, 27, 27], finished: [], trickPlays: [] })
          send({ type: 'turn_notify', seat: 1, table: null })
        }
      })
    })
    const peer = await connect('甲')
    peer.send({ type: 'create_room', playerName: peer.name })
    await peer.next('game_start')
    const received: string[] = []
    peer.client.onMessage(msg => {
      received.push(msg.type)
      if (msg.type === 'room_joined') peer.send({ type: 'select_seat', seat: 0 })
    })
    peer.client.forceDrop()
    if (ok) {
      await peer.next('turn_notify', m => m.seat === 1)
      expect(received).toEqual(['room_joined', 'game_sync', 'turn_notify'])
      expect(peer.client.playerId).toBe('new')
      expect(peer.client.connected).toBe(true)
    } else {
      expect((await peer.next('error')).message).toContain('占用')
      expect(received).toEqual(['room_joined', 'error'])
      await vi.waitFor(() => expect(incoming).toContain('leave_room'))
      expect(peer.client.roomCode).toBeNull()
      expect(peer.client.connected).toBe(false)
    }
  }, 10000)

  it('建立连接过程中返回主菜单，连接回调不再发送请求或订阅前后台事件', async () => {
    const opening = new ClientTransport(url)
    const create = vi.spyOn(rooms, 'createRoom')
    const connected = opening.connect().then(() => {
      opening.enableVisibilityReconnect()
      opening.send({ type: 'create_room', playerName: '取消' })
    })
    opening.disconnect()
    await expect(connected).rejects.toThrow()
    const listen = vi.fn()
    vi.stubGlobal('document', { addEventListener: listen })
    vi.stubGlobal('window', { addEventListener: listen })
    opening.enableVisibilityReconnect()
    expect(listen).not.toHaveBeenCalled()
    expect(opening.connected).toBe(false)
    expect(create).not.toHaveBeenCalled()
  })

  it('创建或加入发出后立即返回，未收到回执也不占房间，其他玩家可马上开局', async () => {
    const host = await connect('房主')
    host.send({ type: 'create_room', playerName: host.name })
    const { roomCode } = await host.next('room_created')
    host.send({ type: 'select_seat', seat: 0 })
    await host.next('room_update')

    const guest = await connect('返回')
    guest.send({ type: 'join_room', roomCode, playerName: guest.name })
    guest.client.disconnect()
    await host.next('room_update', update => update.players.length === 2)
    await host.next('room_update', update => update.players.length === 1)
    host.send({ type: 'start_game' })
    expect((await host.next('game_start')).localSeat).toBe(0)

    const create = vi.spyOn(rooms, 'createRoom')
    const other = await connect('取消建房')
    other.send({ type: 'create_room', playerName: other.name })
    other.client.disconnect()
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    const pending = create.mock.results[0].value.roomCode
    await vi.waitFor(() => expect(rooms.getRoomInfo(pending)).toBeNull())
  })

  it('原标签页凭证恢复尚未收到确认时返回，保留原座和凭证供下次恢复', async () => {
    const host = await connect('房主')
    host.send({ type: 'create_room', playerName: host.name })
    const { roomCode, playerId, resumeToken } = await host.next('room_created')
    host.send({ type: 'select_seat', seat: 2 })
    await host.next('room_update')
    const storage = new Map([['guandan-resume-' + roomCode, resumeToken]])
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    const attempt = await connect('恢复')
    attempt.send({ type: 'join_room', roomCode, playerName: attempt.name })
    attempt.client.disconnect()
    await vi.waitFor(() => expect(rooms.getRoomInfo(roomCode)?.players[0]?.offline).toBe(true))
    const retry = await connect('重新恢复')
    retry.send({ type: 'join_room', roomCode, playerName: retry.name })
    const restored = await retry.next('room_joined')
    expect(restored.playerId).toBe(playerId)
    expect(restored.seats[2]).toBe(playerId)
    retry.client.disconnect()
    expect(storage.size).toBe(0)
    await vi.waitFor(() => expect(rooms.getRoomInfo(roomCode)).toBeNull())
  })

  it('大厅掉线恢复原身份、主动离开交接房主、旧客户端中途加入与选座同步', async () => {
    const host = await connect('甲')
    host.send({ type: 'create_room', playerName: host.name })
    const { roomCode, playerId } = await host.next('room_created')
    host.send({ type: 'select_seat', seat: 3 })
    await host.next('room_update')
    const guest = await connect('乙')
    guest.send({ type: 'join_room', roomCode, playerName: guest.name })
    await guest.next('room_joined')
    host.client.forceDrop()
    await guest.next('room_update', m => !!m.players[0]?.offline)
    const restored = await host.next('room_joined')
    expect(restored.playerId).toBe(playerId)
    expect(restored.seats[3]).toBe(playerId)
    host.client.disconnect()
    await guest.next('room_update', m => m.players.length === 1)
    guest.send({ type: 'select_seat', seat: 1 })
    guest.send({ type: 'start_game' })
    await guest.next('game_start')

    // 旧版本没有令牌，仍使用 join_room → room_joined → select_seat → game_sync。
    const legacy = new WebSocket(url)
    await once(legacy, 'open')
    const events: ServerMessage[] = []
    legacy.on('message', data => events.push(JSON.parse(data.toString())))
    legacy.send(JSON.stringify({ type: 'join_room', roomCode, playerName: '丙' }))
    await vi.waitFor(() => expect(events[0]).toMatchObject({ type: 'room_joined', isMidGame: true, availableSeats: [0, 2, 3] }))
    legacy.send(JSON.stringify({ type: 'select_seat', seat: 3 }))
    await vi.waitFor(() => expect(events.some(m => m.type === 'game_sync' && m.localSeat === 3)).toBe(true))
    legacy.close()
    await guest.next('player_disconnected')
    expect(rooms.getRoomInfo(roomCode)?.seats[3]).toBeNull()
    guest.client.disconnect()
    await vi.waitFor(() => expect(rooms.getRoomInfo(roomCode)).toBeNull())
  }, 10000)
})

describe('服务器保留座位与定时器', () => {
  // 只推进房间时钟，网络协议由上面的回环测试覆盖。
  const socket = () => ({ readyState: WebSocket.OPEN, close: vi.fn(), send: vi.fn() }) as unknown as WebSocket
  let rooms: RoomManager

  beforeEach(() => { vi.useFakeTimers(); rooms = new RoomManager() })
  afterEach(() => { rooms.dispose(); vi.useRealTimers(); vi.restoreAllMocks() })

  it('首家在首手延迟内换连接，game_sync 后等待出牌确认时不重复开放首手', () => {
    const clients = SEATS.map(socket)
    const host = rooms.createRoom('甲', clients[0], true)
    const code = host.roomCode
    const people = [host, ...clients.slice(1).map(ws => rooms.joinRoom(code, '乙', ws, true))]
    const ids = people.map(p => p.playerId!)
    for (const seat of SEATS) rooms.selectSeat(code, ids[seat], seat)
    const leader = rooms.startGame(code, ids[0]).firstTurn!.seat
    rooms.scheduleFirstTurn(code)
    vi.advanceTimersByTime(1000)
    const replacement = socket()
    expect(rooms.joinRoom(code, '甲', replacement, true, people[leader].resumeToken).ok).toBe(true)
    const sync = rooms.getGameSyncData(code, ids[leader])!
    expect(sync.currentTurn).toBe(leader)
    // 玩家已点「出牌」，首手通知定时器先于上行消息到期。
    vi.advanceTimersByTime(200)
    expect(replacement.send).not.toHaveBeenCalled()
    for (const seat of SEATS) expect(clients[seat].send).toHaveBeenCalledTimes(seat === leader ? 0 : 1)
    const card = (sync.hand as Card[])[0]
    const play = rooms.handleAction(code, ids[leader], { kind: 'play', cardIds: [card.id],
      combo: { type: 'single', rank: singlePower(card, '2'), length: 1 } })
    expect(play.ok).toBe(true)
    expect(play.turnNotify?.seat).toBe((leader + 1) % 4)
  })

  it('短暂掉线等候 8 秒，代打后能恢复本人手牌，所有人离线则暂停并清理空房', () => {
    // 这里验证代打时机与归属，固定出第一张，避免随机牌型触发耗时的困难 AI 搜索。
    const ai = vi.spyOn(GameCoordinator.prototype, 'aiDecide').mockImplementation(function (this: GameCoordinator, seat) {
      const c = this.round.hands[seat][0]
      return { kind: 'play', seat, cardIds: [c.id], combo: { type: 'single', rank: singlePower(c, this.level), length: 1 } }
    })
    const clients = SEATS.map(socket)
    const host = rooms.createRoom('甲', clients[0], true)
    const code = host.roomCode
    const people = [host, ...clients.slice(1).map(ws => rooms.joinRoom(code, '乙', ws, true))]
    const ids = people.map(p => p.playerId!)
    for (const s of SEATS) expect(rooms.selectSeat(code, ids[s], s).ok).toBe(true)
    const seat = rooms.startGame(code, ids[0]).firstTurn!.seat
    rooms.leaveRoom(code, ids[seat], clients[seat], true)
    vi.advanceTimersByTime(7999)
    expect(ai).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(ai).toHaveBeenCalledTimes(1)
    clients[seat] = socket()
    expect(rooms.joinRoom(code, '新连接', clients[seat], true, '错误凭证').ok).toBe(false)
    const restored = rooms.joinRoom(code, '新连接', clients[seat], true, people[seat].resumeToken)
    expect(restored.playerId).toBe(ids[seat])
    const sync = rooms.getGameSyncData(code, ids[seat])!
    expect((sync.hand as Card[]).length).toBeLessThan(27)
    expect(sync.currentTurn).not.toBe(seat)
    for (const s of SEATS) rooms.leaveRoom(code, ids[s], clients[s], true)
    vi.advanceTimersByTime(599_999)
    expect(ai).toHaveBeenCalledTimes(1)
    expect(rooms.getRoomInfo(code)?.players).toHaveLength(4)
    vi.advanceTimersByTime(1)
    expect(rooms.getRoomInfo(code)).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('旧连接的滞后关闭不会踢掉重连玩家，大厅掉线满 15 秒后释放座位', () => {
    const a = socket()
    const b = socket()
    const { roomCode: code, playerId: host, resumeToken } = rooms.createRoom('南', a, true)
    rooms.selectSeat(code, host, 0)
    rooms.joinRoom(code, '南', b, true, resumeToken)
    rooms.leaveRoom(code, host, a, true)
    expect(rooms.getClient(code, host)).toBe(b)
    expect(rooms.getRoomInfo(code)?.players[0].offline).toBe(false)
    rooms.leaveRoom(code, host, b, true)
    vi.advanceTimersByTime(14999)
    expect(rooms.getRoomInfo(code)?.players[0].offline).toBe(true)
    vi.advanceTimersByTime(1)
    expect(rooms.getRoomInfo(code)).toBeNull()
  })
})
