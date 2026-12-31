import { describe, expect, it } from 'vitest'
import { decideAction, decideHeuristic, type AIContext } from './ai'
import { decideHard, pruneCandidates } from './sim'
import { makeDeck, singlePower, type Card, type NormalRank } from '../core/cards'
import type { Combo } from '../core/combos'
import { mulberry32 } from '../core/rng'
import { createRound, pass, play } from '../core/round'

// 都从座 2（玩家的对家）看牌，输入只包含自己手牌、各家张数和公开信息。
function board(names: string, table: Combo | null, over: Partial<AIContext> = {}): AIContext {
  const hand = names.split(' ').map((name, i): Card => ({
    id: name + i,
    suit: name === 'bj' || name === 'sj' ? 'JOKER' : name[0] as Card['suit'],
    rank: name === 'bj' || name === 'sj' ? name : name.slice(1) as NormalRank,
  }))
  return { seat: 2, hand, handCounts: [16, 21, hand.length, 11], leader: table ? 1 : 2,
    level: '2', table, rng: mulberry32(11), ...over }
}
const single = (rank: number): Combo => ({ type: 'single', rank, length: 1 })
const pair = (rank: number): Combo => ({ type: 'pair', rank, length: 2 })
const sample = (ctx: AIContext) => decideHard(ctx, { baseline: decideHeuristic(ctx, 'hard'),
  maxDeterminizations: 5, deadlineMs: 60_000 })

describe('队友在前中盘保留大牌', () => {
  it('实战复盘：打 J，四家还剩 16/21/16/11，单 6 不应逼出王或级牌', () => {
    const ctx = board('HQ C8 DK H8 DJ HK bj H2 sj D5 H9 D3 C9 H10 SQ S5', single(6), { level: 'J' })
    const allowed = [8, 9, 10]
    for (const m of [decideAction(ctx, 'normal'), sample(ctx)]) {
      expect(allowed).toContain(m?.combo.rank)
    }
    expect(pruneCandidates(ctx).every(m => !m || allowed.includes(m.combo.rank))).toBe(true)
  })

  it('只有级牌、王或拆炸才能跟小单时，可让过一轮', () => {
    const ctx = board('S3 H3 S4 D4 C9 D9 H9 S9 S2 bj', single(6))
    for (const diff of ['easy', 'normal', 'hard'] as const) expect(decideAction(ctx, diff)).toBeNull()
    expect(pruneCandidates(ctx)).toEqual([null])
  })

  it('级牌红桃能配小对也不浪费，留给后面。三带二优先带小对', () => {
    const ctx = board('S5 H2 C8 H8 D3 SJ HK bj', pair(4))
    expect(decideAction(ctx, 'normal')?.combo).toEqual(pair(8))
    for (const m of pruneCandidates(ctx)) if (m) expect(m.combo).toEqual(pair(8))
    const triple = board('C7 H7 S7 SA DA C5 H5 S3 S9', { type: 'triple_pair', rank: 4, length: 5 })
    for (const m of [decideAction(triple, 'normal'), sample(triple)]) {
      expect(m?.cards.map(c => c.rank).sort()).toEqual(['5','5','7','7','7'])
    }
  })

  it('能领小单时不先甩对王或对 A，困难档采样也不能越过保留条件', () => {
    for (const names of ['sj sj S4 CJ SA H8 H6', 'SA DA S4 CJ H8 H6 bj']) {
      const ctx = board(names, null, { level: 'Q' })
      for (const m of [decideAction(ctx, 'normal'), sample(ctx)]) {
        expect(m).not.toBeNull()
        expect(m!.cards.every(c => singlePower(c, ctx.level) < 13)).toBe(true)
      }
    }
  })

  it('我方已占牌权，不用大牌抢队友的小单。接风也不会把已出完的对手当成报单', () => {
    const ctx = board('S3 D4 C8 SJ HA H2 bj', single(6), { leader: 0, passes: 1 })
    for (const diff of ['easy', 'normal', 'hard'] as const) expect(decideAction(ctx, diff)).toBeNull()
    const finished = board('S3 D4 H5 D6 HA H2 bj', single(8),
      { handCounts: [16, 0, 7, 11], finished: [1] })
    expect(decideAction(finished, 'normal')).toBeNull()
    expect(pruneCandidates(finished)).toEqual([null])
  })
})

