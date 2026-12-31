import { isWild, singlePower, type Card } from '../core/cards'
import { beats, beatingCombos, getCombos, isBomb } from '../core/combos'
import { partnerOf } from '../core/deal'
import { generateMoves, type Move } from '../core/moves'
import type { AIContext, Difficulty } from './ai'
import { remainingCards } from './memory'

export function opponentClose(ctx: AIContext, n: number): boolean {
  return [1, 3].some(offset => {
    const count = ctx.handCounts[(ctx.seat + offset) % 4]
    return count > 0 && count <= n
  })
}

// 上手已出完时，若本墩没人再接，下一轮将由其对家接风。
function nextLeadCount(ctx: AIContext): number {
  if (ctx.leader === null) return Infinity
  return ctx.handCounts[ctx.leader] || ctx.handCounts[partnerOf(ctx.leader)]
}

/** 整手能接对手时直接走完。搭档仍有牌且占牌权时，沿用让牌策略。 */
export function finishWhileFollowing(ctx: AIContext): Move | null {
  const { table, leader, handCounts, seat } = ctx
  if (!table || (leader === partnerOf(seat) && handCounts[leader] > 0)) return null
  const finishes = beatingCombos(ctx.hand, table, ctx.level)
  if (!finishes.length) return null
  // 结算前最后一手仍优先用较弱的合法声明。
  const combo = finishes.reduce((weakest, c) => beats(weakest, c) ? c : weakest)
  return { cards: ctx.hand.slice(), combo }
}

/** 能正常跟时不炸。确需拦截时，按规则比较位阶，四炸先于五炸和同花顺。 */
export function counterBomb(ctx: AIContext, options: Move[], diff: Difficulty): Move | null {
  const { table } = ctx
  if (!table || ctx.leader === partnerOf(ctx.seat) ||
      !options.length || options.some(m => !isBomb(m.combo))) return null
  if (diff === 'easy') return null
  const count = nextLeadCount(ctx)
  if (count === 1 || (diff === 'hard' && ((isBomb(table) && count <= 6) || (table.rank >= 14 && count <= 3)))) {
    return options.reduce((a, b) => beats(a.combo, b.combo) ? b : a)
  }
  return null
}

// 生成器对同点单张只留一个实例。优先用同点散张，保住同花顺和红桃级牌。
function spareSingle(ctx: AIContext, move: Move, free: (c: Card) => boolean): Move {
  if (move.combo.type !== 'single' || free(move.cards[0])) return move
  const card = ctx.hand.find(c => c.rank === move.cards[0].rank && free(c))
  return card ? { cards: [card], combo: move.combo } : move
}

function withoutBombs(ctx: AIContext, moves: Move[]): Move[] {
  // 含配的潜在炸弹可能互相重叠，只锁定天然炸弹、同花顺、天王炸。
  const locked = new Set<string>()
  for (const m of moves) {
    if (isBomb(m.combo) && !m.cards.some(c => isWild(c, ctx.level))) {
      for (const c of m.cards) locked.add(c.id)
    }
  }
  const free = (c: Card) => !locked.has(c.id) && !isWild(c, ctx.level)
  const ordinary = moves.filter(m => !isBomb(m.combo))
  // 代表牌组可能恰好用了炸弹里的牌。用剩余手牌重找等价组合，避免丢掉可正常跟的牌。
  const needsAlternatives = ordinary.some(m => m.cards.length > 1 && m.cards.some(c => locked.has(c.id)))
  const candidates = needsAlternatives
    ? generateMoves(ctx.hand.filter(c => !locked.has(c.id)), ctx.level)
      .filter(m => !isBomb(m.combo) && (!ctx.table || beats(m.combo, ctx.table)))
    : ordinary
  return candidates.map(m => spareSingle(ctx, m, free)).filter(m => !m.cards.some(c => locked.has(c.id)))
}

const lowest = (ms: Move[]) => ms.reduce((a, b) => a.combo.rank <= b.combo.rank ? a : b)
const highest = (ms: Move[]) => ms.reduce((a, b) => a.combo.rank >= b.combo.rank ? a : b)

