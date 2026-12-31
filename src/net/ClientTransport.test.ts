import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ClientTransport } from './ClientTransport'
import { readSeatToken, recentTable } from './SeatStorage'
import type { ClientMessage, ServerMessage } from './protocol'

// 手机上发生网络切换后，close() 返回并不意味着 close 事件已经送达。
class Socket {
  static OPEN = 1
  readyState = 0
  sent: ClientMessage[] = []
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  onclose?: (e: { code: number }) => void
  constructor() { sockets.push(this) }
  open() { this.readyState = 1; this.onopen?.() }
  send(value: string) { this.sent.push(JSON.parse(value)) }
  receive(message: ServerMessage) { this.onmessage?.({data: JSON.stringify(message)}) }
  close() { this.readyState = 2 }
  finish(code = 1006) { this.readyState = 3; this.onclose?.({code}) }
}

const sockets: Socket[] = []
const roomCode = '2431', playerId = 'p', resumeToken = 'saved-in-tab'
const join: ClientMessage = { type: 'join_room', roomCode, playerName: '竹', resumeToken, resumable: true }
const sync: Extract<ServerMessage, {type:'game_sync'}> = {
  type: 'game_sync', roomCode, playerId, currentTurn: 2, localSeat: 1,
  level: '2', banker: 0, matchLevels: ['2','2'], table: null, finished: [], trickPlays: [],
  hand: [{ id: 'D-4-0', suit: 'D', rank: '4' }], handCounts: [3,1,4,5], seatPlayers: [null,null,null,null],
}
let transport: ClientTransport
beforeEach(async () => {
  vi.useFakeTimers()
  sockets.length = 0
  const data = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  })
  vi.stubGlobal('WebSocket', Socket)
  transport = new ClientTransport('ws://localhost')
  transport.setPlayerName('竹')
  const ready = transport.connect()
  sockets[0].open()
  await ready
  transport.send({ type: 'create_room', playerName: '竹' })
  sockets[0].receive({ type: 'room_created', playerId, roomCode, resumeToken })
  sockets[0].receive(sync)
  sockets[0].finish()
  await vi.advanceTimersByTimeAsync(1000)
})

