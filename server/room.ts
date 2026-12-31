// 房间管理器：房间增删查、选座、游戏开始、行动校验、AI 调度。

import { WebSocket } from 'ws'
import { PendingReturns, type DealNotice } from './return-window.js'
import type { RoomStore } from './room-store.js'
import { makeDeck } from '../src/core/cards'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import { teamOf, type Seat } from '../src/core/deal'
import { createRound, play, pass, type RoundState } from '../src/core/round'
import { initMatch, applyRoundResult, prepareRound, type MatchState } from '../src/core/scoring'
import { mulberry32, type RandomIndex } from '../src/core/rng'
import type { Combo } from '../src/core/combos'
import type { Card, NormalRank } from '../src/core/cards'
import { decideAction, type AIContext } from '../src/ai/ai'
import type { PublicTribute, PlayerInfo, PlayerAction, ServerMessage, TrickPlayExport, TrickPassExport } from '../src/net/protocol'
export { biggestPayer } from '../src/core/scoring'

// ── 简易 ID 生成 ──
let idSeq = 0
function uid(): string { return `p${Date.now().toString(36)}_${(idSeq++).toString(36)}` }
function roomCodeGen(): string {
  return String(randomInt(1000, 10000))
}

interface GameStartResult {
  ok: boolean
  error?: string
  startMessages?: Array<Omit<Extract<ServerMessage, { type: 'game_start' }>, 'type'> & { playerId: string }>
  firstTurn?: Extract<ServerMessage, { type: 'turn_notify' }>
  firstAiSeat?: Seat | null
}

function openingNotice({ turnedCard, firstSeat, tribute }: DealNotice, local: Seat): string {
  const seatName = (s: Seat) => ['你', '下家', '队友', '上家'][(s - local + 4) % 4]
  const face = (c: Card) => c.suit === 'JOKER' ? (c.rank === 'bj' ? '大王' : '小王')
    : ({ S: '♠', H: '♥', D: '♦', C: '♣' })[c.suit] + c.rank
  const intro = turnedCard ? `翻到 ${face(turnedCard)}` : tribute?.kang ? '抗贡'
    : tribute?.transfers.map((t, i) => `${seatName(t.from)}贡${face(t.card)}，${seatName(t.to)}还${face(tribute.returns[i].card)}`).join(' · ')
  return `${intro} · ${seatName(firstSeat)}先出`
}

// ── 玩家连接 ──
interface PlayerConn {
  id: string
  name: string
  seat: Seat | null
  ws?: WebSocket
  // 仅发给本人。房间广播中的 playerId 不是重连凭证。
  ticketHash?: string
  manualReturn?: boolean
  offlineAt?: number
  releaseTimer?: ReturnType<typeof setTimeout>
}

// ── 游戏协调器（每个房间一局一个） ──
export class GameCoordinator {
  round: RoundState
  match: MatchState
  previousWinningLevel?: NormalRank
  level: NormalRank
  lastFinished: Seat[] | null = null
  private aiRng: ReturnType<typeof mulberry32>
  // 每副牌新建协调器。只记录公开打出的牌，不随当前一墩的重连记录清空。
  private readonly playedCards: Card[] = []
  returns?: PendingReturns
  publicTribute?: PublicTribute

  recordTribute({ tribute, firstSeat }: DealNotice, manual: Seat[] = []): void {
    if (!tribute) return
    const { double, kang, transfers, returns } = tribute
    const automatic = returns.map(t => t.from).filter(s => !manual.includes(s))
    this.publicTribute = {
      tributeInfo: { firstSeat, double, kang, automatic },
      tribute: kang ? undefined : [...transfers, ...returns].map(({ from, to, card }) =>
        ({ from, to, card: { suit: card.suit, rank: card.rank } })),
    }
  }

  get phase() { return this.returns ? 'tribute_return' : 'play' }
  /** 座位→玩家id映射（null=AI） */
  seatPlayers: (string | null)[]
  /** 当前墩的出牌历史（用于断线重连恢复桌面状态）。leader 在清桌时重置。 */
  trickPlays: TrickPlayExport[] = []
  trickPasses: TrickPassExport[] = []
  // 每次有效动作更新。重新加载存档时也生成新标识，拒绝旧进程迟到的动作。
  private currentTurnId = randomUUID()

  get turnId(): string { return this.currentTurnId }

  get turnNotice(): Extract<ServerMessage, { type: 'turn_notify' }> {
    return { type: 'turn_notify', seat: this.round.current, table: this.round.table, turnId: this.turnId }
  }

  constructor(hands: Card[][], level: NormalRank, aiSeed: number, match: MatchState, seatPlayers: (string | null)[], firstSeat: Seat = 0) {
    this.level = level
    this.match = match
    this.seatPlayers = seatPlayers
    this.aiRng = mulberry32(aiSeed * 7 + 1)
    this.round = createRound(hands, level, firstSeat)
  }

