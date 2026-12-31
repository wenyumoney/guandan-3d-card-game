import { makeDeck, type Card, type NormalRank, type Suit } from '../core/cards'
import type { AIContext } from './ai'

// —— 记牌：整副牌减去已见（打出 + 自己手牌）＝未见牌（合成 id，仅模拟内用） ——
function keyOf(suit: Suit | 'JOKER', rank: string): string {
  return suit === 'JOKER' ? `J-${rank}` : `${suit}-${rank}`
}

export function remainingCards(ctx: AIContext): Card[] {
  const counts = new Map<string, number>()
  for (const c of makeDeck()) counts.set(keyOf(c.suit, c.rank), (counts.get(keyOf(c.suit, c.rank)) ?? 0) + 1)
  for (const c of [...(ctx.seen ?? []), ...ctx.hand]) {
    const k = keyOf(c.suit, c.rank)
    const v = counts.get(k) ?? 0
    if (v > 0) counts.set(k, v - 1)
  }
  const out: Card[] = []
  let id = 0
  for (const [k, n] of counts) {
    for (let i = 0; i < n; i++) {
      if (k.startsWith('J-')) out.push({ id: `r${id++}`, suit: 'JOKER', rank: k.slice(2) as 'sj' | 'bj' })
      else {
        const dash = k.indexOf('-')
        out.push({ id: `r${id++}`, suit: k.slice(0, dash) as Suit, rank: k.slice(dash + 1) as NormalRank })
      }
    }
  }
  return out
}
