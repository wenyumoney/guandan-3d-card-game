// 联机协议：Client ↔ Server 消息类型定义。
// 由客户端和服务端共享——两边 import 同一份类型，保证协议一致性。

import type { NormalRank } from '../core/cards'
import type { Combo } from '../core/combos'
import type { Seat } from '../core/deal'
import type { MatchState } from '../core/scoring'

// ── PlayerAction（复用原占位类型，稍作扩展） ──
export type PlayerAction =
  | { kind: 'play'; seat: Seat; cardIds: string[]; combo: Combo }
  | { kind: 'pass'; seat: Seat }
  | { kind: 'tributeGive'; seat: Seat; cardId: string }
  | { kind: 'tributeReturn'; seat: Seat; cardId: string; offerId?: string }

// ── 玩家信息 ──
export interface PlayerInfo {
  id: string
  name: string
  seat: Seat | null  // null = 尚未选座
  offline?: boolean
}

// ── 座位上的玩家 ──
export interface SeatPlayer {
  playerId: string
  name: string
  cardCount: number
}

// ── Client → Server ──
export type ClientMessage =
  | { type: 'create_room'; playerName: string; resumable?: boolean }
  | { type: 'join_room'; roomCode: string; playerName: string; resumable?: boolean; resumeToken?: string }
  | { type: 'select_seat'; seat: Seat }
  | { type: 'start_game' }
  | { type: 'set_return_mode'; manual: boolean }
  | { type: 'player_action'; action: PlayerAction; turnId?: string }
  | { type: 'leave_room' }
  | { type: 'ping' }

// 联机可选的手动还贡。choices 只发给对应收贡者，其他三席只知道还贡尚未结束。
export interface ReturnWindow {
  offerId: string
  remainingMs: number
  to?: Seat
  choices?: string[]
  submitted?: boolean
  received?: Pick<CardExport, 'suit' | 'rank'>
}

// 仅在交换结束后公开。保留旧版 tribute 的前半进贡、后半还贡顺序。
export type PublicTribute = {
  tribute?: Array<{ from: Seat; to: Seat; card: Pick<CardExport, 'suit' | 'rank'> }>
  tributeInfo?: { firstSeat: Seat; double: boolean; kang: boolean; automatic: Seat[] }
}
export interface RoundDeal extends PublicTribute {
  seed: number
  openingNotice?: string
  level: NormalRank
  matchLevels: [NormalRank, NormalRank]
  banker: 0 | 1
  hand: CardExport[]
  localSeat: Seat
  seatPlayers: (SeatPlayer | null)[]
  manualReturn?: boolean
}

// ── Server → Client ──
export type ServerMessage =
  | { type: 'room_created'; roomCode: string; playerId: string; resumeToken?: string }
  | { type: 'room_joined'; roomCode: string; playerId: string; resumeToken?: string; players: PlayerInfo[]; seats: (string | null)[]; isMidGame?: boolean; availableSeats?: number[] }
  | { type: 'room_update'; players: PlayerInfo[]; seats: (string | null)[] }
  | ({ type: 'game_start' } & RoundDeal)
  | ({ type: 'return_prompt'; returnWindow: ReturnWindow } & RoundDeal)
  | { type: 'return_mode'; manual: boolean }
  | { type: 'return_ack'; offerId: string }
  | { type: 'turn_notify'; seat: Seat; table: Combo | null; turnId?: string }
  | { type: 'action_broadcast'; action: PlayerAction }
  | { type: 'round_end'; finished: Seat[]; match: MatchState; tributePreview: string }
  | { type: 'error'; message: string }
  | { type: 'pong' }
  | { type: 'player_disconnected'; playerId: string; seat: Seat; name: string }
  | (PublicTribute & { type: 'game_sync'; manualReturn?: boolean; returnWindow?: ReturnWindow; playerId: string; roomCode: string; settling?: boolean; settlement?: { previous: NormalRank; match: MatchState }; localSeat: Seat; level: NormalRank; matchLevels: [NormalRank, NormalRank]; banker: 0 | 1; hand: CardExport[]; seatPlayers: (SeatPlayer | null)[]; currentTurn: Seat; turnId?: string; table: Combo | null; handCounts: number[]; finished: Seat[]; trickPlays: TrickPlayExport[]; trickPasses?: TrickPassExport[] })

// ── Card 的序列化形式（Card.id 包含所有信息，但为清晰仍拆分） ──
export interface TrickPlayExport {
  seat: Seat
  cardIds: string[]
  combo: Combo
}
// afterPlays 是这次过牌之前已出过的手数，用于还原本墩顺序。
export interface TrickPassExport {
  seat: Seat
  afterPlays: number
}
export interface CardExport {
  id: string
  suit: string
  rank: string
}