  snapshot() {
    return {
      round: this.round, match: this.match, previousWinningLevel: this.previousWinningLevel,
      lastFinished: this.lastFinished, trickPlays: this.trickPlays, trickPasses: this.trickPasses,
      playedCards: this.playedCards, publicTribute: this.publicTribute,
      returns: this.returns?.snapshot(), rng: this.aiRng.state(),
    }
  }

  static restore(saved: ReturnType<GameCoordinator['snapshot']>): GameCoordinator {
    const { round, match, previousWinningLevel, lastFinished, playedCards, trickPlays, trickPasses = [], rng } = saved
    const deck = new Map(makeDeck().map(c => [c.id, c]))
    for (const card of [...round.hands.flat(), ...playedCards]) {
      const original = deck.get(card.id)
      if (!original || card.rank !== original.rank || card.suit !== original.suit) throw Error('存档中的牌不匹配')
      deck.delete(card.id)
    }
    if (deck.size || round.hands.length !== 4 || !round.hands[round.current]) throw Error('存档牌组不完整')
    // 所有网络连接都已失效。真人凭证重新绑定后，逐席恢复操作权。
    const coord = new GameCoordinator(round.hands, round.level, 0, match, [null, null, null, null])
    coord.round = round
    coord.previousWinningLevel = previousWinningLevel
    coord.lastFinished = lastFinished
    coord.trickPlays = trickPlays
    coord.trickPasses = trickPasses
    coord.playedCards.push(...playedCards)
    coord.aiRng = mulberry32(rng)
    if (saved.returns) coord.returns = PendingReturns.restore(saved.returns, round.hands, round.level)
    else coord.publicTribute = saved.publicTribute
    return coord
  }

  /** 获取某个座位的玩家 id（null = AI） */
  playerAt(seat: Seat): string | null { return this.seatPlayers[seat] }

  /** 某个座位是否为 AI */
  isAi(seat: Seat): boolean { return this.seatPlayers[seat] === null }

  /** AI 决策（在服务端运行） */
  aiDecide(seat: Seat): PlayerAction | null {
    if (this.returns) return null
    const ctx: AIContext = {
      hand: this.round.hands[seat],
      table: this.round.table,
      leader: this.round.leader,
      seat,
      level: this.level,
      handCounts: this.round.hands.map((h) => h.length),
      seen: this.playedCards,
      finished: this.round.finished,
      passes: this.round.passes,
      rng: this.aiRng,
    }
    const mv = decideAction(ctx, 'hard') // 联机 AI 统一用 hard 档
    if (!mv) return { kind: 'pass', seat }
    return { kind: 'play', seat, cardIds: mv.cards.map((c) => c.id), combo: mv.combo }
  }

  /** 应用一个 PlayerAction（出牌或过牌），返回是否成功 */
  applyAction(action: PlayerAction): { ok: boolean; error?: string } {
    if (this.returns) return { ok: false, error: '请稍候，正在还贡' }
    if (action.kind === 'pass') {
      const r = pass(this.round, action.seat)
      if (r.ok) {
        this.currentTurnId = randomUUID()
        if (this.round.table) this.trickPasses.push({ seat: action.seat, afterPlays: this.trickPlays.length })
        else {
          this.trickPlays = []
          this.trickPasses = []
        }
      }
      return { ok: r.ok, error: r.reason }
    }
    if (action.kind === 'play') {
      if (!Array.isArray(action.cardIds) || !action.combo || action.cardIds.length > this.round.hands[action.seat].length) {
        return { ok: false, error: '无效出牌' }
      }
      // 从手牌中找到对应 cardIds 的牌
      const cards = action.cardIds
        .map((id) => this.round.hands[action.seat].find((c) => c.id === id))
        .filter(Boolean) as Card[]
      if (cards.length !== action.cardIds.length) {
        return { ok: false, error: '牌不在手牌中' }
      }
      const r = play(this.round, action.seat, cards, action.combo)
      if (r.ok) {
        this.currentTurnId = randomUUID()
        this.playedCards.push(...cards)
        this.trickPlays.push({ seat: action.seat, cardIds: action.cardIds, combo: action.combo })
      }
      return { ok: r.ok, error: r.reason }
    }
    return { ok: false, error: '未知动作类型' }
  }
}

// ── 房间 ──
interface Room {
  code: string
  savedAt?: number
  restored?: boolean
  reconnectUntil?: number
  players: Map<string, PlayerConn>  // playerId → connection
  seats: (string | null)[]          // seat → playerId (null=AI/空闲)
  phase: 'lobby' | 'playing' | 'settle'
  coordinator: GameCoordinator | null
  aiTimer: ReturnType<typeof setTimeout> | null
  initialTimer?: ReturnType<typeof setTimeout>
  idleTimer?: ReturnType<typeof setTimeout>
}

export interface SavedRoom {
  version: 1
  code: string
  phase: Room['phase']
  savedAt: number
  players: Omit<PlayerConn, 'ws' | 'releaseTimer'>[]
  game?: ReturnType<GameCoordinator['snapshot']>
}

