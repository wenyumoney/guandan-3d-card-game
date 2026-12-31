import { once } from 'node:events'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { expect, it, vi } from 'vitest'
import { singlePower, type Card } from '../src/core/cards'
import { SEATS, type Seat } from '../src/core/deal'
import type { ServerMessage, ClientMessage } from '../src/net/protocol'
import { openRoomStore } from './room-store'

type Frame<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>
const stateDir = () => mkdtempSync(join(tmpdir(), 'guandan-restart-'))

it('拒绝在站点内存档，独占数据库防止两个进程同时接管', () => {
  const path = stateDir()
  expect(() => openRoomStore('public', 'public')).toThrow('静态目录')
  const store = openRoomStore(path, 'public')
  try { expect(() => openRoomStore(path, 'public')).toThrow(/locked|busy/) }
  finally { store.close() }
})

it('进程突然终止后四席恢复原局，继续出牌。正常关闭再次恢复，多房隔离与主动离桌生效', async () => {
  const state = stateDir()
  let child: ChildProcess | undefined
  let url = ''
  const sockets = new Set<WebSocket>()
  async function start() {
    let output = ''
    const proc = child = spawn(process.execPath, ['--import', 'tsx', 'server/prod.ts'], {
      env: { ...process.env, GUANDAN_HOST:'127.0.0.1', PORT:'0', GUANDAN_STATE_DIR:state },
      stdio:['ignore','pipe','pipe'],
    })
    proc.stdout.on('data', data => { output += data.toString() })
    proc.stderr.on('data', data => { output += data.toString() })
    await vi.waitFor(() => {
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/)
      if (!match || proc.exitCode != null) throw Error('生产服务未启动 ' + output.slice(-360))
      url = match[0].replace('http:', 'ws:')
    }, { timeout: 8000 })
  }
  async function stop(hard = false) {
    if (child && child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit')
      child.kill(hard ? 'SIGKILL' : 'SIGTERM')
      await done
    }
    for (const ws of sockets) ws.terminate()
    sockets.clear()
  }
  async function connect() {
    const ws = new WebSocket(url)
    sockets.add(ws)
    const events: ServerMessage[] = []
    ws.on('message', raw => events.push(JSON.parse(raw.toString())))
    await once(ws, 'open')
    return {
      ws, send: (msg: ClientMessage) => ws.send(JSON.stringify(msg)),
      async read<T extends ServerMessage['type']>(type: T) {
        await vi.waitFor(() => {
          if (!events.some(e => e.type === type || e.type === 'error')) throw Error('等待 ' + type)
        }, { timeout: 4500, interval: 12 })
        const i = events.findIndex(e => e.type === type || e.type === 'error')
        const event = events.splice(i, 1)[0]
        expect(event.type).toBe(type)
        return event as Frame<T>
      },
    }
  }
  try {
    await start()
    const peers = await Promise.all(SEATS.map(connect))
    const identities: {id:string, token:string}[] = []
    let roomCode = ''
    for (const seat of SEATS) {
      const p = peers[seat]
      const playerName = '复盘' + seat
      p.send(seat ? {type:'join_room', playerName, roomCode, resumable:true} : {type:'create_room', playerName, resumable:true})
      const entry = await p.read(seat ? 'room_joined' : 'room_created')
      identities.push({id:entry.playerId, token:entry.resumeToken!})
      roomCode = entry.roomCode
      p.send({type:'select_seat',seat})
      while ((await p.read('room_update')).seats[seat] !== entry.playerId) { /* 等待选座 */ }
    }
    const lobby = await connect()
    lobby.send({type:'create_room', playerName:'另一桌', resumable:true})
    const separate = await lobby.read('room_created')
    peers[0].send({type:'start_game'})
    const deals = await Promise.all(peers.map(p=>p.read('game_start')))
    const first = (await peers[0].read('turn_notify')).seat
    const next = (n:number) => (first + n) % 4 as Seat
    const card = deals[first].hand[0] as Card
    const combo = {type:'single', rank:singlePower(card, deals[first].level), length:1} as const
    peers[first].send({type:'player_action',action:{kind:'play',seat:first,cardIds:[card.id],combo}})
    await Promise.all(peers.map(p=>p.read('action_broadcast')))
    peers[next(1)].send({type:'player_action',action:{kind:'pass',seat:next(1)}})
    await peers[0].read('action_broadcast')
    await stop(true)
    const bytes = readFileSync(join(state,'rooms.sqlite'))
    for (const {token} of identities) expect(bytes.includes(token)).toBe(false)
    await start()
    const foreign = await connect()
    foreign.send({type:'join_room',roomCode,playerName:'另一桌',resumeToken:separate.resumeToken})
    expect((await foreign.read('error')).message).toContain('到期')
    foreign.send({type:'join_room',roomCode:separate.roomCode,playerName:'另一桌',resumeToken:separate.resumeToken})
    expect((await foreign.read('room_joined')).playerId).toBe(separate.playerId)
    foreign.send({type:'leave_room'})
    const rejoin = async (s: Seat) => {
      const p = peers[s] = await connect()
      p.send({type:'join_room',roomCode,playerName:'新名字',resumeToken:identities[s].token,resumable:true})
      const sync = await p.read('game_sync')
      expect(sync.playerId).toBe(identities[s].id)
      expect(sync.localSeat).toBe(s)
      expect(sync.hand).toEqual(deals[s].hand.filter(c=>c.id!==card.id))
      expect(sync.handCounts[first]).toBe(26)
      expect(sync.level).toBe(deals[s].level)
      return sync
    }
    for (const s of SEATS) {
      const sync = await rejoin(s)
      expect(sync.currentTurn).toBe(next(2))
      expect(sync.table).toEqual(combo)
      expect(sync.trickPlays).toEqual([{seat:first, cardIds:[card.id], combo}])
      expect(sync.trickPasses).toEqual([{ seat: next(1), afterPlays: 1 }])
    }
    for (const s of [next(2), next(3)]) {
      peers[s].send({type:'player_action',action:{kind:'pass',seat:s}})
      await Promise.all(peers.map(p=>p.read('action_broadcast')))
    }
    await stop()
    await start()
    for (const s of SEATS) {
      const sync = await rejoin(s)
      expect(sync.currentTurn).toBe(first)
      expect(sync.table).toBeNull()
      expect(sync.trickPlays).toEqual([])
      expect(sync.trickPasses).toEqual([])
    }
    for (const p of peers) {
      p.send({type:'leave_room'})
      p.send({type:'ping'})
      await p.read('pong')
    }
    await stop()
    const store = openRoomStore(state,'public')
    try { expect(store.load()).toEqual([]) }
    finally { store.close() }
  } finally { await stop(true) }
}, 40000)
