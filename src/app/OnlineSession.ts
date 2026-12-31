import { describeTribute } from '../ui/Tribute'
import { TransferQueue } from './TransferQueue'
// 联机客户端游戏会话：接收服务端状态，发送玩家操作，驱动渲染。

import { OnlineReturn } from './OnlineReturn'
import { presentPlay, presentTransfer } from './presentPlay'
import { compareHints } from './hintOrder'
import { resultForSeat, type RoundResult } from '../ui/Result'
import { loadPrefs } from './prefs'
import { comboKey, comboText } from '../ui/combination'
import { type Card, type NormalRank } from '../core/cards'
import { type Seat, SEATS, teamOf } from '../core/deal'
import { getCombos, beats, isBomb, orderPlayedCards, getWildLabels, type Combo } from '../core/combos'
import { generateMoves, generateBeating, playableCardIds, type Move } from '../core/moves'
import { type ClientTransport } from '../net/ClientTransport'
import type { ServerMessage, PlayerAction, SeatPlayer, TrickPlayExport, RoundDeal } from '../net/protocol'
import { type TableView } from '../render/Table'
import { type HandView } from '../render/HandView'
import { type AvatarView } from '../render/AvatarView'
import { type RenderContext } from '../render/Renderer'
import { type Effects } from '../render/effects'
import { type AudioApi } from '../audio/audio'
import { type HudApi } from '../ui/Hud'

const SEAT_NAMES = ['你', '下家', '队友', '上家']

/** 从 card.id 重建 Card 对象（用于渲染，客户端没有完整的 Card 实例）。 */
function cardFromId(id: string): Card {
  if (id.startsWith('JOKER-')) {
    const rank = id.includes('bj') ? 'bj' as const : 'sj' as const
    return { id, suit: 'JOKER', rank }
  }
  const parts = id.split('-')
  return { id, suit: parts[0] as Card['suit'], rank: parts[1] as Card['rank'] }
}

interface TrickEntry { seat: Seat; text: string; isLead: boolean }

export interface OnlineSessionDeps {
  table: TableView
  hand: HandView
  hud: HudApi
  render: RenderContext
  effects: Effects
  audio: AudioApi
  avatars: AvatarView
}

export class OnlineSession {
  private transport: ClientTransport
  private deps: OnlineSessionDeps
  private localSeat!: Seat
  private level!: NormalRank
  private levels!: [NormalRank, NormalRank]
  private hand: Card[] = []
  private handCounts: number[] = [27, 27, 27, 27]
  private table: Combo | null = null
  private current: Seat | null = null
  private turnId?: string
  private pendingAction = false
  private returning?: OnlineReturn
  private readonly transfers = new TransferQueue()
  private passTimer: ReturnType<typeof setTimeout> | null = null
  private finished: Seat[] = []
  private trickLog: TrickEntry[] = []
  private hintMoves: Move[] = []
  private hintIdx = -1
  private hintSig = ''
  private seatNames: string[] = [...SEAT_NAMES]
  private aiSeats = new Set<Seat>() // 联机中由 AI 控制的座位（空座/断线接管）
  private unsub: (() => void) | null = null
  private connUnsub: (() => void) | null = null
  private stopKeyboard?: () => void

