import { expect, it } from 'vitest'
import { makeDeck } from '../core/cards'
import { generateBeating, type Move } from '../core/moves'
import { compareHints } from './hintOrder'

it('跟四张 5 时先提示四张 7，再提示五张 3 和六张 3', () => {
  const deck = makeDeck()
  const hand = [...deck.filter(c => c.rank === '3').slice(0, 6), ...deck.filter(c => c.rank === '7').slice(0, 4)]
  const moves = generateBeating(hand, '2', {type: 'bomb', rank: 5, length: 4})
  expect(moves.sort(compareHints).map(({combo: c}) => [c.length, c.rank])).toEqual([[4, 7], [5, 3], [6, 3]])
})

it('跟牌提示保留同牌力选择顺序，同花顺位于五炸和六炸之间，四王最后', () => {
  const candidate = (type: Move['combo']['type'], rank: number, length: number): Move =>
    ({ cards: [], combo: { type, rank, length } })
  const ordinary = candidate('triple_pair', 16, 5)
  const first = candidate('straight_flush', 9, 5)
  const second = candidate('straight_flush', 9, 5)
  const picks = [candidate('joker_bomb', 1000, 4), candidate('bomb', 3, 6), first, candidate('straight_flush', 13, 5),
    second, candidate('bomb', 16, 5), ordinary].sort(compareHints)
  expect(picks.map(m => m.combo.rank)).toEqual([16, 16, 9, 9, 13, 3, 1000])
  expect(picks[0]).toBe(ordinary)
  expect(picks[2]).toBe(first)
  expect(picks[3]).toBe(second)
})
