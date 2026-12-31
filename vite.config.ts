import { defineConfig, type Plugin } from 'vite'
import { WebSocketServer } from 'ws'
import { attachGameServer } from './server/socket'
import { serveMobileAsset } from './server/prod'

// 开发环境独立 WS 端口，与生产同端口入口使用相同的协议处理程序。
function wsServerPlugin(): Plugin {
  let closeSocket: (() => Promise<void>) | undefined
  return {
    name: 'ws-server',
    configureServer(server) {
      // 开发与生产入口共用同一组兼容地址，不经过 SPA 的首页回退。
      server.middlewares.use((req, res, next) => {
        const response = serveMobileAsset(req, res, server.config.publicDir)
        if (response) void response.catch(next)
        else next()
      })
      // Vite 重启时先创建新配置、再关闭旧服务。等新 HTTP 端口开始监听后再占用 8787。
      const http = server.httpServer
      http?.once('listening', () => {
        const wss = new WebSocketServer({ host: '127.0.0.1', port: 8787, maxPayload: 16384 })
        attachGameServer(wss)
        let closing: Promise<void> | undefined
        const close = () => closing ??= new Promise<void>(resolve => {
          for (const ws of wss.clients) ws.terminate()
          wss.close(() => resolve())
        })
        closeSocket = close
        http.once('close', close)
        wss.on('error', err => {
          server.config.logger.error(`本地联机端口 8787 不可用：${err.message}`)
          void close()
        })
      })
    },
    async closeBundle() { await closeSocket?.() },
  }
}

export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1', port: 5173,
    // 验收副本及临时输出可能含独立的 tsconfig，避免在本机对局途中触发全页刷新。
    watch: { ignored: ['**/.deploy/**'] },
  },
  plugins: [wsServerPlugin()],
  build: {
    target: ['es2020', 'chrome87', 'safari15'],
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'vendor-three'
        },
      },
    },
  },
})
