// 直接用 WS 客户端验证服务端协议响应
import WebSocket from 'ws'

const ws = new WebSocket('ws://127.0.0.1:8787')
const timer = setTimeout(() => { console.log('TIMEOUT: no response in 4s'); process.exit(1) }, 4000)
ws.on('open', () => {
  console.log('open')
  ws.send(JSON.stringify({ type: 'create_room', playerName: 'probe' }))
})
ws.on('message', (raw) => {
  console.log('msg:', raw.toString().slice(0, 300))
  clearTimeout(timer)
  ws.close()
  process.exit(0)
})
ws.on('error', (e) => { console.log('error:', e.message); process.exit(1) })
ws.on('close', () => console.log('closed'))