describe('确实有风险或能收尾时保留抢牌权能力', () => {
  it('对手报单时能用大牌拦，领牌方只剩一张且无同型可接时能炸', () => {
    const ctx = board('S3 S4 C5 H5 D7 SA bj', single(10), { handCounts: [16, 1, 7, 11] })
    expect(decideAction(ctx, 'normal')?.combo.rank).toBeGreaterThanOrEqual(14)
    expect(pruneCandidates(ctx).some(m => m?.combo.rank === 18)).toBe(true)
    const bomb = board('S3 D4 H8 C8 D8 S8 C9', single(18), { handCounts: [16, 1, 7, 11] })
    expect(decideAction(bomb, 'normal')?.combo.type).toBe('bomb')
    expect(pruneCandidates(bomb).some(m => m?.combo.type === 'bomb')).toBe(true)
  })
  it.each([
    { lead: 'D5 S5', mine: 'S6 H6', rival: 'D8 C8', table: pair(5), reply: pair(6), rivalPlay: pair(8) },
    { lead: 'S7', mine: 'C9 D9 H9 S9', rival: 'C10 D10 H10 S10', table: single(7),
      reply: { type: 'bomb', rank: 9, length: 4 }, rivalPlay: { type: 'bomb', rank: 10, length: 4 } },
  ] satisfies Array<{ lead: string, mine: string, rival: string, table: Combo, reply: Combo, rivalPlay: Combo }>)(
    '队友已经头游，能用 $mine 立即锁定双上时不等接风',
    ({ lead, mine, rival, table, reply, rivalPlay }) => {
      const hands = [lead, 'H3 S4', mine, rival].map(names => board(names, null).hand)
      const round = createRound(hands, '2', 0)
      expect(play(round, 0, hands[0], table).ok).toBe(true)
      expect(pass(round, 1).ok).toBe(true)
      const ctx = board(mine, table, { leader: 0, handCounts: round.hands.map(h => h.length),
        finished: [...round.finished], passes: round.passes })

      const delayed = structuredClone(round)
      expect(pass(delayed, 2).ok).toBe(true)
      expect(play(delayed, 3, hands[3], rivalPlay).ok).toBe(true)
      expect(delayed.finished).toEqual([0, 3])

      for (const diff of ['easy', 'normal', 'hard'] as const) {
        const move = decideAction(ctx, diff)
        expect(move?.combo).toEqual(reply)
        const result = structuredClone(round)
        expect(play(result, 2, move!.cards, move!.combo).ok).toBe(true)
        expect(result.over).toBe(true)
        expect(result.finished.slice(0, 2)).toEqual([0, 2])
      }
    },
  )

  it('只有四张 6、对手领对 7 时用整手炸弹拿头游', () => {
    const ctx = board('S6 H6 C6 D6', pair(7), { seat: 0, leader: 3, handCounts: [4, 12, 13, 15] })
    for (const diff of ['easy', 'normal', 'hard'] as const) {
      const move = decideAction(ctx, diff)
      expect(move).toEqual({ cards: ctx.hand, combo: { type: 'bomb', rank: 6, length: 4 } })
      // 队友仍有牌且正占牌权时，不用炸弹抢他的这手。
      expect(decideAction({ ...ctx, leader: 2 }, diff)).toBeNull()
    }
  })

  it('自己能跟完最后一对王时直接走，不为留牌而过牌', () => {
    for (const diff of ['normal', 'hard'] as const) {
      expect(decideAction(board('bj bj', pair(6)), diff)?.combo).toEqual(pair(18))
    }
  })
})

