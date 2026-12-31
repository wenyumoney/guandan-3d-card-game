import './styles.css'
import './teahouse.css'
import * as THREE from 'three'
import { createRenderer, type RenderContext } from './render/Renderer'
import { offerGraphicsRetry, watchGraphics } from './ui/GraphicsStatus'
import { CARD_W, CARD_H } from './render/CardMesh'
import { createTable } from './render/Table'
import { createHandView } from './render/HandView'
import { createEffects } from './render/effects'
import { createAvatarView } from './render/AvatarView'
import { canvasPoint } from './render/pointer'
import { createHud } from './ui/Hud'
import { soundIcon, rainIcon } from './ui/icons'
import { createMenu } from './ui/Menu'
import { mobileRecovery } from './ui/MobileRecovery'
import { readSeatToken, recentTable } from './net/SeatStorage'
import { showTableShortcut } from './ui/TableShortcut'
import { openGallery } from './ui/GuardianGallery'
import { createLobby } from './ui/Lobby'
import { ClientTransport } from './net/ClientTransport'
import type { Seat } from './core/deal'
import type { ServerMessage } from './net/protocol'
import { defaultTrack, tracks, type MusicTrack } from './audio/tracks'
import { createAudio } from './audio/audio'
import type { MusicState } from './audio/WechatMusic'
import { GameSession } from './app/GameSession'
import { OnlineSession } from './app/OnlineSession'
import { loadPrefs, savePrefs, loadStats, DEFAULT_FX_VOLUME, DEFAULT_MUSIC_VOLUME } from './app/prefs'
import { Tweens } from './render/tween'

const app = document.getElementById('app')
if (!app) throw new Error('#app not found')

// 旧版内置浏览器的 vh 可能包含工具栏，按可见高度定位旋转后的桌面。
if (!CSS.supports('width', '100dvh')) {
  const fit = () => document.documentElement.style.setProperty('--portrait-length', window.innerHeight + 'px')
  fit()
  window.addEventListener('resize', fit)
}

function mount(app: HTMLElement) {
  const render = createRenderer(app)
  if (!render) {
    offerGraphicsRetry(app, () => mount(app))
    return
  }
  startGame(app, render)
}

