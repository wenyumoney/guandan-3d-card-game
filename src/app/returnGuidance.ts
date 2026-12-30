import { type Card, type NormalRank, singlePower } from '../core/cards'

export function returnGuidance(choices: Card[], level: NormalRank, target: string, selected: number): string {
  if (selected > 1) return '只能还一张牌，请取消多选'
  return choices.some(c => singlePower(c, level) <= 10)
    ? `选一张不超过 10 的非级牌还给${target}`
    : `选一张最小的牌还给${target}`
}