describe('让队友接牌和判断前后顺序', () => {
  it('我报单时送小单，我剩两张时优先给小对，手里只有带配小对时不硬凑', () => {
    for (const diff of ['normal', 'hard'] as const) {
      const lead = (p: number) => decideAction(board('S3 H7 C7 D9 DJ CK bj', null,
        { handCounts: [p, 16, 7, 13] }), diff)
      expect(lead(1)?.combo).toEqual(single(3))
      expect(lead(2)?.combo).toEqual(pair(7))
      const wild = board('H2 S5 D8 C9 HJ CQ SA', null, { handCounts: [2, 16, 7, 13] })
      expect(decideAction(wild, diff)?.combo).toEqual(single(5))
    }
  })

  it('我和排在我前面的对手都报单，先出对 7 堵住对手，不送单 3', () => {
    for (const diff of ['normal', 'hard'] as const) {
      const ctx = board('S3 H7 C7 D9 DJ CK bj', null, { handCounts: [1, 16, 7, 1] })
      expect(decideAction(ctx, diff)?.combo).toEqual(pair(7))
    }
  })

  it('桌上已有队友可收尾的小单或小对，别抬高；队友已过则不能白送牌权', () => {
    for (const diff of ['normal', 'hard'] as const) {
      for (const table of [single(3), pair(3)]) {
        const ctx = board('S4 H7 C7 D9 DJ CK bj', table, { handCounts: [table.length, 16, 7, 13] })
        expect(decideAction(ctx, diff)).toBeNull()
      }
    }
    const passed = board('S4 H7 C7 D9 DJ CK bj', single(3), { handCounts: [1, 16, 7, 13], leader: 3, passes: 2 })
    expect(decideAction(passed, 'normal')?.combo).toEqual(single(4))
  })

  it('上家已经过牌，即便上家只剩两张，也不能借此抢队友的牌权', () => {
    const ctx = board('S3 H4 S9 H10 S2 bj', single(7), { handCounts: [1, 2, 6, 13], leader: 0, passes: 1 })
    for (const diff of ['easy', 'normal', 'hard'] as const) expect(decideAction(ctx, diff)).toBeNull()
  })

  it.each([
    { table: single(13), opponentLast: 'D10', cover: null },
    { table: single(14), opponentLast: 'sj', cover: single(17) },
  ])('根据公开牌判断报单风险，并用刚好够防的牌 $cover', ({ table, opponentLast, cover }) => {
    const deck = makeDeck()
    const take = (names: string) => board(names, null).hand.map(({ suit, rank }) => {
      const index = deck.findIndex(card => card.suit === suit && card.rank === rank)
      expect(index).toBeGreaterThanOrEqual(0)
      return deck.splice(index, 1)[0]
    })
    const hands = ['C7 C8', 'D3 D4', 'S3 H4 S9 H10 sj bj', opponentLast].map(take)
    const ctx = board('S3 H4 S9 H10 sj bj', table, { hand: hands[2], leader: 0, passes: 1,
      handCounts: hands.map(hand => hand.length), seen: deck })

    for (const diff of ['easy', 'normal', 'hard'] as const) {
      expect(decideHeuristic(ctx, diff)?.combo ?? null).toEqual(cover)
    }
    const candidateCombos = pruneCandidates(ctx).map(m => m?.combo ?? null)
    expect(candidateCombos).toEqual(cover ? [cover, null] : [null])
  })

  it('下家只剩一张且可能抢走小单，能用大王封住，避免给他垫小单', () => {
    const ctx = board('S7 H9 SJ HQ S2 bj S3', single(6), { handCounts: [8, 13, 7, 1] })
    expect(decideAction(ctx, 'normal')?.combo).toEqual(single(18))
    expect(decideAction(ctx, 'hard')?.combo).toEqual(single(18))
  })
})

describe('炸弹的使用代价', () => {
  it('我剩两张，敌方还有 18 张。能用普通级牌接 A 时不出四炸', () => {
    const ctx = board('S9 D9 C9 H9 S2 D3 S5 H8', single(14), { handCounts: [2, 18, 8, 13] })
    expect(decideHeuristic(ctx, 'hard')?.combo).toEqual(single(16))
    expect(pruneCandidates(ctx).some(m => m?.combo.type === 'bomb')).toBe(false)
    expect(sample(ctx)?.combo.type).not.toBe('bomb')
  })

  it('我方报双本身不构成炸 A 的理由', () => {
    const ctx = board('S9 D9 C9 H9 D4 S5 H8', single(14), { handCounts: [2, 18, 7, 13] })
    expect(decideAction(ctx, 'hard')).toBeNull()
    expect(pruneCandidates(ctx)).toEqual([null])
  })

  it('对手报单必须炸时按实际强度用四炸 9，保留更强的同花顺', () => {
    for (const diff of ['normal', 'hard'] as const) {
      const ctx = board('S3 S4 S5 S6 S7 C9 D9 H9 S9 HJ', single(18), { handCounts: [16, 1, 10, 13] })
      expect(decideAction(ctx, diff)?.combo).toEqual({ type: 'bomb', rank: 9, length: 4 })
    }
  })

  it('同点还有两张闲牌时正常跟对子，保留完整同花顺', () => {
    const ctx = board('S3 S4 S5 S6 S7 H6 D6', pair(5))
    const expected = { cards: ctx.hand.slice(-2), combo: pair(6) }
    expect(decideAction(ctx, 'normal')).toEqual(expected)
    expect(pruneCandidates(ctx)).toContainEqual(expected)
    const close = { ...ctx, handCounts: [16, 1, 7, 11] }
    expect(decideAction(close, 'normal')).toEqual(expected)
  })

  it('同点另有闲牌时保留同花顺和红桃级牌，不因生成器去重白白拆牌', () => {
    const lead = board('D5 D3 D6 C6 HK D4 D7', null)
    expect(decideAction(lead, 'normal')?.cards[0].suit).toBe('C')
    const follow = board('H2 S2 S3 D4 C6 H8 S9', single(14))
    expect(decideAction(follow, 'normal')?.cards[0].suit).toBe('S')
  })
})
