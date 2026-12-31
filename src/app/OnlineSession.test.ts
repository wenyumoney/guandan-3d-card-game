import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OnlineSession, type OnlineSessionDeps } from './OnlineSession'
import type { ClientTransport } from '../net/ClientTransport'
import type { ServerMessage } from '../net/protocol'
import type { Seat } from '../core/deal'

const start = (seat: Seat): Extract<ServerMessage, { type: 'game_start' }> => ({
  type: 'game_start', seed: 0, level: '6', matchLevels: ['3', '6'], banker: 1, localSeat: seat,
  hand: [{ id: 'D-4-0', rank: '4', suit: 'D' }],
  seatPlayers: ['南', '东', '北', '西'].map((name, i) => ({ name, playerId: String(i), cardCount: 27 })),
})

function sessionAt(localSeat: Seat) {
  let receive!: (msg: ServerMessage) => void
  let play!: () => void
  const transport = {
    onMessage: (cb: typeof receive) => { receive = cb },
    onConnectionChange: vi.fn(), send: vi.fn(), connected: true, roomCode: '1234',
  }
  const hud = {
    onPlay: (cb: typeof play) => { play = cb },
    onPass: vi.fn(), onHint: vi.fn(), onSort: vi.fn(), onClear: vi.fn(), setTurn: vi.fn(),
    setCounts: vi.fn(), setLevels: vi.fn(), setSeatNames: vi.fn(), setRoomCode: vi.fn(),
    setTrickLog: vi.fn(), setTribute: vi.fn(), closeTribute: vi.fn(), hideBanner: vi.fn(), showBanner: vi.fn(), message: vi.fn(),
    setControls: vi.fn(), chooseCombo: (_: string, choices: { key: string }[]) => choices[0]?.key,
  }
  const hand = {
    setHand: vi.fn(), setPlayable: vi.fn(), finishDeal: vi.fn(), onSelectionChange: vi.fn(),
    getSelected: () => start(localSeat).hand,
  }
  const table = { clearAllPlays: vi.fn(), dealFlourish: vi.fn(), showPlay: vi.fn() }
  const deps = {
    hud, hand, table, avatars: { showAt: vi.fn(), react: vi.fn(), watchPlay:vi.fn() }, audio: { play: vi.fn(), select: vi.fn(), deal: vi.fn(), land: vi.fn(), pass: vi.fn(), lose: vi.fn(), win: vi.fn() },
    effects: { wild: vi.fn() },
  }
  new OnlineSession(transport as unknown as ClientTransport, deps as unknown as OnlineSessionDeps, start(localSeat))
  return { ...deps, transport, play, receive }
}

