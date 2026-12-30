import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readAudio } from './readAudio'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function stalled(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

it('请求尚未返回头部就停住时取消连接，可立即发出新请求', async () => {
  const get = vi.fn().mockImplementationOnce((_: string, init: RequestInit) => stalled(init.signal!))
    .mockImplementationOnce(() => Promise.resolve(new Response('abc')))
  vi.stubGlobal('fetch', get)
  const request = () => readAudio('rain.mp3', 30_000, response => response.arrayBuffer())
  const failed = expect(request()).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(30_000)
  await failed
  expect((await request()).byteLength).toBe(3)
  expect(get).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('拟音库持续慢速抵达不受总时长限制，半途挂起则中断', async () => {
  let signal: AbortSignal
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    signal = init.signal!
    return new Response()
  })
  const download = readAudio('fx.wav', 12_000, async (_, progress) => {
    for (let i = 0; i < 5; i++) {
      await new Promise(resolve => setTimeout(resolve, 10_000))
      progress()
    }
    return stalled(signal)
  })
  const failed = expect(download).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(61_999)
  expect(signal!.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  await failed
  expect(vi.getTimerCount()).toBe(0)
})

it('读取失败也回收计时器，避免影响后续解码和重试', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
  await expect(readAudio('missing.mp3', 30_000, async () => { throw Error('内容缺失') })).rejects.toThrow('内容缺失')
  expect(vi.getTimerCount()).toBe(0)
})
