import { describeTribute, face } from '../ui/Tribute'
import { TransferQueue } from './TransferQueue'
import { returnGuidance } from './returnGuidance'
import { resultForSeat } from '../ui/Result'
import type { AvatarView } from '../render/AvatarView'
import { presentPlay, presentTransfer } from './presentPlay'
import { compareHints } from './hintOrder'
import { comboKey, comboText } from '../ui/combination'
import { type Card, type NormalRank, singlePower } from '../core/cards'
import { teamOf, type Seat } from '../core/deal'
import { createRound, play, pass, type RoundState } from '../core/round'
import { mulberry32 } from '../core/rng'
import { getCombos, beats, isBomb, type Combo } from '../core/combos'
import { generateMoves, generateBeating, playableCardIds, type Move } from '../core/moves'
import {
  initMatch, applyRoundResult, prepareRound, moveCard,
  type MatchState, type TributeResult, type TributeTransfer,
} from '../core/scoring'
import { decideAction, type AIContext, type Difficulty } from '../ai/ai'
import { loadPrefs, recordRound } from './prefs'
import { type TableView } from '../render/Table'
import { type HandView } from '../render/HandView'
import { type RenderContext } from '../render/Renderer'
import { type Effects } from '../render/effects'
import { type AudioApi } from '../audio/audio'
import { type HudApi } from '../ui/Hud'

const SEAT_NAMES = ['你', '下家', '队友', '上家']

interface TrickEntry {
  seat: Seat
  text: string
  isLead: boolean // 是否新一墩起手
}

export interface SessionDeps {
  table: TableView
  hand: HandView
  hud: HudApi
  render: RenderContext
  avatars?: AvatarView
  effects: Effects
  audio: AudioApi
  level: NormalRank
  seed: number
}

/**
 * 对局编排：发牌 → 进贡还贡 → 出牌循环（人类座0 + 三档 AI）→ 名次结算 → 升级 → 下一局。
 * M5：真升级（每局打庄家级牌）、进贡还贡闭环（进贡自动/AI还贡自动/人类半自动还贡）、过A胜负。
 */
export class GameSession {
  private round!: RoundState
  private match: MatchState
  private seed: number
  private roundLevel: NormalRank
  private difficulty: Difficulty = 'normal'
  private seen: Card[] = []
  private aiTimer: number | null = null
  private thinkTimer: number | null = null // 思考动画省略号
  private readonly transfers = new TransferQueue()
  private dealTimer: number | null = null
  private lastFinished: Seat[] | null = null // 上一局名次（算进贡用）
  private aiRng: () => number = mulberry32(1) // hard 档确定化随机源（每局重建）
  private phase: 'play' | 'return' = 'play'
  private tribute: TributeResult | null = null
  private pendingReturn: ReturnType<typeof prepareRound>['pending'] = null
  // 提示循环
  private hintMoves: Move[] = []
  private hintIdx = -1
  private hintSig = ''
  private trickLog: TrickEntry[] = []
  private _active = true
  private _keyHandler: ((e: KeyboardEvent) => void) | null = null