  constructor(transport: ClientTransport, deps: OnlineSessionDeps, msg: ServerMessage & ({ type: 'game_start' } | { type: 'game_sync' })) {
    this.transport = transport
    this.deps = deps

    // 只注册一次事件。换副、重连时重新载入手牌和牌桌状态。
    this.loadRound(msg)

    // 注册按钮回调
    this.deps.hud.onReturnMode?.(manual => {
      if (this.transport.connected) this.transport.send({ type: 'set_return_mode', manual })
    })
    this.deps.hud.onPlay(() => this.humanPlay())
    this.deps.hud.onPass(() => this.humanPass())
    this.deps.hud.onHint(() => this.humanHint())
    this.deps.hud.onSort(() => {
      const mode = this.deps.hand.cycleSortMode()
      this.deps.hud.message(`理牌：${mode}`)
    })
    this.deps.hud.onClear(() => this.deps.hand.clearSelection())
    this.deps.hand.onSelectionChange((_, gesture) => {
      this.refreshControls()
      if (gesture && (gesture === 'sort' || this.returning?.choosing || (this.current === this.localSeat && !this.pendingAction))) this.deps.audio.select(gesture)
    })

    // 键盘快捷键
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.target !== document.body && (e.target as HTMLElement).tagName !== 'CANVAS') return
      if (this.returning) {
        if (e.key === 'Enter') { e.preventDefault(); this.returning.submit() }
        if (e.key === 'Escape') this.deps.hand.clearSelection()
        return
      }
      if (this.finished.includes(this.localSeat)) return
      if (this.current !== this.localSeat) return
      switch (e.key) {
        case 'Enter': e.preventDefault(); this.humanPlay(); break
        case ' ': e.preventDefault(); this.humanPass(); break
        case 'h': this.humanHint(); break
        case 'Escape': this.deps.hand.clearSelection(); break
      }
    }
    window.addEventListener('keydown', onKey)
    this.stopKeyboard = () => window.removeEventListener('keydown', onKey)

    // 监听服务端消息
    this.unsub = this.transport.onMessage((m: ServerMessage) => this.handleServerMsg(m))
    // 监听连接状态变化
    this.connUnsub = this.transport.onConnectionChange((state) => {
      this.deps.hud.setConnectionState(state)
      if (state === 'connected') return
      this.clearTribute()
      this.current = null
      this.cancelPass()
      this.pendingAction = false
      this.deps.hud.setControls({ canPlay: false, canPass: false, canHint: false })
      this.deps.hud.setTurn(state === 'reconnecting' ? '正在恢复座位…' : '连接已断开，请刷新后重新加入')
    })
  }

  /** 协议始终使用绝对座位。仅在显示边界将本机转为 0、下家转为 1。 */
  private viewSeat(seat: Seat): Seat {
    return ((seat - this.localSeat + 4) % 4) as Seat
  }

  private inViewOrder<T>(values: T[]): T[] {
    return SEATS.map((s) => values[(s + this.localSeat) % 4])
  }

  private refreshSeats(seatPlayers: (SeatPlayer | null)[]): void {
    this.aiSeats.clear()
    for (const s of SEATS) {
      const sp = seatPlayers[s]
      if (!sp?.playerId) this.aiSeats.add(s)
      this.seatNames[s] = sp?.name || SEAT_NAMES[this.viewSeat(s)]
    }
    this.refreshAvatars()
  }

  private refreshAvatars(): void {
    this.deps.avatars.showAt([...this.aiSeats].map((s) => this.viewSeat(s)))
    const names = SEATS.map((s) => this.aiSeats.has(s) ? null : this.seatNames[s])
    this.deps.hud.setSeatNames(this.inViewOrder(names))
  }

  private displayLevels(levels: [NormalRank, NormalRank], banker: 0 | 1): void {
    const us = teamOf(this.localSeat)
    this.deps.hud.setLevels(levels[us], levels[1 - us], banker === us ? 0 : 1)
  }

  private displayCounts(active: Seat | null): void {
    this.deps.hud.setCounts(this.inViewOrder(this.handCounts), active === null ? -1 : this.viewSeat(active))
  }

  private showSyncedPlay(tp: TrickPlayExport): void {
    const cards = orderPlayedCards(tp.cardIds.map(cardFromId), tp.combo, this.level)
    const seat = this.viewSeat(tp.seat)
    this.deps.table.showPlay(cards, seat, undefined, getWildLabels(cards, tp.combo, this.level))
    this.trickLog.push({ seat, text: comboText(tp.combo, this.level), isLead: this.trickLog.length === 0 })
  }

  private cancelPass(): void {
    if (this.passTimer !== null) clearTimeout(this.passTimer)
    this.passTimer = null
  }

  private clearTribute(): void {
    this.deps.hud.closeTribute()
    this.returning?.stop()
    this.returning = undefined
    this.transfers.clear()
  }

  private showTransfers(transfers: NonNullable<RoundDeal['tribute']>, deal: boolean): void {
    // 双贡分两路飞行，先贡再还。只用结算后公开的花色和点数，不提前得知对手的还牌。
    const half = transfers.length / 2
    const speed = loadPrefs().speed
    transfers.forEach((transfer, i) => {
      const from = this.viewSeat(transfer.from), to = this.viewSeat(transfer.to)
      const card = { ...transfer.card, id: 'tribute-' + i } as Card
      const wait = ((deal ? 300 : 100) + (i % half) * 100 + (i < half ? 0 : 640)) / speed
      this.transfers.schedule(wait, () => presentTransfer(this.deps, from, to, card))
    })
  }

  private loadRound(msg: Extract<ServerMessage, { type: 'game_start' | 'game_sync' | 'return_prompt' }>): void {
    // 确认还贡后收到的是同一副牌。更新手牌和贡还动画，无须重复发牌。
    const deal = msg.type === 'return_prompt' || (msg.type === 'game_start' && !this.returning)
    this.cancelPass()
    this.clearTribute()
    this.deps.hud.setReturnMode?.(msg.manualReturn)
    this.current = null
    this.pendingAction = false
    this.turnId = msg.type === 'game_sync' ? msg.turnId : undefined
    this.localSeat = msg.localSeat
    this.level = msg.level
    this.levels = msg.matchLevels
    this.hand = msg.hand.map((c) => ({ id: c.id, suit: c.suit as Card['suit'], rank: c.rank as Card['rank'] }))
    this.hintSig = ''
    this.table = null
    this.finished = []
    this.trickLog = []
    this.refreshSeats(msg.seatPlayers)
    this.displayLevels(msg.matchLevels, msg.banker)
    this.deps.hud.setRoomCode(this.transport.roomCode ?? '')
    this.deps.hud.hideBanner()
    this.deps.hud.setControls({ canPlay: false, canPass: false, canHint: false })
    this.deps.table.clearAllPlays('round')
    this.deps.hand.setHand(this.hand, this.level, deal)
    this.handCounts = msg.type === 'game_sync' ? [...msg.handCounts] : msg.seatPlayers.map(sp => sp?.cardCount ?? 27)
    if (deal) {
      const progress = this.deps.table.dealFlourish()
      this.deps.audio.deal(loadPrefs().speed, progress)
    }
    const summary = msg.type === 'return_prompt' ? undefined : describeTribute(msg, this.localSeat)
    // 旧版服务端仍可能在 1.2 秒即发首出通知，应立即显示。
    const flightMs = msg.type === 'game_start' && msg.tributeInfo && msg.tribute?.length
      ? Math.min(1750, (deal ? 1580 : 1380) / loadPrefs().speed) : 0
    this.deps.hud.setTribute(summary, msg.type === 'game_start', flightMs)
    if (msg.type !== 'game_start' && msg.returnWindow) {
      const offer = msg.returnWindow
      const target = offer.to === undefined ? '' : SEAT_NAMES[this.viewSeat(offer.to)]
      this.returning = new OnlineReturn(offer, this.localSeat, this.level, target, this.hand,
        this.deps.hand, this.deps.hud, this.transport)
      this.deps.hud.setTrickLog([])
      this.displayCounts(this.returning.choosing ? this.localSeat : null)
      return
    }
    if (msg.type === 'game_start') {
      if (msg.tribute?.length) this.showTransfers(msg.tribute, deal)
      if (summary) this.deps.hud.setTurn(summary.pairs.length ? '进贡与还贡' : '抗贡')
      else {
        this.deps.hud.setTurn(deal ? '发牌中…' : '还贡完成')
        this.deps.hud.message(msg.openingNotice ?? `联机对战 · ${this.seatNames[this.localSeat]}`)
      }
    } else if (msg.type === 'game_sync') {
      this.finished = [...msg.finished]
      this.current = msg.settling ? null : msg.currentTurn
      this.table = msg.table
      if (this.table) {
        const passes = msg.trickPasses ?? []
        let nextPass = 0
        for (const [index, play] of msg.trickPlays.entries()) {
          this.showSyncedPlay(play)
          while (passes[nextPass]?.afterPlays === index + 1) {
            this.trickLog.push({ seat: this.viewSeat(passes[nextPass++].seat), text: '过', isLead: false })
          }
        }
      }
      this.deps.hud.message(summary ? '已恢复联机 · 点「记录」查看本副贡牌' : '已恢复联机')
      // 结算窗口内掉线也能看名次。恢复快照不再触发落牌、庆祝动作和胜负短乐句。
      if (msg.settling && msg.settlement && msg.finished.length === 4) {
        this.showResult(resultForSeat(msg.finished, this.seatNames, teamOf(this.localSeat),
          msg.settlement.previous, msg.settlement.match, true))
      }
      if (this.current === this.localSeat) this.onMyTurn()
      else {
        this.deps.hand.setPlayable(new Set())
        this.deps.hud.setTurn(this.current === null ? '本局结束，等待下一局'
          : this.finished.includes(this.localSeat) ? '你已完成' : `${this.seatNames[this.current]} 思考中…`)
      }
    }
    this.deps.hud.setTrickLog(this.trickLog)
    this.displayCounts(this.current)
  }

  private showResult(result: RoundResult): void {
    this.deps.hud.showBanner(result, () => this.deps.hud.message('等待下一局…'))
  }

  destroy(): void {
    this.clearTribute()
    this.cancelPass()
    this.current = null
    this.unsub?.()
    this.stopKeyboard?.()
    this.connUnsub?.()
    this.transport.disconnect()
  }

  // ── 服务端消息处理 ──
  private handleServerMsg(msg: ServerMessage): void {
    switch (msg.type) {
      case 'return_mode':
        this.deps.hud.setReturnMode?.(msg.manual)
        this.deps.hud.message(msg.manual ? '本桌下次手选，20 秒未确认自动还贡' : '本桌下次自动还最小合法牌')
        break
      case 'return_ack':
        this.returning?.confirm(msg.offerId)
        break
      case 'return_prompt':
      case 'game_start':
      case 'game_sync':
        this.loadRound(msg)
        break

      case 'turn_notify': {
        if (!SEATS.includes(msg.seat)) break // 兼容旧服在结算后发送的 -1
        if (msg.turnId !== undefined && msg.turnId === this.turnId) break
        this.turnId = msg.turnId
        this.deps.hud.closeTribute()
        this.transfers.clear()
        this.cancelPass()
        this.pendingAction = false
        this.current = msg.seat
        this.table = msg.table
        if (msg.table === null) {
          this.deps.table.clearAllPlays()
          this.trickLog = []
          this.deps.hud.setTrickLog([])
        }
        // 服务器首轮通知可能赶在低帧率手机的首张发牌动画之前。
        // 全桌都应看得到手牌，只有取得牌权的人可以操作。
        this.deps.hand.finishDeal()
        this.displayCounts(msg.seat)
        if (msg.seat === this.localSeat) {
          this.onMyTurn()
        } else {
          this.deps.hud.setTurn(`${this.seatNames[msg.seat]} 思考中…`)
          this.deps.hand.setPlayable(new Set())
          this.deps.hud.setControls({ canPlay: false, canPass: false, canHint: false })
        }
        break
      }

      case 'action_broadcast': {
        const action = msg.action
        if (action.kind === 'play') {
          this.animatePlay(action)
        } else if (action.kind === 'pass') {
          this.deps.audio.pass(this.viewSeat(action.seat))
          this.addLog(action.seat, '过', false)
          this.deps.hud.message(`${this.seatNames[action.seat]} 过`)
        }
        // 以服务端确认的动作扣牌，避免重复点击或校验不通过造成手牌数漂移。
        if (action.kind === 'play') {
          if (action.seat === this.localSeat) {
            const ids = new Set(action.cardIds)
            this.hand = this.hand.filter((c) => !ids.has(c.id))
            this.handCounts[this.localSeat] = this.hand.length
            this.deps.hand.setHand(this.hand, this.level)
          } else {
            this.handCounts[action.seat] -= action.cardIds.length
          }
        }
        this.current = null
        this.displayCounts(null)
        break
      }

      case 'round_end': {
        this.cancelPass()
        this.current = null
        this.pendingAction = false
        this.finished = msg.finished
        this.deps.hud.setTurn('本局结束')
        this.deps.hud.setControls({ canPlay: false, canPass: false, canHint: false })
        this.deps.hand.setPlayable(new Set())

        const winT = teamOf(msg.finished[0])
        const us = teamOf(this.localSeat)
        const result = resultForSeat(msg.finished, this.seatNames, us, this.levels[winT], msg.match, true)
        if (result.win) {
          this.deps.audio.win(result.over)
          this.deps.avatars.react(2)
        } else {
          this.deps.audio.lose()
          this.deps.avatars.react(1)
          this.deps.avatars.react(3)
        }
        this.showResult(result)
        break
      }

      case 'error': {
        this.returning?.reject()
        if (this.pendingAction) {
          this.pendingAction = false
          this.refreshControls()
        }
        this.deps.hud.message(`❌ ${msg.message}`)
        break
      }

      case 'player_disconnected': {
        this.aiSeats.add(msg.seat)
        this.refreshAvatars()
        this.deps.hud.message(`${msg.name} 已离线`)
        break
      }

      case 'room_joined': {
        // 断线重连：服务端返回可选 AI 空座 → 自动接管原座位，game_sync 回来恢复
        const m = msg as ServerMessage & { type: 'room_joined' }
        if (m.isMidGame && m.availableSeats?.includes(this.localSeat)) {
          this.transport.send({ type: 'select_seat', seat: this.localSeat })
        } else {
          this.transport.disconnect()
          this.deps.hud.message(m.isMidGame ? '原座位已被占用，请刷新选择新座位' : '原牌局已结束，请刷新后重新加入')
        }
        break
      }

      case 'room_update': {
        // 即使坐满后断线再连，也要同步其他三家的昵称与托管状态。
        this.refreshSeats(msg.seats.map((id, seat) => {
          const p = msg.players.find(player => player.id === id)
          return p ? { playerId: p.offline ? '' : p.id, name: p.name, cardCount: this.handCounts[seat] } : null
        }))
        if (this.current !== null && this.current !== this.localSeat && !this.finished.includes(this.localSeat)) {
          this.deps.hud.setTurn(`${this.seatNames[this.current]} 思考中…`)
        }
        break
      }

      case 'pong': break
      default: break
    }
  }

  // ── 我的回合 ──
  private onMyTurn(): void {
    this.deps.hud.setTurn('轮到你')
    const ids = this.playableIds()
    this.deps.hand.setPlayable(ids)
    this.refreshControls()

    // 跟牌时无牌可出 → 自动过
    if (this.table !== null && ids !== null && ids.size === 0) {
      this.deps.hud.message('无牌可出，自动过')
      this.passTimer = setTimeout(() => this.humanPass(), 500)
    }
  }

  private humanPlay(): void {
    if (this.returning) { this.returning.submit(); return }
    if (this.current !== this.localSeat) return
    if (this.finished.includes(this.localSeat)) return
    const sel = this.deps.hand.getSelected()
    if (sel.length === 0) { this.deps.hud.message('请先选牌'); return }
    const combo = this.pickCombo(sel)
    if (!combo) { this.deps.hud.message('这手牌不成型，或压不过桌面'); return }

    this.sendAction({ kind: 'play', seat: this.localSeat, cardIds: sel.map((c) => c.id), combo })
  }

  private humanPass(): void {
    if (this.current !== this.localSeat) return
    if (this.finished.includes(this.localSeat)) return
    if (this.table === null) { this.deps.hud.message('领牌不能过'); return }
    this.sendAction({ kind: 'pass', seat: this.localSeat })
  }

  private sendAction(action: PlayerAction): void {
    if (this.pendingAction || !this.transport.connected) return
    this.cancelPass()
    this.pendingAction = true
    this.deps.hud.setControls({ canPlay: false, canPass: false, canHint: false })
    this.transport.send({ type: 'player_action', action, turnId: this.turnId })
  }

  // ── 提示 ──
  private humanHint(): void {
    if (this.current !== this.localSeat) return
    if (this.finished.includes(this.localSeat)) return
    const moves = this.table
      ? generateBeating(this.hand, this.level, this.table)
      : generateMoves(this.hand, this.level)
    if (moves.length === 0) {
      this.hintMoves = []; this.hintSig = ''
      this.deps.hud.message('无可出，建议过牌')
      return
    }
    const sig = `${this.hand.map(c => c.id).join()}|${this.table ? comboKey(this.table) : 'lead'}`
    if (sig !== this.hintSig) {
      this.hintMoves = [...moves].sort(compareHints)
      this.hintSig = sig; this.hintIdx = -1
    }
    this.hintIdx = (this.hintIdx + 1) % this.hintMoves.length
    const mv = this.hintMoves[this.hintIdx]
    this.deps.hud.preferCombo(comboKey(mv.combo))
    this.deps.hand.select(mv.cards.map((c) => c.id))
    this.deps.hud.message(`提示 ${this.hintIdx + 1}/${this.hintMoves.length}`)
  }

  // ── 动画 ──
  private animatePlay(action: PlayerAction & { kind: 'play' }): void {
    const isLead = this.table === null
    if (isLead) this.deps.table.clearAllPlays()
    presentPlay(this.deps, action.cardIds.map(cardFromId), action.combo, this.level, this.viewSeat(action.seat))
    this.addLog(action.seat, comboText(action.combo, this.level), isLead)
    this.deps.hud.message(`${this.seatNames[action.seat]} 出牌`)
  }

  private addLog(seat: Seat, text: string, isLead: boolean): void {
    this.trickLog.push({ seat: this.viewSeat(seat), text, isLead })
    this.deps.hud.setTrickLog(this.trickLog)
  }

  // ── 工具 ──
  private pickCombo(sel: Card[]): Combo | null {
    const legal = getCombos(sel, this.level).filter((c) => this.table === null || beats(c, this.table))
    legal.sort((a, b) => Number(isBomb(a)) - Number(isBomb(b)) || a.rank - b.rank)
    const choice = this.deps.hud.chooseCombo(
      sel.map(c => c.id).sort().join('|'),
      legal.map(c => ({ key: comboKey(c), text: comboText(c, this.level) })),
    )
    return legal.find(c => comboKey(c) === choice) ?? null
  }

  private playableIds(): Set<string> | null {
    if (this.table === null) return null
    return playableCardIds(this.hand, this.level, this.table)
  }

  private refreshControls(): void {
    if (this.returning) { this.returning.refresh(); return }
    if (this.pendingAction || this.current !== this.localSeat) return
    if (this.finished.includes(this.localSeat)) return
    const sel = this.deps.hand.getSelected()
    this.deps.hud.setControls({
      canPlay: sel.length > 0 && this.pickCombo(sel) !== null,
      canPass: this.table !== null,
      canHint: true,
    })
  }
}
