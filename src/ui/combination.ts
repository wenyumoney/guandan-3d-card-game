import { BIG_JOKER_POWER, SMALL_JOKER_POWER, LEVEL_POWER, NORMAL_RANKS, type NormalRank } from '../core/cards'
import type { Combo } from '../core/combos'

export function comboText(c: Combo, level: NormalRank): string {
  const rk = (r: number): string => {
    if (r === BIG_JOKER_POWER) return '大王'
    if (r === SMALL_JOKER_POWER) return '小王'
    if (r === LEVEL_POWER) return level
    return r === 1 ? 'A' : NORMAL_RANKS[r - 2]
  }
  const top = rk(c.rank)
  switch (c.type) {
    case 'single': return top
    case 'pair': return '对' + top
    case 'triple': return '三张 ' + top
    case 'triple_pair': return '三张 ' + top + ' 带对'
    case 'straight': return '顺子 ' + rk(c.rank - 4) + '–' + top
    case 'tube': return '三连对 ' + rk(c.rank - 2) + '–' + top
    case 'plate': return '二连三 ' + rk(c.rank - 1) + '–' + top
    case 'bomb': return c.length + ' 炸 ' + top
    case 'straight_flush': return '同花顺 ' + rk(c.rank - 4) + '–' + top
    case 'joker_bomb': return '四王炸'
  }
}

export function comboKey(c: Combo): string {
  return [c.type, c.rank, c.length].join('-')
}
