// ── 牌型识别与比较 ──────────────────────────────────────────────────────
// 设计：getCombos(cards, level) 枚举一组牌的所有合法牌型解释。
//  - 逢人配（红桃级牌）作万能牌填充任意非王点数；
//  - 王不入顺子/连对/钢板，且不可被逢人配替代；
//  - 炸弹族（bomb / straight_flush / joker_bomb）可压任意非炸弹，内部按位阶比较。

import {
  isJoker, isWild, singlePower, straightValue, suitIndex, SUITS,
  LEVEL_POWER, NORMAL_RANKS,
  type Card, type NormalRank, type Rank, type Suit,
} from './cards'

export type ComboType =
  | 'single'
  | 'pair'
  | 'triple'
  | 'triple_pair' // 三带二（三张 + 一对）
  | 'straight'    // 顺子（5 张连续单）
  | 'tube'        // 木板/连对（3 连对 = 6 张）
  | 'plate'       // 钢板（2 连三 = 6 张）
  | 'bomb'        // n 同张（n≥4）
  | 'straight_flush' // 同花顺（5 张同花连续）
  | 'joker_bomb'  // 天王炸（2 大 2 小王）

export interface Combo {
  type: ComboType
  /** 同型比较用的代表点数（n 同张=点数，顺子族=最大连续值）。 */
  rank: number
  /** 牌数（炸弹按张数比位阶；顺子=5，连对/钢板=6）。 */
  length: number
}

const JOKER_BOMB_RANK = 1000

/** 同点组合。两张红桃级牌自行成对时按级对，同种王只能天然成对。 */
function nKindRank(cards: Card[], level: NormalRank): number | null {
  const anchor = cards.find((c) => !isWild(c, level))
  if (!anchor) return cards.length === 2 ? LEVEL_POWER : null
  if (isJoker(anchor)) {
    return cards.length === 2 && cards.every((c) => c.rank === anchor.rank)
      ? singlePower(anchor, level) : null
  }
  return cards.every((c) => c.rank === anchor.rank || isWild(c, level))
    ? singlePower(anchor, level) : null
}

/** 顺子族：跨度 span、每级重数 mult 的连续牌可实现的最大连续值列表。 */
function runTops(cards: Card[], span: number, mult: number, level: NormalRank): number[] {
  const tops: number[] = []
  if (cards.length !== span * mult) return tops
  if (cards.some(isJoker)) return tops
  const nonWild = cards.filter((c) => !isWild(c, level))
  const w = cards.length - nonWild.length
  for (let s = 1; s + span - 1 <= 14; s++) {
    const top = s + span - 1
    const slots = new Map<number, number>()
    let ok = true
    for (const c of nonWild) {
      let v = straightValue(c) // A=14
      if (s === 1 && c.rank === 'A') v = 1 // A 作最小（A2345）
      if (v < s || v > top) { ok = false; break }
      const cur = (slots.get(v) ?? 0) + 1
      if (cur > mult) { ok = false; break }
      slots.set(v, cur)
    }
    if (!ok) continue
    if (span * mult - nonWild.length === w) tops.push(top) // 逢人配恰好补足
  }
  return tops
}

function triplePairCombos(cards: Card[], level: NormalRank): Combo[] {
  const res: Combo[] = []
  // 两副牌至多两张配，三同张必有真牌。按真牌点数尝试三张，剩余配补对子。
  const wilds = cards.filter((c) => isWild(c, level))
  const naturals = cards.filter((c) => !isWild(c, level))
  const ranks = new Set(naturals.filter((c) => !isJoker(c)).map((c) => singlePower(c, level)))
  for (const rank of ranks) {
    const others = naturals.filter((c) => singlePower(c, level) !== rank)
    const need = 3 - (naturals.length - others.length)
    if (need < 0 || need > wilds.length) continue
    // 两配独立出才固定为级对。三张真级牌带两配时，可把两配声明为其他点数的对子。
    const wildPair = others.length === 0 && wilds.length - need === 2
    const pair = nKindRank([...others, ...wilds.slice(need)], level)
    if (wildPair || (pair !== null && pair !== rank)) res.push({ type: 'triple_pair', rank, length: 5 })
  }
  return res
}

