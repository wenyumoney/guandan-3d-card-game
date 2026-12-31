import { randomUUID } from 'node:crypto'
import type { Card, NormalRank } from '../src/core/cards'
import type { Seat } from '../src/core/deal'
import { moveCard, returnChoices, type prepareRound, type TributeTransfer } from '../src/core/scoring'
import type { ReturnWindow } from '../src/net/protocol'

// 对局引擎持有游戏所用的牌组，发牌记录只用于确定方向及公开最终结果。
export type DealNotice = Pick<ReturnType<typeof prepareRound>, 'tribute' | 'firstSeat' | 'turnedCard'>

interface Offer {
  playerId: string
  transfer: TributeTransfer
  choices: Card[]
  selected?: Card
  automatic?: boolean
}

/** 一副最多两名手选者，各自的选择保密，全部确认或到时后才一次性交换。 */
export class PendingReturns {
  private readonly offers = new Map<Seat, Offer>()
  private timer?: ReturnType<typeof setTimeout>
  private left = 20_000
  private end?: number

  constructor(
    readonly deal: DealNotice & { hands: Card[][] },
    level: NormalRank,
    owner: (seat: Seat) => string | undefined,
    readonly id: string = randomUUID(),
  ) {
    if (!deal.tribute) return
    for (const transfer of deal.tribute.returns) {
      const { from, to, card } = transfer
      const playerId = owner(from)
      if (!playerId) continue
      // prepareRound 已按最小牌还贡。仅撤销本人的自动还牌，刚收到的贡牌不能还回。
      moveCard(deal.hands, to, from, card)
      const received = deal.tribute.transfers.find(t => t.to === from)!.card.id
      const original = deal.hands[from].filter(c => c.id !== received)
      this.offers.set(from, { playerId, transfer, choices: returnChoices(original, level) })
    }
  }

  snapshot() {
    const { tribute, firstSeat, turnedCard } = this.deal
    return {
      id: this.id, left: this.remainingMs, tribute, firstSeat, turnedCard,
      offers: [...this.offers].map(([seat, offer]) => ({
        seat, playerId: offer.playerId, selected: offer.selected?.id, automatic: offer.automatic,
      })),
    }
  }

  static restore(data: ReturnType<PendingReturns['snapshot']>, hands: Card[][], level: NormalRank) {
    // 存档的手牌已撤销自动还牌，不能在构造函数里再移动一次。
    const pending = new PendingReturns({ ...data, hands }, level, () => undefined, data.id)
    pending.left = data.left
    for (const { seat, playerId, selected, automatic } of data.offers) {
      const transfer = data.tribute?.returns.find(t => t.from === seat)
      const received = data.tribute?.transfers.find(t => t.to === seat)
      if (!transfer || !received) throw Error('还贡存档不完整')
      const choices = returnChoices(hands[seat].filter(c => c.id !== received.card.id), level)
      const card = choices.find(c => c.id === selected)
      if (selected && !card) throw Error('已确认还贡牌不匹配')
      pending.offers.set(seat, { playerId, transfer, choices, selected: card, automatic })
    }
    return pending
  }

  get complete(): boolean {
    return this.waitingSeat === undefined
  }

  /** 兼容只会显示单一当前座位的旧客户端，不返回还牌内容。 */
  get waitingSeat(): Seat | undefined {
    for (const [seat, offer] of this.offers) {
      if (!offer.selected) return seat
    }
    return undefined
  }

  private get remainingMs(): number {
    return this.end === undefined ? this.left : Math.max(0, Math.min(this.left, this.end - Date.now()))
  }

  resume(onTimeout: () => void): void {
    if (this.timer) return
    if (this.complete) this.left = 0
    this.end = Date.now() + this.left
    this.timer = setTimeout(onTimeout, this.left)
  }

  pause(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.left = this.remainingMs
    this.end = undefined
  }

  forPlayer(seat: Seat, playerId: string): ReturnWindow {
    const state: ReturnWindow = { offerId: this.id, remainingMs: this.remainingMs }
    const offer = this.offers.get(seat)
    if (offer?.playerId === playerId) {
      const received = this.deal.tribute!.transfers.find(t => t.to === seat)!.card
      state.received = { suit: received.suit, rank: received.rank }
      state.to = offer.transfer.to
      state.choices = offer.choices.map(c => c.id)
      state.submitted = !!offer.selected
    }
    return state
  }

  /** 返回拒绝原因。以固定的座位、玩家标识、当副编号和原始手牌共同校验。 */
  submit(seat: Seat, playerId: string, action: Record<string, unknown>): string | undefined {
    const offer = this.offers.get(seat)
    if (!offer || offer.playerId !== playerId || action.seat !== seat) return '你无需还贡或座位不符'
    if (action.offerId !== this.id || !this.remainingMs) return '还贡请求已过期'
    if (offer.selected) return '已确认还贡，请等待开局'
    const card = offer.choices.find(c => c.id === action.cardId)
    if (!card) return '请从高亮的可还牌中选择一张'
    offer.selected = card
    return undefined
  }

  /** 主动离桌或保座过期，未确认的选择改为默认值。新入座者不能更改。 */
  withdraw(seat: Seat, playerId: string): void {
    const offer = this.offers.get(seat)
    if (offer?.playerId === playerId && !offer.selected) {
      offer.selected = offer.transfer.card
      offer.automatic = true
    }
  }

  finish(): Seat[] {
    this.pause()
    const manual: Seat[] = []
    for (const { transfer, selected, automatic } of this.offers.values()) {
      if (selected && !automatic) {
        transfer.card = selected
        manual.push(transfer.from)
      }
      moveCard(this.deal.hands, transfer.from, transfer.to, transfer.card)
    }
    return manual
  }
}