function startGame(app: HTMLElement, render: RenderContext) {
  const tweens = new Tweens()
  render.onFrame((dt) => tweens.update(dt))

  let updateMusic: ((state: MusicState) => void) | undefined
  const audio = createAudio(() => hud.message('曲目暂不可用，可在设置里重选曲目或换曲'), s => updateMusic?.(s))
  const avatars = createAvatarView(render.scene, async model => {
    await Promise.all([render.prepare(model), render.ready])
  })
  const table = createTable(render.scene, tweens, avatars.origin)
  const effects = createEffects(render.scene, tweens, render.prepare)
  const hand = createHandView(render.scene, render.camera, render.domElement, tweens)
  render.onFrame((dt) => avatars.update(dt, tweens.timeScale))
  const hud = createHud(app)
  let online: OnlineSession | undefined
  watchGraphics(app, render.domElement, () => !!online && !!recentTable())
  hud.onView(on => render.inspect(on))
  hud.onLeave(() => {
    online?.destroy()
    location.replace(location.pathname)
  })
  hud.onSeatUpdate((seat, counts) => avatars.setTurn(seat, counts))

  // ── 偏好恢复（localStorage）──
  const prefs = loadPrefs()
  if (prefs.quality) render.setQuality(prefs.quality)
  avatars.setHighQuality(render.getQuality() === 'high')
  tweens.timeScale = prefs.speed
  audio.setMuted(prefs.muted)
  audio.setVolume(prefs.volume)
  function chooseTrack(track: MusicTrack) {
    audio.setMusicTrack(track)
    hud.setMusicTrack(track)
  }
  chooseTrack(prefs.musicTrack && Object.prototype.hasOwnProperty.call(tracks, prefs.musicTrack) ? prefs.musicTrack : defaultTrack)
  hud.onMusicTrack(track => {
    chooseTrack(track)
    savePrefs({ musicTrack: track })
  })
  audio.setMusicVolume(prefs.musicVolume ?? DEFAULT_MUSIC_VOLUME)
  audio.setFxVolume(prefs.fxVolume ?? DEFAULT_FX_VOLUME)
  hud.setActiveQuality(render.getQuality())
  hud.setMuted(prefs.muted)
  hud.setVolume(prefs.volume)
  hud.setMusicVolume(prefs.musicVolume ?? DEFAULT_MUSIC_VOLUME)
  hud.setFxVolume(prefs.fxVolume ?? DEFAULT_FX_VOLUME)
  hud.setActiveSpeed(prefs.speed)

  hud.onQuality((q) => {
    render.setQuality(q)
    avatars.setHighQuality(q === 'high')
    hud.setActiveQuality(q)
    savePrefs({ quality: q })
  })
  // 进入任何模式之前即可静音，首次点静音不触发音乐和音效文件的读取。
  const frontAudio = document.createElement('button')
  frontAudio.id = 'front-audio'
  frontAudio.setAttribute('aria-label','全部静音')
  frontAudio.setAttribute('aria-pressed',String(prefs.muted))
  frontAudio.title = prefs.muted ? '恢复声音' : '全部静音'
  frontAudio.innerHTML = soundIcon
  const weather = document.createElement('button')
  weather.id = 'front-rain'
  weather.innerHTML = rainIcon + '<span>听雨</span>'
  weather.setAttribute('aria-label', '窗外听雨')
  const frontControls = document.createElement('div')
  frontControls.id = 'front-controls'
  frontControls.append(weather,frontAudio)
  app.appendChild(frontControls)
  let rainLevel = 0
  let previousRain = .45
  function applyRain(volume: number) {
    rainLevel = Number.isFinite(volume) ? Math.min(1, Math.max(0,volume)) : 0
    if (rainLevel) previousRain = rainLevel
    weather.setAttribute('aria-pressed', String(rainLevel > 0))
    weather.title = rainLevel ? '关闭窗外听雨' : '开启窗外听雨'
    hud.setRainVolume(rainLevel)
    render.setRain(rainLevel > 0)
    audio.setRainVolume(rainLevel)
  }
  function changeRain(volume: number) {
    applyRain(volume)
    savePrefs({rainVolume: rainLevel})
  }
  applyRain(prefs.rainVolume ?? 0)
  hud.onRainVolume(changeRain)
  weather.addEventListener('click', () => {
    changeRain(rainLevel ? 0 : previousRain)
    unlock()
  })
  const changeMute = (muted: boolean) => {
    audio.setMuted(muted)
    frontAudio.setAttribute('aria-pressed',String(muted))
    frontAudio.title = muted ? '恢复声音' : '全部静音'
    savePrefs({ muted })
  }
  hud.onMute(muted => {
    changeMute(muted)
    if (!muted) unlock()
  })
  frontAudio.addEventListener('click', () => {
    const muted = !audio.isMuted()
    hud.setMuted(muted)
    changeMute(muted)
    if (!muted) unlock()
  })
  hud.onVolume((v) => { audio.setVolume(v); savePrefs({ volume: v }) })
  hud.onMusicVolume((v) => { audio.setMusicVolume(v); savePrefs({ musicVolume: v }) })
  hud.onFxVolume((v) => { audio.setFxVolume(v); savePrefs({ fxVolume: v }) })
  hud.onSpeed((s) => { tweens.timeScale = s; hud.setActiveSpeed(s); savePrefs({ speed: s }) })
  hud.onDifficulty((d) => savePrefs({ difficulty: d })) // 难度应用由 GameSession 自身监听

  const session = new GameSession({ table, hand, hud, render, effects, audio, avatars, level: '2', seed: Date.now() })
  session.setDifficulty(prefs.difficulty)

  // 用点击或键盘手势同步解锁，移动端中断或自动播放被拒后允许下次操作重试。
  const unlock = (event?: Event): void => {
    if (event?.target instanceof Element && event.target.closest('#front-controls, #btn-mute, #btn-retry-music, .mobile-recovery')) return
    if (event instanceof KeyboardEvent && ['Tab','Shift','Control','Alt','Meta'].includes(event.key)) return
    // 微信先发起曲目播放，避免较大的牌声音效库挡在首段音乐之前。
    audio.startBgm()
    audio.unlock()
  }
  // 移动端拖动选牌后可能没有 click，仍需在用户手势内激活音频。
  window.addEventListener('touchend', unlock, { capture: true, passive: true })
  window.addEventListener('click', unlock, { capture: true })
  window.addEventListener('keydown', unlock, { capture: true })

  // 新开的微信页面可能还没有能激活媒体的手势。保留原静音键，另给音乐一个明确的播放入口。
  if (audio.retryMusic) {
    const front = document.createElement('button')
    front.id = 'front-music'
    frontControls.insertBefore(front, weather)
    const retry = document.createElement('button')
    retry.id = 'btn-retry-music'
    retry.type = 'button'
    retry.title = '播放无声时，切换背景音乐的播放方式'
    app.querySelector('#hud-settings .tracks > span')!.replaceWith(retry)
    const total = app.querySelector<HTMLInputElement>('#set-vol')!
    const volume = app.querySelector<HTMLInputElement>('#set-music')!
    let lastVolume = prefs.musicVolume || DEFAULT_MUSIC_VOLUME
    let state: MusicState = 'off'
    updateMusic = s => {
      state = s
      const label = audio.isMuted() || !total.valueAsNumber ? '开启声音' : '播放音乐'
      front.textContent = s === 'off' ? label : s === 'retry' ? '重试音乐' : s === 'starting' ? '载入音乐…' : '暂停音乐'
      front.setAttribute('aria-pressed', String(s === 'playing' || s === 'backup'))
      retry.textContent = s === 'off' ? label : s === 'retry' && audio.musicOutput?.() === 'decoded'
        ? '切回默认' : s === 'retry' ? '重试音乐'
        : s === 'backup' ? '切回默认' : '备用播放'
      retry.dataset.state = s
    }
    updateMusic(state)
    const restoreLevels = () => {
      // 仅在明确点播放时恢复零音量。普通进桌、后台切换和重连均尊重已保存的静音选择。
      if (!total.valueAsNumber) {
        hud.setVolume(1)
        audio.setVolume(1)
        savePrefs({volume: 1})
      }
      if (!volume.valueAsNumber) {
        hud.setMusicVolume(lastVolume)
        audio.setMusicVolume(lastVolume)
        savePrefs({musicVolume: lastVolume})
      }
      if (audio.isMuted()) { hud.setMuted(false); changeMute(false) }
    }
    const playMusic = () => {
      restoreLevels()
      unlock()
    }
    mobileRecovery(app.querySelector<HTMLElement>('#hud-settings')!, avatars, audio, () => {
      restoreLevels()
      if (!app.querySelector<HTMLInputElement>('#set-fx')!.valueAsNumber) {
        hud.setFxVolume(DEFAULT_FX_VOLUME)
        audio.setFxVolume(DEFAULT_FX_VOLUME)
        savePrefs({fxVolume: DEFAULT_FX_VOLUME})
      }
    }, () => state)
    front.addEventListener('click', () => {
      if (state === 'off') playMusic()
      else if (state === 'retry') audio.retryMusic?.()
      else {
        lastVolume = volume.valueAsNumber / 100 || lastVolume
        hud.setMusicVolume(0)
        audio.setMusicVolume(0)
        savePrefs({ musicVolume: 0 })
      }
    })
    retry.addEventListener('click', () => {
      if (state === 'off') playMusic()
      else if (state === 'retry' && audio.musicOutput?.() === 'decoded') audio.selectMusicOutput?.('native')
      else audio.retryMusic?.()
    })
  }

  // 开局菜单：选难度 → 开始
  const startLocal = (d: Parameters<typeof session.setDifficulty>[0]): void => {
    session.setDifficulty(d)
    savePrefs({ difficulty: d })
    avatars.show() // 人机对局：下家/队友/上家三个 AI 座位显示 3D 形象
    session.start()
  }

  // 解析 URL 参数 — 朋友分享的 ?room=XXXX 自动加入
  const invitation: string | undefined = (() => {
    const code = new URLSearchParams(location.search).get('room')
    if (code) window.history.replaceState(null, '', location.pathname) // 即时清理 URL
    return code ?? undefined
  })()

  // 开发服务监听独立端口，生产 WebSocket 复用页面的域名、端口与根路径。
  const wsUrl = import.meta.env.DEV
    ? `ws://${location.hostname}:8787`
    : `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}`

  const showMenu = (): void => {
    app.dataset.screen = 'menu'
    function present() {
      if (!menu.isConnected || menu.classList.contains('viewing')) return
      app.dataset.screen = 'menu'
      const live = avatars.isLoaded()
      menu.classList.toggle('live', live)
      render.setView(live ? 'menu' : 'table')
      avatars.cover(live)
    }
    function leave() {
      app.dataset.screen = 'table'
      stopReady()
      hideShortcut?.()
      render.setView('table')
      avatars.cover(false)
    }
    const menu = createMenu(app, {
      stats: loadStats(),
      initialDifficulty: prefs.difficulty,
      onStart: d => {
        leave()
        // 冷启动时可先选难度和开局。待桌面材质可用后再同步触发发牌动作与拟音。
        void render.ready.then(() => startLocal(d))
      },
      onOnline: () => { leave(); startOnline() },
      onGallery: el => {
        app.dataset.screen = 'gallery'
        openGallery(el, avatars, render, audio, present)
      },
    })
    const hideShortcut = showTableShortcut(frontControls, (code, token) => {
      unlock()
      menu.remove()
      leave()
      startOnline(code, token)
    })
    const ray = new THREE.Raycaster()
    const ndc = new THREE.Vector2()
    const underPointer = (event: MouseEvent) => {
      if (event.target !== menu || menu.classList.contains('viewing')) return
      ray.setFromCamera(canvasPoint(ndc, render.domElement, event), render.camera)
      return avatars.pick(ray)
    }
    menu.addEventListener('click', event => {
      const actor = underPointer(event)
      if (actor) {
        app.dataset.screen = 'gallery'
        openGallery(menu, avatars, render, audio, present, actor)
      }
    })
    let lastHover = -100
    menu.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || event.timeStamp - lastHover < 62) return
      lastHover = event.timeStamp
      menu.classList.toggle('over-guardian', !!underPointer(event))
    })
    const stopReady = avatars.onReady(present)
    present()
  }

  const startOnline = (autoJoinRoom?: string, resumeToken?: string): void => {
    app.dataset.screen = 'lobby'
    avatars.hide() // 联机对局进入大厅时隐藏角色
    createLobby(app, {
      serverUrl: wsUrl,
      onSeated: () => audio.seated(),
      playerName: '',
      autoJoinRoom, resumeToken,
      onStart: (transport: ClientTransport, _localSeat: Seat, msg: ServerMessage & { type: 'game_start' }) => {
        app.dataset.screen = 'table'
        session.deactivate()
        online = new OnlineSession(transport, { table, hand, hud, render, effects, audio, avatars }, msg)
      },
      onJoinGame: (transport: ClientTransport, msg: ServerMessage & { type: 'game_sync' }) => {
        app.dataset.screen = 'table'
        session.deactivate()
        online = new OnlineSession(transport, { table, hand, hud, render, effects, audio, avatars }, msg)
      },
      onBack: () => {
        showMenu()
      },
    })
  }

  // 已有会话的原页保留邀请直达。新页面仅有设备记录时，先让玩家确认接手座位。
  if (invitation && (readSeatToken(invitation) || recentTable()?.code !== invitation)) {
    startOnline(invitation)
  } else {
    showMenu()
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
      const { w: vw, h: vh } = canvasSize()
      // 透视相机下，朝远方延长一张牌会低估牌高。直接投影两条对边的中点。
      const span = (axis: THREE.Vector3, length: number) => {
        const a = o.clone().addScaledVector(axis, -length / 2).project(render.camera)
        const b = o.clone().addScaledVector(axis, length / 2).project(render.camera)
        return Math.hypot((a.x-b.x)*vw/2, (a.y-b.y)*vh/2)
      }
      return { w: span(axisX,CARD_W * sc.x), h: span(axisY,CARD_H * sc.y), valid: true }
    }
    /** 画布逻辑尺寸（旋转态下 ≠ innerWidth/innerHeight，px 换算须用画布尺寸） */
    const canvasSize = (): { w: number; h: number } => ({
      w: render.domElement.clientWidth || window.innerWidth,
      h: render.domElement.clientHeight || window.innerHeight,
    })
    /** 世界 AABB → 屏幕像素 bbox（用于调参：手牌/角色的真实屏幕占比） */
    const projectOnScreen = (obj: THREE.Object3D): { w: number; h: number; cx: number; cy: number; valid: boolean } => {
      // 用每个网格局部包围盒的八角投影。先合并世界 AABB 会虚增倾斜手牌的高度。
      const pts: THREE.Vector3[] = []
      obj.traverseVisible(mesh => {
        if (!(mesh instanceof THREE.Mesh) || mesh.userData.decoration) return
        const geo = mesh.geometry
        if (!geo.boundingBox) geo.computeBoundingBox()
        const { min, max } = geo.boundingBox
        for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
          pts.push(new THREE.Vector3(x,y,z).applyMatrix4(mesh.matrixWorld))
        }
      })
      if (!pts.length) return { w: 0, h: 0, cx: 0, cy: 0, valid: false }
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
      transfers: table.group.children.filter(m => m.name === '贡还 · 明牌').map(m => ({
        position: m.position.toArray(), scale: m.scale.x,
      })),
      impacts: render.scene.children.filter(g => g.name === '落牌 · 金砂').map(g => [g.position.x, g.position.z]),
      rainVisible: render.scene.getObjectByName('窗外 · 夜雨')?.visible,
      lights: render.scene.children.filter(g => g instanceof THREE.Light).length,
      muted: audio.isMuted(),
      audioMix: audio.getMix(),
      selected: hand.getSelected().length,
      selectedIds: hand.getSelected().map(c => c.id),
      state: session.getState(),
      avatars: { visible: avatars.isVisible(), loaded: avatars.isLoaded(), ...avatars.detailState(),
        yaw: avatars.getInstances().map(a => a.visible ? a.rotation.y : null) },
      handDealing: hand.isDealing(),
      layout: {
        viewport: canvasSize(),
        camera: render.camera.position.toArray(),
        hitPoints: hand.getGroup().children.filter(m => m.userData.usable).map(m => {
          const { card, hit } = m.userData
          const v = new THREE.Vector3(hit.x, hit.y, 0).applyMatrix4(m.matrixWorld).project(render.camera)
          const rect = render.domElement.getBoundingClientRect()
          const u = (v.x + 1) / 2, w = (1 - v.y) / 2
          const rotated = rect.width < rect.height && render.domElement.clientWidth > render.domElement.clientHeight
          return { id: card.id, rank: card.rank, x: rect.left + rect.width * (rotated ? 1-w : u),
            y: rect.top + rect.height * (rotated ? u : w) }
        }),
        hand: projectOnScreen(hand.getGroup()),
        // 手牌单张牌面尺寸（比整组 bbox 稳定，含倾角修正）
        handCard: (() => {
          let best = { w: 0, h: 0, valid: false }
          hand.getGroup().traverse((o) => {
            if ((o as THREE.Mesh).isMesh && !o.userData.decoration) {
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
            if ((o as THREE.Mesh).isMesh && !o.userData.decoration) {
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
        // 持牌爪的世界坐标
        hands: (() => {
          const out: { bone: string; x: number; y: number; z: number }[] = []
          const v = new THREE.Vector3()
          avatars.getGroup().traverse((o) => {
            const b = o as THREE.Bone
            if (b.name === 'pawLeft' || b.name === 'pawRight') {
              b.getWorldPosition(v)
              out.push({ bone: b.name, x: v.x, y: v.y, z: v.z })
            }
          })
          return out
        })(),
        // 三个角色实例（AI_SEATS 顺序 1/2/3），只量可见的；用实例列表而非子节点下标，
        // 避免接触阴影等附属网格插进 group.children 后把下标顶偏
        avatars: avatars.getInstances().map((inst) => (inst.visible ? projectOnScreen(inst) : null)),
      },
    })
    window.__FX_TEST__ = (kind, tier = 6) => {
      if (kind === 'bomb') {
        effects.bomb(tier)
        const s = tier >= 1000 ? 1 : Math.min((tier - 3) / 6, 1)
        render.shake(.034 + .095 * s, .20 + .19 * s)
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
      setState(name: string) {
        // 上一副本家头游、队友下游，下一副打 3。只在开发版单机开局前设置。
        if (name === 'tribute-return' && !online && !session.getState().counts.length) {
          Object.assign(session, {
            seed: 5, lastFinished: [0, 1, 3, 2],
            match: { levels: ['3', '2'], banker: 0, aFails: [0, 0], winner: null },
          })
        }
      },
      setPausedForScreenshot(paused: boolean) {
        window.__PAUSE__?.(paused)
      },
    }
  }
  void render.ready.then(() => {
    document.getElementById('preparing')?.remove()
    window.__READY__ = true
  })
}

mount(app)
