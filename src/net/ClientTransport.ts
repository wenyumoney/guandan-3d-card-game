// 同一传输层供联机大厅和牌桌使用。仅在重新绑定座位后解除断线遮罩。
import type { ClientMessage, ServerMessage } from './protocol'
import { readSeatToken, storeSeatToken, rememberTable } from './SeatStorage'

export type MessageHandler = (msg: ServerMessage) => void
export type ConnectionState = 'connected' | 'disconnected' | 'reconnecting'
export type ConnectionStateCb = (state: ConnectionState) => void

export class ClientTransport {
  private ws: WebSocket | null = null
  private opening: Promise<void> | null = null
  private handlers = new Set<MessageHandler>()
  private connectionCbs = new Set<ConnectionStateCb>()
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectDelay = 1000
  private restoreTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private foregroundProbe: ReturnType<typeof setTimeout> | null = null
  private lastMessage = 0
  private _playerId: string | null = null
  private _roomCode: string | null = null
  private _playerName = ''
  private intentionalClose = false
  private restoring = false
  private inGame = false
  private token?: string
  private pendingRoom?: string
  private creating = false
  private visibilityUnsub?: () => void
  private readonly url: string

  constructor(url: string) { this.url = url }
  get playerId(): string | null { return this._playerId }
  get roomCode(): string | null { return this._roomCode }
  get playerName(): string { return this._playerName }
  setPlayerName(name: string): void { this._playerName = name }
  get connected(): boolean { return this.ws?.readyState === WebSocket.OPEN && !this.restoring }

  private get restoreRoomCode(): string | undefined {
    // 全新页面还没有服务器确认的房号，已提交的带凭证回座也可以安全重试。
    return this._roomCode ?? (this.token ? this.pendingRoom : undefined)
  }