/** 枚举一组牌的所有合法牌型解释（去重）。 */
export function getCombos(cards: Card[], level: NormalRank): Combo[] {
  const n = cards.length
  const out: Combo[] = []
  if (n === 0 || n > 10) return out

  if (n === 1) {
    const c = cards[0]
    const rank = isWild(c, level) ? LEVEL_POWER : singlePower(c, level)
    out.push({ type: 'single', rank, length: 1 })
    return out
  }

  // 一张物理牌不能在同一手内使用两次。
  if (new Set(cards.map((c) => c.id)).size !== n) return out

  // 天王炸
  if (n === 4 && cards.every(isJoker)) {
    const sj = cards.filter((c) => c.rank === 'sj').length
    const bj = cards.filter((c) => c.rank === 'bj').length
    if (sj === 2 && bj === 2) out.push({ type: 'joker_bomb', rank: JOKER_BOMB_RANK, length: 4 })
  }

  // n 同张：对 / 三同张 / 炸
  const rank = nKindRank(cards, level)
  if (rank !== null) out.push({ type: n === 2 ? 'pair' : n === 3 ? 'triple' : 'bomb', rank, length: n })

  // 三带二
  if (n === 5) out.push(...triplePairCombos(cards, level))

  // 顺子族
  if (n === 5) {
    const tops = runTops(cards, 5, 1, level)
    if (tops.length) {
      const natural = cards.filter((c) => !isWild(c, level))
      const sameSuit = natural.every((c) => c.suit === natural[0].suit)
      // 天然同花顺按炸弹处理。若有配，可声明补同花或异花。
      for (const top of tops) {
        if (!sameSuit || natural.length < n) out.push({ type: 'straight', rank: top, length: 5 })
        if (sameSuit) out.push({ type: 'straight_flush', rank: top, length: 5 })
      }
    }
  }
  if (n === 6) for (const t of runTops(cards, 3, 2, level)) out.push({ type: 'tube', rank: t, length: 6 })
  if (n === 6) for (const t of runTops(cards, 2, 3, level)) out.push({ type: 'plate', rank: t, length: 6 })
  return out
}

/** 这组牌能否组成指定牌型(可选指定张数)。 */
export function canFormCombo(
  cards: Card[], type: ComboType, rank: number, level: NormalRank, length?: number,
): boolean {
  return getCombos(cards, level).some(
    (c) => c.type === type && c.rank === rank && (length === undefined || c.length === length),
  )
}

/** 从选中的一组牌里，找出所有能压过 incumbent 的合法牌型解释。 */
export function beatingCombos(cards: Card[], incumbent: Combo, level: NormalRank): Combo[] {
  return getCombos(cards, level).filter((c) => beats(c, incumbent))
}

/** 这组牌能否压过 incumbent（用于跟牌合法性）。 */
export function canBeatWith(cards: Card[], incumbent: Combo, level: NormalRank): boolean {
  return beatingCombos(cards, incumbent, level).length > 0
}

const BOMB_TYPES = new Set<ComboType>(['bomb', 'straight_flush', 'joker_bomb'])
export const isBomb = (c: Combo): boolean => BOMB_TYPES.has(c.type)

/** 炸弹位阶：4炸<5炸<同花顺<6炸…10炸<天王炸。 */
export function bombTier(c: Combo): number {
  if (c.type === 'joker_bomb') return JOKER_BOMB_RANK
  if (c.type === 'straight_flush') return 5.5
  return c.length // 普通炸弹按张数
}

/** challenger 能否压过 incumbent。 */
export function beats(challenger: Combo, incumbent: Combo): boolean {
  const chB = isBomb(challenger)
  const inB = isBomb(incumbent)
  if (chB && !inB) return true
  if (!chB && inB) return false
  if (chB && inB) {
    const t1 = bombTier(challenger)
    const t2 = bombTier(incumbent)
    if (t1 !== t2) return t1 > t2
    return challenger.rank > incumbent.rank
  }
  // 均非炸弹：须同型同长，比点数
  if (challenger.type !== incumbent.type) return false
  if (challenger.length !== incumbent.length) return false
  return challenger.rank > incumbent.rank
}

// 《竞技掼蛋竞赛规则（试行）》第五、八条：按已声明的牌型摆牌，配牌归位。
function arrangePlay(cards: Card[], combo: Combo, level: NormalRank) {
  const naturals = cards.filter((c) => !isWild(c, level))
  const wilds = cards.filter((c) => isWild(c, level))
  const labels = new Map<string, string>()
  const targets: Rank[] = []
  if (combo.type === 'straight' || combo.type === 'straight_flush' ||
      combo.type === 'tube' || combo.type === 'plate') {
    const mult = combo.type === 'tube' ? 2 : combo.type === 'plate' ? 3 : 1
    const start = combo.rank - combo.length / mult + 1
    for (let v = start; v <= combo.rank; v++) {
      const rank = v === 1 ? 'A' : NORMAL_RANKS[v - 2]
      for (let i = 0; i < mult; i++) targets.push(rank)
    }
  } else if (combo.type === 'triple_pair') {
    const triple = naturals.find((c) => singlePower(c, level) === combo.rank)!.rank
    // 纯双配作所带对子时，通常按级对展示。若三张本身是级牌，用最小非级点数标注。
    const pair = naturals.find((c) => c.rank !== triple)?.rank ??
      (triple === level ? (level === '2' ? '3' : '2') : level)
    targets.push(triple, triple, triple, pair, pair)
  } else {
    // 同点组合的配牌跟随真牌；单出或双配单独成对时按本级。
    for (const c of wilds) labels.set(c.id, naturals[0]?.rank ?? level)
    return { ordered: cards.slice(), labels }
  }
  const ordered = targets.map((rank) => {
    const i = naturals.findIndex((c) => c.rank === rank)
    if (i >= 0) return naturals.splice(i, 1)[0]
    const wild = wilds.shift()!
    labels.set(wild.id, rank)
    return wild
  })
  return { ordered, labels }
}

