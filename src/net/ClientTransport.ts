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

  connect(): Promise<void> {
    if (this.opening) return this.opening
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.intentionalClose = false
    this.opening = new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(this.url)
      this.ws = socket
      const timeout = setTimeout(() => socket.close(), 10000)
      socket.onopen = () => {
        clearTimeout(timeout)
        if (socket !== this.ws) return
        this.startPing()
        this.reconnectDelay = 1000
        if (this._roomCode) {
          this.restoring = true
          this.send({ type: 'join_room', roomCode: this._roomCode, playerName: this._playerName })
        } else this.emitConnectionState('connected')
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
        } else if (!this.intentionalClose && this._roomCode) {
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
      if (msg.type !== 'game_sync') {
        this.token = msg.resumeToken
        storeSeatToken(msg.roomCode, this.token)
      }
      if (this.restoring && !(this.inGame && msg.type === 'room_joined')) {
        this.restoring = false
        this.emitConnectionState('connected')
      }
    } else if (msg.type === 'error' && (this.pendingRoom || this.restoring)) {
      if (this.pendingRoom) storeSeatToken(this.pendingRoom, undefined)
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
    else if (this._roomCode) storeSeatToken(this._roomCode, undefined)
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
    if (this.inGame && this._roomCode && this.token && this.connected) rememberTable(this._roomCode)
  }

  enableVisibilityReconnect(): void {
    if (this.intentionalClose || this.visibilityUnsub) return
    const restore = (): void => {
      if (document.visibilityState !== 'visible') { this.cancelProbe(); return }
      if (!this._roomCode || this.intentionalClose) return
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
        if (socket !== this.ws || !this._roomCode || this.intentionalClose || document.hidden) return
        // 半开连接的 close 事件可能很晚才到。先隔离旧连接及其迟到消息，
        // 保留座位凭证，沿用已有重连流程，收到牌局快照再解锁输入。
        this.ws = null
        this.stopPing()
        socket.close()
        this.emitConnectionState('reconnecting')
        this.scheduleReconnect()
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
    if (this.ws?.readyState !== WebSocket.OPEN) return
    if (msg.type === 'join_room') {
      this.pendingRoom = msg.roomCode
      if (this._roomCode !== msg.roomCode) this.token = readSeatToken(msg.roomCode)
      msg = { ...msg, resumable: true, resumeToken: this.token }
    } else if (msg.type === 'create_room') {
      this.creating = true
      msg = { ...msg, resumable: true }
    } else if (msg.type === 'leave_room') {
      this.cancelProbe()
      this.inGame = false
      this.creating = false
      this.pendingRoom = undefined
      if (this._roomCode) storeSeatToken(this._roomCode, undefined)
      this._roomCode = null
      this.token = undefined
    }
    this.ws.send(JSON.stringify(msg))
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
      if (Date.now() - this.lastMessage > 45000) this.ws?.close()
      else this.send({ type: 'ping' })
    }, 20000)
  }

  private stopPing(): void {
    this.cancelProbe()
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.intentionalClose || !this._roomCode) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect().catch(() => {
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, 15000)
        this.scheduleReconnect()
      })
    }, this.reconnectDelay)
  }
}