  connect(): Promise<void> {
    if (this.opening) return this.opening
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.intentionalClose = false
    this.opening = new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(this.url)
      this.ws = socket
      const timeout = setTimeout(() => {
        // 弱网下 close() 之后浏览器可能很久都没有派发 close 事件。
        // 主动结束这次握手，让调用方按原有退避策略重新连接。
        if (socket === this.ws) {
          this.ws = null
          socket.close()
        }
        reject(new Error('连接超时'))
      }, 10_000)
      socket.onopen = () => {
        clearTimeout(timeout)
        if (socket !== this.ws) return
        this.startPing()
        const roomCode = this.restoreRoomCode
        if (roomCode) {
          this.send({ type: 'join_room', roomCode, playerName: this._playerName, resumeToken: this.token })
        } else {
          this.reconnectDelay = 1000
          this.emitConnectionState('connected')
        }
        resolve()
      }
      socket.onmessage = (event) => {
        if (socket !== this.ws) return
        this.lastMessage = Date.now()
        let msg: ServerMessage
        try { msg = JSON.parse(event.data as string) } catch { return }
        this.receive(msg)
      }
      socket.onerror = () => reject(new Error('WebSocket 连接失败'))
      socket.onclose = (event) => {
        clearTimeout(timeout)
        reject(new Error('连接已关闭'))
        if (socket !== this.ws) return
        this.ws = null
        this.stopPing()
        if (event.code === 4001) {
          // 新连接已接手。旧连接只清理自身，不能把同一标签页仍在使用的凭证删掉。
          this._roomCode = null
          this.disconnect()
          this.receive({ type: 'error', message: '已在其他页面恢复此座位' })
        } else if (!this.intentionalClose && this.restoreRoomCode) {
          this.emitConnectionState('reconnecting')
          this.scheduleReconnect()
        } else {
          this.emitConnectionState('disconnected')
        }
      }
    }).finally(() => { this.opening = null })
    return this.opening
  }

  private receive(msg: ServerMessage): void {
    if (msg.type === 'pong' || msg.type === 'game_sync') this.cancelProbe()
    // 旧服在 room_joined 与接管座位之间仍会广播牌桌事件。这些变化已经包含在随后的
    // game_sync 中，提前作用到掉线前的手牌会误扣牌、误触发结算或重新开放出牌。
    if (this.restoring && this.inGame &&
        (msg.type === 'action_broadcast' || msg.type === 'turn_notify' || msg.type === 'round_end')) return
    if (msg.type === 'game_start' || msg.type === 'game_sync') this.inGame = true
    if (msg.type === 'room_created' || msg.type === 'error') this.creating = false
    if (msg.type === 'room_created' || msg.type === 'room_joined' || msg.type === 'game_sync') {
      this._playerId = msg.playerId
      this._roomCode = msg.roomCode
      this.pendingRoom = undefined
      if (msg.type !== 'game_sync') this.token = msg.resumeToken
      // 直接收到 game_sync 时服务端不会回传凭证。验证成功后绑定到新页面。
      if (this.token) storeSeatToken(msg.roomCode, this.token)
      if (this.restoring && !(this.inGame && msg.type === 'room_joined')) {
        this.cancelRestore()
        this.restoring = false
        this.reconnectDelay = 1000
        this.emitConnectionState('connected')
      }
    } else if (msg.type === 'error' && (this.pendingRoom || this.restoring)) {
      // 只有服务器确认房间关闭或凭证到期，才丢弃它。重启期间的临时错误
      // 不能触发 leave_room，否则服务恢复后玩家反而失去原座位。
      const expired = msg.message === '房间不存在或已关闭' || msg.message === '房间不存在' ||
        msg.message.startsWith('座位保留已到期')
      if (this.pendingRoom && this.token && !expired && this.restoring && this.ws) {
        this.retrySeat(this.ws)
        return
      }
      if (this.pendingRoom && expired) storeSeatToken(this.pendingRoom, undefined, this.token)
      this.pendingRoom = undefined
      this.token = undefined
      // 加房成功但抢座失败时也要通知旧服离房，避免未就座的连接长期占用名额。
      if (this.restoring) this.disconnect()
    }
    if (msg.type === 'game_start' || msg.type === 'game_sync' || msg.type === 'pong') this.rememberSeat()
    // 大厅切换到牌桌时不把同一个 game_start / game_sync 再投递给新监听器。
    for (const handler of [...this.handlers]) {
      try { handler(msg) } catch (err) { console.error('联机消息处理失败', err) }
    }
  }

  /** 开发测试钩子，模拟非主动断线。 */
  forceDrop(): void { this.ws?.close() }

  disconnect(): void {
    this.intentionalClose = true
    // 尚未收到建房或入房回执时返回，也要按发送顺序告知服务器释放新名额。
    // 只有原页凭证恢复尚未确认时，关闭尝试但保留旧座位，避免误退正在恢复的牌局。
    const cancelNew = this.creating || (this.pendingRoom !== undefined && !this.token)
    if (this.ws?.readyState === WebSocket.OPEN && (this._roomCode || cancelNew)) this.send({ type: 'leave_room' })
    else if (this._roomCode) storeSeatToken(this._roomCode, undefined, this.token)
    this.creating = false
    this.pendingRoom = undefined
    this.inGame = false
    this._roomCode = null
    this._playerId = null
    this.token = undefined
    this.restoring = false
    this.stopPing()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.visibilityUnsub?.()
    this.visibilityUnsub = undefined
    this.ws?.close()
    this.ws = null
    this.emitConnectionState('disconnected')
  }

  private rememberSeat(): void {
    if (this.inGame && this._roomCode && this.token && this.connected) rememberTable(this._roomCode, Date.now(), this.token)
  }

  enableVisibilityReconnect(): void {
    if (this.intentionalClose || this.visibilityUnsub) return
    const restore = (): void => {
      if (document.visibilityState !== 'visible') { this.rememberSeat(); this.cancelProbe(); return }
      if (!this.restoreRoomCode || this.intentionalClose) return
      const socket = this.ws
      if (socket?.readyState !== WebSocket.OPEN) {
        if (!this.opening) void this.connect().catch(() => this.scheduleReconnect())
        return
      }
      // 切回前台后即使网络已断，旧连接也可能仍是 OPEN。一次探测同时覆盖
      // visibilitychange 和 online，健康的连接不重新入座，也不清掉选牌。
      if (this.foregroundProbe !== null) return
      this.foregroundProbe = setTimeout(() => {
        this.foregroundProbe = null
        if (!document.hidden) this.retrySeat(socket)
      }, 2_000)
      this.send({ type: 'ping' })
    }
    const remember = () => this.rememberSeat()
    window.addEventListener('pagehide', remember)
    document.addEventListener('visibilitychange', restore)
    window.addEventListener('online', restore)
    this.visibilityUnsub = () => {
      window.removeEventListener('pagehide', remember)
      document.removeEventListener('visibilitychange', restore)
      window.removeEventListener('online', restore)
    }
  }

  send(msg: ClientMessage): void {
    const socket = this.ws
    if (socket?.readyState !== WebSocket.OPEN) return
    if (msg.type === 'join_room') {
      this.pendingRoom = msg.roomCode
      if (this._roomCode !== msg.roomCode) this.token = msg.resumeToken ?? readSeatToken(msg.roomCode)
      msg = { ...msg, resumable: true, resumeToken: this.token }
      if (this.restoreRoomCode) {
        this.restoring = true
        this.cancelRestore()
        // 握手和心跳可能成功，但回座快照一直没收到。
        this.restoreTimer = setTimeout(() => this.retrySeat(socket), 10_000)
      }
    } else if (msg.type === 'create_room') {
      this.creating = true
      msg = { ...msg, resumable: true }
    } else if (msg.type === 'leave_room') {
      this.cancelProbe()
      this.inGame = false
      this.creating = false
      this.pendingRoom = undefined
      if (this._roomCode) storeSeatToken(this._roomCode, undefined, this.token)
      this._roomCode = null
      this.token = undefined
    }
    socket.send(JSON.stringify(msg))
  }

  onMessage(handler: MessageHandler): () => void {
    this.handlers.add(handler)
    return () => { this.handlers.delete(handler) }
  }

  onConnectionChange(cb: ConnectionStateCb): () => void {
    this.connectionCbs.add(cb)
    return () => { this.connectionCbs.delete(cb) }
  }

  private emitConnectionState(state: ConnectionState): void {
    for (const cb of this.connectionCbs) cb(state)
  }

  private cancelProbe(): void {
    if (this.foregroundProbe !== null) clearTimeout(this.foregroundProbe)
    this.foregroundProbe = null
  }

  private startPing(): void {
    this.stopPing()
    this.lastMessage = Date.now()
    this.pingTimer = setInterval(() => {
      if (this.foregroundProbe !== null) return
      if (Date.now() - this.lastMessage > 45000) {
        if (this.ws && this.restoreRoomCode) this.retrySeat(this.ws)
        else this.ws?.close()
      } else this.send({ type: 'ping' })
    }, 20000)
  }

  private cancelRestore(): void {
    if (this.restoreTimer !== null) clearTimeout(this.restoreTimer)
    this.restoreTimer = null
  }

  private retrySeat(socket: WebSocket): void {
    if (this.ws !== socket || !this.restoreRoomCode || this.intentionalClose) return
    // 隔离原连接及迟到快照，只重发带凭证的回座请求，不重发玩家动作。
    this.ws = null
    this.stopPing()
    socket.close()
    if (this.restoring) this.reconnectDelay = Math.min(this.reconnectDelay * 2, 15000)
    this.emitConnectionState('reconnecting')
    this.scheduleReconnect()
  }

  private stopPing(): void {
    this.cancelProbe()
    this.cancelRestore()
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.intentionalClose || !this.restoreRoomCode) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect().catch(() => {
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, 15000)
        this.scheduleReconnect()
      })
    }, this.reconnectDelay)
  }
}