afterEach(() => {
  transport.disconnect()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('重连仅有心跳、未收到牌局快照时保留凭证重试，忽略原连接的迟到快照', async () => {
  const received: ServerMessage[] = []
  transport.onMessage(m => { if (m.type === 'game_sync') received.push(m) })
  const old = sockets[1]
  old.open()
  expect(old.sent).toEqual([join])
  old.receive({ type: 'pong' })
  expect(transport.connected).toBe(false)
  await vi.advanceTimersByTimeAsync(13_000)
  expect(sockets).toHaveLength(3)
  expect(old.sent).toEqual([join])
  sockets[2].open()
  expect(sockets[2].sent).toEqual([join])
  old.receive({ ...sync, hand: [], currentTurn: 0 })
  old.finish()
  expect(transport.connected).toBe(false)
  sockets[2].receive(sync)
  expect(transport.connected).toBe(true)
  expect(received).toEqual([sync])
  await vi.advanceTimersByTimeAsync(13_000)
  expect(sockets).toHaveLength(3)
})

it('握手超时不依赖浏览器派发 close，替换后仍携带原座位凭证', async () => {
  await vi.advanceTimersByTimeAsync(13_000)
  expect(sockets).toHaveLength(3)
  expect(sockets[1].readyState).toBe(2)
  sockets[2].open()
  sockets[1].finish()
  expect(sockets[2].sent).toEqual([join])
  sockets[2].receive(sync)
  expect(transport.connected).toBe(true)
})

it('服务器暂时无法恢复时不退座、不删凭证，恢复后仍是同一玩家', async () => {
  sockets[1].open()
  sockets[1].receive({ type: 'error', message: '服务器正在恢复，请稍后重试' })
  expect(readSeatToken(roomCode)).toBe(resumeToken)
  expect(recentTable()?.code).toBe(roomCode)
  expect(sockets[1].sent).toEqual([join])
  await vi.advanceTimersByTimeAsync(3_000)
  expect(sockets).toHaveLength(3)
  sockets[2].open()
  expect(sockets[2].sent).toEqual([join])
  sockets[2].receive(sync)
  expect(transport.connected).toBe(true)
  expect(transport.playerId).toBe(playerId)
})

it.each(['房间不存在或已关闭','座位保留已到期，请重新加入房间'])('服务端明确拒绝后停止重连并清除失效入口 %s', async message => {
  sockets[1].open()
  sockets[1].receive({type: 'error', message})
  expect(transport.connected).toBe(false)
  expect(readSeatToken(roomCode)).toBeUndefined()
  expect(recentTable()).toBeUndefined()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(sockets).toHaveLength(2)
})

it('恢复过程中主动离桌仍取消全部重试', async () => {
  sockets[1].open()
  transport.disconnect()
  expect(sockets[1].sent).toEqual([join,{type:'leave_room'}])
  expect(readSeatToken(roomCode)).toBeUndefined()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(sockets).toHaveLength(2)
})

it('前台长时间收不到心跳且 close 事件迟到，仍能自动恢复原座位', async () => {
  const state = vi.fn()
  transport.onConnectionChange(state)
  sockets[1].open()
  sockets[1].receive(sync)
  await vi.advanceTimersByTimeAsync(61_000)
  expect(sockets[1].readyState).toBe(2)
  expect(state).toHaveBeenLastCalledWith('reconnecting')
  expect(sockets).toHaveLength(3)
  sockets[2].open()
  expect(sockets[2].sent).toEqual([join])
  sockets[2].receive(sync)
  sockets[1].finish()
  expect(state).toHaveBeenLastCalledWith('connected')
  expect(transport.connected).toBe(true)
})

it('全新页面只在明确回座时发送设备凭证，临时失败保留，到期则只清理本席', async () => {
  const device = new Map<string,string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => device.get(k) ?? null,
    setItem: (k: string, v: string) => device.set(k, v),
    removeItem: (k: string) => device.delete(k),
  })
  sockets[1].open()
  sockets[1].receive(sync)
  sockets[1].finish(4001)
  vi.stubGlobal('sessionStorage', undefined)
  expect(recentTable()?.code).toBe(roomCode)
  const fresh = new ClientTransport('ws://localhost')
  fresh.setPlayerName(join.playerName)
  const opening = fresh.connect()
  const socket = sockets[2]
  socket.open()
  await opening
  fresh.send({type:'join_room', roomCode, playerName:'竹'})
  expect(socket.sent[0]).not.toHaveProperty('resumeToken')
  socket.receive({type:'error',message:'房间已满'})
  fresh.send(join)
  expect(socket.sent[1]).toEqual(join)
  socket.receive({type:'error',message:'服务器正在恢复，请稍后重试'})
  expect(recentTable()?.code).toBe(roomCode)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(sockets).toHaveLength(4)
  const retry = sockets[3]
  retry.open()
  expect(retry.sent).toEqual([join])
  retry.receive({type:'error',message:'座位保留已到期，请重新加入房间'})
  expect(recentTable()).toBeUndefined()
  expect(device.size).toBe(0)
  fresh.disconnect()
})

it.each(['断线', '等待超时', '服务暂不可用'])('全新页面的首个回座请求遇到%s时可自动恢复', async failure => {
  transport.disconnect()
  const fresh = new ClientTransport('ws://localhost')
  const received = vi.fn()
  const state = vi.fn()
  fresh.onMessage(received)
  fresh.onConnectionChange(state)
  fresh.setPlayerName(join.playerName)
  const opening = fresh.connect()
  const first = sockets.at(-1)!
  first.open()
  await opening
  try {
    fresh.send(join)
    expect(first.sent).toEqual([join])
    if (failure === '断线') first.finish()
    else if (failure === '服务暂不可用') first.receive({type: 'error', message: '服务器正在恢复，请稍后重试'})
    else first.receive({type: 'pong'})
    await vi.advanceTimersByTimeAsync(failure === '等待超时' ? 12_000 : 2_000)
    expect(state).toHaveBeenLastCalledWith('reconnecting')
    const retry = sockets.at(-1)!
    retry.open()
    expect(retry.sent).toEqual([join])
    first.receive({...sync, hand: []})
    expect(fresh.connected).toBe(false)
    retry.receive(sync)
    expect(fresh.playerId).toBe(playerId)
    expect(fresh.connected).toBe(true)
    expect(received.mock.calls.filter(([m]) => m.type === 'game_sync')).toEqual([[sync]])
  } finally {
    fresh.disconnect()
  }
})
