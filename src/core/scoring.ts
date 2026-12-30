// ── 计分：进贡还贡 / 升级 / 过A / 胜负 ────────────────────────────────────
// 依据 2022《竞技掼蛋竞赛规则（试行）》第 2、7、10 条。保留可选的地方降级配置。

import {
  isWild, singlePower, NORMAL_RANKS, type Card, type NormalRank,
} from './cards'
import { deal, teamOf, type Seat } from './deal'
import type { RandomIndex } from './rng'

export interface ScoringConfig {
  /** 进贡是否排除红桃逢人配（默认 true）。 */
  excludeWildFromTribute: boolean
  /** 地方玩法的失败降级阈值；竞赛规则不降级，设为 0。 */
  maxAFails: number
  /** 打 A 失败降回的级数（默认 K）。 */
  aDropTo: NormalRank
}
export const DEFAULT_SCORING: ScoringConfig = {
  excludeWildFromTribute: true,
  maxAFails: 0,
  aDropTo: 'K',
}

// —— 升级 ——
export function advanceLevel(r: NormalRank, gain: number): NormalRank {
  const i = Math.min(NORMAL_RANKS.indexOf(r) + gain, NORMAL_RANKS.length - 1)
  return NORMAL_RANKS[i]
}

/** 升几级：头游队友二游=+3，三游=+2，末游=+1。 */
export function levelGain(finished: Seat[]): 1 | 2 | 3 {
  const head = teamOf(finished[0])
  const partnerPos = finished.findIndex((s, i) => i > 0 && teamOf(s) === head)
  if (partnerPos === 1) return 3
  if (partnerPos === 2) return 2
  return 1
}

// —— 一整局对局（match）状态 ——
export interface MatchState {
  levels: [NormalRank, NormalRank] // 各队级数
  banker: 0 | 1 // 本局级牌归属（上一局头游方）
  aFails: [number, number] // 各队打 A 失败次数
  winner: 0 | 1 | null
}

export function initMatch(banker: 0 | 1 = 0): MatchState {
  return { levels: ['2', '2'], banker, aFails: [0, 0], winner: null }
}

/** 结算一局：更新级数、庄家、打 A 失败、胜负。 */
export function applyRoundResult(
  m: MatchState, finished: Seat[], cfg: ScoringConfig = DEFAULT_SCORING,
): MatchState {
  const next: MatchState = {
    levels: [...m.levels] as [NormalRank, NormalRank],
    banker: m.banker,
    aFails: [...m.aFails] as [number, number],
    winner: m.winner,
  }
  const winTeam = teamOf(finished[0])

  // 必须实际打本方 A，并拿到上游且搭档不是下游。反抢级牌仅获得下副掌级权。
  next.levels[winTeam] = advanceLevel(m.levels[winTeam], levelGain(finished))
  next.banker = winTeam
  if (m.levels[m.banker] === 'A') {
    if (winTeam === m.banker && teamOf(finished[3]) !== winTeam) {
      next.winner = winTeam
    } else {
      next.aFails[m.banker]++
      if (cfg.maxAFails > 0 && next.aFails[m.banker] >= cfg.maxAFails) {
        next.levels[m.banker] = cfg.aDropTo
        next.aFails[m.banker] = 0
      }
    }
  }
  return next
}

// —— 进贡 / 还贡 ——
export interface TributeTransfer { from: Seat; to: Seat; card: Card }
export interface TributeResult {
  double: boolean // 双下双贡
  kang: boolean // 抗贡（持 2 大王）
  transfers: TributeTransfer[] // 进贡
  returns: TributeTransfer[] // 还贡（建议：收贡方回一张 ≤10）
}

function biggestSingleCard(hand: Card[], level: NormalRank, excludeWild: boolean): Card {
  const pool = excludeWild ? hand.filter((c) => !isWild(c, level)) : hand
  const src = pool.length > 0 ? pool : hand
  return src.reduce((best, c) => (singlePower(c, level) > singlePower(best, level) ? c : best))
}

function countBigJokers(hand: Card[]): number {
  return hand.filter((c) => c.rank === 'bj').length
}

