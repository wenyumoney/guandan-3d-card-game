import { describe, it, expect } from 'vitest'
import { deal, teamOf, partnerOf, SEATS } from './deal'
import { makeDeck, isJoker, isWild, straightValue } from './cards'
import { prepareRound } from './scoring'

describe('发牌 deal', () => {
  it('传入整数抽样函数时，每个换位和首副翻牌各抽取一次，续副只洗牌', () => {
    const bounds: number[] = []
    const pickLast = (n: number) => { bounds.push(n); return n - 1 }
    const deck = makeDeck()
    const pool = deck.slice(6,-6).filter(c => !isJoker(c) && !isWild(c,'2'))
    const { hands, turnedCard, firstDraw } = deal(pickLast)
    const expected = Array.from({length:107}, (_,i) => 108-i)
    expect(bounds).toEqual([...expected, pool.length])
    expect(turnedCard).toEqual(pool.at(-1))
    for (const i of deck.keys()) expect(hands[(i+firstDraw)%4][Math.floor(i/4)]).toEqual(deck[i])
    bounds.length = 0
    expect(deal(pickLast, [2, 0, 1, 3]).turnedCard).toBeNull()
    expect(bounds).toEqual(expected)
  })

  it('4 家各 27 张，共 108', () => {
    const { hands } = deal(12345)
    for (const h of hands) expect(h).toHaveLength(27)
    expect(hands.flat()).toHaveLength(108)
  })

  it('无重复牌（id 全不同）', () => {
    const ids = new Set(deal(999).hands.flat().map((c) => c.id))
    expect(ids.size).toBe(108)
  })

  it('同种子 → 完全相同的发牌（可复现）', () => {
    const a = deal(42).hands.map((h) => h.map((c) => c.id))
    const b = deal(42).hands.map((h) => h.map((c) => c.id))
    expect(a).toEqual(b)
  })

  it('不同种子 → 不同发牌', () => {
    const a = deal(1).hands[0].map((c) => c.id).join(',')
    const b = deal(2).hands[0].map((c) => c.id).join(',')
    expect(a).not.toBe(b)
  })

  it('首副翻牌定首抓，持该实体牌者领出；四家都有机会领出', () => {
    const openers = new Set<number>()
    for (let seed = 1; seed <= 64; seed++) {
      const { turnedCard, firstDraw } = deal(seed)
      expect(turnedCard).not.toBeNull()
      expect(isJoker(turnedCard!)).toBe(false)
      expect(isWild(turnedCard!, '2')).toBe(false)
      const point = turnedCard!.rank === 'A' ? 1 : straightValue(turnedCard!)
      expect(firstDraw).toBe((point - 1) % 4)
      const { hands, firstSeat, tribute } = prepareRound(seed, '2', null)
      expect(tribute).toBeNull()
      expect(hands[firstSeat]).toContainEqual(turnedCard)
      openers.add(firstSeat)
    }
    expect(openers.size).toBe(4)
  })

  it('此后由下游首抓，双下时由上游的下家首抓', () => {
    expect(deal(1, [0, 1, 3, 2])).toMatchObject({ firstDraw: 2, turnedCard: null })
    expect(deal(1, [3, 1, 0, 2])).toMatchObject({ firstDraw: 0, turnedCard: null })
    expect(deal(1, [0, 2, 1, 3])).toMatchObject({ firstDraw: 1, turnedCard: null })
  })
})

describe('座位/队伍', () => {
  it('0/2 同队，1/3 同队', () => {
    expect(teamOf(0)).toBe(teamOf(2))
    expect(teamOf(1)).toBe(teamOf(3))
    expect(teamOf(0)).not.toBe(teamOf(1))
  })
  it('对家是 +2 座位', () => {
    expect(partnerOf(0)).toBe(2)
    expect(partnerOf(1)).toBe(3)
    expect(SEATS.map(partnerOf)).toEqual([2, 3, 0, 1])
  })
})