describe('联机相对视角与服务端确认', () => {
  beforeEach(() => { vi.stubGlobal('window', { addEventListener: vi.fn() }) })
  afterEach(() => { vi.unstubAllGlobals() })

  it.each([0, 1, 2, 3] as Seat[])('座位 %i 始终在下方，桌面、计数、级别、重连记录都从本机看', (seat) => {
    const { hud, table, avatars, audio, receive } = sessionAt(seat)
    const view = [0, 1, 2, 3].map((i) => (seat + i) % 4)
    expect(hud.setSeatNames).toHaveBeenCalledWith(view.map((s) => '南东北西'[s]))
    if (seat % 2) expect(hud.setLevels).toHaveBeenCalledWith('6', '3', 0)
    else expect(hud.setLevels).toHaveBeenCalledWith('3', '6', 1)
    const combo = { type: 'single' as const, rank: 3, length: 1 }
    const sync: Extract<ServerMessage, { type: 'game_sync' }> = {
      ...start(seat), type: 'game_sync', playerId: String(seat), roomCode: '1234',
      table: combo, handCounts: [11, 12, 13, 14], currentTurn: view[3] as Seat, finished: [],
      trickPlays: [{ seat: view[2] as Seat, combo, cardIds: ['C-3-1'] }],
    }
    receive(sync)
    expect(table.showPlay.mock.lastCall![1]).toBe(2)
    expect(table.showPlay.mock.lastCall![2]).toBeUndefined()
    expect(avatars.watchPlay).not.toHaveBeenCalled()
    expect(audio.land).not.toHaveBeenCalled()
    expect(hud.setCounts).toHaveBeenLastCalledWith(view.map((s) => 11 + s), 3)
    expect(hud.setTrickLog.mock.lastCall![0][0].seat).toBe(2)
    receive({ ...sync, settling: true, currentTurn: seat })
    expect(hud.setTurn).toHaveBeenLastCalledWith('本局结束，等待下一局')
    expect(hud.setControls).toHaveBeenLastCalledWith({ canPlay: false, canPass: false, canHint: false })
  })

  it('重连还原当前一墩中穿插在出牌之间的过牌记录，不重放过牌音效', () => {
    const { hud, audio, receive } = sessionAt(3)
    const lead = { type: 'single', rank: 3, length: 1 } as const
    const follow = { type: 'single', rank: 7, length: 1 } as const
    const sync = {
      ...start(3), type: 'game_sync', playerId: '3', roomCode: '1234', currentTurn: 0,
      table: follow, handCounts: [26, 27, 26, 27], finished: [],
      trickPlays: [
        { seat: 0, combo: lead, cardIds: ['C-3-1'] },
        { seat: 2, combo: follow, cardIds: ['H-7-1'] },
      ],
      trickPasses: [{ seat: 1, afterPlays: 1 }, { seat: 3, afterPlays: 2 }],
    } satisfies Extract<ServerMessage, { type: 'game_sync' }>
    receive(sync)
    expect(hud.setTrickLog.mock.lastCall![0].map(({ seat, text, isLead }: { seat: Seat; text: string; isLead: boolean }) =>
      [seat, text === '过', isLead])).toEqual([[1, false, true], [2, true, false], [3, false, false], [0, true, false]])
    expect(audio.pass).not.toHaveBeenCalled()
  })

  it('结算窗口重连从快照恢复胜负和名次，获胜提示音与茶宠动作各触发一次', () => {
    const { hud, avatars, audio, receive } = sessionAt(1)
    const finished: Seat[] = [3,0,1,2]
    const settled: Extract<ServerMessage, { type: 'round_end' }> = {
      type:'round_end', finished, match:{levels:['3','8'], banker:1, aFails:[0,0], winner:null}, tributePreview:'下局由末游向头游进贡',
    }
    receive(settled)
    const first = hud.showBanner.mock.lastCall![0]
    expect(first).toMatchObject({ win:true, previous:'6', advance:'升 2 级', levels:['8','3'], order:['西','南','东','北'] })
    receive({
      ...start(1), type:'game_sync', roomCode:'1234', playerId:'1', table:null,
      handCounts:[0,0,7,0], currentTurn:1, finished, trickPlays:[], hand:[],
      matchLevels:settled.match.levels, settling:true, settlement:{previous:'6',match:settled.match},
    })
    expect(hud.showBanner).toHaveBeenCalledTimes(2)
    expect(hud.showBanner.mock.lastCall![0]).toEqual(first)
    expect(avatars.react).toHaveBeenCalledTimes(1)
    expect(audio.win).toHaveBeenCalledTimes(1)
    expect(audio.lose).not.toHaveBeenCalled()
    expect(audio.deal).toHaveBeenCalledTimes(1)
    expect(hud.setControls).toHaveBeenLastCalledWith({canPlay:false, canPass:false, canHint:false})
  })

  it('其他人先出也要在首轮通知时亮出手牌，不提前开放本家出牌', () => {
    const { hand, hud, transport, play, receive } = sessionAt(1)
    receive({ type: 'turn_notify', seat: 2, table: null })
    expect(hand.finishDeal).toHaveBeenCalledOnce()
    expect(hand.setPlayable).toHaveBeenLastCalledWith(new Set())
    expect(hud.setControls).toHaveBeenLastCalledWith({ canPlay: false, canPass: false, canHint: false })
    play()
    expect(transport.send).not.toHaveBeenCalled()
  })

  it('同一牌权通知重复到达不解除待确认状态', () => {
    const { transport, play, receive } = sessionAt(3)
    const turn = { type: 'turn_notify', seat: 3, table: null, turnId: 'round-a-turn-1' } as const
    receive(turn)
    play()
    receive(turn)
    play()
    expect(transport.send).toHaveBeenCalledOnce()
    expect(transport.send.mock.lastCall![0]).toMatchObject({ turnId: turn.turnId })
  })

  it('等待首出时不能抢先发牌，重复操作只发送一次，被拒不扣牌，广播确认才扣牌', () => {
    const { transport, hand, table, hud, avatars, audio, play, receive } = sessionAt(3)
    play()
    expect(transport.send).not.toHaveBeenCalled()
    expect(hand.finishDeal).not.toHaveBeenCalled()
    receive({ type: 'turn_notify', seat: 3, table: null })
    expect(hand.finishDeal).toHaveBeenCalledOnce()
    play()
    play()
    expect(transport.send).toHaveBeenCalledTimes(1)
    receive({ type: 'error', message: '无效手牌' })
    expect(hand.setHand).toHaveBeenCalledTimes(1)
    play()
    expect(transport.send).toHaveBeenCalledTimes(2)
    const action = transport.send.mock.lastCall![0].action
    expect(action).toMatchObject({ kind: 'play', seat: 3, cardIds: ['D-4-0'] })
    receive({ type: 'action_broadcast', action })
    expect(hand.setHand).toHaveBeenLastCalledWith([], '6')
    expect(table.showPlay.mock.lastCall![1]).toBe(0)
    expect(avatars.watchPlay).not.toHaveBeenCalled()
    const onLand = table.showPlay.mock.lastCall![2]
    onLand()
    expect(avatars.watchPlay).toHaveBeenCalledWith(0,1,0)
    expect(audio.land).toHaveBeenCalledWith(0,1)
    expect(hud.setCounts).toHaveBeenLastCalledWith([0, 27, 27, 27], -1)
  })
})
