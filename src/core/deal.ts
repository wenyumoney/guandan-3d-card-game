import { makeDeck, isJoker, isWild, straightValue, type Card } from './cards'
import { mulberry32, shuffleByIndex, type RandomIndex } from './rng'

export type Seat = 0 | 1 | 2 | 3
export const SEATS: readonly Seat[] = [0, 1, 2, 3]

/** 座位所属队伍：0/2 为 0 队，1/3 为 1 队（队友坐对家）。 */
export const teamOf = (seat: Seat): 0 | 1 => (seat % 2) as 0 | 1
/** 对家（队友）座位。 */
export const partnerOf = (seat: Seat): Seat => ((seat + 2) % 4) as Seat

export interface Deal {
  hands: [Card[], Card[], Card[], Card[]]
  firstDraw: Seat
  turnedCard: Card | null
}

/**
 * 发牌 108 张，逐张轮流发给 4 家。单机和回归测试可用同一种子复现。
 * 联机逐次从服务端取随机整数，抽取翻牌也使用相同的整数接口。
 */
export function deal(source: number | RandomIndex, previous: readonly Seat[] | null = null): Deal {
  let pick: RandomIndex
  if (typeof source === 'number') {
    const rng = mulberry32(source)
    pick = n => Math.floor(rng() * n)
  } else pick = source
  const deck = shuffleByIndex(makeDeck(), pick)
  let firstDraw: Seat
  let turnedCard: Card | null = null
  if (previous) {
    // 下游首抓。双下时两人不分名次，改由上游的下家首抓。
    firstDraw = teamOf(previous[0]) === teamOf(previous[1])
      ? ((previous[0] + 1) % 4) as Seat
      : previous[3]
  } else {
    // 首副等概率翻一张中段的合法牌（跳过王、红桃 2）。从南家 0 算 1，逆时针点数。
    const candidates = deck.slice(6, -6).filter((c) => !isJoker(c) && !isWild(c, '2'))
    turnedCard = candidates[pick(candidates.length)]
    const points = turnedCard.rank === 'A' ? 1 : straightValue(turnedCard)
    firstDraw = ((points - 1) % 4) as Seat
  }
  const hands: [Card[], Card[], Card[], Card[]] = [[], [], [], []]
  for (let i = 0; i < deck.length; i++) hands[(firstDraw + i) % 4].push(deck[i])
  return { hands, firstDraw, turnedCard }
}
