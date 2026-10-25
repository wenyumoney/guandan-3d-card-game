// ── 联机服务器规则回归测试 ────────────────────────────────────────────────
// 覆盖两个已修复的 bug：
//   1) 上贡：biggestPayer 按本局级牌水平比较（旧代码硬编码 '2'，级牌≠2 时先出者判错）。
//   2) 顺风：走完牌后对手不压 → 牌权顺给队友（旧代码 handleAction 用 findNextActive
//      覆盖 round.current，丢掉核心 pass() 的接风结果）。
import { describe, it, expect } from 'vitest'
import { biggestPayer, GameCoordinator } from './room'
import { initMatch } from '../src/core/scoring'
import type { Card } from '../src/core/cards'
import type { Seat } from '../src/core/deal'
import type { Combo } from '../src/core/combos'

const C = (suit: Card['suit'], rank: Card['rank'], tag = ''): Card => ({ id: tag ? `${suit}-${rank}-${tag}` : `${suit}-${rank}`, suit, rank })
const single = (rank: number): Combo => ({ type: 'single', rank, length: 1 })

describe('上贡：biggestPayer 进贡先出者（级牌水平 bug 回归）', () => {
  it('打5级时，级牌5(16)压过K(13) → 座0先出', () => {
    const transfers = [
      { from: 0 as Seat, to: 1 as Seat, card: C('S', '5', 'a') }, // 5 是本局级牌
      { from: 3 as Seat, to: 2 as Seat, card: C('H', 'K', 'b') },
    ]
    // 正确：按本局级牌 5 比较
    expect(biggestPayer(transfers, '5')).toBe(0)
    // 旧 bug：硬编码 '2' → 5(5) < K(13) → 误判座3先出
    expect(biggestPayer(transfers, '2')).toBe(3)
  })

  it('打A级时，A(16)压过K(13) → A 的提供者先出', () => {
    const transfers = [
      { from: 2 as Seat, to: 1 as Seat, card: C('D', 'A', 'a') },
      { from: 1 as Seat, to: 0 as Seat, card: C('C', 'K', 'b') },
    ]
    expect(biggestPayer(transfers, 'A')).toBe(2)
  })
})

describe('顺风：走完牌 → 对手不压 → 顺给队友（联机 GameCoordinator 路径）', () => {
  it('座0走完，座1/2/3 都过 → 座2(队友)自由领出', () => {
    const coord = new GameCoordinator(
      [
        [C('S', '5')], // 座0：单5 走完
        [C('S', '3')], // 座1：压不过
        [C('S', 'A')], // 座2：队友
        [C('S', '4')], // 座3：压不过
      ],
      '2', 1, initMatch(0), [null, null, null, null],
    )
    expect(coord.applyAction({ kind: 'play', seat: 0, cardIds: ['S-5'], combo: single(5) }).ok).toBe(true)
    expect(coord.round.finished).toEqual([0])
    // 座1 过 → 座2(队友)；座2 过 → 座3；座3 过 → 一圈完 → 接风给座2
    expect(coord.applyAction({ kind: 'pass', seat: 1 }).ok).toBe(true)
    expect(coord.applyAction({ kind: 'pass', seat: 2 }).ok).toBe(true)
    expect(coord.applyAction({ kind: 'pass', seat: 3 }).ok).toBe(true)
    expect(coord.round.table).toBeNull() // 自由领出
    expect(coord.round.current).toBe(2) // 队友(座2)接风
  })

  it('座1走完（对手），座0/2/3 都过 → 顺给座1的队友(座3)', () => {
    // 座0 也走完（领 3 时只剩一张），finished=[0,1]（两队各一，非双下）
    const coord = new GameCoordinator(
      [
        [C('S', '3')], // 座0：领3 走完
        [C('S', '5')], // 座1：压5 走完
        [C('S', '4')], // 座2
        [C('S', 'A')], // 座3：座1的队友
      ],
      '2', 1, initMatch(0), [null, null, null, null],
    )
    expect(coord.applyAction({ kind: 'play', seat: 0, cardIds: ['S-3'], combo: single(3) }).ok).toBe(true)
    expect(coord.applyAction({ kind: 'play', seat: 1, cardIds: ['S-5'], combo: single(5) }).ok).toBe(true)
    expect(coord.round.finished).toEqual([0, 1])
    // 座2 过 → 座3；座3 过 → 一圈完（座0已走完）→ 接风给座1队友=座3
    expect(coord.applyAction({ kind: 'pass', seat: 2 }).ok).toBe(true)
    expect(coord.applyAction({ kind: 'pass', seat: 3 }).ok).toBe(true)
    expect(coord.round.table).toBeNull()
    expect(coord.round.current).toBe(3)
  })
})
