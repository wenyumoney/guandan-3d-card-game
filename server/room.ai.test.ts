import { describe, expect, it, vi } from 'vitest'
import * as ai from '../src/ai/ai'
import { makeDeck, type Card } from '../src/core/cards'
import { initMatch } from '../src/core/scoring'
import { GameCoordinator } from './room'

const deck = makeDeck()
const cards = (...ids: string[]): Card[] => ids.map(id => deck.find(c => c.id === id)!)
const seats = ['human0', 'human1', null, 'human3']

describe('联机补位的队友决策', () => {
  it('只记本副成功打出的公开牌，过牌、拒绝和换墩不虚增，新一副独立', () => {
    const hands = [cards('C-3-0', 'D-9-0'), cards('D-4-0', 'H-7-0'), cards('C-5-0'), cards('S-6-0')]
    const coord = new GameCoordinator(hands, '2', 1, initMatch(0), seats)
    const seen = vi.spyOn(ai, 'decideAction')
    try {
      expect(coord.applyAction({ kind: 'play', seat: 0, cardIds: ['C-3-0'],
        combo: { type: 'single', length: 1, rank: 3 } }).ok).toBe(true)
      for (const seat of [1, 2, 3] as const) expect(coord.applyAction({ kind: 'pass', seat }).ok).toBe(true)
      expect(coord.trickPlays).toHaveLength(0)
      expect(coord.applyAction({ kind: 'play', seat: 0, cardIds: ['D-9-0'],
        combo: { type: 'single', length: 1, rank: 10 } }).ok).toBe(false)
      expect(coord.applyAction({ kind: 'play', seat: 0, cardIds: ['D-9-0'],
        combo: { type: 'single', length: 1, rank: 9 } }).ok).toBe(true)
      expect(coord.applyAction({ kind: 'pass', seat: 1 }).ok).toBe(true)
      coord.aiDecide(2)
      const ctx = seen.mock.calls[0][0]
      expect(ctx.seen).toEqual(cards('C-3-0', 'D-9-0'))
      expect(ctx.hand).toEqual(hands[2])
      const next = new GameCoordinator(hands, '2', 2, initMatch(0), seats, 2)
      next.aiDecide(2)
      expect(seen.mock.calls[1][0].seen).toEqual([])
    } finally {
      seen.mockRestore()
    }
  })

  it('对手出单 6，AI 队友不能为了护小对子而出王或级牌', () => {
    const team = cards('H-Q-0','C-8-0','D-K-0','H-8-0','D-J-0','H-K-0','JOKER-bj-0','H-2-0',
      'JOKER-sj-0','D-5-0','H-9-0','D-3-0','C-9-0','H-10-0','S-Q-0','S-5-0')
    const rest = deck.filter(c => !team.includes(c) && c.id !== 'S-6-0')
    const hands = [rest.slice(0, 16), [...cards('S-6-0'), ...rest.slice(16, 37)], team, rest.slice(37, 48)]
    const coord = new GameCoordinator(hands, 'J', 9, initMatch(0), seats, 1)
    expect(coord.applyAction({ kind: 'play', seat: 1, cardIds: ['S-6-0'],
      combo: { type: 'single', length: 1, rank: 6 } }).ok).toBe(true)
    const response = coord.aiDecide(2)!
    if (response.kind === 'play') {
      expect(response.combo.type).toBe('single')
      expect([8,9,10]).toContain(response.combo.rank)
    } else {
      expect(response.kind).toBe('pass')
    }
    expect(coord.applyAction(response).ok).toBe(true)
    expect(coord.round.current).toBe(3)
  })

  it('联机补位只剩四张 6 时能接上对手的对 7 并拿头游', () => {
    const last = cards('C-6-0', 'D-6-0', 'S-6-0', 'H-6-0')
    const pair = cards('C-7-0', 'D-7-0')
    const rest = deck.filter(card => !last.includes(card) && !pair.includes(card))
    const coord = new GameCoordinator([
      last, rest.slice(0, 12), rest.slice(12, 25), [...pair, ...rest.slice(25, 40)],
    ], '2', 9, initMatch(0), [null, 'human1', 'human2', 'human3'], 3)
    expect(coord.applyAction({ kind: 'play', seat: 3, cardIds: pair.map(card => card.id),
      combo: { type: 'pair', rank: 7, length: 2 } }).ok).toBe(true)
    expect(coord.round.hands.map(hand => hand.length)).toEqual([4, 12, 13, 15])
    const action = coord.aiDecide(0)!
    expect(action).toMatchObject({ kind: 'play', seat: 0, cardIds: last.map(card => card.id),
      combo: { type: 'bomb', rank: 6, length: 4 } })
    expect(coord.applyAction(action).ok).toBe(true)
    expect(coord.round.finished).toEqual([0])
  })

  it('玩家已拿头游，对手随后出 A，队友用最后一手四炸直接锁定双上', () => {
    const coord = new GameCoordinator([
      cards('C-3-0'), cards('D-A-0', 'H-7-0', 'S-8-0', 'C-2-0', 'D-4-0', 'S-4-0', 'H-6-0', 'H-J-0'),
      cards('C-9-0', 'S-9-0', 'H-9-0', 'D-9-0'),
      cards('S-3-0', 'H-4-0', 'D-6-0', 'C-7-0', 'D-8-0', 'S-J-0', 'H-Q-0', 'S-K-0'),
    ], '2', 9, initMatch(0), seats)
    expect(coord.applyAction({ kind: 'play', seat: 0, cardIds: ['C-3-0'],
      combo: { type: 'single', length: 1, rank: 3 } }).ok).toBe(true)
    expect(coord.applyAction({ kind: 'play', seat: 1, cardIds: ['D-A-0'],
      combo: { type: 'single', length: 1, rank: 14 } }).ok).toBe(true)
    const out = coord.aiDecide(2)!
    expect(out).toMatchObject({ kind: 'play', seat: 2, combo: { type: 'bomb', rank: 9, length: 4 } })
    expect(coord.applyAction(out).ok).toBe(true)
    expect(coord.round.over).toBe(true)
    expect(coord.round.finished.slice(0, 2)).toEqual([0, 2])
  })
})