  constructor(private readonly deps: SessionDeps) {
    this.seed = deps.seed
    this.match = initMatch(0)
    this.roundLevel = this.match.levels[this.match.banker]
    deps.hud.onPlay(() => this.humanPlay())
    deps.hud.onPass(() => this.humanPass())
    deps.hud.onHint(() => this.humanHint())
    deps.hud.onSort(() => {
      if (!this._active || !this.round) return
      const mode = deps.hand.cycleSortMode()
      deps.hud.message(`理牌：${mode}`)
    })
    deps.hud.onClear(() => { if (this._active && this.round) deps.hand.clearSelection() })
    deps.hud.onDifficulty((d) => this.setDifficulty(d))
    deps.hand.onSelectionChange((_, gesture) => {
      if (!this._active || !this.round) return
      this.refreshControls()
      if (gesture && (gesture === 'sort' || this.phase === 'return' ||
          (this.round.current === 0 && !this.round.over && this.phase === 'play'))) this.deps.audio.select(gesture)
    })
    deps.hud.setActiveDifficulty(this.difficulty)

    // 键盘快捷键
    this._keyHandler = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.target !== document.body && (e.target as HTMLElement).tagName !== 'CANVAS') return
      if (!this._active || !this.round) return
      if (this.phase === 'return') {
        if (e.key === 'Enter') { e.preventDefault(); this.humanPlay() }
        if (e.key === 'Escape') this.deps.hand.clearSelection()
        return
      }
      if (this.round.over || this.round.current !== 0) return
      switch (e.key) {
        case 'Enter': e.preventDefault(); this.humanPlay(); break
        case ' ': e.preventDefault(); this.humanPass(); break
        case 'h': this.humanHint(); break
        case 'Escape': this.deps.hand.clearSelection(); break
      }
    }
    window.addEventListener('keydown', this._keyHandler)
  }

  /** 停用本实例（在线模式进入前调用），停用键盘+清除定时器，阻止回调访问未初始化的 round。 */
  deactivate(): void {
    this.transfers.clear()
    this._active = false
    if (this._keyHandler) { window.removeEventListener('keydown', this._keyHandler); this._keyHandler = null }
    if (this.aiTimer !== null) { clearTimeout(this.aiTimer); this.aiTimer = null }
    if (this.thinkTimer !== null) { clearInterval(this.thinkTimer); this.thinkTimer = null }
    if (this.dealTimer !== null) { clearTimeout(this.dealTimer); this.dealTimer = null }
  }

  start(): void {
    this.startRound()
  }

  setDifficulty(d: Difficulty): void {
    this.difficulty = d
    this.deps.hud.setActiveDifficulty(d)
  }

  /** 按动画速度偏好缩放的延时（速度越快等待越短）。 */
  private ms(base: number): number {
    return Math.round(base / loadPrefs().speed)
  }

  private startRound(): void {
    this.transfers.clear()
    if (this.aiTimer !== null) { clearTimeout(this.aiTimer); this.aiTimer = null }
    if (this.thinkTimer !== null) { clearInterval(this.thinkTimer); this.thinkTimer = null }
    if (this.dealTimer !== null) { clearTimeout(this.dealTimer); this.dealTimer = null }
    this.seen = []
    this.phase = 'play'
    this.hintSig = ''
    this.trickLog = []
    this.deps.hud.setTrickLog([])
    this.deps.hud.hideBanner()

    // 本局打庄家（上一局胜方）的级牌
    this.roundLevel = this.match.levels[this.match.banker]
    this.aiRng = mulberry32(this.seed * 7 + 1)
    const { hands, firstSeat, turnedCard, tribute: trib, pending } = prepareRound(this.seed, this.roundLevel, this.lastFinished, 0)
    this.pendingReturn = pending
    this.tribute = trib
    this.deps.hud.setTribute()
    this.deps.hud.setLevels(this.match.levels[0], this.match.levels[1], this.match.banker)
    this.deps.table.clearAllPlays('round')

    this.round = createRound(hands, this.roundLevel, firstSeat)
    this.deps.hud.setControls({ canPlay: false, canPass: false, canHint: false })
    const progress = this.deps.table.dealFlourish()
    this.deps.hand.setHand(this.round.hands[0], this.roundLevel, true)
    this.deps.audio.deal(loadPrefs().speed, progress)
    this.deps.hud.setCounts(this.round.hands.map((h) => h.length), -1)
    this.deps.hud.setTurn('发牌中…')

    if (turnedCard) this.deps.hud.message(`翻到 ${face(turnedCard)}，${SEAT_NAMES[firstSeat]}先出`)
    if (trib) {
      this.animateTribute(trib)
      if (pending) {
        this.dealTimer = window.setTimeout(() => { this.dealTimer = null; this.enterReturnPhase() }, this.ms(1350))
      } else {
        this.showTribute(trib)
      }
      return
    }
    const waitForHand = firstSeat === 0 && this.deps.hand.isDealing()
    this.dealTimer = window.setTimeout(() => { this.dealTimer = null; this.advance() }, this.ms(waitForHand ? 1100 : 720))
  }

  // ── 进贡还贡 ──────────────────────────────────────────────────────────
  private animateTribute(trib: TributeResult): void {
    const fly = (t: TributeTransfer, delay: number): void => {
      this.transfers.schedule(this.ms(delay), () => presentTransfer(this.deps, t.from, t.to, t.card))
    }
    trib.transfers.forEach((t, i) => fly(t, 300 + i * 100))
    trib.returns.forEach((t, i) => { if (t.from !== 0) fly(t, 940 + i * 100) })
  }

  private showTribute(trib: TributeResult, afterChoice = false): void {
    const { transfers, returns, double, kang } = trib
    const automatic = returns.map(t => t.from).filter(s => s !== 0)
    this.deps.hud.setTurn(kang ? '抗贡' : '进贡与还贡')
    this.deps.hud.setTribute(describeTribute({
      tribute: [...transfers, ...returns],
      tributeInfo: { firstSeat: this.round.current, double, kang, automatic },
    }, 0), true, kang ? 0 : Math.min(1750, this.ms(afterChoice ? 570 : 1580)))
    // 速率只影响表演。切后台取消飞牌时仍能看到结果，且能按时启动牌局。
    this.dealTimer = window.setTimeout(() => {
      this.dealTimer = null
      this.deps.hud.closeTribute()
      this.advance()
    }, afterChoice ? 2600 : 3600)
  }

  private enterReturnPhase(): void {
    if (!this.pendingReturn) return
    const { choices } = this.pendingReturn
    this.phase = 'return'
    this.deps.hand.finishDeal()
    this.deps.hand.setPlayable(new Set(choices.map((c) => c.id)))
    this.deps.hud.setCounts(this.round.hands.map((h) => h.length), 0)
    this.deps.hud.setTurn('请还贡')
    this.refreshControls()
  }

  private confirmReturn(): void {
    if (!this.pendingReturn || !this.tribute) return
    const { to, choices } = this.pendingReturn
    const sel = this.deps.hand.getSelected()
    if (sel.length !== 1) { this.deps.hud.message('还贡请只选一张牌'); return }
    const card = sel[0]
    if (!choices.some((c) => c.id === card.id)) {
      this.deps.hud.message('请从高亮的可还牌中选择一张')
      return
    }
    moveCard(this.round.hands, 0, to, card)
    presentTransfer(this.deps, 0, to, card)
    this.pendingReturn = null
    this.phase = 'play'
    this.tribute.returns.find(t => t.from === 0)!.card = card
    this.deps.hud.setControls({ canPlay: false, canPass: false, canHint: false })
    this.deps.hud.setCounts(this.round.hands.map(h => h.length), -1)
    this.showTribute(this.tribute, true)
    this.deps.hand.clearSelection()
    this.deps.hand.setHand(this.round.hands[0], this.roundLevel)
  }

  // ── 出牌循环 ──────────────────────────────────────────────────────────
  private advance(): void {
    // 如果玩家抢在自动过牌前手动操作，取消旧计时，防止在下一圈多过一次。
    if (this.aiTimer !== null) { clearTimeout(this.aiTimer); this.aiTimer = null }
    if (this.thinkTimer !== null) { clearInterval(this.thinkTimer); this.thinkTimer = null }
    if (this.round.over) { this.settle(); return }
    const cur = this.round.current
    this.deps.hud.setCounts(this.round.hands.map((h) => h.length), cur)
    if (this.round.table === null && this.trickLog.length) {
      this.deps.table.clearAllPlays()
      this.trickLog = []
      this.deps.hud.setTrickLog([])
    }
    if (cur === 0) {
      this.deps.hand.finishDeal()
      this.deps.hud.setTurn('轮到你')
      const ids = this.playableIds()
      this.deps.hand.setPlayable(ids)
      this.refreshControls()
      // 跟牌时无牌可出 → 自动过
      if (this.round.table !== null && ids !== null && ids.size === 0) {
        this.deps.hud.message('无牌可出，自动过')
        this.aiTimer = window.setTimeout(() => this.humanPass(), this.ms(500))
      }
    } else {
      let dots = 0
      const name = SEAT_NAMES[cur]
      this.deps.hud.setTurn(`${name} 思考中`)
      this.thinkTimer = window.setInterval(() => {
        dots = (dots + 1) % 4
        this.deps.hud.setTurn(`${name} 思考中${'.'.repeat(dots)}`)
      }, 400)
      this.deps.hand.setPlayable(new Set())
      this.deps.hud.setControls({ canPlay: false, canPass: false, canHint: false })
      this.aiTimer = window.setTimeout(() => this.aiTurn(cur), this.ms(700))
    }
  }

  private aiTurn(seat: Seat): void {
    this.aiTimer = null
    if (!this._active || this.round.over || this.round.current !== seat) return
    try {
      const ctx: AIContext = {
        hand: this.round.hands[seat],
        table: this.round.table,
        leader: this.round.leader,
        seat,
        level: this.roundLevel,
        handCounts: this.round.hands.map((h) => h.length),
        seen: this.seen,
        finished: this.round.finished,
        passes: this.round.passes,
        rng: this.aiRng,
      }
      const mv = decideAction(ctx, this.difficulty)
      if (mv) {
        const isLead = this.round.table === null
        const result = play(this.round, seat, mv.cards, mv.combo)
        if (!result.ok) throw new Error(result.reason)
        this.resolvePlay(mv.cards, mv.combo, seat, isLead)
        this.deps.hud.message(`${SEAT_NAMES[seat]} 出牌`)
      } else {
        const result = pass(this.round, seat)
        if (!result.ok) throw new Error(result.reason)
        this.deps.audio.pass(seat)
        this.addLog(seat, '过', false)
        this.deps.hud.message(`${SEAT_NAMES[seat]} 过`)
      }
    } catch (e) {
      console.error(`AI ${seat} 出错`, e)
      if (this.round.current === seat && !this.round.over) {
        if (this.round.table) {
          pass(this.round, seat)
          this.addLog(seat, '过', false)
        } else {
          // 领出不能过牌，决策异常时用一张真实手牌继续。
          const card = this.round.hands[seat][0]
          const combo: Combo = { type: 'single', rank: singlePower(card, this.roundLevel), length: 1 }
          if (play(this.round, seat, [card], combo).ok) this.resolvePlay([card], combo, seat, true)
        }
      }
    }
    this.advance()
  }

  /** 出牌的视听反馈：记牌、落桌动画、音效、炸弹特效和逢人配流光。 */
  private resolvePlay(cards: Card[], combo: Combo, seat: Seat, isLead: boolean): void {
    this.seen.push(...cards)
    // 出牌记录（简练：单张/对子只写点数，组合牌用简明格式如 3带2、K炸、555666）
    this.addLog(seat, comboText(combo, this.roundLevel), isLead)
    presentPlay(this.deps, cards, combo, this.roundLevel, seat)
  }

  private addLog(seat: Seat, text: string, isLead: boolean): void {
    this.trickLog.push({ seat, text, isLead })
    this.deps.hud.setTrickLog(this.trickLog)
  }

  private humanPlay(): void {
    if (!this._active || !this.round || this.dealTimer !== null) return
    if (this.phase === 'return') { this.confirmReturn(); return }
    if (this.round.over || this.round.current !== 0) return
    const sel = this.deps.hand.getSelected()
    if (sel.length === 0) { this.deps.hud.message('请先选牌'); return }
    const combo = this.pickHumanCombo(sel)
    if (!combo) { this.deps.hud.message('这手牌不成型，或压不过桌面'); return }
    const isLead = this.round.table === null
    const r = play(this.round, 0, sel, combo)
    if (!r.ok) { this.deps.hud.message(r.reason ?? '出牌无效'); return }
    this.resolvePlay(sel, combo, 0, isLead)
    this.deps.hud.message('你出牌')
    this.deps.hand.clearSelection()
    this.deps.hand.setHand(this.round.hands[0], this.roundLevel)
    this.advance()
  }

  private humanPass(): void {
    if (!this._active || !this.round || this.dealTimer !== null) return
    if (this.phase === 'return' || this.round.over || this.round.current !== 0) return
    const r = pass(this.round, 0)
    if (!r.ok) { this.deps.hud.message(r.reason ?? '不能过'); return }
    this.deps.audio.pass()
    this.addLog(0, '过', false)
    this.deps.hud.message('你过')
    this.advance()
  }

  /** 提示：循环给出所有可能出法（弱→强，炸弹最后），每次点击前进一手。 */
  private humanHint(): void {
    if (!this._active || !this.round || this.dealTimer !== null) return
    if (this.phase === 'return' || this.round.over || this.round.current !== 0) return
    const table = this.round.table
    const moves = table
      ? generateBeating(this.round.hands[0], this.roundLevel, table)
      : generateMoves(this.round.hands[0], this.roundLevel)
    if (moves.length === 0) {
      this.hintMoves = []
      this.hintSig = ''
      this.deps.hud.message('无可出，建议过牌')
      return
    }
    const sig = `${this.round.hands[0].length}|${table ? `${table.type}${table.rank}${table.length}` : 'lead'}`
    if (sig !== this.hintSig) {
      this.hintMoves = [...moves].sort(compareHints)
      this.hintSig = sig
      this.hintIdx = -1
    }
    this.hintIdx = (this.hintIdx + 1) % this.hintMoves.length
    const mv = this.hintMoves[this.hintIdx]
    this.deps.hud.preferCombo(comboKey(mv.combo))
    this.deps.hand.select(mv.cards.map((c) => c.id))
    this.deps.hud.message(`提示 ${this.hintIdx + 1}/${this.hintMoves.length}（再点换一手）`)
  }

  private pickHumanCombo(sel: Card[]): Combo | null {
    const table = this.round.table
    const legal = getCombos(sel, this.roundLevel).filter((c) => table === null || beats(c, table))
    legal.sort((a, b) => Number(isBomb(a)) - Number(isBomb(b)) || a.rank - b.rank)
    const choice = this.deps.hud.chooseCombo(
      sel.map(c => c.id).sort().join('|'),
      legal.map(c => ({ key: comboKey(c), text: comboText(c, this.roundLevel) })),
    )
    return legal.find(c => comboKey(c) === choice) ?? null
  }

  /** 可出牌 id 集合（自由领出=null 不置灰；跟牌=所有可参与压牌的牌，含等价副本/逢人配）。 */
  private playableIds(): Set<string> | null {
    const table = this.round.table
    if (table === null) return null
    return playableCardIds(this.round.hands[0], this.roundLevel, table)
  }

  private refreshControls(): void {
    if (!this.round || this.dealTimer !== null) return
    if (this.phase === 'return') {
      const sel = this.deps.hand.getSelected()
      if (!this.pendingReturn) return
      const { to, choices } = this.pendingReturn
      const ok = sel.length === 1 && choices.some((c) => c.id === sel[0].id)
      const returnHint = returnGuidance(choices, this.roundLevel, SEAT_NAMES[to], sel.length)
      const incoming = this.tribute?.transfers.find(t => t.to === 0)
      const received = incoming ? SEAT_NAMES[incoming.from] + '进贡给你 ' + face(incoming.card) : ''
      this.deps.hud.setControls({ canPlay: ok, canPass: false, canHint: false, returnHint, received })
      return
    }
    if (this.round.over || this.round.current !== 0) return
    const sel = this.deps.hand.getSelected()
    this.deps.hud.setControls({
      canPlay: sel.length > 0 && this.pickHumanCombo(sel) !== null,
      canPass: this.round.table !== null,
      canHint: true,
    })
  }

  private settle(): void {
    const finished = this.round.finished
    this.lastFinished = [...finished]
    const winT = teamOf(finished[0])
    const oldLevel = this.match.levels[winT]
    this.match = applyRoundResult(this.match, finished)
    const result = resultForSeat(finished, SEAT_NAMES, 0, oldLevel, this.match, false)
    recordRound(result.win, result.double, result.over)
    this.deps.hud.setTurn('本局结束')
    this.deps.hud.setControls({ canPlay: false, canPass: false, canHint: false })
    this.deps.hand.setPlayable(new Set())
    this.deps.hud.setCounts(this.round.hands.map((h) => h.length), -1)
    if (result.win) {
      this.deps.audio.win(result.over)
      this.deps.avatars?.react(2)
      if (result.over) this.deps.render.shake(0.12, 0.5)
    } else {
      this.deps.audio.lose()
      this.deps.avatars?.react(1)
      this.deps.avatars?.react(3)
    }
    this.deps.hud.showBanner(result, () => {
      this.seed++
      if (result.over) { this.match = initMatch(0); this.lastFinished = null } // 过A 圆满 → 新一场
      this.startRound()
    })
  }

  getState() {
    return {
      level: this.roundLevel,
      banker: this.match.banker,
      phase: this.phase,
      difficulty: this.difficulty,
      current: this.round?.current ?? -1,
      over: this.round?.over ?? false,
      counts: this.round ? this.round.hands.map((h) => h.length) : [],
      tableType: this.round?.table?.type ?? null,
      finished: this.round?.finished ?? [],
      matchLevels: this.match.levels,
      winner: this.match.winner,
      teamOfHead: this.round?.over ? teamOf(this.round.finished[0]) : null,
      shownCards: this.deps.table.shownCards(),
    }
  }
}
