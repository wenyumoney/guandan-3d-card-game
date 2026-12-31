import type { Card, NormalRank } from '../core/cards'
import type { Seat } from '../core/deal'
import type { ClientTransport } from '../net/ClientTransport'
import type { ReturnWindow } from '../net/protocol'
import type { HandView } from '../render/HandView'
import type { HudApi } from '../ui/Hud'
import { face } from '../ui/Tribute'
import { returnGuidance } from './returnGuidance'

/** 本地只显示倒计时和选择，不自行移牌。由服务端确认并同时公开双贡的结果。 */
export class OnlineReturn {
  private readonly deadline: number
  private readonly legal: Card[]
  private pending = false
  private submitted: boolean
  private timer?: ReturnType<typeof setInterval>

  constructor(
    private readonly offer: ReturnWindow,
    private readonly localSeat: Seat,
    private readonly level: NormalRank,
    private readonly target: string,
    cards: Card[],
    private readonly hand: HandView,
    private readonly hud: HudApi,
    private readonly transport: ClientTransport,
  ) {
    this.deadline = performance.now() + Math.max(0, offer.remainingMs)
    this.submitted = !!offer.submitted
    this.legal = cards.filter(c => offer.choices?.includes(c.id))
    this.hand.setPlayable(new Set(this.submitted ? [] : this.legal.map(c => c.id)))
    this.refresh()
    this.tick()
    if (this.seconds()) this.timer = setInterval(() => this.tick(), 1000)
  }

  private seconds() { return Math.max(0, Math.ceil((this.deadline - performance.now()) / 1000)) }

  get choosing() { return this.legal.length > 0 && !this.pending && !this.submitted && this.seconds() > 0 }

  private tick() {
    const seconds = this.seconds()
    if (!seconds) {
      this.stop()
      this.hand.setPlayable(new Set())
      this.refresh()
    }
    const action = this.choosing ? '请还贡' : '等还贡'
    this.hud.setTurn(seconds ? `${action} ${seconds}秒` : '等待确认')
  }

  private selection() {
    const selected = this.hand.getSelected()
    return selected.length === 1 && this.legal.some(c => c.id === selected[0].id) ? selected[0] : undefined
  }

  refresh() {
    let returnHint = '等待其他玩家还贡'
    if (!this.seconds()) returnHint = '正在确认还贡结果'
    else if (this.submitted) returnHint = '已还贡，等待其他玩家'
    else if (this.pending) returnHint = '正在提交还贡'
    else if (this.choosing) returnHint = returnGuidance(this.legal, this.level, this.target, this.hand.getSelected().length)
    const received = this.offer.received && this.target ? this.target + '进贡给你 ' + face(this.offer.received) : ''
    this.hud.setControls({ canPlay: this.choosing && !!this.selection(), canPass: false, canHint: false, returnHint, received })
  }

  submit() {
    if (!this.choosing || !this.transport.connected) return
    const card = this.selection()
    if (!card) return
    this.pending = true
    this.refresh()
    this.transport.send({ type: 'player_action', action: {
      kind: 'tributeReturn', seat: this.localSeat, cardId: card.id, offerId: this.offer.offerId,
    } })
  }

  confirm(offerId: string) {
    if (offerId !== this.offer.offerId || this.submitted) return
    this.submitted = true
    this.pending = false
    this.hand.setPlayable(new Set())
    this.refresh()
    this.tick()
  }

  reject() {
    if (!this.pending) return
    this.pending = false
    this.refresh()
  }

  stop() {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }
}