/** 只用剩余张数估计队友要的牌。送小牌前先检查坐在我与队友之间的对手。 */
function partnerLead(ctx: AIContext, intact: Move[], partner: number, next: number): Move[] | null {
  const small = intact.filter(m => m.combo.rank <= 10 && !m.cards.some(c => isWild(c, ctx.level)))
  if (partner === 1 || partner === 2) {
    for (const size of partner === 2 ? [2, 1] : [1]) {
      if (next === size) continue
      const feed = small.filter(m => m.cards.length === size)
      if (feed.length) return [lowest(feed)]
    }
  }
  if (next === 1 && intact.length) {
    const groups = intact.filter(m => m.cards.length > 1)
    return groups.length ? groups : [highest(intact)]
  }
  return null
}

/** 普通策略和困难档模拟共用同一组可选牌。只根据自己手牌和公开局面判断。 */
export function economicalMoves(ctx: AIContext, moves: Move[]): Move[] {
  if (!moves.length) return moves
  const { table, hand, level, seat, leader, handCounts } = ctx
  const partner = handCounts[partnerOf(seat)]
  const next = handCounts[(seat + 1) % 4]
  const allyLeads = table && leader === partnerOf(seat)
  // 尚未行动的下家报单时，只根据未见牌判断他能否接走这一手。
  const highestUnseen = table?.type === 'single' && next === 1
    ? remainingCards(ctx).reduce((rank, card) => Math.max(rank, singlePower(card, level)), 0)
    : 0
  const danger = table !== null && highestUnseen > table.rank
  if (allyLeads) {
    if (hand.length === 1) return moves
    if (!danger) return []
  }
  const finish = moves.filter(m => m.cards.length === hand.length && (!table || partner === 0 || !isBomb(m.combo)))
  if (finish.length) return [finish.reduce((a, b) => beats(b.combo, a.combo) ? b : a)]
  if (table && isBomb(table)) return moves

  const intact = withoutBombs(ctx, moves)
  if (!table) {
    const lead = partnerLead(ctx, intact, partner, next)
    if (lead) return lead
  } else {
    if (danger && intact.length) {
      // 同点不能跟。能封住全部未见单牌时，只用足够封住的最小一张。
      const sufficient = intact.filter(m => m.combo.rank >= highestUnseen)
      if (sufficient.length) return [lowest(sufficient)]
      const stop = highest(intact)
      return allyLeads && stop.combo.rank < 13 ? [] : [stop]
    }
    if (allyLeads) return []
    // 上家刚领出，队友本圈还没行动。桌面小单/小对正合张数，不要再抬高门槛。
    if (leader === (seat + 3) % 4 && table.length <= 2 && partner === table.length &&
        next !== table.length && table.rank <= 10 && nextLeadCount(ctx) > 3) return []
    // 对手可能只剩最后一手时，宁可借用炸弹中的一张拦截，也不要僵守整炸白放对手走。
    if (!intact.length) return opponentClose(ctx, 6) ? moves : moves.filter(m => isBomb(m.combo))
  }
  if (hand.length <= 2 || opponentClose(ctx, 3)) return intact.length ? intact : moves

  const limit = !table ? 12 : table.rank >= 14 ? 18 : Math.max(12, table.rank + 1)
  const affordable = intact.filter(m => {
    // 顺子、连对、钢板按自然点数走。三带二要把所带的对子也计入代价。
    if (m.cards.some(c => isWild(c, level))) return false
    if (m.combo.type === 'straight' || m.combo.type === 'tube' || m.combo.type === 'plate') return true
    return m.cards.every(c => singlePower(c, level) <= limit)
  })
  if (!table) return affordable.length ? affordable : intact.length ? intact : moves
  if (!affordable.length) {
    if (opponentClose(ctx, 6) || table.rank >= 14 || (table.length >= 5 && table.type !== 'triple_pair')) return intact
    // 自己确实可用两手收尾才争牌权，不能仅凭剩下几张散牌就甩王。
    return intact.filter(m => {
      const rest = hand.filter(c => !m.cards.includes(c))
      return rest.length <= 10 && getCombos(rest, level).length > 0
    })
  }
  const min = Math.min(...affordable.map(m => m.combo.rank))
  // 给保护对子、顺子等结构留一点余地，不让模拟从最小一档跳到最大一档。
  const ceiling = min >= 13 ? min : Math.min(12, min + 3)
  return affordable.filter(m => m.combo.rank <= ceiling)
}
