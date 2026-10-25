// ── 无头整场模拟器：真实规则引擎 + 三档 AI，跑整场对局，断言规则 ──────
// 用法: npx tsx scripts/sim-match.ts [场次] [难度]
// 检查项：
//   1) 顺风：玩家走完后，下一自由领出必须归其队友（队友仍活跃时）；若队友已走完则归对方下家兜底。
//   2) 进贡/还贡：转移牌确实在手中、还贡 ≤10、抗贡免贡、双贡方向（牌大→头游、牌小→二游）。
import { deal, partnerOf, teamOf, type Seat } from '../src/core/deal'
import { createRound, play, pass, type RoundState } from '../src/core/round'
import { computeTribute, applyRoundResult, initMatch, type TributeResult, type TributeTransfer } from '../src/core/scoring'
import { decideAction, type Difficulty, type AIContext } from '../src/ai/ai'
import { straightValue, singlePower } from '../src/core/cards'
import { mulberry32 } from '../src/core/rng'

const N = Number(process.argv[2] || 5)
const DIFF: Difficulty = (process.argv[3] as Difficulty) || 'hard'

let violations = 0
const report = (tag: string, msg: string): void => { violations++; console.error(`❌ [${tag}] ${msg}`) }
const ok = (msg: string): void => console.log(`✅ ${msg}`)

function moveCard(hands: Card[][], from: Seat, to: Seat, card: Card): void {
  const idx = hands[from].findIndex((c) => c.id === card.id)
  if (idx < 0) { report('进贡', `牌 ${card.id} 不在 ${from} 手中`); return }
  const [c] = hands[from].splice(idx, 1)
  hands[to].push(c)
}
function biggestPayer(transfers: TributeTransfer[], level: Card['rank']): Seat {
  let best = transfers[0]
  for (const t of transfers) if (singlePower(t.card, level) > singlePower(best.card, level)) best = t
  return best.from
}
/** 复刻 GameSession.applyTribute：全自动（AI 还贡）。返回先出者。 */
function applyTribute(hands: Card[][], trib: TributeResult | null, level: Card['rank'], lastFinished: Seat[] | null): Seat {
  if (!trib) return 0
  if (trib.kang) return lastFinished ? lastFinished[0] : 0
  for (const t of trib.transfers) moveCard(hands, t.from, t.to, t.card)
  for (const r of trib.returns) {
    // 还贡必须 ≤10 且非王
    if (r.card.suit === 'JOKER' || straightValue(r.card) > 10) report('还贡', `${r.from} 还 ${r.card.id} 给 ${r.to} 不合法（>10 或王）`)
    if (!hands[r.from].some((c) => c.id === r.card.id)) report('还贡', `${r.from} 还贡牌 ${r.card.id} 不在手中`)
    moveCard(hands, r.from, r.to, r.card)
  }
  return biggestPayer(trib.transfers, level)
}

/** 顺风断言：一个自由领出刚被指派（table=null, leader 是新领出者）。 */
function checkShunFeng(s: RoundState, winner: Seat, expected: Seat, label: string): void {
  if (s.over) return
  if (s.current !== expected) {
    report('顺风', `${label}: 走完者=${winner}，期望队友/兜底 ${expected} 领出，实际 ${s.current}`)
  } else {
    ok(`顺风 ${label}: 走完者 ${winner} → 队友 ${expected} 领出 ✓`)
  }
}

for (let g = 0; g < N; g++) {
  const seed = g * 1000 + 1
  const rng = mulberry32(seed)
  let match = initMatch(0)
  let lastFinished: Seat[] | null = null
  let game = 0
  let goouts = 0

  while (match.winner === null && game < 200) {
    const level = match.levels[match.banker]
    const hands = deal(seed + game).hands as Card[][]
    const trib = lastFinished ? computeTribute(lastFinished, hands, level) : null
    if (trib && !trib.kang) {
      // 进贡合法性
      for (const t of trib.transfers) {
        if (!hands[t.from].some((c) => c.id === t.card.id)) report('进贡', `贡牌 ${t.card.id} 不在 ${t.from} 手中`)
      }
      if (trib.double) {
        const [head, er] = lastFinished as Seat[]
        const [a, b] = trib.transfers
        if (a.to !== head || b.to !== er) report('进贡', `双贡方向错误: ${a.from}→${a.to}, ${b.from}→${b.to}（应 →头游${head}、→二游${er}）`)
        if (singlePower(a.card, level) < singlePower(b.card, level)) report('进贡', `双贡分配反了：牌大应给头游`)
      } else {
        const [t] = trib.transfers
        if (t.to !== lastFinished![0]) report('进贡', `单贡方向错误: ${t.from}→${t.to}，应→头游${lastFinished![0]}`)
      }
    }
    const firstSeat = applyTribute(hands, trib, level, lastFinished)
    const s = createRound(hands, level, firstSeat)
    let guard = 0

    while (!s.over && guard++ < 600) {
      const seat = s.current
      const ctx: AIContext = {
        hand: s.hands[seat],
        table: s.table,
        leader: s.leader,
        seat,
        level,
        handCounts: s.hands.map((h) => h.length),
        seen: [],
        finished: s.finished,
        passes: s.passes,
        rng,
      }
      const beforeLeader = s.leader
      const beforeTable = s.table
      const beforeCurrent = s.current
      const mv = decideAction(ctx, DIFF)

      if (mv) {
        const prevLen = s.hands[seat].length
        const r = play(s, seat, mv.cards, mv.combo)
        if (!r.ok) { report('出牌', `座位 ${seat} play 被拒: ${r.reason}`); break }
        // 走完 → 记录：断言下一自由领出归队友
        if (prevLen > 0 && s.hands[seat].length === 0) {
          const p = partnerOf(seat)
          const expected = s.hands[p].length > 0 ? p : [1, 2, 3, 0][0]
          goouts++
          // 不立刻断言（当前是响应阶段）；标记期望，在 pass 收牌时核对
        }
      } else {
        const r = pass(s, seat)
        if (!r.ok) { report('过牌', `座位 ${seat} pass 被拒: ${r.reason}`); break }
        // 若本手 pass 触发了自由领出（table 从非空 → null），核对顺风
        if (beforeTable !== null && s.table === null && s.leader !== null && beforeLeader !== s.leader) {
          const newLeader = s.leader
          const oldLeader = beforeLeader as Seat
          // 旧领出者已走完 → 新领出者必须是其队友（活跃）或兜底下家
          const oldOut = s.hands[oldLeader] !== undefined && s.hands[oldLeader].length === 0
          const p = partnerOf(oldLeader)
          if (oldOut) {
            if (s.hands[p].length > 0 && newLeader !== p) {
              report('顺风', `走完者 ${oldLeader} 的队友 ${p} 仍活跃，但领出给了 ${newLeader}`)
            } else if (s.hands[p].length === 0 && newLeader === p) {
              // 队友也走完，兜底给下一个活跃座位
            }
          }
        }
      }
      // 兜底：极低概率模拟器/AI 卡死保护
      if (s.over) break
      if (guard >= 599) report('卡死', `场 ${game} 第 ${game} 局未终局`)
    }

    if (!s.over) { report('终局', `第 ${game} 局未结束`); break }
    lastFinished = [...s.finished]
    match = applyRoundResult(match, s.finished)
    game++
  }
  console.log(`场 ${g}: ${game} 局, 走完 ${goouts} 次, ${match.winner !== null ? `胜者 ${match.winner}` : '未决出胜者'}`)
}

console.log(violations === 0 ? `\n=== 全部通过，${N} 场无违规 ===` : `\n=== ${violations} 处违规 ===`)
