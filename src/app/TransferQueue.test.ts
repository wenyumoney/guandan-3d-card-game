import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TransferQueue } from './TransferQueue'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('进贡过程中切后台，回桌后不积压还贡声，后续新动作正常', () => {
  const queue = new TransferQueue()
  const show = vi.fn()
  const remove = vi.spyOn(document, 'removeEventListener')
  for (const wait of [75,149,470,544]) queue.schedule(wait, show)
  vi.advanceTimersByTime(150)
  expect(show).toHaveBeenCalledTimes(2)
  Object.assign(document, { hidden: true })
  document.dispatchEvent(new Event('visibilitychange'))
  queue.schedule(75, show)
  expect(vi.getTimerCount()).toBe(0)
  Object.assign(document, { hidden: false })
  vi.advanceTimersByTime(1000)
  expect(show).toHaveBeenCalledTimes(2)
  queue.schedule(1350, show)
  vi.advanceTimersByTime(1350)
  expect(show).toHaveBeenCalledTimes(3)
  expect(remove).toHaveBeenCalledTimes(2)
})

it('新快照取消旧定时，冻结很久后恢复的回调也不会补播', () => {
  const queue = new TransferQueue()
  const show = vi.fn()
  queue.schedule(150, show)
  queue.clear()
  vi.advanceTimersByTime(1000)
  expect(show).not.toHaveBeenCalled()
  queue.schedule(150, show)
  vi.spyOn(performance, 'now').mockReturnValue(6000)
  vi.advanceTimersByTime(150)
  expect(show).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
