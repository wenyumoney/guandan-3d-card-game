import type { AvatarView } from '../render/AvatarView'
import type { AudioApi } from '../audio/audio'
import type { Card, NormalRank } from '../core/cards'
import type { Seat } from '../core/deal'
import { bombTier, getWildLabels, isBomb, orderPlayedCards, type Combo } from '../core/combos'
import type { TableView } from '../render/Table'
import type { Effects } from '../render/effects'
import type { RenderContext } from '../render/Renderer'

interface PlayStage {
  table: TableView
  avatars?: AvatarView
  effects: Effects
  render: RenderContext
  audio: AudioApi
}

/** 本地与联机的正常出牌共用动作和拟音。恢复局面时直接摆牌，跳过这条路径。 */
export function presentPlay(stage: PlayStage, cards: Card[], combo: Combo, level: NormalRank, seat: Seat) {
  const { table, effects, audio, render } = stage
  const tier = isBomb(combo) ? bombTier(combo) : 0
  const ordered = orderPlayedCards(cards, combo, level)
  const count = ordered.length
  const labels = getWildLabels(ordered, combo, level)
  // 后台仍要更新桌面。直接摆好最后一手，回到前台时不补播落牌、震屏和角色动作。
  if (globalThis.document?.hidden) {
    table.showPlay(ordered, seat, undefined, labels)
    return
  }
  audio.play(seat, count, tier)
  if (labels.size) audio.wild(seat)
  // 配牌的玉响跟着翻牌，鼓点和地面光圈对齐最后一张牌触桌的时刻。
  table.showPlay(ordered, seat, () => {
    audio.land(seat, count)
    stage.avatars?.watchPlay(seat, count, tier)
    if (tier > 0) {
      effects.bomb(tier, seat, count)
      if (seat !== 0) stage.avatars?.react(seat)
      const force = Math.min((tier - 3) / 6, 1)
      render.shake(.034 + .095 * force, .20 + .19 * force)
      audio.bomb(tier, seat)
    } else if (labels.size) effects.wild(seat, count)
  }, labels)
}

/** 贡还卡的起落和声音共用同一次动画，重连清场时尚未发生的声音一起取消。 */
export function presentTransfer(stage: PlayStage, from: Seat, to: Seat, card: Card) {
  if (globalThis.document?.hidden) return
  stage.avatars?.passCard(from, to)
  stage.audio.play(from)
  stage.table.tributeFly(from, to, card,
    () => stage.audio.land(to, 1),
    speed => stage.audio.transfer(from, to, speed))
}
