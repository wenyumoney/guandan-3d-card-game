/** 仅本地的规则回归。覆盖轮转、出完、跨副进还贡和跨场重置，不加载 AI 或启动服务。 */
import assert from 'node:assert/strict'
import { makeDeck, type Card } from '../src/core/cards'
import { beats, getWildLabels, orderPlayedCards } from '../src/core/combos'
import { teamOf, type Seat } from '../src/core/deal'
import { generateMoves } from '../src/core/moves'
import { mulberry32 } from '../src/core/rng'
import { createRound, pass, play } from '../src/core/round'
import { applyRoundResult, initMatch, prepareRound } from '../src/core/scoring'

const random = mulberry32(41327)
const rounds = 500
const deck = makeDeck().map(c => c.id).sort()
let match = initMatch()
let previous: Seat[] | null = null
const stats = { rounds, matches: 0, actions: 0, passes: 0, doubles: 0, tribute: 0, resistance: 0 }
const types = new Set<string>()
const ids = (cards: Card[]) => cards.map(c => c.id).sort()
for (let n = 0; n < rounds; n++) {
  const level = match.levels[match.banker]
  const { hands, firstSeat, tribute } = prepareRound(81173 + n, level, previous)
  assert.equal(!!tribute, !!previous)
  if (tribute?.kang) stats.resistance++
  else if (tribute) stats.tribute++
  assert.deepEqual(hands.map(h => h.length), [27, 27, 27, 27])
  assert.deepEqual(ids(hands.flat()), deck)

  const round = createRound(hands, level, firstSeat)
  const used: Card[] = []
  for (let step = 0; !round.over; step++) {
    assert(step < 432, '连续过牌必须交回牌权')
    const seat = round.current
    assert(!round.finished.includes(seat))
    const moves = generateMoves(round.hands[seat], level).filter(m => !round.table || beats(m.combo, round.table))
    stats.actions++
    if (round.table && (!moves.length || random() < .13)) {
      assert(pass(round, seat).ok)
      stats.passes++
      continue
    }
    const move = moves[Math.floor(random() * moves.length)]
    assert(move, '领出时至少能打出单张')
    const { combo, cards } = move
    types.add(combo.type)
    const ordered = orderPlayedCards(cards, combo, level)
    assert.deepEqual(ids(ordered), ids(cards))
    const labels = getWildLabels(ordered, combo, level)
    assert.equal(labels.size, cards.filter(c => c.rank === level && c.suit === 'H').length)
    const result = play(round, seat, cards, combo)
    assert(result.ok, result.reason ?? '规则引擎拒绝了自动生成的合法着法')
    used.push(...cards)
  }
  assert.deepEqual(ids([...used, ...round.hands.flat()]), deck)
  assert.deepEqual([...round.finished].sort(), [0, 1, 2, 3])
  if (teamOf(round.finished[0]) === teamOf(round.finished[1])) stats.doubles++
  const score = applyRoundResult(match, round.finished)
  if (score.winner !== null) {
    assert.equal(level, 'A')
    assert.equal(score.winner, match.banker)
    assert.notEqual(teamOf(round.finished[3]), score.winner)
    stats.matches++
    match = initMatch()
    previous = null
  } else {
    match = score
    previous = round.finished
  }
}
console.log(JSON.stringify({ ...stats, types: [...types].sort() }))
