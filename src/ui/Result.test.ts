import { describe, expect, it } from 'vitest'
import { type MatchState, initMatch, applyRoundResult } from '../core/scoring'
import { resultForSeat } from './Result'

const names = ['石榴','春笋','翠竹','秋叶']

describe('单机和联机的结算单', () => {
  it('从玩家方位显示名次和双方级数，不把末游同队误判为双下', () => {
    const match = applyRoundResult(initMatch(),[1,0,2,3])
    const view = resultForSeat([1,0,2,3],names,1,'2',match,true)
    expect(view).toMatchObject({
      win:true, double:false, over:false, advance:'升 1 级', levels:['3','2'],
      heading:'你方获胜', order:['春笋','石榴','翠竹','秋叶'], tribute:'下副预计由 秋叶 向 春笋 进贡',
    })
  })
  it('双下仅列已走完的两人，升至 A 后仍需过 A', () => {
    const before: MatchState = {...initMatch(), levels:['K','4']}
    const state = applyRoundResult(before,[0,2,1,3])
    const view = resultForSeat([0,2,1,3],names,1,'K',state,true)
    expect(view).toMatchObject({
      double:true, win:false, over:false, order:['石榴','翠竹'], levels:['4','A'],advance:'升 1 级',
    })
    expect(view.tribute).toContain('春笋、秋叶')
  })
  it('己方打 A 时抢到头游但队友末游，提示下副打 A', () => {
    const before: MatchState = {...initMatch(),levels:['A','4']}
    const state = applyRoundResult(before,[0,1,3,2])
    expect(resultForSeat([0,1,3,2],names,0,'A',state,false)).toMatchObject({
      win:true, over:false, heading:'你方获胜', advance:'下副打 A',
    })
  })
  it('过 A 后不预告进贡', () => {
    const before: MatchState = {...initMatch(1),levels:['J','A']}
    const state = applyRoundResult(before,[1,0,3,2])
    for (const team of [0,1] as const) {
      expect(resultForSeat([1,0,3,2],names,team,'A',state,true)).toMatchObject({
        win:team === 1, over:true, heading:team ? '你方过 A' : '对方过 A',
        tribute:'新一场从 2 开始', advance:'赢下整场',
      })
    }
  })
})
