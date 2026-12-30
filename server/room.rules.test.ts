// ── 联机服务器规则回归测试 ────────────────────────────────────────────────
// 覆盖两个已修复的 bug：
//   1) 上贡：biggestPayer 按本局级牌水平比较（旧代码硬编码 '2'，级牌≠2 时先出者判错）。
//   2) 顺风：走完牌后对手不压 → 牌权顺给队友（旧代码 handleAction 用 findNextActive
//      覆盖 round.current，丢掉核心 pass() 的接风结果）。
import { describe, it, expect } from 'vitest'
import type { WebSocket } from 'ws'
import { biggestPayer, GameCoordinator, RoomManager } from './room'
import { initMatch } from '../src/core/scoring'
import { singlePower, type Card } from '../src/core/cards'
import { SEATS, type Seat } from '../src/core/deal'
import type { Combo } from '../src/core/combos'

const C = (suit: Card['suit'], rank: Card['rank'], tag = ''): Card => ({ id: tag ? `${suit}-${rank}-${tag}` : `${suit}-${rank}`, suit, rank })
const single = (rank: number): Combo => ({ type: 'single', rank, length: 1 })

describe('联机规则与结算', () => {
  it('一张物理牌不能重复组对，未通过校验的出牌不进入重连记录，收牌后清空记录', () => {
    const coord = new GameCoordinator([
      [C('S', '5'), C('D', '4')], [C('S', '6')], [C('S', '7')], [C('S', '8')],
    ], '2', 1, initMatch(0), [null, null, null, null])
    const pair: Combo = { type: 'pair', rank: 5, length: 2 }
    expect(coord.applyAction({ kind: 'play', seat: 0, cardIds: ['S-5', 'S-5'], combo: pair }).ok).toBe(false)
    expect(coord.trickPlays).toEqual([])
    expect(coord.applyAction({ kind: 'play', seat: 0, cardIds: ['S-5'], combo: single(5) }).ok).toBe(true)
    expect(coord.trickPlays).toHaveLength(1)
    for (const seat of [1, 2, 3] as Seat[]) expect(coord.applyAction({ kind: 'pass', seat }).ok).toBe(true)
    expect(coord.trickPlays).toEqual([])
  })

  it('四人连打五副，从 2 升到 A 再过 A，新一场恢复翻牌而不继承旧贡牌', () => {
    // 仅为本次回归固定种子。首副翻出红桃 4 归南家，后续各副均双下抗贡。
    const rooms = new RoomManager(5)
    const ws = {} as WebSocket
    const { roomCode, playerId } = rooms.createRoom('南', ws)
    const ids = [playerId, ...['东', '北', '西'].map((name) => rooms.joinRoom(roomCode, name, ws).playerId!)]
    for (const seat of SEATS) expect(rooms.selectSeat(roomCode, ids[seat], seat).ok).toBe(true)
    expect(rooms.startGame(roomCode, ids[1]).ok).toBe(false)
    try {
      let start = rooms.startGame(roomCode, playerId)
      for (const level of ['2', '5', '8', 'J', 'A'] as const) {
        expect(start.firstTurn?.seat).toBe(0)
        const messages = start.startMessages!
        expect(messages).toHaveLength(4)
        expect(messages[0].openingNotice).toContain(level === '2' ? '翻到' : '抗贡')
        expect(messages[0].level).toBe(level)
        expect(messages[0].seed).toBe(0)
        const hands = messages.map((m) => m.hand.slice() as Card[])
        let turn = start.firstTurn!.seat
        let lead = true
        let end: Record<string, unknown> | undefined
        // 每圈只有领出人出单张，其余人都过。南家出完后北家借风，形成双下。
        for (let i = 0; i < 216 && !end; i++) {
          const card = lead ? hands[turn].shift()! : null
          const result = rooms.handleAction(roomCode, ids[turn], card
            ? { kind: 'play', cardIds: [card.id], combo: single(singlePower(card, level)) }
            : { kind: 'pass' })
          expect(result.ok).toBe(true)
          end = result.broadcast?.find((m) => m.type === 'round_end')
          if (result.turnNotify) {
            turn = result.turnNotify.seat as Seat
            lead = result.turnNotify.table === null
          }
        }
        expect(end).toMatchObject({ match: { winner: level === 'A' ? 0 : null } })
        expect(end!.tributePreview).toBe(level === 'A' ? '' : '下局双贡')
        expect(rooms.getGameSyncData(roomCode, ids[2])?.settlement).toEqual({ previous: level, match: end!.match })
        start = rooms.restartRound(roomCode)
      }
      expect(start.startMessages![0].matchLevels).toEqual(['2', '2'])
      expect(start.startMessages![0].openingNotice).toContain('翻到')
      expect(rooms.getGameSyncData(roomCode, playerId)?.settlement).toBeUndefined()
    } finally {
      rooms.dispose()
    }
  })
})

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
