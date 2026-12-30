// Vite 配置会启动同一份联机服务，避免重复占用 8787。
import { createServer } from 'vite'

const server = await createServer()
await server.listen()
server.printUrls()

const stop = (): void => { void server.close() }
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
