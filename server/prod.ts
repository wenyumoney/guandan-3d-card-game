// 掼蛋 3D 卡牌 — 生产服务器
// 单端口：HTTP 静态文件 + WebSocket 游戏通信
// 启动：npm start

import { Server, type RequestListener, type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { join, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WebSocketServer } from 'ws'
import { homedir } from 'node:os'
import { openRoomStore, type RoomStore } from './room-store.js'
import { attachGameServer } from './socket.js'

const PORT = parseInt(process.env.PORT ?? '8787', 10)
const DIST = join(fileURLToPath(import.meta.url), '../../dist')

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
}

// 支持移动播放器的单段、开放尾端和后缀请求。多段及未知单位按完整资源响应。
function assetRange(header: string | undefined, size: number) {
  if (!header || !/^bytes=/i.test(header) || header.includes(',')) return undefined
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!parts || (!parts[1] && !parts[2])) return null
  const start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]))
  const end = parts[1] && parts[2] ? Math.min(Number(parts[2]), size - 1) : size - 1
  return start > end ? null : { start, end }
}

const compressible = new Set(['.glb', '.js', '.css'])
const assets = new Set([...compressible, '.wav', '.mp3', '.webp', '.bin'])

// 客户端明确支持 Brotli 才启用。没有压缩副本的旧构建也可直接使用。
function acceptsBrotli(header = '') {
  return header.split(',').some(part => {
    const match = /^br(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(part.trim())
    return !!match && (match[1] === undefined || Number(match[1]) > 0)
  })
}

async function serveAsset(req: IncomingMessage, res: ServerResponse, filename: string, extension: string): Promise<void> {
  const file = await stat(filename).catch(() => null)
  if (!file?.isFile()) {
    res.writeHead(404)
    res.end()
    return
  }

  const modified = file.mtime.toUTCString()
  // 同一路径的原件与压缩副本内容等价，使用相同的弱校验值。续传始终按原件的字节位置读取。
  const vary = compressible.has(extension)
  if (vary) res.setHeader('Vary', 'Accept-Encoding')
  const packed = vary && !req.headers.range && acceptsBrotli(req.headers['accept-encoding'])
    ? await stat(filename + '.br').catch(() => null) : null
  const compressed = packed && packed.isFile() && packed.mtimeMs >= file.mtimeMs && packed.size < file.size ? packed : undefined
  if (compressed) res.setHeader('Content-Encoding', 'br')
  const tag = '"' + file.size.toString(36) + '-' + file.mtimeMs.toString(36) + '"'
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('ETag', 'W/' + tag)
  res.setHeader('Last-Modified', modified)
  res.setHeader('Accept-Ranges', compressed ? 'none' : 'bytes')
  const tags = req.headers['if-none-match']
  const fresh = tags !== undefined
    ? tags.trim() === '*' || tags.split(',').some(t => t.trim().replace(/^W\//, '') === tag)
    : req.headers['if-modified-since'] === modified
  if (fresh && (req.method === 'GET' || req.method === 'HEAD')) {
    res.writeHead(304)
    res.end()
    return
  }
  // 弱 ETag 只用于整文件校验。分段续传只接受匹配的修改时间。
  const ifRange = req.headers['if-range']
  const header = req.method === 'GET' && (!ifRange || ifRange === modified) ? req.headers.range : undefined
  const range = assetRange(header, file.size)
  res.setHeader('Content-Type', MIME[extension])
  if (range === null) {
    res.writeHead(416, { 'Content-Range': `bytes */${file.size}`, 'Content-Length': 0 })
    res.end()
    return
  }
  if (range) res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`)
  const size = compressed?.size ?? file.size
  res.writeHead(range ? 206 : 200, { 'Content-Length': range ? range.end - range.start + 1 : size })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  // 请求方切换进度后会主动取消旧请求，pipeline 同步释放对应的文件流。
  try { await pipeline(createReadStream(compressed ? filename + '.br' : filename, range), res) }
  catch { res.destroy() }
}

// 仅在移动端常规加载失败后使用。独立地址和 MIME 避免重用残缺的媒体缓存，
// 以原始字节读取同一份文件，不额外复制模型、音乐或音效库。
const compatibilityFiles = new Map([
  ['/compat/guardians.bin', 'models/guardians.glb'],
  ['/compat/teahouse-foley.bin', 'audio/teahouse-foley.wav'],
  ['/compat/misty-bridge-mobile.bin', 'audio/misty-bridge-mobile.mp3'],
  ['/compat/night-table-mobile.bin', 'audio/night-table-mobile.mp3'],
])

export function serveMobileAsset(req: IncomingMessage, res: ServerResponse, directory: string) {
  const file = compatibilityFiles.get((req.url ?? '').split('?')[0])
  if (file) return serveAsset(req, res, join(directory, file), '.bin')
}

// 升级后的套接字由 ws 管理。只关 HTTP 会让心跳定时器和房间留在进程里。
class TableServer extends Server {
  private readonly sockets = new WebSocketServer({ server: this, maxPayload: 16384 })
  private stopping = false

  private readonly rooms: ReturnType<typeof attachGameServer>

  constructor(handler: RequestListener, store?: RoomStore) {
    super(handler)
    this.rooms = attachGameServer(this.sockets, store)
  }

  override close(done?: (err?: Error) => void): this {
    if (!this.stopping) {
      this.stopping = true
      this.rooms.prepareShutdown()
      this.sockets.close()
      for (const socket of this.sockets.clients) socket.terminate()
    }
    return super.close(done)
  }
}

export function createProductionServer(directory = DIST, stateDir?: string) {
  return new TableServer(async (req, res) => {
    let path = (req.url ?? '/').split('?')[0]
    if (path === '/') path = '/index.html'
    if (path.includes('\\') || path.split('/').includes('..')) {
      res.writeHead(400)
      res.end('Invalid path')
      return
    }

    const mobile = serveMobileAsset(req, res, directory)
    if (mobile) return mobile
    const filename = join(directory, path)
    const extension = extname(path).toLowerCase()
    if (assets.has(extension)) return serveAsset(req, res, filename, extension)
    try {
      const file = await readFile(filename)
      res.writeHead(200, { 'Content-Type': MIME[extension] ?? 'application/octet-stream' })
      res.end(file)
    } catch {
      // SPA fallback
      try {
        const index = await readFile(join(directory, 'index.html'))
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(index)
      } catch {
        res.writeHead(500)
        res.end('Server error')
      }
    }
  }, stateDir ? openRoomStore(stateDir, directory) : undefined)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.GUANDAN_HOST ?? '0.0.0.0'
  // 生产数据独立于工作树，换版时不会覆盖。临时端口的本机探针默认不写档。
  const stateDir = process.env.GUANDAN_STATE_DIR ||
    (PORT ? join(homedir(), '.local', 'state', 'guandan3d', String(PORT)) : undefined)
  const server = createProductionServer(DIST, stateDir)
  const shutdown = () => { server.close() }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  server.listen(PORT, host, () => {
    const address = server.address()
    const port = address && typeof address !== 'string' ? address.port : PORT
    console.log(`🀄 掼蛋联机服务器 → http://${host}:${port}`)
    console.log(`   静态文件: ${DIST}`)
  })
}
