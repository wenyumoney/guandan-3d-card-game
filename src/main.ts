import './styles.css'
import * as THREE from 'three'
import { createRenderer } from './render/Renderer'
import { CARD_W, CARD_H } from './render/CardMesh'
import { createTable } from './render/Table'
import { createHandView } from './render/HandView'
import { createEffects } from './render/effects'
import { createAvatarView } from './render/AvatarView'
import { createHud } from './ui/Hud'
import { createMenu } from './ui/Menu'
import { createLobby } from './ui/Lobby'
import { ClientTransport } from './net/ClientTransport'
import type { Seat } from './core/deal'
import type { ServerMessage } from './net/protocol'
import { createAudio } from './audio/audio'
import { GameSession } from './app/GameSession'
import { OnlineSession } from './app/OnlineSession'
import { loadPrefs, savePrefs, loadStats } from './app/prefs'
import { Tweens } from './render/tween'

declare global {
  interface Window {
    __THREE_GAME_DIAGNOSTICS__?: () => object
    __FX_TEST__?: (kind: 'bomb' | 'wild', tier?: number) => void
    __PAUSE__?: (p: boolean) => void
    __READY__?: boolean
  }
}

const app = document.getElementById('app')
if (!app) throw new Error('#app not found')

const render = createRenderer(app)
const tweens = new Tweens()
render.onFrame((dt) => tweens.update(dt))

const audio = createAudio()
const table = createTable(render.scene, tweens)
const effects = createEffects(render.scene, tweens)
const hand = createHandView(render.scene, render.camera, render.domElement, tweens)
const avatars = createAvatarView(render.scene)
render.onFrame((dt) => avatars.update(dt))
const hud = createHud(app)

// ── 偏好恢复（localStorage）──
const prefs = loadPrefs()
if (prefs.quality) render.setQuality(prefs.quality)
tweens.timeScale = prefs.speed
audio.setMuted(prefs.muted)
audio.setVolume(prefs.volume)
hud.setActiveQuality(render.getQuality())
hud.setMuted(prefs.muted)
hud.setVolume(prefs.volume)
hud.setActiveSpeed(prefs.speed)

hud.onQuality((q) => { render.setQuality(q); savePrefs({ quality: q }) })
hud.onMute((m) => {
  audio.setMuted(m)
  if (!m) audio.startBgm()
  savePrefs({ muted: m })
})
hud.onVolume((v) => { audio.setVolume(v); savePrefs({ volume: v }) })
hud.onSpeed((s) => { tweens.timeScale = s; hud.setActiveSpeed(s); savePrefs({ speed: s }) })
hud.onDifficulty((d) => savePrefs({ difficulty: d })) // 难度应用由 GameSession 自身监听

const session = new GameSession({ table, hand, hud, render, effects, audio, level: '2', seed: Date.now() })
session.setDifficulty(prefs.difficulty)

// 首个用户手势解锁音频并起 BGM（浏览器自动播放策略；点菜单即触发）
const unlock = (): void => {
  audio.unlock()
  if (!audio.isMuted()) audio.startBgm()
}
window.addEventListener('pointerdown', unlock, { once: true })

// 开局菜单：选难度 → 开始
const startLocal = (d: Parameters<typeof session.setDifficulty>[0]): void => {
  session.setDifficulty(d)
  savePrefs({ difficulty: d })
  avatars.show() // 人机对局：下家/队友/上家三个 AI 座位显示 3D 形象
  session.start()
}

// 解析 URL 参数 — 朋友分享的 ?room=XXXX 自动加入
let autoJoinRoom: string | undefined = (() => {
  const code = new URLSearchParams(location.search).get('room')
  if (code) window.history.replaceState(null, '', location.pathname) // 即时清理 URL
  return code ?? undefined
})()

// WebSocket 地址：开发模式用独立端口 8787，生产模式用同主机 /ws 路径
const wsUrl = import.meta.env.DEV
  ? `ws://${location.hostname}:8787`
  : `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}`

const startOnline = (): void => {
  avatars.hide() // 联机对局真人坐位：隐藏 AI 形象
  session.deactivate() // 停用离线 GameSession，避免回调冲突
  createLobby(app, {
    serverUrl: wsUrl,
    playerName: '',
    autoJoinRoom,
    onStart: (transport: ClientTransport, _localSeat: Seat, msg: ServerMessage & { type: 'game_start' }) => {
      autoJoinRoom = undefined
      new OnlineSession(transport, { table, hand, hud, render, effects, audio, avatars }, msg)
    },
    onJoinGame: (transport: ClientTransport, msg: ServerMessage & { type: 'game_sync' }) => {
      autoJoinRoom = undefined
      new OnlineSession(transport, { table, hand, hud, render, effects, audio, avatars }, msg)
    },
    onBack: () => {
      autoJoinRoom = undefined
      createMenu(app, {
        stats: loadStats(),
        initialDifficulty: prefs.difficulty,
        onStart: startLocal,
        onOnline: startOnline,
      })
    },
  })
}

// 自动加入房间（分享链接）→ 跳过菜单，直接进大厅
if (autoJoinRoom) {
  startOnline()
} else {
  createMenu(app, {
    stats: loadStats(),
    initialDifficulty: prefs.difficulty,
    onStart: startLocal,
    onOnline: startOnline,
  })
}