/** 比较两家贡牌。等大时，座位号沿逆时针递增，顺时针进贡即下家交给上家。 */
export function biggestPayer(transfers: Pick<TributeTransfer, 'from' | 'card'>[], level: NormalRank, head?: Seat): Seat {
  return transfers.reduce((best, t) => {
    const delta = singlePower(t.card, level) - singlePower(best.card, level)
    return delta > 0 || (delta === 0 && head !== undefined && t.from === (head + 1) % 4) ? t : best
  }).from
}

/** 只从原 27 张牌选还牌。级牌高于 A；全手牌均大于 10 时，只许还最小牌。 */
export function returnChoices(hand: Card[], level: NormalRank): Card[] {
  const low = hand.filter((c) => singlePower(c, level) <= 10)
  if (low.length) return low
  const min = Math.min(...hand.map((c) => singlePower(c, level)))
  return hand.filter((c) => singlePower(c, level) === min)
}

function suggestReturn(from: Seat, to: Seat, hands: Card[][], level: NormalRank): TributeTransfer {
  const pool = returnChoices(hands[from], level)
  const card = pool.reduce((best, c) => (singlePower(c, level) < singlePower(best, level) ? c : best))
  return { from, to, card }
}

/**
 * 依上一局名次计算进贡/还贡（作用于新一局手牌）。
 * - 双下双贡：大牌给上游，小牌给二游，同大则按顺时针方向进贡。
 * - 否则单贡：下游 → 上游，即使二者为搭档。
 * - 抗贡：进贡方持 2 大王免贡。
 */
export function computeTribute(
  finished: Seat[], hands: Card[][], level: NormalRank, cfg: ScoringConfig = DEFAULT_SCORING,
): TributeResult {
  const isDouble = teamOf(finished[0]) === teamOf(finished[1])
  const ex = cfg.excludeWildFromTribute

  if (isDouble) {
    const [head, er, la, lb] = finished
    const loserBigJokers = countBigJokers(hands[la]) + countBigJokers(hands[lb])
    if (loserBigJokers >= 2) return { double: true, kang: true, transfers: [], returns: [] }
    const ca = biggestSingleCard(hands[la], level, ex)
    const cb = biggestSingleCard(hands[lb], level, ex)
    const offers = [{ from: la, card: ca }, { from: lb, card: cb }]
    if (biggestPayer(offers, level, head) === lb) offers.reverse()
    const transfers = [{ ...offers[0], to: head }, { ...offers[1], to: er }]
    return {
      double: true,
      kang: false,
      transfers,
      returns: transfers.map((t) => suggestReturn(t.to, t.from, hands, level)),
    }
  }

  const payer = finished[3]
  const head = finished[0]
  if (countBigJokers(hands[payer]) >= 2) return { double: false, kang: true, transfers: [], returns: [] }
  return {
    double: false,
    kang: false,
    transfers: [{ from: payer, to: head, card: biggestSingleCard(hands[payer], level, ex) }],
    returns: [suggestReturn(head, payer, hands, level)],
  }
}

/** 在已验证的牌局中按物理牌号移动一张进贡或还贡牌。 */
export function moveCard(hands: Card[][], from: Seat, to: Seat, card: Card): void {
  const idx = hands[from].findIndex((c) => c.id === card.id)
  if (idx < 0) throw new Error('贡牌不在该玩家手中')
  hands[to].push(...hands[from].splice(idx, 1))
}

/** 单机、联机共用首领判定和进还贡流程。单机可为玩家保留一次手动还牌。 */
export function prepareRound(source: number | RandomIndex, level: NormalRank, previous: Seat[] | null, manualSeat?: Seat) {
  const { hands, turnedCard } = deal(source, previous)
  const tribute = previous ? computeTribute(previous, hands, level) : null
  // 首副由实际抓到翻牌的人领出。以后由贡给上游者领出，抗贡时改由上游领出。
  const firstSeat = previous
    ? (tribute?.transfers[0]?.from ?? previous[0])
    : hands.findIndex((h) => h.some((c) => c.id === turnedCard!.id)) as Seat
  let pending: { to: Seat; choices: Card[] } | null = null
  if (tribute && !tribute.kang) {
    const manual = tribute.returns.find((t) => t.from === manualSeat)
    if (manual) pending = { to: manual.to, choices: returnChoices(hands[manual.from], level) }
    for (const t of [...tribute.transfers, ...tribute.returns]) {
      if (t !== manual) moveCard(hands, t.from, t.to, t.card)
    }
  }
  return { hands, firstSeat, turnedCard, tribute, pending }
}