/** 已校验的牌按声明牌型排列，保留物理牌和原手牌顺序。 */
export function orderPlayedCards(cards: Card[], combo: Combo, level: NormalRank): Card[] {
  return arrangePlay(cards, combo, level).ordered
}

/** 已出红桃级牌的物理 id → 所替代的牌点（包括按本级使用）。 */
export function getWildLabels(cards: Card[], combo: Combo, level: NormalRank): Map<string, string> {
  return arrangePlay(cards, combo, level).labels
}

// ── 理牌用：同花顺扫描 ──────────────────────────────────────────────────
/**
 * 从整手牌中扫出互不相交的同花顺组（供理牌展示，非出牌校验）。
 * 先耗尽天然同花顺，再优先补 1 缺，最后才用双配补 2 缺；
 * A 可作大或小，顶张从高到低贪心（10JQKA 优先于 A2345）；王不入顺。
 * 返回组按 (顶张升序, 花色序升序) 排列，组内升序，配插在被替代槽位。
 */
export function findStraightFlushGroups(cards: Card[], level: NormalRank): Card[][] {
  // 建池：suit → 连续值 → 牌数组（id 升序，取牌恒 shift → 双副重复牌确定消耗）
  const pool = new Map<Suit, Map<number, Card[]>>()
  for (const s of SUITS) pool.set(s, new Map())
  for (const c of cards) {
    if (isJoker(c)) continue // 王不入顺
    const m = pool.get(c.suit as Suit)!
    const v = straightValue(c) // A 恒存 14；♥级牌第一遍按本位入池（天然优先，不浪费配）
    const arr = m.get(v)
    if (arr) arr.push(c)
    else m.set(v, [c])
  }
  for (const m of pool.values()) for (const arr of m.values()) arr.sort((a, b) => a.id.localeCompare(b.id))

  // 槽位取值：A 作小仅出现在 v=1 的窗口（映射回 14 的池格）
  const cell = (suit: Suit, v: number): Card[] | undefined => pool.get(suit)!.get(v === 1 ? 14 : v)

  const groups: { top: number; suit: Suit; cards: Card[] }[] = []

  // 第一遍：纯天然（每花色顶张从高到低扫，同窗口 while 到耗尽）
  for (const suit of SUITS) {
    for (let s = 10; s >= 1; s--) {
      const vals = [s, s + 1, s + 2, s + 3, s + 4]
      while (vals.every((v) => (cell(suit, v)?.length ?? 0) > 0)) {
        groups.push({ top: s + 4, suit, cards: vals.map((v) => cell(suit, v)!.shift()!) })
      }
    }
  }

  // 抽出剩余逢人配（♥级牌，≤2 张）作补缺癞子
  const wilds: Card[] = []
  const hMap = pool.get('H')!
  for (const [v, arr] of hMap) {
    const keep = arr.filter((c) => !isWild(c, level))
    wilds.push(...arr.filter((c) => isWild(c, level)))
    if (keep.length) hMap.set(v, keep)
    else hMap.delete(v)
  }
  wilds.sort((a, b) => a.id.localeCompare(b.id))

  // 成组后从头重扫（双副同窗口可补两组）。
  const fill = (count: number): boolean => {
    for (const suit of SUITS) {
      for (let s = 10; s >= 1; s--) {
        const vals = [s, s + 1, s + 2, s + 3, s + 4]
        const missing = vals.filter((v) => (cell(suit, v)?.length ?? 0) === 0)
        if (missing.length !== count) continue
        groups.push({
          top: s + 4, suit,
          cards: vals.map((v) => (missing.includes(v) ? wilds.shift()! : cell(suit, v)!.shift()!)),
        })
        return true
      }
    }
    return false
  }
  while (wilds.length > 0 && fill(1)) { /* 补到无缺可补 */ }
  if (wilds.length === 2) fill(2)

  groups.sort((a, b) => a.top - b.top || suitIndex(a.suit) - suitIndex(b.suit))
  return groups.map((g) => g.cards)
}
