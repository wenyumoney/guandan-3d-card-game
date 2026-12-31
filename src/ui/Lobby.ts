// 联机大厅 UI：创建/加入房间、选座、等待开局。

import { ClientTransport } from '../net/ClientTransport'
import { savedSeat } from '../net/SeatStorage'
import type { PlayerInfo, ServerMessage } from '../net/protocol'
import type { Seat } from '../core/deal'

const SEAT_NAME = ['南', '东', '北', '西']
const SEAT_DESC = ['与北座搭档', '与西座搭档', '与南座搭档', '与东座搭档']

export interface LobbyOpts {
  serverUrl: string
  playerName?: string  // 预填昵称
  autoJoinRoom?: string
  resumeToken?: string  // 仅来自玩家确认的回座入口
  onStart: (transport: ClientTransport, localSeat: Seat, msg: ServerMessage & { type: 'game_start' }) => void
  onJoinGame: (transport: ClientTransport, msg: ServerMessage & { type: 'game_sync' }) => void
  onBack: () => void
  onSeated?: () => void
}

export function createLobby(root: HTMLElement, opts: LobbyOpts): void {
  const transport = new ClientTransport(opts.serverUrl)
  // dev 测试钩子：暴露传输层供断线重连测试强制掉线
  if (import.meta.env.DEV) (window as any).__TRANSPORT__ = transport
  let playerId: string | null = null
  let roomCode: string | null = null
  let midGame = false
  let confirmedSeat: Seat | null = null

  const el = document.createElement('div')
  el.id = 'lobby'
  el.innerHTML = `
    <div class="lobby-container">
      <!-- 顶部：标题 + 连接状态 -->
      <div class="lobby-head">
        <h2 class="lobby-title">联机对战</h2>
        <span class="conn-badge idle" id="lobby-conn">● 未连接</span>
      </div>

      <!-- 模式选择 -->
      <div class="lobby-mode" id="lobby-mode">
        <div class="lobby-actions">
          <button class="lobby-btn primary" id="btn-create">＋ 创建房间</button>
          <div class="lobby-join-row">
            <input type="text" id="join-code" placeholder="4 位房间码" inputmode="numeric" maxlength="4" pattern="\\d{4}" />
            <button class="lobby-btn" id="btn-join">加入</button>
          </div>
        </div>
        <div class="lobby-name-row">
          <label>昵称 <input type="text" id="player-name" placeholder="你的昵称" maxlength="8" /></label>
        </div>
        <p class="lobby-status" id="lobby-status">输入房间码或创建新房间</p>
        <button class="lobby-back" id="btn-back">← 返回</button>
      </div>

      <!-- 房间内 -->
      <div class="lobby-room" id="lobby-room" hidden>
        <div class="room-code-bar">
          <div class="room-code-label">房 间 码</div>
          <div class="room-code-big" id="room-code-display">····</div>
          <button class="lobby-copy-btn" id="btn-copy-code" title="复制邀请链接">📋 复制邀请链接</button>
        </div>
        <p class="room-code-tip">把房间码告诉朋友，或复制链接一键邀请</p>
        <div class="seat-grid">
          ${[2, 3, 0, 1].map((s) => `
            <button class="seat-slot" id="seat-${s}" data-seat="${s}">
              <span class="seat-dir">${SEAT_NAME[s]}</span>
              <span class="seat-name" id="seat-name-${s}">空位</span>
              <span class="seat-desc">${SEAT_DESC[s]}</span>
            </button>
          `).join('')}
        </div>
        <div class="lobby-player-list" id="player-list"></div>
        <button class="lobby-btn primary" id="btn-start" disabled>等待更多玩家就座…</button>
        <button class="lobby-btn" id="btn-leave">离开房间</button>
        <p class="lobby-status" id="room-status">选择座位后等待房主开始</p>
      </div>
    </div>`

  root.appendChild(el)

  // ── 元素引用 ──
  const $mode = el.querySelector('#lobby-mode')!
  const $room = el.querySelector('#lobby-room')!
  const $status = el.querySelector('#lobby-status')! as HTMLParagraphElement
  const $roomStatus = el.querySelector('#room-status')! as HTMLParagraphElement
  const $roomCodeDisplay = el.querySelector('#room-code-display')!
  const $playerList = el.querySelector('#player-list')!
  const $btnStart = el.querySelector('#btn-start')! as HTMLButtonElement
  const $nameInput = el.querySelector('#player-name')! as HTMLInputElement
  const $connBadge = el.querySelector('#lobby-conn')! as HTMLSpanElement
  const $btnCreate = el.querySelector('#btn-create')! as HTMLButtonElement
  const $btnJoin = el.querySelector('#btn-join')! as HTMLButtonElement
  const $joinCode = el.querySelector('#join-code')! as HTMLInputElement

  // 昵称持久化（localStorage），减少重复输入
  const NICK_KEY = 'guandan-nick'
  $nameInput.value = opts.playerName ?? ''
  try { $nameInput.value ||= localStorage.getItem(NICK_KEY) ?? '' } catch { /* 可禁用存储 */ }
  $nameInput.addEventListener('input', () => {
    const v = $nameInput.value.trim()
    try { localStorage.setItem(NICK_KEY, v) } catch { /* 可禁用存储 */ }
  })

  function setStatus(text: string): void {
    const target = roomCode ? $roomStatus : $status
    target.textContent = text
  }

  // ── 连接状态徽章 ──
  const CONN_TEXT: Record<string, string> = {
    idle: '● 未连接', connected: '● 已连接', reconnecting: '⟳ 重连中…', disconnected: '● 已断开',
  }
  const stopConnectionListener = transport.onConnectionChange((state) => {
    $connBadge.className = `conn-badge ${state}`
    $connBadge.textContent = CONN_TEXT[state] ?? '● 未知'
    if (state === 'disconnected' && waiting !== undefined) cancelRequest('连接已断开，请重试')
    if (state === 'reconnecting' && waiting !== undefined && !roomCode) {
      setStatus('正在重试恢复原座位与手牌…')
    }
    if (state !== 'connected' && roomCode) {
      $btnStart.disabled = true
      setStatus(state === 'reconnecting' ? '正在恢复房间与座位…' : '连接已断开，请返回后重试')
    }
  })

  // 协议回执不含请求编号。邀请、回座和手动操作共用一次请求，等回执后才能再次发送。
  let waiting: number | undefined
  const form = [$btnCreate, $btnJoin, $nameInput, $joinCode]
  function finishRequest(): void {
    if (waiting === undefined) return
    clearTimeout(waiting)
    waiting = undefined
    for (const control of form) control.disabled = false
  }

  function cancelRequest(reason: string): void {
    finishRequest()
    // 超时要隔离迟到的回执，同时释放尚未确认的新名额。原座位恢复沿用传输层的取消规则。
    transport.disconnect()
    setStatus(reason)
  }

  async function requestRoom(code?: string, resumeToken?: string): Promise<void> {
    if (waiting !== undefined || roomCode) return
    if (code !== undefined && !/^\d{4}$/.test(code)) { setStatus('请输入 4 位数字房间码'); return }
    const playerName = $nameInput.value.trim() || '玩家'
    if (code) $joinCode.value = code
    for (const control of form) control.disabled = true
    setStatus('正在连接服务器…')
    const timer = window.setTimeout(() => cancelRequest('等待房间超时，请重试'), 15_000)
    waiting = timer
    try {
      await transport.connect()
      if (waiting !== timer) return
      transport.setPlayerName(playerName)
      transport.enableVisibilityReconnect()
      if (resumeToken) {
        const seat = savedSeat()
        if (seat?.code !== code || seat?.token !== resumeToken) {
          cancelRequest('回座信息已失效或变更，请返回首页重试')
          return
        }
      }
      setStatus(resumeToken ? '正在恢复原座位与手牌…' : code ? '正在加入房间…' : '正在创建房间…')
      transport.send(code ? { type: 'join_room', roomCode: code, playerName, resumeToken } : { type: 'create_room', playerName })
    } catch {
      if (waiting === timer) cancelRequest('无法连接服务器，请重试')
    }
  }

  // ── 消息处理 ──
  const unsub = transport.onMessage((msg: ServerMessage) => {
    switch (msg.type) {
      case 'room_created': {
        finishRequest()
        playerId = msg.playerId
        roomCode = msg.roomCode
        showRoom()
        $roomCodeDisplay.textContent = roomCode
        $roomStatus.textContent = '房间已创建！请选座，等待其他玩家加入'
        const host = [{ id: playerId, name: transport.playerName, seat: null }]
        updateSeatDisplay(host)
        updateStartButton(host)
        break
      }
      case 'room_joined': {
        finishRequest()
        playerId = msg.playerId
        roomCode = msg.roomCode
        midGame = !!msg.isMidGame
        showRoom()
        $roomCodeDisplay.textContent = roomCode
        if (midGame) {
          // 中局重连 → 显示可选座位，隐藏开始按钮
          $btnStart.style.display = 'none'
          $roomStatus.textContent = '选择你要接管的座位'
        } else {
          $btnStart.style.display = ''
          updateStartButton(msg.players)
        }
        updateSeatDisplay(msg.players)
        break
      }
      case 'room_update': {
        updateSeatDisplay(msg.players)
        if (!midGame) updateStartButton(msg.players)
        break
      }
      case 'game_start': {
        finishRequest()
        unsub()
        stopConnectionListener()
        try {
          opts.onStart(transport, msg.localSeat, msg as ServerMessage & { type: 'game_start' })
        } catch (e) {
          console.error('OnlineSession init failed:', e)
          setStatus('⚠️ 进入游戏失败，请刷新重试')
          return
        }
        el.remove()
        break
      }
      case 'game_sync': {
        // 断线重连 / 中途加入 → 直接进入游戏恢复状态
        finishRequest()
        unsub()
        stopConnectionListener()
        try {
          opts.onJoinGame(transport, msg as ServerMessage & { type: 'game_sync' })
        } catch (e) {
          console.error('OnlineSession restore failed:', e)
          setStatus('⚠️ 恢复游戏失败，请刷新重试')
          return
        }
        el.remove()
        break
      }
      case 'error': {
        finishRequest()
        setStatus(`❌ ${msg.message}`)
        break
      }
      case 'pong': break
    }
  })

  // ── 按钮事件 ──
  $btnCreate.addEventListener('click', () => void requestRoom())
  $btnJoin.addEventListener('click', () => {
    const code = $joinCode.value.trim()
    const seat = savedSeat()
    void requestRoom(code, seat?.code === code ? seat.token : undefined)
  })
  function leaveLobby(): void {
    finishRequest()
    unsub()
    stopConnectionListener()
    transport.disconnect()
    el.remove()
    opts.onBack()
  }
  el.querySelector('#btn-back')!.addEventListener('click', leaveLobby)
  el.querySelector('#btn-leave')!.addEventListener('click', leaveLobby)

  $btnStart.addEventListener('click', () => {
    transport.send({ type: 'start_game' })
  })

  // 复制邀请链接
  el.querySelector('#btn-copy-code')!.addEventListener('click', () => {
    if (!roomCode) return
    const url = new URL(location.pathname, location.origin)
    url.searchParams.set('room', roomCode)
    if (!navigator.clipboard) { setStatus('请分享房间码 ' + roomCode); return }
    navigator.clipboard.writeText(url.href).then(() => {
      const btn = el.querySelector('#btn-copy-code')!
      btn.textContent = '✓ 已复制'
      btn.classList.add('copied')
      $roomStatus.textContent = '链接已复制，发送给朋友即可一键加入！'
      setTimeout(() => {
        btn.textContent = '📋 复制链接'
        btn.classList.remove('copied')
      }, 2000)
    }).catch(() => {
      $roomStatus.textContent = `房间码：${roomCode}（请手动告知朋友）`
    })
  })

  // 选座
  for (let s = 0; s < 4; s++) {
    const btn = el.querySelector(`#seat-${s}`)!
    btn.addEventListener('click', () => {
      if (!roomCode || !transport.connected || btn.classList.contains('occupied')) return
      transport.send({ type: 'select_seat', seat: s as Seat })
    })
  }

  // ── UI 更新 ──
  function showRoom(): void {
    ($mode as HTMLElement).style.display = 'none'
    $room.removeAttribute('hidden')
  }

  function updateSeatDisplay(players: PlayerInfo[]): void {
    // 只在服务端确认自己的新座位时提示一次。其他人加入和重复广播保持安静。
    const next = players.find(p => p.id === playerId)?.seat ?? null
    if (next !== null && confirmedSeat !== next) opts.onSeated?.()
    confirmedSeat = next
    // 清空（默认空位）
    for (let s = 0; s < 4; s++) {
      const nameEl = el.querySelector(`#seat-name-${s}`)!
      const btn = el.querySelector(`#seat-${s}`)! as HTMLButtonElement
      nameEl.textContent = '空位'
      btn.classList.remove('occupied', 'mine')
      btn.disabled = false
      btn.querySelector('.seat-desc')!.textContent = SEAT_DESC[s]
    }
    // 填充已选座位
    for (const p of players) {
      if (p.seat === null) continue
      const nameEl = el.querySelector(`#seat-name-${p.seat}`)!
      const btn = el.querySelector(`#seat-${p.seat}`)! as HTMLButtonElement
      nameEl.textContent = p.name
      btn.classList.add('occupied')
      btn.disabled = p.id !== playerId
      if (p.id === playerId) {
        btn.classList.add('mine')
        btn.querySelector('.seat-desc')!.textContent = '你 · ' + SEAT_DESC[p.seat]
      } else if (p.offline) btn.querySelector('.seat-desc')!.textContent = '断线保留'
    }
    $playerList.replaceChildren(...players.map((p, i) => {
      const tag = document.createElement('span')
      tag.className = 'player-tag' + (p.id === playerId ? ' mine' : '')
      tag.textContent = (i === 0 && !midGame ? '房主 · ' : '') + p.name +
        (p.offline ? ' · 掉线' : p.seat !== null ? ' · ' + SEAT_NAME[p.seat] + '座' : ' · 未选座')
      return tag
    }))
  }

  function updateStartButton(players: PlayerInfo[]): void {
    const seated = players.filter((p) => p.seat !== null).length
    const host = players[0]?.id === playerId
    const offline = players.some(p => p.offline)
    $btnStart.disabled = !host || seated < 1 || offline || !transport.connected
    $btnStart.textContent = !host ? '等待房主开始' : offline ? '等待断线玩家重连'
      : !seated ? '请先选座' : players.length === 4 ? '开始游戏'
      : `开始游戏（AI 补齐 ${4 - players.length} 个空位）`
    setStatus(offline ? '断线座位保留 15 秒' : !seated ? '选好座位，对面是你的队友'
      : host ? (seated < players.length ? '开局时为未选座玩家自动安排座位' : '邀请朋友加入，或直接开始')
      : '对面是你的队友，等待房主开始')
  }

  // ── 自动加入（URL 参数 ?room=XXXX）──
  if (opts.autoJoinRoom) void requestRoom(opts.autoJoinRoom, opts.resumeToken)
}
