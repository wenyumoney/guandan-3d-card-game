// ── 三档 AI 策略 ────────────────────────────────────────────────────────
// easy   偏好最小牌，跟牌只在锁定结算时用炸。三档都先检查能否省下大牌和给队友让路。
// normal 让队友、留炸（拦报单或锁定结算时用炸）、跟最小非炸、领最小
// hard   确定化蒙特卡洛（sim.ts）：记牌发想象牌局 × 多副模拟到终局，选平均得分最高的着法

import { singlePower, type Card, type NormalRank } from '../core/cards'
import { beats, isBomb, type Combo } from '../core/combos'
import { generateMoves, generateBeating, type Move } from '../core/moves'
import { planHand, structureCardIds } from './plan'
import { partnerOf, type Seat } from '../core/deal'
import { decideHard } from './sim'
import { remainingCards } from './memory'
import { counterBomb, economicalMoves, finishWhileFollowing, opponentClose } from './tactics'

export type Difficulty = 'easy' | 'normal' | 'hard'

export interface AIContext {
  hand: Card[]
  table: Combo | null // 待压桌面牌（null=自由领出）
  leader: Seat | null // 桌面牌出牌者
  seat: Seat
  level: NormalRank
  handCounts: number[] // 各座剩余牌数
  seen?: Card[] // 已打出的牌（记牌用）
  finished?: Seat[] // 已出完的座位（名次序，hard 模拟用；缺省按 handCounts 推导）
  passes?: number // 本墩连续过牌数（hard 模拟用）
  rng?: () => number // 注入随机源（hard 确定化用；缺省按局面派生固定种子）
}

const byStrength = (a: Move, b: Move): number =>
  a.combo.rank - b.combo.rank || a.combo.length - b.combo.length
const weakest = (ms: Move[]): Move | null => (ms.length > 0 ? [...ms].sort(byStrength)[0] : null)

const CONTROL_POWER = 14 // ≥A（含级牌/王）视为控制牌，领牌时保留不早出

/** 跟牌：优先用不属于成型牌的散张来压，避免拆散结构；无散张可跟再退回最弱。 */
function followNonBomb(ctx: AIContext, nonBombs: Move[]): Move | null {
  if (nonBombs.length < 2) return nonBombs[0] ?? null
  const kept = structureCardIds(ctx.hand, ctx.level)
  const loose = nonBombs.filter((m) => m.cards.every((c) => !kept.has(c.id)))
  return weakest(loose.length > 0 ? loose : nonBombs)
}

/** 拆分式领牌（normal/hard）：优先领最弱成型牌高效走牌；无结构则领最弱非控制单张，保留控制牌与炸弹。 */
function leadFromPlan(ctx: AIContext, pool: Move[]): Move | null {
  // 贪心拆分可能先选中对王或带大对的三带二。拆分只在已筛过的领牌中排序。
  const plan = planHand(ctx.hand, ctx.level).filter(m => pool.some(p =>
    p.combo.type === m.combo.type && p.combo.rank === m.combo.rank &&
    p.cards.length === m.cards.length && p.cards.every(c => m.cards.includes(c))))
  const structures = plan.filter((m) => !isBomb(m.combo) && m.combo.length >= 2)
  if (structures.length > 0) return weakest(structures)
  const singles = plan.filter((m) => m.combo.length === 1)
  const nonControl = singles.filter((m) => m.combo.rank < CONTROL_POWER)
  return weakest(nonControl.length > 0 ? nonControl : singles)
}

/** 领出决策。 */
function decideLead(ctx: AIContext, diff: Difficulty): Move | null {
  const all = economicalMoves(ctx, generateMoves(ctx.hand, ctx.level))
  if (all.length === 0) return null
  const nonBombs = all.filter((m) => !isBomb(m.combo))
  const pool = nonBombs.length > 0 ? nonBombs : all

  if (diff === 'easy' || pool.length === 1) return weakest(pool) // 弱档：领最弱（多为单张）

  // 送牌已按座次筛选。困难档额外使用记牌控场。
  if (diff === 'hard' && opponentClose(ctx, 3)) {
    // 未见牌只需枚举一次，所有候选领牌共用同一份威胁列表。
    const possible = generateMoves(remainingCards(ctx), ctx.level).filter(m => !isBomb(m.combo))
    const pick = weakest(pool.filter(m => !possible.some(p => beats(p.combo, m.combo))))
    if (pick) return pick
  }

  return leadFromPlan(ctx, pool) ?? weakest(pool) // 拆分式；兜底（全炸手等）领最弱可用
}

/** 简单和普通直接选牌，困难用同一套队友配合策略作为模拟基准。 */
export function decideHeuristic(ctx: AIContext, diff: Difficulty): Move | null {
  if (ctx.table === null) return decideLead(ctx, diff)
  const finish = finishWhileFollowing(ctx)
  if (finish) return finish

  const beating = economicalMoves(ctx, generateBeating(ctx.hand, ctx.level, ctx.table))
  if (beating.length === 0) return null
  const nonBombs = beating.filter(m => !isBomb(m.combo))
  if (!nonBombs.length) return counterBomb(ctx, beating, diff)
  if (diff === 'easy') return weakest(nonBombs)

  if (ctx.leader === partnerOf(ctx.seat) && ctx.hand.length === 1) {
    // 普通档让队友。只有下家即将接走最后一张，才需要在他之前拦截。
    if (diff === 'normal' && ctx.handCounts[(ctx.seat + 1) % 4] !== 1) return null
    const table = ctx.table
    if (table.type !== 'single' || !remainingCards(ctx).some(c => singlePower(c, ctx.level) > table.rank)) return null
  }
  return followNonBomb(ctx, nonBombs)
}

/** AI 决策：返回着法，null 表示过牌。hard = 蒙特卡洛评估，以旧启发式为稳健下限。 */
export function decideAction(ctx: AIContext, diff: Difficulty): Move | null {
  if (diff !== 'hard') return decideHeuristic(ctx, diff)
  return decideHard(ctx, { baseline: decideHeuristic(ctx, 'hard') })
}
