// 独立 WebSocket 开发入口。生产环境使用 prod.ts 的同端口服务。
import { WebSocketServer } from 'ws'
import { attachGameServer } from './socket.js'

const port = parseInt(process.env.PORT ?? '8787', 10)
const wss = new WebSocketServer({ host: '127.0.0.1', port, maxPayload: 16384 })
attachGameServer(wss)
wss.on('listening', () => console.log(`掼蛋联机服务 ws://127.0.0.1:${port}`))

function shutdown(): void {
  for (const ws of wss.clients) ws.terminate()
  wss.close()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
