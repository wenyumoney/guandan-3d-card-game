// Vite、独立 WS 和生产 HTTP+WS 共用游戏协议及房间生命周期。
import { WebSocket, type WebSocketServer } from 'ws'
import { RoomManager, PersistenceError } from './room.js'
import type { RoomStore } from './room-store.js'
import type { ClientMessage } from '../src/net/protocol.js'

function send(ws: WebSocket, message: object): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
}

function nickname(value: unknown): string {
  return typeof value === 'string' ? [...value.trim()].slice(0, 8).join('') || '玩家' : '玩家'
}

export function attachGameServer(wss: WebSocketServer, store?: RoomStore): RoomManager {
  const rooms = new RoomManager(undefined, store)
  // 浏览器会自动回应协议层 ping。检测没有 close 事件的半开连接。
  const pending = new WeakSet<WebSocket>()
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (pending.has(ws)) { ws.terminate(); continue }
      if (ws.readyState === WebSocket.OPEN) { pending.add(ws); ws.ping() }
    }
  }, 25000)
  wss.once('close', () => { clearInterval(heartbeat); rooms.dispose() })

  function broadcast(code: string, message: object): void {
    const info = rooms.getRoomInfo(code)
    if (!info) return
    for (const id of info.playerIds) {
      const client = rooms.getClient(code, id)
      if (client) send(client, message)
    }
  }

  wss.on('connection', (ws) => {
    let membership: { roomCode: string; playerId: string } | null = null
    const fail = (message?: string): void => send(ws, { type: 'error', message: message ?? '操作失败' })

    function leave(interrupted: boolean): void {
      if (!membership) return
      const { roomCode, playerId } = membership
      membership = null
      if (rooms.getClient(roomCode, playerId) !== ws) return
      const info = rooms.getRoomInfo(roomCode)
      const player = info?.players.find(p => p.id === playerId)
      rooms.leaveRoom(roomCode, playerId, ws, interrupted)
      if (player && player.seat !== null && info?.playing) {
        broadcast(roomCode, { type: 'player_disconnected', playerId, seat: player.seat, name: player.name })
      }
      rooms.broadcastRoom(roomCode)
    }

    function handle(msg: ClientMessage): void {
      if (msg.type === 'ping') return send(ws, { type: 'pong' })
      if (msg.type === 'leave_room') return leave(false)
      if (msg.type === 'create_room' || msg.type === 'join_room') {
        if (membership) return fail('请先离开当前房间')
        const name = nickname(msg.playerName)
        if (msg.type === 'create_room') {
          const result = rooms.createRoom(name, ws, msg.resumable === true)
          membership = { roomCode: result.roomCode, playerId: result.playerId }
          return send(ws, { type: 'room_created', ...result })
        }
        const code = msg.roomCode
        if (typeof code !== 'string' || !/^\d{4}$/.test(code)) return fail('请输入 4 位数字房间码')
        const result = rooms.joinRoom(code, name, ws, msg.resumable === true, msg.resumeToken)
        if (!result.ok || !result.playerId) return fail(result.error)
        membership = { roomCode: code, playerId: result.playerId }
        const sync = rooms.getGameSyncData(code, result.playerId)
        if (sync) {
          send(ws, { type: 'game_sync', ...sync })
        } else {
          const info = rooms.getRoomInfo(code)!
          send(ws, {
            type: 'room_joined', ...membership, players: info.players, seats: info.seats,
            resumeToken: result.resumeToken,
            ...(result.isMidGame ? { isMidGame: true, availableSeats: result.availableSeats } : {}),
          })
        }
        rooms.broadcastRoom(code)
        return
      }

      if (!membership) return fail('请先加入房间')
      const { roomCode, playerId } = membership
      if (rooms.getClient(roomCode, playerId) !== ws) return fail('连接已失效')
      switch (msg.type) {
        case 'select_seat': {
          const r = rooms.selectSeat(roomCode, playerId, msg.seat)
          if (!r.ok) return fail(r.error)
          if (r.syncData) send(ws, { type: 'game_sync', ...r.syncData })
          rooms.broadcastRoom(roomCode)
          break
        }
        case 'start_game': {
          const r = rooms.startGame(roomCode, playerId)
          if (!r.ok) return fail(r.error)
          for (const start of r.startMessages!) {
            const client = rooms.getClient(roomCode, start.playerId)
            if (client) send(client, { type: 'game_start', ...start })
          }
          rooms.scheduleFirstTurn(roomCode)
          break
        }
        case 'set_return_mode': {
          const result = rooms.setReturnMode(roomCode, playerId, msg.manual)
          if (!result.ok) return fail(result.error)
          return send(ws, { type: 'return_mode', manual: msg.manual })
        }
        case 'player_action': {
          const action = msg.action
          if (!action || (action.kind !== 'pass' && action.kind !== 'play' && action.kind !== 'tributeReturn')) return fail('无效动作')
          if (action.kind === 'play' && (!Array.isArray(action.cardIds) || !action.cardIds.length ||
              action.cardIds.length > 10 || action.cardIds.some(id => typeof id !== 'string') ||
              new Set(action.cardIds).size !== action.cardIds.length || !action.combo)) return fail('无效手牌')
          const r = rooms.handleAction(roomCode, playerId, action, msg.turnId)
          if (!r.ok) return fail(r.error)
          for (const message of r.broadcast ?? []) broadcast(roomCode, message)
          if (r.turnNotify) broadcast(roomCode, r.turnNotify)
          if (r.nextAiSeat != null) rooms.scheduleAiTurn(roomCode, r.nextAiSeat)
          break
        }
        default: fail('未知消息类型')
      }
    }

    ws.on('pong', () => pending.delete(ws))
    ws.on('message', (raw) => {
      pending.delete(ws)
      try { handle(JSON.parse(raw.toString())) }
      catch (e) {
        if (e instanceof PersistenceError) throw e
        fail(e instanceof Error && e.message.startsWith('服务器房间已满') ? e.message : '消息格式错误')
      }
    })
    ws.on('close', () => leave(true))
    ws.on('error', () => ws.terminate())
  })
  return rooms
}