// 诊断 / QA / 特效钩子（仅开发/测试环境，生产构建 tree-shaking 移除）
if (import.meta.env.DEV) {
  /** 平放牌面的真实屏幕尺寸：投影局部 X(宽)/Y(高) 轴到屏幕像素（含 mesh 世界缩放） */
  const cardFaceSize = (mesh: THREE.Object3D): { w: number; h: number; valid: boolean } => {
    const m = mesh.matrixWorld
    const o = new THREE.Vector3().setFromMatrixPosition(m)
    const sc = new THREE.Vector3().setFromMatrixScale(m)
    const axisX = new THREE.Vector3(1, 0, 0).transformDirection(m)
    const axisY = new THREE.Vector3(0, 1, 0).transformDirection(m)
    const p0 = o.clone().project(render.camera)
    const px = o.clone().addScaledVector(axisX, CARD_W * sc.x).project(render.camera)
    const py = o.clone().addScaledVector(axisY, CARD_H * sc.y).project(render.camera)
    const { w: vw, h: vh } = canvasSize()
    const toPx = (v: THREE.Vector3): [number, number] => [((v.x + 1) / 2) * vw, ((1 - v.y) / 2) * vh]
    const [ax, ay] = toPx(p0)
    const [bx, by] = toPx(px)
    const [cx, cy] = toPx(py)
    return { w: Math.hypot(bx - ax, by - ay), h: Math.hypot(cx - ax, cy - ay), valid: true }
  }
  /** 画布逻辑尺寸（旋转态下 ≠ innerWidth/innerHeight，px 换算须用画布尺寸） */
  const canvasSize = (): { w: number; h: number } => ({
    w: render.domElement.clientWidth || window.innerWidth,
    h: render.domElement.clientHeight || window.innerHeight,
  })
  /** 世界 AABB → 屏幕像素 bbox（用于调参：手牌/机器人的真实屏幕占比） */
  const projectOnScreen = (obj: THREE.Object3D): { w: number; h: number; cx: number; cy: number; valid: boolean } => {
    const box = new THREE.Box3().setFromObject(obj)
    if (box.isEmpty()) return { w: 0, h: 0, cx: 0, cy: 0, valid: false }
    const pts: THREE.Vector3[] = []
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) pts.push(new THREE.Vector3(x, y, z))
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9
    for (const p of pts) {
      const v = p.project(render.camera)
      minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x)
      minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y)
    }
    const { w: vw, h: vh } = canvasSize()
    return {
      w: ((maxX - minX) / 2) * vw,
      h: ((maxY - minY) / 2) * vh,
      cx: ((minX + maxX + 2) / 4) * vw,
      cy: ((2 - (minY + maxY)) / 4) * vh, // NDC +1=顶部 → 距顶像素
      valid: true,
    }
  }
  window.__THREE_GAME_DIAGNOSTICS__ = () => ({
    fps: render.getFps(),
    quality: render.getQuality(),
    renderer: render.renderer.info.render,
    tweens: tweens.active,
    muted: audio.isMuted(),
    selected: hand.getSelected().length,
    state: session.getState(),
    avatars: { visible: avatars.isVisible(), loaded: avatars.isLoaded() },
    handDealing: hand.isDealing(),
    layout: {
      viewport: canvasSize(),
      hand: projectOnScreen(hand.getGroup()),
      // 手牌单张牌面尺寸（比整组 bbox 稳定，含倾角修正）
      handCard: (() => {
        let best = { w: 0, h: 0, valid: false }
        hand.getGroup().traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            const s = cardFaceSize(o)
            if (s.valid && s.h > best.h) best = s
          }
        })
        return best
      })(),
      // 打出的牌：牌面真实屏幕尺寸（played=最大张/近槽，playedMin=最小张/远槽）
      played: (() => {
        let best = { w: 0, h: 0, valid: false }
        let worst = { w: Infinity, h: Infinity, valid: false }
        table.getPlayGroup().traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            const s = cardFaceSize(o)
            if (s.valid) {
              if (s.h * s.w > best.w * best.h) best = s
              if (s.h * s.w < worst.w * worst.h) worst = s
            }
          }
        })
        return { best, worst }
      })(),
      playedArea: projectOnScreen(table.getPlayGroup()),
      // 机器人手骨世界坐标（Middle1=手中心；验证手臂矫正：手应在身体侧下方，|x|>0、y<肩高）
      hands: (() => {
        const out: { bone: string; x: number; y: number; z: number }[] = []
        const v = new THREE.Vector3()
        avatars.getGroup().traverse((o) => {
          const b = o as THREE.Bone
          if (b.isBone && (b.name === 'Middle1L' || b.name === 'Middle1R')) {
            b.getWorldPosition(v)
            out.push({ bone: b.name, x: v.x, y: v.y, z: v.z })
          }
        })
        return out
      })(),
      // 三个机器人实例（AI_SEATS 顺序 1/2/3），只量可见的
      avatars: [0, 1, 2].map((i) => {
        const inst = avatars.getGroup().children[i] as THREE.Object3D | undefined
        return inst && inst.visible ? projectOnScreen(inst) : null
      }),
    },
  })
  window.__FX_TEST__ = (kind, tier = 6) => {
    if (kind === 'bomb') {
      effects.bomb(tier)
      const s = tier >= 1000 ? 1 : Math.min((tier - 3) / 6, 1)
      render.shake(0.07 + 0.22 * s, 0.35 + 0.35 * s)
      audio.bomb(tier)
    } else {
      effects.wild()
      audio.wild()
    }
  }
  window.__PAUSE__ = (p) => tweens.setPaused(p)
}
// 测试钩子（供 bot playtest / canvas 检查使用，仅 dev）
if (import.meta.env.DEV) {
  window.__THREE_GAME_TEST_HOOKS__ = {
    seed(value: number) {
      // 重建 session 用新种子（下一局起效）
      ;(session as unknown as { seed: number }).seed = value
    },
    setState(_name: string) {
      // 命名状态映射由调用方管理，此处提供占位
    },
    setPausedForScreenshot(paused: boolean) {
      window.__PAUSE__?.(paused)
    },
  }
}
window.__READY__ = true
