import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { RoomManager } from './room'
import { createProductionServer } from './prod'
import { tracks } from '../src/audio/tracks'

describe.each(Object.values(tracks))('生产 HTTP 服务的移动端音乐请求 $title', ({file: song}) => {
  // 直接读 Vite 构建时原样复制的资源，测试不依赖已有的 dist。
  const root = fileURLToPath(new URL('../public/', import.meta.url))
  const path = '/audio/' + song
  const server = createProductionServer(root)
  let url: string
  let file: Buffer

  beforeAll(async () => {
    file = await readFile(join(root, path))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('本地服务未监听')
    url = `http://127.0.0.1:${address.port}${path}?v=1`
  })

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  it('GET 整首返回 200，内容与静态文件完全一致', async () => {
    const res = await fetch(url)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('audio/mpeg')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('content-length')).toBe(String(file.length))
    expect(res.headers.get('content-range')).toBeNull()
    expect(Buffer.from(await res.arrayBuffer()).equals(file)).toBe(true)
  })

  it('HEAD 返回全长、支持字节范围且无正文', async () => {
    const res = await fetch(url, { method: 'HEAD' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('audio/mpeg')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('content-length')).toBe(String(file.length))
    expect((await res.arrayBuffer()).byteLength).toBe(0)
  })

  it.each(['0-1', '123-500', '321-', '-128', '550-999999999'])('GET bytes=%s 返回 206，首尾均含在内', async (range) => {
    const [a, b] = range.split('-')
    const start = a ? Number(a) : file.length - Number(b)
    const end = a && b ? Math.min(Number(b), file.length - 1) : file.length - 1
    const res = await fetch(url, { headers: { Range: 'bytes=' + range } })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-type')).toBe('audio/mpeg')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('content-range')).toBe(`bytes ${start}-${end}/${file.length}`)
    expect(res.headers.get('content-length')).toBe(String(end - start + 1))
    expect(Buffer.from(await res.arrayBuffer()).equals(file.subarray(start, end + 1))).toBe(true)
  })

  it.each(['999999999-', '42-9', '-0'])('GET bytes=%s 返回 416 和文件总长', async (range) => {
    const res = await fetch(url, { headers: { Range: 'bytes=' + range } })
    expect(res.status).toBe(416)
    expect(res.headers.get('content-range')).toBe(`bytes */${file.length}`)
    expect((await res.arrayBuffer()).byteLength).toBe(0)
  })

  it('缺失的音频返回 404 而非单页应用的 HTML', async () => {
    const res = await fetch(new URL('/audio/missing.mp3', url))
    expect(res.status).toBe(404)
  })
})

describe('本机生产入口的大体积美术与拟音文件', () => {
  const root = fileURLToPath(new URL('../public/', import.meta.url))
  const server = createProductionServer(root)
  let url: string
  beforeAll(async () => {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('本地服务未监听')
    url = 'http://127.0.0.1:' + address.port
  })
  afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())) })

  it.each([
    ['guardians', 'models/guardians.glb'],
    ['teahouse-foley', 'audio/teahouse-foley.wav'],
    ['misty-bridge-mobile', 'audio/misty-bridge-mobile.mp3'],
    ['night-table-mobile', 'audio/night-table-mobile.mp3'],
  ])('兼容入口 %s 返回完整原件，绕开压缩和媒体缓存', async (key, original) => {
    const target = url + '/compat/' + key + '.bin?retry=1'
    const file = await readFile(join(root, original))
    const res = await fetch(target, { headers: { 'Accept-Encoding': 'br' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/octet-stream')
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(res.headers.get('content-length')).toBe(String(file.length))
    expect(Buffer.from(await res.arrayBuffer()).equals(file)).toBe(true)
    const part = await fetch(target, { headers: { Range: 'bytes=0-39' } })
    expect(part.status).toBe(206)
    expect(Buffer.from(await part.arrayBuffer()).equals(file.subarray(0,40))).toBe(true)
  })

  it('未列出的兼容入口不可访问其他资源', async () => {
    expect((await fetch(url + '/compat/rain.bin')).status).toBe(404)
  })

  it.each([
    ['models/guardians.glb','model/gltf-binary'],
    ['models/guardians-detail.glb','model/gltf-binary'],
    ['audio/teahouse-foley.wav','audio/wav'],
    ['art/teahouse-light.bin','application/octet-stream'],
    ['art/pavilion.webp','image/webp'],
    ['audio/rain.mp3','audio/mpeg'],
  ])('%s 可以校验版本，未更新时不重传，过时校验值必须取到当前文件', async (path, type) => {
    const target = url + '/' + path
    const file = await readFile(join(root,path))
    const head = await fetch(target, {method:'HEAD'})
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe(type)
    expect(head.headers.get('content-length')).toBe(String(file.byteLength))
    expect(head.headers.get('cache-control')).toContain('no-cache')
    expect((await head.arrayBuffer()).byteLength).toBe(0)
    const tag = head.headers.get('etag')!
    const modified = head.headers.get('last-modified')!
    expect(tag).toBeTruthy()
    expect(modified).toBeTruthy()
    const same = await fetch(target, {headers:{'If-None-Match':'"old", ' + tag}})
    expect(same.status).toBe(304)
    expect(same.headers.get('etag')).toBe(tag)
    expect((await same.arrayBuffer()).byteLength).toBe(0)
    const cached = await fetch(target, {headers:{'If-Modified-Since':modified}})
    expect(cached.status).toBe(304)
    const current = await fetch(target, {headers:{'If-None-Match':'"old"', 'If-Modified-Since':modified}})
    expect(current.status).toBe(200)
    expect(Buffer.from(await current.arrayBuffer()).equals(file)).toBe(true)
    const partial = await fetch(target, {headers:{Range:'bytes=127-326', 'If-Range':modified}})
    expect(partial.status).toBe(206)
    expect(Buffer.from(await partial.arrayBuffer()).equals(file.subarray(127,327))).toBe(true)
    const stale = await fetch(target, {headers:{Range:'bytes=127-326', 'If-Range':'"old"'}})
    expect(stale.status).toBe(200)
    expect(Buffer.from(await stale.arrayBuffer()).equals(file)).toBe(true)
  })
  it.each(['glb','wav','mp3','bin','webp'])('缺失的 %s 一律返回 404', async ext => {
    const response = await fetch(url + '/missing.' + ext)
    expect(response.status).toBe(404)
    expect((await response.arrayBuffer()).byteLength).toBe(0)
  })
})

it.each([0,4])('关闭生产入口同时释放心跳、%i 个连接和房间', async count => {
  const dispose = vi.spyOn(RoomManager.prototype,'dispose')
  const server = createProductionServer()
  const peers: WebSocket[] = []
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('本机端口不可用')
    for (let i=0; i<count; i++) peers.push(new WebSocket('ws://127.0.0.1:' + addr.port))
    await Promise.all(peers.map(socket => once(socket, 'open')))
    if (peers.length) {
      const created = once(peers[0],'message')
      peers[0].send(JSON.stringify({type:'create_room', playerName:'甲', resumable:true}))
      expect(JSON.parse(String((await created)[0])).type).toBe('room_created')
    }
    const closed = peers.map(socket => once(socket,'close'))
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()))
    await Promise.all(closed)
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1))
    expect(peers.every(p => p.readyState === WebSocket.CLOSED)).toBe(true)
  } finally {
    for (const p of peers) p.terminate()
    if (server.listening) server.close()
    dispose.mockRestore()
  }
})
