import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readSeatToken, recentTable, rememberTable, savedSeat, storeSeatToken } from './SeatStorage'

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

function deviceStorage() {
  const device = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => device.get(key) ?? null,
    setItem: (key: string, val: string) => device.set(key, val),
    removeItem: (key: string) => device.delete(key),
  })
  return device
}

it('未开局不跨页保留。直接销毁原页后仍可确认回座，读取不会续期', () => {
  const device = deviceStorage()
  const now = Date.now()
  storeSeatToken('1234', 'ticket')
  expect(device.size).toBe(0)
  rememberTable('1234', now)
  data.clear()
  expect(readSeatToken('1234')).toBeUndefined()
  expect(recentTable(now + 1)).toEqual({ code: '1234', expires: now + 600000 })
  expect(savedSeat(now + 599999)?.token).toBe('ticket')
  expect(savedSeat(now + 600000)).toBeUndefined()
  expect(device.size).toBe(0)
})

it('本页优先，旧页面同房号的离桌或失效通知不会清掉新的凭证', () => {
  const device = deviceStorage()
  storeSeatToken('7890', 'first')
  rememberTable('7890')
  const first = [...data]
  data.clear()
  storeSeatToken('7890', 'second')
  rememberTable('7890')
  expect(device.size).toBe(1)
  for (const [key, value] of first) data.set(key, value)
  expect(savedSeat()?.token).toBe('first')
  storeSeatToken('7890', undefined, 'first')
  expect(savedSeat()?.token).toBe('second')
  storeSeatToken('7890', undefined, 'second')
  expect(savedSeat()).toBeUndefined()
  expect(device.size).toBe(0)
})

it('设备存储损坏、时钟异常或写满时安全降级为本页恢复', () => {
  const device = deviceStorage()
  const now = Date.now()
  const good = {code:'1122', token:'abc', expires:now+100}
  for (const bad of ['{','null',...[
    {code:1122}, {code:'bad'}, {expires:now+600001}, {expires:'9999999999999'},
    {token:''}, {token:123}, {token:'bad/token'}, {token:'x'.repeat(129)},
  ].map(v => JSON.stringify({...good,...v}))]) {
    device.set('guandan.seat.v1',bad)
    expect(savedSeat(now)).toBeUndefined()
    expect(device.size).toBe(0)
  }
  vi.stubGlobal('localStorage', {setItem: () => { throw new Error('full') }})
  storeSeatToken('1122','tab')
  rememberTable('1122',now)
  expect(savedSeat(now)?.token).toBe('tab')
})

it('会话存储受限仍能使用服务器刚确认的凭证，退出时删除', () => {
  deviceStorage()
  vi.stubGlobal('sessionStorage', undefined)
  rememberTable('2468', Date.now(), 'confirmed')
  expect(savedSeat()?.token).toBe('confirmed')
  storeSeatToken('2468', undefined, 'confirmed')
  expect(savedSeat()).toBeUndefined()
})