export class PersistenceError extends Error {}
const ticketDigest = (token: string) => createHash('sha256').update(token).digest('hex')
const retention = (room: Room) => room.phase === 'lobby' ? 15_000 : 600_000

// ── 管理器 ──
export class RoomManager {
  private rooms = new Map<string, Room>()
  private MAX_ROOMS = 50

  // 只有测试显式传入固定种子。每个房间按服务端实例取样，客户端不能设置牌序。
  private stopping = false
  private readonly heartbeat?: ReturnType<typeof setInterval>
  constructor(private readonly dealSource: RandomIndex | number = randomInt, private readonly store?: RoomStore) {
    if (!store) return
    try {
      for (const saved of store.load()) this.restore(saved)
    } catch (error) {
      this.dispose()
      throw error
    }
    // 长考的玩家仍然在线。掉电时据最后一次存档计算保座，重启不能无限续期。
    this.heartbeat = setInterval(() => {
      for (const room of this.rooms.values()) {
        const lobby = room.phase === 'lobby'
        const live = lobby ? [...room.players.values()].some(p => p.offlineAt == null) : this.hasOnlineSeats(room)
        if (live && Date.now() - (room.savedAt ?? 0) >= (lobby ? 5000 : 25_000)) this.save(room)
      }
    }, 5000)
    this.heartbeat.unref()
  }

  private save(room: Room) {
    if (!this.store || this.rooms.get(room.code) !== room) return
    room.savedAt = Date.now()
    try {
      this.store.put({
        version: 1, savedAt: room.savedAt, code: room.code, phase: room.phase,
        players: [...room.players.values()].map(({ id, name, seat, ticketHash, manualReturn, offlineAt }) =>
          ({ id, name, seat, ticketHash, manualReturn, offlineAt })),
        game: room.coordinator?.snapshot(),
      })
    } catch (error) {
      // 不确认未持久化的动作。让守护进程重新载入最后一次成功提交的版本。
      throw new PersistenceError('保存牌局失败', { cause: error })
    }
  }

  private restore(saved: SavedRoom) {
    const { code, phase, savedAt, game } = saved
    if (!/^\d{4}$/.test(code) || !Number.isSafeInteger(savedAt) || !['playing', 'lobby', 'settle'].includes(phase) ||
        (phase === 'lobby') !== !game || !!game?.round.over !== (phase === 'settle')) throw Error('无效的房间状态')
    const room: Room = {
      code, seats: [null, null, null, null], players: new Map(), phase, savedAt,
      coordinator: game ? GameCoordinator.restore(game) : null, aiTimer: null, restored: true,
    }
    for (const player of saved.players) {
      const { seat, id } = player
      const offlineAt = player.offlineAt ?? savedAt
      if (!player.ticketHash || offlineAt + retention(room) <= Date.now()) {
        if (seat !== null) room.coordinator?.returns?.withdraw(seat, id)
        continue
      }
      if (seat !== null) {
        if (room.seats[seat] !== null) throw Error('座位存档冲突')
        room.seats[seat] = id
      }
      const p = { ...player, offlineAt, ws: undefined }
      room.players.set(id, p)
      this.armRelease(room, p, offlineAt)
    }
    if (!room.players.size) {
      this.store!.forget(code)
      return
    }
    this.rooms.set(code, room)
    // 立即固化首次离线的时间戳。无人回桌前不运行代打、还贡和下一副计时器。
    this.save(room)
  }

  private armRelease(room: Room, p: PlayerConn, since: number) {
    const socket = p.ws
    p.releaseTimer = setTimeout(() => {
      if (this.rooms.get(room.code) !== room || p.ws !== socket || p.offlineAt !== since) return
      this.leaveRoom(room.code, p.id, socket)
      this.broadcastRoom(room.code)
    }, Math.min(retention(room), Math.max(0, since + retention(room) - Date.now())))
  }


  // ── 房间操作 ──
  createRoom(playerName: string, ws: WebSocket, resumable = false): { roomCode: string; playerId: string; resumeToken?: string } {
    if (this.rooms.size >= this.MAX_ROOMS) {
      throw new Error('服务器房间已满，请稍后再试')
    }
    const pid = uid()
    let code: string
    do { code = roomCodeGen() } while (this.rooms.has(code))

    const room: Room = {
      code,
      players: new Map(),
      seats: [null, null, null, null],
      phase: 'lobby',
      coordinator: null,
      aiTimer: null,
    }
    const resumeToken = resumable ? randomUUID() : undefined
    room.players.set(pid, { id: pid, name: playerName, seat: null, ws, ticketHash: resumeToken && ticketDigest(resumeToken) })
    this.rooms.set(code, room)
    this.save(room)
    console.log(`[房间] ${code} 创建 (创建者 ${playerName})`)
    return { roomCode: code, playerId: pid, resumeToken }
  }

