import { bombTier, isBomb } from '../core/combos'
import type { Move } from '../core/moves'

/** 先提示普通牌，保留同牌力时的生成次序。炸弹先比位阶，再比较点数。 */
export function compareHints({ combo: a }: Move, { combo: b }: Move): number {
  const tierA = isBomb(a) ? bombTier(a) : 0
  const tierB = isBomb(b) ? bombTier(b) : 0
  return tierA - tierB || a.rank - b.rank || a.length - b.length
}
