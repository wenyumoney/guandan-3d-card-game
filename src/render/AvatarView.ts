import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js'
import { SEAT_POS } from './Table'
import type { Seat } from '../core/deal'

/** AI 对手的座位（1=下家 2=队友 3=上家），人类座 0 不显示。 */
const AI_SEATS: Seat[] = [1, 2, 3]
/** 三座位主色：金 / 青 / 红（贴合国风），只改机器人「Main」材质，灰黑关节保留。 */
const SEAT_COLORS = [0xd9a441, 0x3f9d7e, 0xc25a45]
/** 站姿目标身高（世界单位；屏幕测量：1.6 高=20%vh→2.4 高=30%vh） */
const TARGET_HEIGHT = 2.4
/** 站立半径：沿座位方向推到绒面边缘内侧（桌面出牌区 <2，铭牌 3.06，绒面 4.7） */
const AVATAR_RADIUS = 4.0
/** 基准循环动画（3.3s 连续待机） */
const BASE_ANIM = 'Idle'
/** 随机手势：挥手 / 点头 / 竖大拇指（Dance 太长、No 是摇头，略过） */
const GESTURES = ['Wave', 'Yes', 'ThumbsUp'] as const
/** 亚光处理的目标粗糙度：原模型是高光塑料感，和红金国风桌面不搭，压成漆器/陶俑质感 */
const MATTE_ROUGHNESS = 0.82

/** 接触阴影：径向渐变贴图，让形象"踩"在绒面上而不是浮着。 */
function makeShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  const grd = g.createRadialGradient(64, 64, 4, 64, 64, 62)
  grd.addColorStop(0, 'rgba(0,0,0,0.78)')
  grd.addColorStop(0.34, 'rgba(0,0,0,0.5)')
  grd.addColorStop(0.62, 'rgba(0,0,0,0.18)')
  grd.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = grd
  g.fillRect(0, 0, 128, 128)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

export interface AvatarView {
  /** 显示三个 AI 座位的形象（本地人机对局时调用）。 */
  show(): void
  /** 隐藏全部（联机对局真人坐位时调用）。 */
  hide(): void
  /** 只显示指定 AI 座位的形象（联机模式：AI 空座/断线接管座显示，真人座不显示）。 */
  showAt(seats: Seat[]): void
  isVisible(): boolean
  /** GLB 是否已加载完成（异步）。 */
  isLoaded(): boolean
  /** 形象组（调试/测量用）。 */
  getGroup(): THREE.Group
  update(dt: number): void
  dispose(): void
}

/**
 * 手臂自然姿势矫正：RobotExpressive 绑定姿势里两手都在身体正前方中轴（掌心朝后），
 * 且 Idle 动画不动手臂 → 手被冻结在身前，像"牌桌上反向手"。这里旋转肩骨，让臂链
 * 从"水平朝身体中心"转到"自然下垂到身体侧下方"。因为 Idle 无手臂轨迹，矫正不被覆盖。
 */
function reposeArms(root: THREE.Object3D): void {
  root.updateWorldMatrix(true, true)
  const q = new THREE.Quaternion()
  // 模型自身左右轴（世界方向）：L 手朝 +localX（模型左），R 手朝 -localX（模型右）
  const localX = new THREE.Vector3(1, 0, 0).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()))
  const shPos = new THREE.Vector3()
  const hPos = new THREE.Vector3()
  const desired = new THREE.Vector3()
  const dCur = new THREE.Vector3()
  const dDes = new THREE.Vector3()
  const sides = { L: 1, R: -1 } as const
  for (const side of ['L', 'R'] as const) {
    // 运行时骨名无点号：ShoulderL / Middle1L（手由 Palm/Middle 手指骨驱动）
    const sh = root.getObjectByName(`Shoulder${side}`) as THREE.Bone | null
    const hand = root.getObjectByName(`Middle1${side}`) as THREE.Bone | null
    if (!sh || !hand) continue
    sh.getWorldPosition(shPos)
    hand.getWorldPosition(hPos)
    dCur.subVectors(hPos, shPos)
    if (dCur.lengthSq() < 1e-6) continue
    desired.copy(shPos).addScaledVector(localX, 0.55 * sides[side]).add(new THREE.Vector3(0, -0.85, 0))
    dDes.subVectors(desired, shPos)
    if (dDes.lengthSq() < 1e-6) continue
    q.setFromUnitVectors(dCur.clone().normalize(), dDes.clone().normalize())
    sh.quaternion.premultiply(q)
  }
}