  joinRoom(code: string, playerName: string, ws: WebSocket, resumable = false, resumeToken?: string): {
    ok: boolean; error?: string; playerId?: string; resumeToken?: string; isMidGame?: boolean; availableSeats?: number[]
  } {
    const room = this.rooms.get(code)
    if (!room) return { ok: false, error: '房间不存在或已关闭' }

    if (resumeToken) {
      const hash = typeof resumeToken === 'string' && ticketDigest(resumeToken)
      const p = hash && [...room.players.values()].find(item => item.ticketHash === hash &&
        (item.offlineAt == null || item.offlineAt + retention(room) > Date.now()))
      if (!p) return { ok: false, error: '座位保留已到期，请重新加入房间' }
      // 移动网络切换时，旧连接可能尚未关闭。先换绑，再关闭旧连接。
      const previous = p.ws
      p.ws = ws
      if (p.releaseTimer) clearTimeout(p.releaseTimer)
      p.releaseTimer = undefined
      p.offlineAt = undefined
      if (previous?.readyState === WebSocket.OPEN) previous.close(4001, 'Resumed elsewhere')
      this.resumePlay(room, p)
      this.save(room)
      return { ok: true, playerId: p.id, resumeToken, isMidGame: room.phase !== 'lobby', availableSeats: this.availableSeats(room) }
    }

    if (room.players.size >= 4) return { ok: false, error: '房间已满（含断线保留座位）' }
    const pid = uid()
    const token = resumable ? randomUUID() : undefined
    room.players.set(pid, { id: pid, name: playerName, seat: null, ws, ticketHash: token && ticketDigest(token) })
    this.save(room)
    if (room.idleTimer) clearTimeout(room.idleTimer)
    room.idleTimer = undefined
    return { ok: true, playerId: pid, resumeToken: token, isMidGame: room.phase !== 'lobby', availableSeats: this.availableSeats(room) }
  }

  private availableSeats(room: Room): number[] {
    return room.seats.flatMap((id, seat) => id === null ? [seat] : [])
  }

  private hasOnlineSeats(room: Room): boolean {
    return [...room.players.values()].some(p => p.seat !== null && p.offlineAt == null)
  }

  private aiDelay(room: Room, seat: Seat): number {
    const id = room.seats[seat]
    const since = id && room.players.get(id)?.offlineAt
    // 短暂断网先保留出牌机会。首次掉线超过 8 秒才临时代打。
    return since ? Math.max(700, Math.max(since + 8000, room.reconnectUntil ?? 0) - Date.now()) : 700
  }

  private resumePlay(room: Room, p: PlayerConn): void {
    if (room.idleTimer) clearTimeout(room.idleTimer)
    room.idleTimer = undefined
    const coord = room.coordinator
    if (!coord || p.seat === null) return
    if (room.restored) {
      room.restored = false
      // 重启后首个玩家回座，再留出同桌重连时间，不让电脑抢先替其出牌。
      room.reconnectUntil = Date.now() + 30_000
    }
    coord.seatPlayers[p.seat] = p.id
    if (coord.returns) {
      coord.returns.resume(() => this.finishReturns(room, coord))
      return
    }
    if (room.phase === 'settle') {
      if (!room.aiTimer) this.scheduleNextRound(room.code)
      return
    }
    if (coord.round.current === p.seat && room.aiTimer) {
      clearTimeout(room.aiTimer)
      room.aiTimer = null
    }
    if (!room.initialTimer && coord.isAi(coord.round.current)) {
      this.scheduleAiTurn(room.code, coord.round.current)
    }
  }

  // 显式离开立即释放，非主动断线短期保留座位，仅原连接的令牌可恢复。
  leaveRoom(code: string, playerId: string, ws: WebSocket | undefined, interrupted = false): void {
    const room = this.rooms.get(code)
    const p = room?.players.get(playerId)
    if (this.stopping || !room || !p || p.ws !== ws) return
    const seat = p.seat
    if (seat !== null && room.coordinator) room.coordinator.seatPlayers[seat] = null
    if (interrupted && p.ticketHash) {
      p.offlineAt = Date.now()
      this.armRelease(room, p, p.offlineAt)
    } else {
      if (p.releaseTimer) clearTimeout(p.releaseTimer)
      if (seat !== null) room.seats[seat] = null
      room.players.delete(playerId)
    }
    const coord = room.coordinator
    if (seat !== null && !room.players.has(playerId)) coord?.returns?.withdraw(seat, playerId)
    if (!this.hasOnlineSeats(room)) {
      if (room.aiTimer) clearTimeout(room.aiTimer)
      room.aiTimer = null
      coord?.returns?.pause()
    } else if (coord?.returns) {
      if (coord.returns.complete) this.finishReturns(room, coord)
    } else if (seat !== null && !room.initialTimer) {
      this.scheduleAiTurn(code, seat)
    }
    if (room.players.size === 0) {
      // 兼容未协商断线令牌的旧客户端，仍允许短时按房间码重新选座。
      if (interrupted && room.coordinator) {
        room.idleTimer = setTimeout(() => this.removeRoom(room), 90000)
      } else {
        this.removeRoom(room)
      }
    }
    this.save(room)
  }

