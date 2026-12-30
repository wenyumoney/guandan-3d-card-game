import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readSeatToken, recentTable, rememberTable, storeSeatToken } from './SeatStorage'

const data = new Map<string, string>()
beforeEach(() => {
  data.clear()
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, val: string) => data.set(key, val),
    removeItem: (key: string) => data.delete(key),
  })
})
afterEach(() => vi.unstubAllGlobals())

it('仅提示最近已上桌且仍有凭证的房间，快捷入口不包含凭证', () => {
  rememberTable('1234', 100)
  expect(recentTable(100)).toBeUndefined()
  storeSeatToken('1234', 'saved-in-tab')
  expect(recentTable(100)).toBeUndefined()
  rememberTable('1234', 100)
  expect(recentTable(200)).toEqual({ code: '1234', expires: 600100 })
  expect([...data.values()].filter(v => v.includes('saved-in-tab'))).toEqual(['saved-in-tab'])
  storeSeatToken('8341', 'other-seat')
  rememberTable('8341', 400)
  storeSeatToken('1234')
  expect(recentTable(500)).toEqual({ code: '8341', expires: 600400 })
  storeSeatToken('8341')
  expect(recentTable(500)).toBeUndefined()
})

it('只按服务器消息或离开前确认的时间更新期限，查看入口不延长时限', () => {
  storeSeatToken('1345', 'tab')
  rememberTable('1345', 1)
  expect(recentTable(90000)?.code).toBe('1345')
  rememberTable('1345', 90000)
  expect(recentTable(689999)?.code).toBe('1345')
  expect(recentTable(690000)).toBeUndefined()
  expect(recentTable(689999)).toBeUndefined()
  expect(readSeatToken('1345')).toBe('tab')
})

it('忽略不合规的记录。禁用存储时不影响当页联机', () => {
  storeSeatToken('1234', 'one')
  for (const bad of ['1234/-1','1234/Infinity','bad/2900','1234/321/extra','1234/699138','not-a-room']) {
    data.set('guandan.recentTable',bad)
    expect(recentTable(10)).toBeUndefined()
  }
  vi.stubGlobal('sessionStorage', {
    getItem: () => { throw new Error('blocked') },
    removeItem: () => { throw new Error('blocked') },
    setItem: () => { throw new Error('blocked') },
  })
  storeSeatToken('1234', 'blocked')
  expect(readSeatToken('1234')).toBeUndefined()
  rememberTable('1234')
  expect(recentTable()).toBeUndefined()
  storeSeatToken('1234')
})