/**
 * 三个 AI 对手的 3D 形象：RobotExpressive（CC0，464KB）克隆 ×3，
 * 按座位换主色，Idle 基准循环 + 每 18–40s 随机手势（挥手/点头/竖拇指）。
 * GLB 放 public/models/，运行时 GLTFLoader 异步加载；加载完成前 show() 挂起。
 */
export function createAvatarView(scene: THREE.Scene): AvatarView {
  const group = new THREE.Group()
  group.visible = false
  scene.add(group)

  let loaded = false
  let pendingSeats: Seat[] | null = null
  let clips: THREE.AnimationClip[] = []
  const mixers: THREE.AnimationMixer[] = []
  const instances: THREE.Object3D[] = []
  const shadows: THREE.Mesh[] = []
  let idleActions: THREE.AnimationAction[] = []
  let gestureTimer: number | null = null
  let backTimer: number | null = null
  let gestureLooping = false

  const clearTimers = (): void => {
    if (gestureTimer !== null) { clearTimeout(gestureTimer); gestureTimer = null }
    if (backTimer !== null) { clearTimeout(backTimer); backTimer = null }
  }

  const applySeatColor = (root: THREE.Object3D, hex: number): void => {
    const desat = new THREE.Color(0xb9b2a3)
    root.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh || !mesh.material) return
      const mats = Array.isArray(mesh.material) ? [...mesh.material] : [mesh.material]
      for (let k = 0; k < mats.length; k++) {
        const m = mats[k] as THREE.MeshStandardMaterial
        if (!m || !m.isMeshStandardMaterial) continue
        const c = m.clone()
        if (m.name === 'Main') {
          c.color.setHex(hex).lerp(desat, 0.18)
          c.metalness = 0.08
          c.envMapIntensity = 0.35
        } else {
          c.metalness = Math.min(c.metalness, 0.15)
        }
        c.roughness = Math.max(c.roughness, MATTE_ROUGHNESS)
        mats[k] = c
      }
      mesh.material = Array.isArray(mesh.material) ? mats : mats[0]
    })
  }

  const shadowTex = makeShadowTexture()

  const loader = new GLTFLoader()
  loader.load(
    'models/robot-expressive.glb',
    (gltf) => {
      clips = gltf.animations
      const src = gltf.scene
      const height = new THREE.Box3().setFromObject(src)
      const scale = TARGET_HEIGHT / Math.max(height.max.y - height.min.y, 1e-3)

      for (const [i, seat] of AI_SEATS.entries()) {
        // SkeletonUtils.clone：逐实例克隆骨骼（src.clone 共享 skeleton 会致蒙皮错位）
        const inst = cloneSkeleton(src)
        applySeatColor(inst, SEAT_COLORS[i])
        inst.scale.setScalar(scale)

        const [sx, sz] = SEAT_POS[seat]
        const len = Math.hypot(sx, sz) || 1
        inst.position.set((sx / len) * AVATAR_RADIUS, 0, (sz / len) * AVATAR_RADIUS)
        const bbox = new THREE.Box3().setFromObject(inst)
        inst.position.y = 0.06 - bbox.min.y // 脚落绒面
        inst.lookAt(0, 0.6, 0) // 面向桌心
        reposeArms(inst) // 手臂自然下垂到身体左右两侧（Idle 不动手臂，矫正不被覆盖）
        group.add(inst)
        instances.push(inst)

        // 接触阴影（独立子物体：不随模型缩放/动画，贴在绒面上）
        // depthTest:false 是刻意的：桌布/桌沿几何高度不保证低于脚底 1mm 的平面，关掉深度测试才稳定可见
        const shadow = new THREE.Mesh(
          new THREE.PlaneGeometry(2.1, 2.1),
          new THREE.MeshBasicMaterial({
            map: shadowTex, transparent: true, depthWrite: false, depthTest: false, opacity: 1,
          }),
        )
        shadow.rotation.x = -Math.PI / 2
        shadow.position.set(inst.position.x, 0.0625, inst.position.z)
        shadow.renderOrder = 3
        shadow.visible = false
        group.add(shadow)
        shadows.push(shadow)

        const mixer = new THREE.AnimationMixer(inst)
        mixers.push(mixer)
      }
      // 基准：Idle 循环
      idleActions = mixers.map((m) => {
        const idle = m.clipAction(THREE.AnimationClip.findByName(clips, BASE_ANIM) ?? clips[0])
        idle.reset()
        idle.play()
        return idle
      })
      loaded = true
      if (pendingSeats) applySeats(pendingSeats)
    },
    undefined,
    (err) => console.error('[AvatarView] AI 形象加载失败：', err),
  )

  const playGesture = (name: string): void => {
    const clip = THREE.AnimationClip.findByName(clips, name)
    if (!clip) return
    const gestActions = mixers.map((m, k) => {
      const g = m.clipAction(clip)
      g.reset()
      g.setLoop(THREE.LoopOnce, 0)
      g.clampWhenFinished = true
      idleActions[k].crossFadeTo(g, 0.25, false)
      g.play()
      return g
    })
    // 手势播完淡回 Idle
    backTimer = window.setTimeout(() => {
      backTimer = null
      for (let k = 0; k < gestActions.length; k++) gestActions[k].crossFadeTo(idleActions[k], 0.4, false)
    }, clip.duration * 1000 + 350)
  }

  const scheduleGestures = (): void => {
    if (!loaded || gestureLooping) return
    gestureLooping = true
    const loop = (): void => {
      if (!group.visible) { gestureLooping = false; return }
      gestureTimer = window.setTimeout(() => {
        gestureTimer = null
        if (!group.visible) { gestureLooping = false; return }
        playGesture(GESTURES[(Math.random() * GESTURES.length) | 0])
        loop()
      }, 18000 + Math.random() * 22000)
    }
    loop()
  }

  /** 按座位列表显隐三个形象（实例仅存在 1/2/3 座，座 0 自然不显示）。 */
  const applySeats = (seats: Seat[]): void => {
    const want = new Set(seats)
    for (let i = 0; i < instances.length; i++) instances[i].visible = want.has(AI_SEATS[i])
    for (let i = 0; i < shadows.length; i++) shadows[i].visible = want.has(AI_SEATS[i])
    const anyVisible = instances.some((m) => m.visible)
    group.visible = anyVisible
    if (anyVisible) scheduleGestures()
  }
  const showAt = (seats: Seat[]): void => {
    if (!loaded) { pendingSeats = seats; return }
    applySeats(seats)
  }

  return {
    show: () => showAt(AI_SEATS),
    hide: () => {
      pendingSeats = null
      applySeats([])
      clearTimers()
    },
    showAt,
    isVisible: () => group.visible,
    isLoaded: () => loaded,
    getGroup: () => group,
    update: (dt) => {
      for (const m of mixers) m.update(dt)
    },
    dispose: () => {
      clearTimers()
      scene.remove(group)
      shadowTex.dispose()
      for (const s of shadows) {
        s.geometry.dispose()
        ;(s.material as THREE.Material).dispose()
      }
      for (const m of mixers) {
        m.stopAllAction()
        m.uncacheRoot(m.getRoot())
      }
      group.traverse((o) => {
        const mesh = o as THREE.Mesh
        if (!mesh.isMesh) return
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        for (const mt of mats) (mt as THREE.Material).dispose()
        mesh.geometry.dispose()
      })
    },
  }
}