  broadcastRoom(code: string): void {
    const room = this.rooms.get(code)
    if (!room) return
    const message = JSON.stringify({ type: 'room_update', seats: room.seats, players: this.playerList(room) })
    for (const p of room.players.values()) {
      if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(message)
    }
  }

  selectSeat(code: string, playerId: string, seat: number): { ok: boolean; error?: string; syncData?: Record<string, unknown> } {
    // 防守性校验：seat 必须为 0-3
    if (!Number.isInteger(seat) || seat < 0 || seat > 3) return { ok: false, error: '无效座位' }
    const seatVal = seat as Seat
    const room = this.rooms.get(code)
    if (!room) return { ok: false, error: '房间不存在' }
    const p = room.players.get(playerId)
    if (!p || p.offlineAt != null) return { ok: false, error: '玩家不在房间' }
    if (room.seats[seatVal] !== null) return { ok: false, error: '该座位已被占用' }

    // lobby 阶段不允许选已占座位
    if (room.phase === 'lobby') {
      if (p.seat !== null) room.seats[p.seat] = null
      p.seat = seatVal
      room.seats[seatVal] = playerId
      this.save(room)
      console.log(`[房间] ${code} ${p.name} → 座${seatVal}`)
      return { ok: true }
    }

    // 中途加入者可在对局或结算期接手未保留的空座。
    if (room.phase === 'playing' || room.phase === 'settle') {
      const coord = room.coordinator
      if (!coord) return { ok: false, error: '游戏状态异常' }
      if (p.seat !== null) return { ok: false, error: '你已有座位' }
      if (coord.seatPlayers[seatVal] !== null) return { ok: false, error: '该座位已被真人占据' }

      // 接管此 AI 座位
      room.seats[seatVal] = playerId
      coord.seatPlayers[seatVal] = playerId
      p.seat = seatVal
      this.resumePlay(room, p)
      this.save(room)
      console.log(`[房间] ${code} ${p.name} 重连接管 → 座${seatVal}`)

      // 返回游戏同步数据
      const syncData = this.getGameSyncData(code, playerId)
      return { ok: true, syncData: syncData ?? undefined }
    }

    return { ok: false, error: '当前阶段不能选座' }
  }

  startGame(code: string, playerId: string): GameStartResult {
    const room = this.rooms.get(code)
    if (!room) return { ok: false, error: '房间不存在' }
    if (room.phase !== 'lobby') return { ok: false, error: '游戏已开始' }
    if (room.players.keys().next().value !== playerId) return { ok: false, error: '仅房主可以开始游戏' }

    if ([...room.players.values()].some(p => p.offlineAt != null)) return { ok: false, error: '有玩家掉线，请稍候再开局' }

    // 可由一位真人开局，剩余座位由 AI 补齐。
    const seatedHumans = [...room.players.values()].filter((p) => p.seat !== null)
    if (seatedHumans.length < 1) return { ok: false, error: '至少需要1个真人就座才能开始' }

    // 自动就座：未选座的真人自动分配空座
    const unseated = [...room.players.values()].filter((p) => p.seat === null)
    for (const p of unseated) {
      const emptyIdx = room.seats.findIndex((s, i) => s === null && !room.seats[i])
      if (emptyIdx !== -1) {
        const empty = emptyIdx as Seat
        p.seat = empty
        room.seats[empty] = p.id
      }
    }

    return this.beginRound(room, initMatch(), null)
  }

  setReturnMode(code: string, playerId: string, manual: boolean): { ok: boolean; error?: string } {
    const room = this.rooms.get(code)
    const p = room?.players.get(playerId)
    if (typeof manual !== 'boolean') return { ok: false, error: '无效还贡方式' }
    if (!room?.coordinator || !p || p.seat === null || p.offlineAt != null) {
      return { ok: false, error: '请先进入牌局' }
    }
    // 当前已发出的还贡邀请保持不变，选择从下一副生效。
    p.manualReturn = manual
    this.save(room)
    return { ok: true }
  }

  /** 默认还最小牌。仅当本副存在手选者时，才在下一副开局前多出一个限时阶段。 */
  private beginRound(room: Room, match: MatchState, previous: Seat[] | null): GameStartResult {
    const seatPlayers = [...(room.coordinator?.seatPlayers ?? room.seats)]
    const level = match.levels[match.banker]
    const prepared = prepareRound(this.dealSource, level, previous)
    const { hands, firstSeat } = prepared
    // 只给电脑决策单独的种子，洗牌与补位使用各自的随机源。
    const coord = new GameCoordinator(hands, level, randomInt(0x80000000), match, seatPlayers, firstSeat)
    room.coordinator = coord
    room.phase = 'playing'

    if (prepared.tribute?.returns.length) {
      // createRound 复制了数组，手动还贡、快照和首出必须共用同一份牌。
      const pending = new PendingReturns({ ...prepared, hands: coord.round.hands }, level, seat => {
        const id = coord.playerAt(seat)
        const player = id ? room.players.get(id) : undefined
        if (player?.manualReturn && player.offlineAt == null && player.ws?.readyState === WebSocket.OPEN) return player.id
        return undefined
      })
      if (!pending.complete) {
        coord.returns = pending
        pending.resume(() => this.finishReturns(room, coord))
        this.save(room)
        for (const msg of this.dealMessages(room, coord, prepared)) {
          const ws = room.players.get(msg.playerId)?.ws
          if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({
            type: 'return_prompt', ...msg, returnWindow: pending.forPlayer(msg.localSeat, msg.playerId),
          }))
        }
        return { ok: true }
      }
    }

