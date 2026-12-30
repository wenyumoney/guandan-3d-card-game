import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameSession, type SessionDeps } from './GameSession'
import type { Card } from '../core/cards'
import { prepareRound } from '../core/scoring'

describe('单机还贡', () => {
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('只能选原手牌中的合法牌，确认还贡后再从进贡者开始出牌', () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { addEventListener: vi.fn(), setTimeout, setInterval })
    let selected: Card[] = []
    let play!: () => void
    let selectionChange!: () => void
    const hand = {
      setHand: vi.fn(), setPlayable: vi.fn(), finishDeal: vi.fn(), getSelected: () => selected,
      clearSelection: () => { selected = []; selectionChange() },
      onSelectionChange: (cb: typeof selectionChange) => { selectionChange = cb },
    }
    const hud = {
      onPlay: (cb: typeof play) => { play = cb },
      onPass: vi.fn(), onHint: vi.fn(), onSort: vi.fn(), onClear: vi.fn(), onDifficulty: vi.fn(),
      setCounts: vi.fn(), setLevels: vi.fn(), setActiveDifficulty: vi.fn(), setTurn: vi.fn(),
      setTrickLog: vi.fn(), hideBanner: vi.fn(), message: vi.fn(), setControls: vi.fn(),
    }
    const deps = {
      hud, hand, seed: 5, level: '3', audio: { play: vi.fn(), deal: vi.fn(), transfer: vi.fn(), land: vi.fn(), select: vi.fn() },
      table: { clearAllPlays: vi.fn(), dealFlourish: vi.fn(), tributeFly: vi.fn(), shownCards: () => 0 },
    }
    const session = new GameSession(deps as unknown as SessionDeps)
    // 模拟上一副玩家头游、对家下游的结算状态。
    Object.assign(session, { lastFinished: [0, 1, 3, 2], match: {
      levels: ['3', '2'], banker: 0, aFails: [0, 0], winner: null,
    } })
    session.start()
    vi.advanceTimersByTime(1500)
    const prepared = prepareRound(5, '3', [0, 1, 3, 2], 0)
    const choices = prepared.pending!.choices
    expect(session.getState()).toMatchObject({ phase: 'return', counts: [28, 27, 26, 27] })
    expect(hand.finishDeal).toHaveBeenCalledOnce()
    expect(hand.setPlayable).toHaveBeenLastCalledWith(new Set(choices.map((c) => c.id)))
    selected = [prepared.tribute!.transfers[0].card]
    selectionChange()
    expect(hud.setControls.mock.lastCall![0].canPlay).toBe(false)
    play()
    expect(session.getState()).toMatchObject({ phase: 'return' })
    selected = [choices[0]]
    selectionChange()
    expect(hud.setControls.mock.lastCall![0].canPlay).toBe(true)
    play()
    expect(session.getState()).toMatchObject({ phase: 'play', current: 2, counts: [27, 27, 27, 27] })
    expect(deps.table.tributeFly).toHaveBeenLastCalledWith(0, 2, choices[0], expect.any(Function), expect.any(Function))
    const [, , , onLand, onAir] = deps.table.tributeFly.mock.lastCall!
    expect(deps.audio.transfer).not.toHaveBeenCalled()
    onAir(1.5)
    expect(deps.audio.transfer).toHaveBeenCalledWith(0, 2, 1.5)
    expect(deps.audio.land).not.toHaveBeenCalled()
    onLand()
    expect(deps.audio.land).toHaveBeenCalledWith(2, 1)
  })
})
