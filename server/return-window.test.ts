import { WebSocket } from 'ws'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { singlePower, type Card } from '../src/core/cards'
import { SEATS, type Seat } from '../src/core/deal'
import { prepareRound } from '../src/core/scoring'
import type { ServerMessage } from '../src/net/protocol'
import { GameCoordinator, RoomManager } from './room'
import { PendingReturns } from './return-window'

function endpoint() {
  const events: ServerMessage[] = []
  const ws = {
    readyState: WebSocket.OPEN, close: vi.fn(),
    send: (raw: string) => events.push(JSON.parse(raw)),
  } as unknown as WebSocket
  return { ws, events }
}

let rooms: RoomManager
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  rooms = new RoomManager(1)
})
afterEach(() => {
  rooms.dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// 首副北家头游，南家接风后双下，第二副北、南同时手选还贡。
function waiting(startNext = true) {
  const clients = SEATS.map(endpoint)
  const host = rooms.createRoom('南', clients[0].ws, true)
  const code = host.roomCode
  const people = [host, ...clients.slice(1).map(c => rooms.joinRoom(code, '客', c.ws, true))]
  const id = (seat: Seat) => people[seat].playerId!
  for (const s of SEATS) rooms.selectSeat(code, id(s), s)
  expect(rooms.setReturnMode(code, id(0), true).ok).toBe(false)
  const first = rooms.startGame(code, id(0))
  for (const s of [0, 2] as const) expect(rooms.setReturnMode(code, id(s), true).ok).toBe(true)
  const hands = first.startMessages!.map(m => m.hand.slice() as Card[])
  let current = first.firstTurn!.seat
  let lead = true
  for (let i = 0; i < 187; i++) {
    const c = lead ? hands[current].shift() : undefined
    const step = rooms.handleAction(code, id(current), c
      ? { kind: 'play', cardIds: [c.id], combo: { type: 'single', rank: singlePower(c, '2'), length: 1 } }
      : { kind: 'pass' })
    if (!step.ok) throw new Error(step.error)
    if (step.turnNotify) {
      current = step.turnNotify.seat as Seat
      lead = !step.turnNotify.table
    }
  }
  if (startNext) vi.advanceTimersByTime(5000)
  const message = clients[2].events[0]
  if (startNext && message?.type !== 'return_prompt') throw new Error('未收到还贡邀请')
  const offerId = message?.type === 'return_prompt' ? message.returnWindow.offerId : undefined
  const offer = (s: Seat, cardId: string) => ({ kind: 'tributeReturn', seat: s, cardId, offerId })
  const submit = (seat: Seat, cardId: string) => rooms.handleAction(code, id(seat), offer(seat, cardId))
  const sync = (seat: Seat) => rooms.getGameSyncData(code, id(seat)) as Extract<ServerMessage, { type: 'game_sync' }>
  const leave = (s: Seat, interrupt = true) => rooms.leaveRoom(code, id(s), clients[s].ws, interrupt)
  const resume = (s: Seat) => {
    clients[s] = endpoint()
    expect(rooms.joinRoom(code, '客', clients[s].ws, true, people[s].resumeToken).playerId).toBe(id(s))
    return sync(s)
  }
  return { clients, code, id, offer, submit, sync, leave, resume }
}

it('双贡计时 20 秒，只替未确认者还最小牌，确认结果在正式开局前保密', () => {
  const { clients, code, id, submit, sync } = waiting()
  expect(submit(2, 'H-10-0').ok).toBe(true)
  expect(rooms.setReturnMode(code, id(0), false).ok).toBe(true)
  vi.advanceTimersByTime(19_999)
  expect(sync(0).returnWindow?.remainingMs).toBe(1)
  expect(sync(0).manualReturn).toBe(false)
  expect(sync(0).returnWindow?.choices).toContain('S-10-1')
  expect(sync(2).returnWindow?.submitted).toBe(true)
  expect(sync(1).returnWindow?.submitted).toBeUndefined()
  expect(sync(1).handCounts).toEqual([28, 26, 28, 26])
  expect(JSON.stringify(sync(1))).not.toContain('H-10-0')
  expect(clients[1].events.map(m => m.type)).toEqual(['return_prompt'])
  vi.advanceTimersByTime(1)
  expect(sync(0).returnWindow).toBeUndefined()
  expect(sync(1).handCounts).toEqual([27, 27, 27, 27])
  expect(sync(1).hand.map(c => c.id)).toContain('H-10-0')
  const defaults = prepareRound(1, '5', [2, 0, 1, 3])
  expect(sync(3).hand).toEqual(defaults.hands[3])
  expect(submit(0, 'S-10-1').ok).toBe(false)
  expect(sync(1).tributeInfo).toEqual({ firstSeat: 1, double: true, kang: false, automatic: [0] })
  vi.advanceTimersByTime(3599)
  expect(clients[1].events.map(m => m.type)).toEqual(['return_prompt', 'game_start'])
  vi.advanceTimersByTime(1)
  expect(clients[1].events.map(m => m.type)).toEqual(['return_prompt', 'game_start', 'turn_notify'])
  expect(sync(1).currentTurn).toBe(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('掉线首出席不会在还贡中代打，全员离线暂停计时，原座回桌继续', () => {
  const { clients, code, submit, sync, leave, resume } = waiting()
  const ai = vi.spyOn(GameCoordinator.prototype, 'aiDecide')
  leave(1)
  rooms.scheduleAiTurn(code, 1)
  rooms.scheduleFirstTurn(code)
  vi.advanceTimersByTime(9_500)
  expect(ai).not.toHaveBeenCalled()
  expect(clients[2].events.map(e => e.type)).toEqual(['return_prompt'])
  for (const s of [0, 2, 3] as const) leave(s)
  vi.advanceTimersByTime(30_000)
  expect(resume(2).returnWindow?.remainingMs).toBe(10_500)
  vi.advanceTimersByTime(1_500)
  expect(resume(0).returnWindow?.remainingMs).toBe(9_000)
  expect(submit(2, 'H-10-0').ok).toBe(true)
  expect(submit(0, 'S-10-1').ok).toBe(true)
  expect(sync(0).handCounts).toEqual([27, 27, 27, 27])
  expect(resume(1).hand.map(c => c.id)).toContain('H-10-0')
  expect(resume(3).hand.map(c => c.id)).toContain('S-10-1')
  vi.advanceTimersByTime(22_000)
  expect(ai).not.toHaveBeenCalled()
  expect(clients[2].events.map(e => e.type)).toEqual(['return_ack', 'game_start', 'turn_notify'])
  expect(vi.getTimerCount()).toBe(0)
})

it('主动退出释放手选权，新玩家接手不能代替前人确认，同桌可继续', () => {
  const { code, leave, submit, offer, sync } = waiting()
  leave(0, false)
  const fresh = endpoint()
  const joined = rooms.joinRoom(code, '替补', fresh.ws, true)
  const playerId = joined.playerId!
  const replacement = rooms.selectSeat(code, playerId, 0)
  expect(replacement.ok).toBe(true)
  expect(replacement.syncData?.manualReturn).toBe(false)
  expect(replacement.syncData?.returnWindow).not.toHaveProperty('choices')
  expect(rooms.handleAction(code, playerId, offer(0, 'S-10-1')).ok).toBe(false)
  expect(submit(2, 'H-10-0').ok).toBe(true)
  expect(fresh.events.map(e => e.type)).toEqual(['game_start'])
  expect(sync(3).hand).toEqual(prepareRound(1, '5', [2, 0, 1, 3]).hands[3])
})

it('旧客户端在双贡期间接管首出席时等待手选，开局后才轮到自己', () => {
  const { code, leave, submit, sync } = waiting()
  leave(1, false)
  const legacy = endpoint()
  const joined = rooms.joinRoom(code, '旧版东家', legacy.ws)
  expect(joined.resumeToken).toBeUndefined()
  const playerId = joined.playerId!
  const first = rooms.selectSeat(code, playerId, 1).syncData
  // 旧端只看 currentTurn 是否为自己。新端识别 returnWindow，保持真实首出席。
  expect(first).toMatchObject({ localSeat: 1, currentTurn: 2, handCounts: [28, 26, 28, 26] })
  expect(first?.returnWindow).not.toHaveProperty('choices')
  expect(sync(3).currentTurn).toBe(1)
  expect(submit(2, 'H-10-0').ok).toBe(true)
  const waitingForSouth = rooms.getGameSyncData(code, playerId)
  expect(waitingForSouth?.currentTurn).toBe(0)
  expect(JSON.stringify(waitingForSouth)).not.toContain('H-10-0')
  const play = { kind: 'play', seat: 1, cardIds: ['H-10-0'], combo: { type: 'single', rank: 10, length: 1 } }
  expect(rooms.handleAction(code, playerId, play)).toEqual({ ok: false, error: '请稍候，正在还贡' })
  expect(submit(0, 'S-10-1').ok).toBe(true)
  expect(rooms.getGameSyncData(code, playerId)?.currentTurn).toBe(1)
  vi.advanceTimersByTime(3599)
  expect(legacy.events.map(e => e.type)).toEqual(['game_start'])
  vi.advanceTimersByTime(1)
  expect(legacy.events.map(e => e.type)).toEqual(['game_start', 'turn_notify'])
  expect(legacy.events[1]).toMatchObject({ seat: 1, table: null })
  expect(rooms.handleAction(code, playerId, play).ok).toBe(true)
})

it('回座保留期结束时清理还贡倒计时、释放房间，无遗留回调', () => {
  const { code, leave } = waiting()
  for (const s of SEATS) leave(s)
  vi.advanceTimersByTime(599_999)
  expect(rooms.getRoomInfo(code)).not.toBeNull()
  vi.advanceTimersByTime(1)
  expect(rooms.getRoomInfo(code)).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it('关闭服务取消仍在倒计时的邀请', () => {
  const { clients } = waiting()
  rooms.dispose()
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(25_000)
  expect(clients[0].events.map(e => e.type)).toEqual(['return_prompt'])
})

it('单贡只允许原手牌，给队友还牌仍由末游首出，超过截止时刻的动作无效', () => {
  const initial = prepareRound(5, '3', [0, 1, 3, 2], 0)
  const deal = prepareRound(5, '3', [0, 1, 3, 2])
  const window = new PendingReturns(deal, '3', () => '甲')
  window.resume(() => window.finish())
  const state = window.forPlayer(0, '甲')
  expect(state.to).toBe(2)
  expect(state.choices!.sort()).toEqual(initial.pending!.choices.map(c => c.id).sort())
  expect(state.choices).not.toContain(initial.tribute!.transfers[0].card.id)
  vi.setSystemTime(Date.now() + 20000)
  expect(window.submit(0, '甲', { seat: 0, cardId: state.choices![0], offerId: state.offerId })).toContain('过期')
  window.finish()
  expect(deal.hands).toEqual(prepareRound(5, '3', [0, 1, 3, 2]).hands)
  expect(deal.firstSeat).toBe(2)
})

function keepSnapshots() {
  let saved: import('./room').SavedRoom | undefined
  const open = () => new RoomManager(1, {
    put(room) { saved = JSON.parse(JSON.stringify(room)) },
    load() { return saved ? [saved] : [] },
    forget() { saved = undefined },
    close() {},
  })
  rooms.dispose()
  rooms = open()
  return () => {
    rooms.prepareShutdown()
    rooms.dispose()
    rooms = open()
  }
}

it('双贡已确认一席后重启，保留编号、未公开选择、计时和剩余手牌', () => {
  const reboot = keepSnapshots()
  const { submit, sync, resume } = waiting()
  vi.advanceTimersByTime(3400)
  const before = sync(0)
  expect(submit(2, 'H-10-0').ok).toBe(true)
  reboot()
  vi.advanceTimersByTime(120_000)
  expect(resume(0).returnWindow).toEqual(before.returnWindow)
  expect(resume(2).returnWindow?.submitted).toBe(true)
  expect(resume(1).returnWindow?.choices).toBeUndefined()
  expect(resume(3).handCounts).toEqual([28,26,28,26])
  expect(submit(2, 'H-10-0').ok).toBe(false)
  expect(submit(0, 'S-10-1').ok).toBe(true)
  expect(sync(0).handCounts).toEqual([27,27,27,27])
  expect(sync(1).hand.concat(sync(3).hand).map(c=>c.id)).toEqual(expect.arrayContaining(['H-10-0','S-10-1']))
  expect(sync(2).level).toBe('5')
  const { tribute, tributeInfo } = sync(2)
  expect(tributeInfo).toEqual({ firstSeat: 1, double: true, kang: false, automatic: [] })
  expect(tribute).toHaveLength(4)
  expect(tribute![2].card).toEqual({ suit: 'H', rank: '10' })
  expect(tribute![3].card).toEqual({ suit: 'S', rank: '10' })
  reboot()
  for (const seat of SEATS) {
    const resumed = resume(seat)
    expect(resumed.tribute).toEqual(tribute)
    expect(resumed.tributeInfo).toEqual(tributeInfo)
    expect(resumed.handCounts).toEqual([27, 27, 27, 27])
    expect(resumed.returnWindow).toBeUndefined()
  }
})

it('重启不延长已经离线的保座期，空房过期后从存档消失', () => {
  const reboot = keepSnapshots()
  const { code, leave } = waiting()
  for (const s of SEATS) leave(s)
  vi.advanceTimersByTime(410_000)
  reboot()
  vi.advanceTimersByTime(189_999)
  expect(rooms.getRoomInfo(code)).not.toBeNull()
  vi.advanceTimersByTime(1)
  reboot()
  expect(rooms.getRoomInfo(code)).toBeNull()
})

it('结算期重启保留名次与升级，无人在线不发牌，四人回座后只发一次下一副', () => {
  const reboot = keepSnapshots()
  const { sync, resume, clients } = waiting(false)
  const before = sync(0)
  expect(before.settling).toBe(true)
  reboot()
  vi.advanceTimersByTime(42_000)
  for (const s of SEATS) {
    const after = resume(s)
    expect(after.finished).toEqual(before.finished)
    expect(after.settlement).toEqual(before.settlement)
    expect(after.hand).toEqual(sync(s).hand)
  }
  vi.advanceTimersByTime(4999)
  expect(sync(0).settling).toBe(true)
  vi.advanceTimersByTime(1)
  expect(sync(0).level).toBe('5')
  expect(sync(0).returnWindow?.choices).toContain('S-10-1')
  expect(clients.map(p=>p.events.map(m=>m.type))).toEqual(SEATS.map(()=>['return_prompt']))
})

it('重启后先回来的玩家不会立即触发对手代打，同伴接回后取消待执行任务', () => {
  const reboot = keepSnapshots()
  const clients = SEATS.map(endpoint)
  const host = rooms.createRoom('南', clients[0].ws, true)
  const code = host.roomCode
  const people = [host, ...clients.slice(1).map(c => rooms.joinRoom(code, '客', c.ws, true))]
  for (const s of SEATS) rooms.selectSeat(code, people[s].playerId!, s)
  const current = rooms.startGame(code, host.playerId).firstTurn!.seat
  const other = (current + 2) % 4 as Seat
  const ai = vi.spyOn(GameCoordinator.prototype,'aiDecide')
  reboot()
  vi.advanceTimersByTime(60_000)
  const resume = (s:Seat) => rooms.joinRoom(code, '回桌', endpoint().ws, true, people[s].resumeToken)
  expect(resume(other).ok).toBe(true)
  vi.advanceTimersByTime(29_999)
  expect(ai).not.toHaveBeenCalled()
  expect(resume(current).ok).toBe(true)
  vi.advanceTimersByTime(6000)
  expect(ai).not.toHaveBeenCalled()
  expect(rooms.getGameSyncData(code,people[current].playerId!)?.currentTurn).toBe(current)
})