    coord.recordTribute(prepared)
    this.save(room)
    return {
      ok: true, startMessages: this.dealMessages(room, coord, prepared),
      firstTurn: coord.turnNotice,
      firstAiSeat: coord.isAi(firstSeat) ? firstSeat : null,
    }
  }

  private dealMessages(room: Room, coord: GameCoordinator, prepared: DealNotice) {
    const { seatPlayers, level, match } = coord
    const { hands } = coord.round
    const participants = seatPlayers.map((pid, seat) => ({
      playerId: pid ?? '',
      name: pid ? (room.players.get(pid)?.name ?? '未知') : `AI-${['南', '东', '北', '西'][seat]}`,
      cardCount: hands[seat].length,
    }))
    const startMessages: NonNullable<GameStartResult['startMessages']> = []
    for (const [pid, conn] of room.players) {
      const seat = conn.seat
      if (seat === null || coord.playerAt(seat) !== pid) continue
      // 保留旧客户端所需字段，但不向客户端分发可重放整副牌的种子。
      startMessages.push({
        playerId: pid, seed: 0, level, matchLevels: match.levels, banker: match.banker,
        hand: hands[seat].slice(), localSeat: seat, seatPlayers: participants,
        manualReturn: conn.manualReturn ?? false, ...coord.publicTribute,
        openingNotice: coord.returns ? undefined : openingNotice(prepared, seat),
      })
    }
    return startMessages
  }

  private finishReturns(room: Room, coord: GameCoordinator): void {
    const pending = coord.returns
    if (!pending || room.coordinator !== coord || this.rooms.get(room.code) !== room) return
    const manual = pending.finish()
    coord.returns = undefined
    coord.recordTribute(pending.deal, manual)
    this.save(room)
    this.publishRound(room, this.dealMessages(room, coord, pending.deal))
  }

  private publishRound(room: Room, messages: NonNullable<GameStartResult['startMessages']>): void {
    for (const msg of messages) {
      const ws = room.players.get(msg.playerId)?.ws
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'game_start', ...msg }))
    }
    this.scheduleFirstTurn(room.code)
  }

  private settleRound(room: Room, coord: GameCoordinator) {
    const finished = coord.round.finished
    coord.previousWinningLevel = coord.match.levels[teamOf(finished[0])]
    coord.match = applyRoundResult(coord.match, finished)
    coord.lastFinished = [...finished]
    const isDouble = teamOf(finished[0]) === teamOf(finished[1])
    const tributePreview = coord.match.winner !== null ? '' : isDouble ? '下局双贡' : '下局由末游向头游进贡'
    room.phase = 'settle'
    this.save(room)
    this.scheduleNextRound(room.code)
    return { type: 'round_end', finished, match: coord.match, tributePreview }
  }

  handleAction(code: string, playerId: string, rawAction: Record<string, unknown>, turnId?: string): {
    ok: boolean; error?: string; broadcast?: Array<Record<string, unknown>>; turnNotify?: Record<string, unknown>; nextAiSeat?: Seat | null
  } {
    const room = this.rooms.get(code)
    if (!room || !room.coordinator) return { ok: false, error: '游戏未开始' }
    if (room.phase !== 'playing') return { ok: false, error: '游戏不在进行中' }

    const coord = room.coordinator
    const p = room.players.get(playerId)
    if (!p || p.offlineAt != null || p.seat === null) return { ok: false, error: '玩家未就座' }

    if (!rawAction || typeof rawAction !== 'object') return { ok: false, error: '无效动作' }
    if (rawAction.kind === 'tributeReturn') {
      const pending = coord.returns
      if (!pending || coord.playerAt(p.seat) !== playerId) return { ok: false, error: '当前无需还贡' }
      const error = pending.submit(p.seat, playerId, rawAction)
      if (error) return { ok: false, error }
      this.save(room)
      if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ type: 'return_ack', offerId: pending.id }))
      if (pending.complete) this.finishReturns(room, coord)
      return { ok: true }
    }
    if (coord.returns) return { ok: false, error: '请稍候，正在还贡' }
    // 只持久化协议定义的动作字段，避免把任意客户端附带数据写入存档。
    if (rawAction.kind !== 'play' && rawAction.kind !== 'pass') return { ok: false, error: '未知动作类型' }
    const combo = rawAction.combo as Combo | undefined
    if (rawAction.kind === 'play' && !combo) return { ok: false, error: '无效出牌' }
    const action: PlayerAction = rawAction.kind === 'play'
      ? { kind: 'play', seat: p.seat, cardIds: rawAction.cardIds as string[],
          combo: { type: combo!.type, rank: combo!.rank, length: combo!.length } }
      : { kind: 'pass', seat: p.seat }

    // 旧版客户端未发送标识，仍按座位验证。新版只允许当前出牌机会的动作。
    if (turnId !== undefined && turnId !== coord.turnId) return { ok: false, error: '本次出牌机会已结束，请按当前牌桌操作' }
    if (coord.round.current !== p.seat) return { ok: false, error: '还没轮到你' }

    // 应用动作
    const r = coord.applyAction(action)
    if (!r.ok) return { ok: false, error: r.error }

    // 重新连接的玩家可能在发牌动画计时结束前完成首出，避免旧计时器覆盖新轮次。
    if (room.initialTimer) clearTimeout(room.initialTimer)
    room.initialTimer = undefined

    // 广播给所有客户端
    const broadcast: Array<Record<string, unknown>> = [{ type: 'action_broadcast', action }]

    // 推进回合：核心 play/pass 已正确设置 round.current（含接风顺给队友/收牌方领出）。
    // ⚠️ 勿用 findNextActive 覆盖——那会丢掉 pass 收牌后的接风结果（走完牌不顺给队友）。
    const round = coord.round

    // 检查是否本轮结束
    if (round.over) {
      broadcast.push(this.settleRound(room, coord))
      return { ok: true, broadcast }
    }

    // 发送 turn_notify
    this.save(room)
    const turnNotify = coord.turnNotice
    const nextAiSeat = coord.isAi(round.current) ? round.current : null
    return { ok: true, broadcast, turnNotify, nextAiSeat }
  }

  scheduleAiTurn(code: string, seat: Seat): void {
    const room = this.rooms.get(code)
    if (!room || !room.coordinator) return
    const coord = room.coordinator
    if (room.phase !== 'playing' || coord.returns || !this.hasOnlineSeats(room) || room.aiTimer) return
    if (!coord.isAi(seat) || coord.round.current !== seat) return

    // 断线接管额外等待，执行前确认该座位尚未由真人接回。
    room.aiTimer = setTimeout(() => {
      room.aiTimer = null
      if (room.coordinator !== coord || !coord.isAi(seat) || !this.hasOnlineSeats(room)) return
      if (coord.round.current !== seat) return
      if (coord.round.over) return

      const action = coord.aiDecide(seat)
      if (!action) return

      const r = coord.applyAction(action)
      if (!r.ok) { console.error(`[AI] 座${seat} 决策失败: ${r.error}`); return }

      // 先固化牌局和结算，再发回执，避免进程中断后回退一步。
      const round = coord.round
      const ended = round.over ? this.settleRound(room, coord) : undefined
      if (!ended) this.save(room)
      for (const conn of room.players.values()) {
        if (conn.ws?.readyState === WebSocket.OPEN) {
          conn.ws.send(JSON.stringify({ type: 'action_broadcast', action }))
        }
      }

      // 推进回合：核心 play/pass 已正确设置 round.current（含接风），勿覆盖

      if (ended) {
        const message = JSON.stringify(ended)
        for (const conn of room.players.values()) {
          if (conn.ws?.readyState === WebSocket.OPEN) conn.ws.send(message)
        }
      } else {
        // 发送 turn_notify
        const turnNotify = JSON.stringify(coord.turnNotice)
        for (const [, conn] of room.players) {
          if (conn.ws?.readyState === WebSocket.OPEN) conn.ws.send(turnNotify)
        }
        // 如果下一个又是 AI，继续调度
        if (coord.isAi(round.current)) {
          this.scheduleAiTurn(code, round.current)
        }
      }
    }, this.aiDelay(room, seat))
  }

  // 开局与下一副共用同一份延时逻辑。重连或提前出牌后不能覆盖新轮次。
  scheduleFirstTurn(code: string): void {
    const room = this.rooms.get(code)
    const coord = room?.coordinator
    if (!room || !coord || coord.returns || room.initialTimer) return
    // 只给本次收到 game_start 的连接补发首手。新连接的 game_sync 已包含牌权，
    // 再收到同一 turn_notify 会在出牌回执抵达前重复开放操作。
    const openingSockets = new Set([...room.players.values()]
      .filter(p => p.seat !== null && coord.playerAt(p.seat) === p.id)
      .map(p => p.ws))
    room.initialTimer = setTimeout(() => {
      room.initialTimer = undefined
      if (room.coordinator !== coord || room.phase !== 'playing' || !this.hasOnlineSeats(room)) return
      const round = coord.round
      if (round.hands.some(h => h.length !== 27)) return
      const msg = JSON.stringify(coord.turnNotice)
      for (const p of room.players.values()) {
        if (openingSockets.has(p.ws) && p.ws?.readyState === WebSocket.OPEN) p.ws.send(msg)
      }
      if (coord.isAi(round.current)) this.scheduleAiTurn(code, round.current)
    }, coord.publicTribute ? 3600 : 1200)
  }

  // ── 下一局 ──
  restartRound(code: string): GameStartResult {
    const room = this.rooms.get(code)
    if (!room?.coordinator) return { ok: false, error: '无活跃游戏' }
    if (room.phase !== 'settle') return { ok: false, error: '当前不在结算状态' }
    const { match, lastFinished } = room.coordinator
    if (!lastFinished) return { ok: false, error: '无上局结果' }
    // 过 A 后开启全新一场，不能把旧场名次带入新场进贡。
    return match.winner !== null
      ? this.beginRound(room, initMatch(), null)
      : this.beginRound(room, match, lastFinished)
  }

  // ── 查询 ──
  getClient(code: string, playerId: string): WebSocket | undefined {
    return this.rooms.get(code)?.players.get(playerId)?.ws
  }

  getRoomInfo(code: string): { players: PlayerInfo[]; seats: (string | null)[]; playerIds: string[]; playing: boolean } | null {
    const room = this.rooms.get(code)
    if (!room) return null
    return {
      players: this.playerList(room),
      seats: room.seats,
      playerIds: [...room.players.keys()],
      playing: room.phase !== 'lobby',
    }
  }

  getGameSyncData(code: string, playerId: string): Record<string, unknown> | null {
    const room = this.rooms.get(code)
    if (!room || !room.coordinator) return null
    const coord = room.coordinator
    const p = room.players.get(playerId)
    if (!p || p.seat === null) return null

    const seat = p.seat
    // 旧端没有保座凭证，也未设置过还贡方式。它只看 currentTurn 决定是否开放出牌。
    // 手选期间让它等待仍需还贡的一家，不改核心首出权或新版快照。
    const legacyWaitingSeat = !p.ticketHash && p.manualReturn === undefined ? coord.returns?.waitingSeat : undefined
    const handCards = coord.round.hands[seat].map((c) => ({ id: c.id, suit: c.suit, rank: c.rank }))
    const sps: Array<{ playerId: string; name: string; cardCount: number } | null> = [0, 1, 2, 3].map((s) => {
      const spId = coord.seatPlayers[s]
      if (spId === null) {
        const reserved = room.seats[s]
        const name = reserved && room.players.get(reserved)?.name
        return { playerId: '', name: name || `AI-${['南', '东', '北', '西'][s]}`, cardCount: coord.round.hands[s].length }
      }
      const spConn = room.players.get(spId)
      return { playerId: spId, name: spConn?.name ?? '未知', cardCount: coord.round.hands[s].length }
    })

    return {
      localSeat: seat,
      manualReturn: p.manualReturn ?? false,
      returnWindow: coord.returns?.forPlayer(seat, playerId),
      ...coord.publicTribute,
      level: coord.level,
      matchLevels: coord.match.levels,
      banker: coord.match.banker,
      hand: handCards,
      seatPlayers: sps,
      currentTurn: legacyWaitingSeat ?? coord.round.current,
      turnId: coord.turnId,
      settling: room.phase === 'settle',
      settlement: room.phase === 'settle' && coord.previousWinningLevel
        ? { previous: coord.previousWinningLevel, match: coord.match } : undefined,
      table: coord.round.table,
      handCounts: coord.round.hands.map((h) => h.length),
      finished: coord.round.finished,
      trickPlays: coord.trickPlays,
      trickPasses: coord.trickPasses,
      playerId,
      roomCode: code,
    }
  }

  // ── 内部 ──
  private playerList(room: Room): PlayerInfo[] {
    return [...room.players.values()].map((p) => ({ id: p.id, name: p.name, seat: p.seat, offline: p.offlineAt != null }))
  }

  scheduleNextRound(code: string): void {
    const room = this.rooms.get(code)
    if (!room || room.phase !== 'settle') return
    if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null }
    // 5 秒后自动开始下一局
    room.aiTimer = setTimeout(() => {
      room.aiTimer = null
      const r = this.restartRound(code)
      if (!r.ok) { console.error(`[房间] ${code} 重启失败: ${r.error}`); return }
      if (r.startMessages) this.publishRound(room, r.startMessages)
    }, 5000)
  }

  private removeRoom(room: Room, permanent = true): void {
    if (permanent) {
      try { this.store?.forget(room.code) }
      catch (error) { throw new PersistenceError('关闭牌局失败', { cause: error }) }
    }
    room.coordinator?.returns?.pause()
    if (room.aiTimer) clearTimeout(room.aiTimer)
    if (room.initialTimer) clearTimeout(room.initialTimer)
    if (room.idleTimer) clearTimeout(room.idleTimer)
    for (const p of room.players.values()) {
      if (p.releaseTimer) clearTimeout(p.releaseTimer)
    }
    this.rooms.delete(room.code)
  }

  prepareShutdown(): void {
    this.stopping = true
    for (const room of this.rooms.values()) this.save(room)
  }

  dispose(): void {
    if (this.heartbeat) clearInterval(this.heartbeat)
    for (const room of this.rooms.values()) this.removeRoom(room, false)
    this.store?.close()
  }
}
