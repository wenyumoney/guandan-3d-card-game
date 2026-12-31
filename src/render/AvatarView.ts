import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { Seat } from '../core/deal'
import { playFootprint, SEAT_POS } from './Table'
import { makePlinth } from './Joinery'
import { finishGuardians } from './Finishes'
import { fetchCompatibleGuardian, fetchGuardian } from './GuardianDownload'
import { makeStandbyGuardians } from './StandbyGuardians'
import { cardBackTexture, guardianFootprint } from './textures'
import { CARD_H, CARD_W, stock } from './CardMesh'

export type Guardian = 1 | 2 | 3
export type ModelStatus = 'loading' | 'standby' | 'standard' | 'detail'

export interface AvatarView {
  readonly ready: Promise<boolean>
  onReady(cb: () => void): () => void
  modelStatus(): ModelStatus
  onModelStatus(cb: () => void): () => void
  retryModels(): Promise<boolean>
  setHighQuality(enabled: boolean): void
  cover(enabled: boolean): void
  pick(ray: THREE.Raycaster): Guardian | undefined
  exhibit(seat: Guardian | null): Promise<boolean>
  holdFan(visible: boolean): void
  rotate(delta: number, velocity?: number): void
  react(seat?: Seat): void
  watchPlay(seat: Seat, count: number, tier: number): void
  passCard(from: Seat, to: Seat): void
  origin(seat: Seat): THREE.Vector3 | undefined
  show(): void
  hide(): void
  /** 每个远端玩家均有角色，控制方式另在座位名牌标识。 */
  showAt(aiSeats: Seat[]): void
  setTurn(seat: number, counts: number[]): void
  isVisible(): boolean
  isLoaded(): boolean
  detailState(): { modelStatus: ModelStatus; detailedReady: boolean; usingDetail: boolean; usingStandby: boolean }
  getGroup(): THREE.Group
  getInstances(): THREE.Object3D[]
  update(dt: number, speed?: number): void
  dispose(): void
}

interface Attention {
  age: number
  aim: number
  dip: number
  force: number
  yaw: number
  pitch: number
}

interface Motion {
  attention: Attention
  action: number
  gesture: number
  lift: number
  gaze: number
  grip: number
  lowered: number
}

// 眼睑闭合比睁开更快。在最短的一次眨眼中也完全闭合约 35 毫秒。
function blinkAt(elapsed: number, duration: number): number {
  if (elapsed <= 0 || elapsed >= duration) return 0
  const t = elapsed / duration
  return t < .35 ? THREE.MathUtils.smoothstep(t, 0, .35) : 1 - THREE.MathUtils.smoothstep(t, .545, 1)
}

function playerRig(model: THREE.Group, seat: Guardian, backs: THREE.Material, shade: THREE.Material) {
  const side = seat === 2 ? 0 : seat === 1 ? 1 : -1
  const root = model.getObjectByName('Player' + seat)!
  const head = model.getObjectByName('Head' + seat)!
  const fan = model.getObjectByName('Fan' + seat)!
  model.getObjectByName('Left' + seat)!.name = 'pawLeft'
  model.getObjectByName('Right' + seat)!.name = 'pawRight'
  root.position.set(side * 5.47, .025, side ? -.29 : -4.07)
  root.rotation.y = -side * 1.13
  if (!side) root.scale.setScalar(1.025)
  root.traverse(o => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = true
      o.receiveShadow = true
    }
  })
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(3.5, 3.1), shade)
  shadow.rotation.x = -Math.PI / 2
  shadow.position.set(0, .003, .18)
  shadow.userData.decoration = true
  root.add(shadow)

  // 牌背与玩家手牌共用几何体，每副牌仅显示有牌/无牌和最多五张的扇面。
  const cards = new THREE.InstancedMesh(stock, backs, 5)
  cards.castShadow = cards.receiveShadow = true
  const slot = new THREE.Object3D()
  fan.rotation.x = -.51
  // 偶数余牌以半个间距对称居中。只在扇面张数改变时更新实例矩阵。
  const layOutFan = (count: number) => {
    cards.count = count
    for (let index=0; index<count; index++) {
      const i = index - (count - 1) * .5
      slot.scale.setScalar(.51)
      slot.position.set(i * CARD_W * (.192 + .014 * (5-count)), CARD_H * (.113 - .014 * i * i), -.033 + i * .011)
      slot.rotation.set(.015 * Math.abs(i), -.006 * i, -i * .238)
      slot.updateMatrix()
      cards.setMatrixAt(index, slot.matrix)
    }
    cards.instanceMatrix.needsUpdate = true
  }
  layOutFan(5)
  // 满扇的包围盒也包含局末窄扇，避免逐帧重新计算。
  cards.computeBoundingBox()
  cards.computeBoundingSphere()
  fan.add(cards)
  const tail = root.getObjectByName('Tail' + seat)
  const pendant = head.getObjectByName('Pendant' + seat)
  const bell = root.getObjectByName('Bell' + seat)
  const ears = ['L','R'].map(d => head.getObjectByName('Ear' + d + seat))
  const arms = ['L','R'].map(d => root.getObjectByName('Arm' + d + seat))
  const wings = ['L','R'].map(d => root.getObjectByName('Wing' + d + seat))
  const feathers = wings.map(wing => {
    const shapes: number[][] = []
    wing?.traverse(node => {
      if (node instanceof THREE.Mesh && node.morphTargetInfluences) shapes.push(node.morphTargetInfluences)
    })
    return shapes
  })
  const left = root.getObjectByName('pawLeft')!
  const paw = root.getObjectByName('pawRight')!
  const rest = paw.position.clone()
  const wrist = new THREE.Vector3()
  const forearm = new THREE.Vector3()
  const surfaces: THREE.Mesh[] = []
  root.traverse(o => {
    if (o instanceof THREE.Mesh && !o.userData.decoration && !o.name.startsWith('Lid')) surfaces.push(o)
  })
  const eyes = ['L','R'].map(d => head.getObjectByName('Eye' + d + seat))
  const lids = ['L','R'].map(d => head.getObjectByName('Lid' + d + seat) as THREE.Mesh | undefined)
  const baseAngle = -side * 1.13
  const home = root.position.clone()
  const homeScale = root.scale.x
  const aperture = [3.29, 4.37, 3.81][seat - 1]
  const blinkSpan = [.181, .216, .233][seat - 1]
  const breathRate = [1.89, 1.276, 1.55][seat - 1]
  const geometry = [1, 1.185, 1.17][seat - 1]
  const handDepth = fan.position.z
  const headHeight = head.position.y
  let action = 2
  let gesture = 2
  let lift = 0
  let gaze = 0
  let grip = 0, lowered = 0
  const idle = (): Attention => ({age:2, aim:0, dip:0, force:0, yaw:0, pitch:0})
  let attention = idle()
  let exhibition = false

  return {
    root, seat, surfaces,
    motion: (): Motion => ({attention: {...attention}, action, gesture, lift, gaze, grip, lowered}),
    arrange(shown: Guardian | null, cover: boolean, motion?: Motion) {
      attention = motion?.attention ?? idle()
      action = motion?.action ?? 2
      gesture = motion?.gesture ?? 2
      lift = motion?.lift ?? 0
      gaze = motion?.gaze ?? 0
      grip = motion?.grip ?? 0
      lowered = motion?.lowered ?? 0
      root.visible = shown === null || seat === shown
      exhibition = shown === seat || cover
      root.position.copy(home)
      if (exhibition) root.position.set(0, .174, 0)
      root.scale.setScalar(exhibition ? geometry : homeScale)
      root.rotation.y = exhibition ? -.24 : baseAngle
      if (cover) {
        root.position.set(side * 1.876 + (side === 1 ? .071 : 0), .025, side ? -.08 : .698)
        root.rotation.y = -side * .4 - .07
        root.scale.setScalar(seat === 1 ? .961 : seat === 2 ? 1.057 : 1)
      }
    },
    watch(x: number, z: number, force: number) {
      // 在每一席的局部坐标内量出落牌方向。收小实际角度，近处的牌不会引起过度扭头。
      const dx = x - home.x, dz = z - home.z
      const yaw = Math.atan2(dx,dz) - baseAngle - side*.315
      const tilt = Math.atan2(headHeight, Math.hypot(dx,dz))
      attention.age = -[.018,.049,.031][seat-1]
      attention.force = force
      attention.aim = THREE.MathUtils.clamp(yaw, -.49, .49) * (.52 + force*.31)
      attention.dip = THREE.MathUtils.clamp(tilt, .19, .57) * (.36 + force*.28)
    },
    origin() {
      return fan.localToWorld(new THREE.Vector3(0, CARD_H * .194, .04))
    },
    update(t: number, dt: number, turn: number, count: number, reduced: boolean, speed: number, cover: boolean, fold = 0) {
      const time = t + seat * 2.74
      lift = THREE.MathUtils.damp(lift, seat === turn ? 1 : 0, 7, dt)
      action += dt * speed
      gesture += dt
      // 出牌时手先向前送，点头与佩饰依次跟进，收回时保留很轻的回摆。
      const envelope = (at: number, duration: number) =>
        !reduced && at > 0 && at < duration ? Math.sin(Math.PI * at / duration) ** 2 : 0
      const shown = THREE.MathUtils.clamp(count, 0, 5)
      if (shown !== cards.count) layOutFan(shown)
      // 鉴赏时收牌只作用于模型。实际牌数仍由单机或服务器管理。
      cards.visible = fold < 1
      cards.scale.setScalar(Math.max(.001, 1 - fold))
      cards.position.set(0, -.116 * fold, -.142 * fold)
      const close = shown ? (5 - shown) / 4 + .11 * fold : .11
      const empty = shown ? fold : 1
      grip = reduced ? close : THREE.MathUtils.damp(grip, close, 22, dt * speed)
      // 最后一手先送牌再将爪子搁在膝前。下一副重新抬起，不影响发牌逻辑。
      lowered = reduced ? empty : THREE.MathUtils.damp(lowered, action < .18 ? 0 : empty, 9, dt * speed)
      const send = envelope(action, .30)
      const nod = envelope(action - .065, .43)
      const wave = envelope(gesture, .74) * (exhibition ? 1 : .683)
      const tilt = wave * Math.cos(gesture * 7.45)
      const swing = envelope(gesture - .17, .87) * Math.sin((gesture - .17) * 13.65)
      // 各自呼吸，换气时头颈先动，手腕和吊饰略慢。静候时视线有短暂停留。
      const phase = time * breathRate + .19 * Math.sin(.486 * time)
      const breath = Math.sin(phase)
      const follow = Math.sin(phase - .36)
      const aside = envelope((time + .33) % (aperture * 1.619), 1.53) * Math.sin(time * .451)
      const looking = exhibition || turn < 0 ? 0 : [0, 1, 0, -1][turn] || 0
      gaze = THREE.MathUtils.damp(gaze, looking * .12 - side * .1 * lift, 5, dt)
      // 先顺着牌看过去，再短暂低头，下一次压牌能平滑接续。大牌落桌时耳、翼与铃各自回弹。
      const look = attention
      look.age += dt
      const jolt = look.force * envelope(look.age, .238)
      const settle = look.force * envelope(look.age - .091, .667) * Math.sin((look.age - .091)*16)
      const interest = envelope(look.age, .76 + look.force * .42)
      look.yaw = reduced ? 0 : THREE.MathUtils.damp(look.yaw, look.aim*interest, 14, dt)
      look.pitch = reduced ? 0 : THREE.MathUtils.damp(look.pitch, look.dip*interest, 11, dt)
      const tiltX = cover ? -.151 : exhibition ? -.056 : -.288
      const turnY = exhibition ? 0 : side * .315
      head.position.y = headHeight + .007 * breath + lift * .015 - nod * .016 + wave * .014 + jolt * .052
      head.rotation.set(tiltX + .012 * breath + nod * .155 + tilt * .114 + look.pitch - jolt * .116,
        turnY + gaze + look.yaw + .021 * follow + .075 * aside + (seat === 2 ? .301 : .106) * tilt,
        .019 * Math.cos(time * .78) + (seat === 2 ? .142 : -.108) * wave, 'YXZ')
      fan.position.y = .562 + .007 * follow + lift * .038 + send * .056 + wave * .05 - lowered * .184
      fan.position.z = handDepth + send * .099 + wave * .057 - lowered * .155 + grip * .038
      fan.rotation.x = -.51 - .128 * send + .073 * lift + .246 * lowered
      fan.rotation.z = .014 * Math.cos(phase - .29) + .077 * lift + tilt * .119
      if (tail) {
        tail.rotation.y = (.035 + (seat === 3 ? .091 : 0)) * Math.sin(.83 * phase - .6) + .149 * swing + .092 * settle
        tail.rotation.z = seat === 3 ? -.033 * follow - .121 * wave : tilt * .078
      }
      if (bell) bell.rotation.z = .023 * follow + .271 * swing + .206 * settle + .156 * envelope(action - .19, .41)
      if (pendant) {
        pendant.rotation.z = .026 * follow - head.rotation.z + .221 * swing + .208 * settle
        pendant.rotation.x = -.67 * (head.rotation.x - tiltX) + .091 * envelope(action - .178, .58)
      }
      // 朱漆猫松开一只爪招手，另一只爪保持握牌。青鸮展翼，白兔双耳错时弹起。
      const beckon = seat === 3 ? envelope(gesture, .945) : 0
      const pawRoll = Math.sin((gesture - .18) * 16.2) * beckon
      const half = rest.x - .22 * grip
      left.position.x = -half
      left.rotation.x = (seat === 3 ? .353 : 0) + .42 * lowered
      left.rotation.z = -.122 * lowered
      paw.position.copy(rest)
      paw.position.x = half + .299 * beckon + .039 * pawRoll
      paw.position.y += .603 * beckon + .032 * pawRoll
      paw.position.z += .145 * beckon
      paw.rotation.x = left.rotation.x - 1.58 * beckon + .192 * pawRoll
      paw.rotation.z = .122 * lowered - .12 * beckon + .178 * pawRoll
      // 三席的等待间隔长短交替，眨眼时刻彼此错开。
      const beat = (t + .782 * seat) % (2 * aperture + .91)
      const blink = reduced ? 0 : Math.max(
        blinkAt(beat, blinkSpan), blinkAt(beat - aperture, blinkSpan * 1.09),
        blinkAt(gesture - .093, seat === 3 ? .338 : blinkSpan),
      )
      for (let i = 0; i < 2; i++) {
        const sign = i ? 1 : -1
        const arm = arms[i]
        if (arm) {
          // 手爪是扇面的子节点，前臂从肩部独立转动。取掌根在身体坐标中的位置，
          // 按 Blender 袖口中心校正臂长和旋转，让收牌、挥爪、送牌都保持连接。
          const hand = i ? paw : left
          wrist.set(sign * .043, -.005, -.132).applyQuaternion(hand.quaternion).add(hand.position)
            .applyQuaternion(fan.quaternion).add(fan.position).sub(arm.position)
          const radial = .10 ** 2 + .227 ** 2
          const length = Math.sqrt(Math.max(.22, wrist.lengthSq() - radial))
          arm.scale.z = THREE.MathUtils.clamp(length / .583, .81, 1.36)
          forearm.set(-sign * .10, -.227, .583 * arm.scale.z)
          arm.quaternion.setFromUnitVectors(forearm.normalize(), wrist.normalize())
        }
        const wing = wings[i]
        if (wing) {
          const spread = envelope(gesture - i * .032, .81) * (exhibition ? 1 : .683)
          for (const weight of feathers[i]) weight[0] = Math.max(spread, .298*jolt + .115*Math.abs(settle))
          wing.rotation.z = sign * (.045 + .017 * follow + .066 * send + .112 * Math.cos(gesture * 12) * spread)
          wing.rotation.y = sign * (.027 * wave + .15 * tilt)
        }
        const ear = ears[i]
        const twitch = envelope((time + i * .16) % (aperture + 1.7 + i * .81), .291)
        if (ear) {
          ear.rotation.x = .012 * follow + .091 * nod + (seat === 2 ? .039 : .14) * twitch + swing * .102 + .155 * settle - jolt * .121
          ear.rotation.z = (i ? 1 : -1) * (.019 * follow - .064 * twitch - .112 * wave - (seat === 1 ? .231 * envelope(gesture - i * .136, .53) : 0))
        }
        const eye = eyes[i]
        if (eye) {
          // 先看再转头。鸮主要用头颈定位，闭眼时角膜回到眼睑的基准曲面。
          const travel = (1 - blink) * (seat === 2 ? .12 : 1)
          eye.rotation.y = travel * (gaze * .12 + (look.aim * interest - look.yaw * .67) * .16 + aside * .025)
          eye.rotation.x = travel * (nod * .034 + (look.dip * interest - look.pitch * .68) * .18 - .009 * follow)
        }
        const lid = lids[i]
        if (lid?.morphTargetInfluences) {
          lid.visible = blink > .004
          const poses = lid.morphTargetInfluences
          for (let j = 0; j < poses.length; j++) {
            poses[j] = Math.max(0, 1 - Math.abs(1 + j - blink * poses.length))
          }
        }
      }
    },
    play() { action = 0; attention.age = 2 },
    react() { gesture = 0 },
  }
}

export function createAvatarView(scene: THREE.Scene, prepare: (model: THREE.Group) => Promise<void>): AvatarView {
  const group = new THREE.Group()
  group.visible = false
  scene.add(group)
  const backs = new THREE.MeshStandardMaterial({ map: cardBackTexture(), side: THREE.DoubleSide, alphaTest: .5, roughness: .62 })
  const shade = new THREE.MeshBasicMaterial({ map: guardianFootprint(), transparent: true, depthWrite: false })
  let players: ReturnType<typeof playerRig>[] = []
  let aiSeats: Seat[] = [1,2,3]
  let active = -1
  let counts = [27, 27, 27, 27]
  let cover = false
  let highQuality = false
  let shown: Guardian | null = null
  let plinth: THREE.Group | undefined
  let angle = 0
  let spin = 0
  let folded = false, fold = 0
  let t = 0
  let disposed = false
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const listeners = new Set<() => void>()
  const statusListeners = new Set<() => void>()
  const mobile = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|MicroMessenger/i.test(globalThis.navigator?.userAgent ?? '')
  const release = (tree: THREE.Object3D, ownedTextures = false): void => {
    const geometries = new Set<THREE.BufferGeometry>()
    const materials = new Set<THREE.Material>()
    tree.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return
      if (o instanceof THREE.InstancedMesh) o.dispose()
      if (o.geometry !== stock) geometries.add(o.geometry)
      for (const m of [o.material].flat()) if (m !== backs && m !== shade) materials.add(m)
    })
    for (const geometry of geometries) geometry.dispose()
    const textures = new Set<THREE.Texture>()
    for (const m of materials) {
      if (ownedTextures) for (const value of Object.values(m)) if (value instanceof THREE.Texture) textures.add(value)
      m.dispose()
    }
    for (const texture of textures) texture.dispose()
  }
  type SetOfRigs = {model: THREE.Group; rigs: ReturnType<typeof playerRig>[]; releaseFinish?: () => void}
  type ModelSlot = {
    file: string
    detailed?: boolean
    attempted?: boolean
    ready?: SetOfRigs
    pending?: Promise<boolean>
    controller?: AbortController
    retryOnResume?: Promise<boolean>
  }
  const loader = new GLTFLoader()
  const standard: ModelSlot = {file:'guardians.glb'}
  const fine: ModelSlot = {file:'guardians-detail.glb', detailed:true}
  let menuRetry: ReturnType<typeof setTimeout> | undefined
  let standby: SetOfRigs | undefined
  let displayed: SetOfRigs | undefined
  const rig = (model: THREE.Group) => ([1,2,3] as const).map(seat => playerRig(model,seat,backs,shade))
  const preferred = () => (shown || highQuality ? fine.ready : undefined) ?? standard.ready

  function modelStatus(): ModelStatus {
    if (displayed && displayed === fine.ready) return 'detail'
    if (displayed && displayed === standard.ready) return 'standard'
    return standard.pending || ((shown || highQuality) && fine.pending) ? 'loading' : 'standby'
  }
  let lastStatus: ModelStatus = 'loading'
  function reportStatus() {
    const next = modelStatus()
    if (next === lastStatus) return
    lastStatus = next
    for (const notify of statusListeners) notify()
  }

  function arrange(keepMotion = false) {
    let next = preferred()
    if (!next && group.visible) {
      if (!standby) {
        const model = makeStandbyGuardians()
        standby = {model, rigs:rig(model)}
      }
      next = standby
    }
    const previous = keepMotion ? players : undefined
    if (displayed !== next) {
      if (displayed) group.remove(displayed.model)
      if (next) group.add(next.model)
      displayed = next
      players = next?.rigs ?? []
    }
    for (const p of players) {
      p.root.userData.ai = aiSeats.includes(p.seat)
      p.arrange(shown, cover, previous?.[p.seat - 1]?.motion())
      // 切画质时接续出牌、展翼和抬头动作，不重播也不改变手中剩余张数。
      if (shown) p.root.rotation.y = angle
      if (cover || keepMotion) p.update(t, 0, active, counts[p.seat], reduced.matches, 1, cover, fold)
    }
    if (cover || keepMotion) group.updateMatrixWorld(true)
    reportStatus()
  }

  async function parseModel(bytes: ArrayBuffer, path: string) {
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const parse = loader.parseAsync(bytes, path).then(result => {
      if (timedOut) release(result.scene, true)
      return result.scene
    })
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        reject(new Error('茶宠模型解析超时'))
      }, 9000)
    })
    return Promise.race([parse, deadline]).finally(() => clearTimeout(timer))
  }

  async function loadRigs(slot: ModelSlot, retry: boolean): Promise<SetOfRigs | undefined> {
    const directory = import.meta.env.BASE_URL + 'models/'
    const controller = slot.controller = new AbortController()
    let model: THREE.Group
    try {
      const bytes = await fetchGuardian(directory + slot.file, controller, retry)
      if (disposed) return
      model = await parseModel(bytes, directory)
    } catch (error) {
      // 普通下载和强制重载都失败后才切换，避免正常设备多传一份模型。
      // 原控制器可能已超时。新控制器仍属于同一次加载，反复点重试不会并发。
      if (!mobile || !retry || slot.detailed || disposed || preferred()) throw error
      const fallback = slot.controller = new AbortController()
      const raw = await fetchCompatibleGuardian(import.meta.env.BASE_URL + 'compat/guardians.bin', fallback)
      if (disposed) return
      model = await parseModel(raw, directory)
    }
    let releaseFinish: (() => void) | undefined
    let retained = false
    try {
      if (disposed) return
      if (slot.detailed) releaseFinish = finishGuardians(model)
      const rigs = rig(model)
      await prepare(model)
      if (disposed) return
      retained = true
      return {model, rigs, releaseFinish}
    } finally {
      if (!retained) {
        release(model, true)
        releaseFinish?.()
      }
    }
  }

  function load(slot: ModelSlot): Promise<boolean> {
    if (disposed || slot.ready) return Promise.resolve(!disposed && !!slot.ready)
    if (slot.pending) return slot.pending
    if (slot === standard) clearTimeout(menuRetry)
    const retry = !!slot.attempted
    slot.attempted = true
    slot.pending = loadRigs(slot, retry).then(result => {
      if (!result) return false
      slot.ready = result
      if (preferred() !== displayed) arrange(true)
      for (const listener of listeners) listener()
      return true
    }, (error: unknown) => {
      if (!disposed) {
        const message = slot.detailed ? '精细模型未能载入，保留当前角色。' : '茶宠模型未能载入，保留牌桌模式。'
        console.warn(message, error instanceof Error ? error.message : '')
        // 手机停留在封面也有一次自恢复机会。进桌、切画质或手动重试优先。
        if (mobile && slot === standard && !retry && !group.visible) {
          menuRetry = setTimeout(() => {
            const menu = globalThis.document?.getElementById('menu')
            if (menu && !document.hidden && !menu.classList.contains('viewing') && !disposed && !preferred()) {
              void load(standard)
            }
          }, 2000)
        }
      }
      return false
    }).finally(() => {
      slot.pending = undefined
      slot.controller = undefined
      reportStatus()
    })
    reportStatus()
    return slot.pending
  }
  void load(standard)

  let retriedOnEntry = false
  function enterTable() {
    group.visible = true
    if (!displayed) arrange()
    if (standard.ready || retriedOnEntry) return
    retriedOnEntry = true
    const inFlight = standard.pending
    if (inFlight) void inFlight.then(ok => {
      if (!ok && group.visible && !cover && !shown) void load(standard)
    })
    else void load(standard)
  }

  function retryModels() {
    const regular = load(standard)
    if (!shown && !highQuality) return regular
    const precise = load(fine)
    // 两个文件互不依赖，任意一个成功即可继续。
    return Promise.race([regular.then(ok => ok || precise), precise.then(ok => ok || regular)])
  }

  function recover(slot: ModelSlot) {
    if (slot.ready) return
    const inFlight = slot.pending
    if (!inFlight) void load(slot)
    else if (slot.retryOnResume !== inFlight) {
      slot.retryOnResume = inFlight
      void inFlight.then(ok => {
        if (slot.retryOnResume === inFlight) slot.retryOnResume = undefined
        if (!ok && !globalThis.document?.hidden && (!slot.detailed || shown || highQuality)) void load(slot)
      })
    }
  }
  function resume() {
    if (globalThis.document?.hidden) return
    recover(standard)
    if (shown || highQuality) recover(fine)
  }
  globalThis.document?.addEventListener('visibilitychange', resume)
  globalThis.window?.addEventListener('online', resume)

  return {
    get ready() { return standard.pending ?? Promise.resolve(!!standard.ready) },
    onReady(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    modelStatus,
    onModelStatus(cb) {
      statusListeners.add(cb)
      return () => { statusListeners.delete(cb) }
    },
    retryModels,
    setHighQuality(enabled) {
      const changed = highQuality !== enabled
      highQuality = enabled
      if (changed && fine.ready && !shown) arrange(true)
      else if (changed) reportStatus()
      if (enabled) {
        void load(standard)
        void load(fine)
      }
    },
    cover(enabled) {
      cover = enabled
      group.visible = cover
      arrange()
    },
    pick(ray) {
      if (!cover || shown || !group.visible) return
      // 忽略桌上的接触阴影与闭合时才可见的眼睑。相邻模型重叠时取最近的三角面。
      const hit = ray.intersectObjects(players.flatMap(p => p.surfaces), false)[0]
      return hit && players.find(p => p.surfaces.includes(hit.object as THREE.Mesh))?.seat
    },
    exhibit(seat) {
      cover = false
      shown = seat
      if (!shown) { folded = false; fold = 0 }
      if (seat && !plinth) {
        plinth = makePlinth()
        group.add(plinth)
      }
      if (plinth) plinth.visible = !!seat
      group.visible = seat !== null
      spin = 0
      angle = seat === 3 ? .225 : -.225
      arrange()
      if (!seat) return Promise.resolve(!!standard.ready)
      return retryModels()
    },
    holdFan(visible) { if (shown) folded = !visible },
    rotate(delta, velocity = 0) {
      angle = (angle + delta) % (2 * Math.PI)
      spin = reduced.matches ? 0 : THREE.MathUtils.clamp(velocity, -6.5, 6.5)
    },
    react: seat => {
      const actor = seat ?? shown
      if (actor && group.visible) players.find(p => p.seat === actor && p.root.visible)?.react()
    },
    passCard(from, to) {
      if (!group.visible || cover || shown || reduced.matches) return
      const [sx,sz] = SEAT_POS[from], [tx,tz] = SEAT_POS[to]
      for (const p of players) {
        if (!p.root.visible) continue
        if (p.seat === from) p.play()
        else p.watch((sx+tx)*.5, (sz+tz)*.5, 0)
      }
    },
    watchPlay(seat, count, tier) {
      if (!group.visible || cover || shown || reduced.matches) return
      const {x,z} = playFootprint(seat,count)
      const force = tier ? Math.min(.39 + (tier - 4) * .133, 1) : 0
      for (const p of players) {
        if (p.seat !== seat && p.root.visible) p.watch(x,z,force)
      }
    },
    origin: seat => players.find(p => p.seat === seat && p.root.visible && group.visible)?.origin(),
    show: enterTable,
    showAt: seats => {
      enterTable()
      aiSeats = seats
      for (const p of players) p.root.userData.ai = seats.includes(p.seat)
    },
    hide: () => { group.visible = false },
    setTurn: (seat, next) => {
      for (const p of players) if (next[p.seat] < counts[p.seat]) p.play()
      active = seat
      counts = next.slice()
    },
    getGroup: () => group,
    getInstances: () => players.map(p => p.root),
    isVisible: () => group.visible,
    isLoaded: () => !!displayed && displayed !== standby,
    detailState: () => ({
      modelStatus: modelStatus(),
      detailedReady: !!fine.ready,
      usingDetail: !!fine.ready && displayed === fine.ready,
      usingStandby: !!standby && displayed === standby,
    }),
    update(dt, speed = 1) {
      if (!group.visible) return
      if (shown && !reduced.matches && Math.abs(spin) > .003) {
        angle += spin * dt
        spin *= Math.exp(-dt * 5.44)
      }
      if (shown) {
        const step = reduced.matches ? 1 : dt / .31
        fold = folded ? Math.min(1,fold + step) : Math.max(0,fold - step)
      }
      t += reduced.matches ? 0 : dt
      for (const p of players) {
        if (!p.root.visible) continue
        if (shown) p.root.rotation.y = angle
        p.update(t, reduced.matches ? 1 : dt, active, counts[p.seat], reduced.matches, speed, cover, THREE.MathUtils.smoothstep(fold,0,1))
      }
    },
    dispose() {
      disposed = true
      clearTimeout(menuRetry)
      scene.remove(group)
      globalThis.document?.removeEventListener('visibilitychange', resume)
      globalThis.window?.removeEventListener('online', resume)
      listeners.clear()
      statusListeners.clear()
      for (const slot of [standard,fine]) {
        slot.controller?.abort()
        if (slot.ready) release(slot.ready.model, true)
        slot.ready?.releaseFinish?.()
      }
      if (standby) release(standby.model)
      if (plinth) release(plinth)
      backs.dispose()
      shade.dispose()
    },
  }
}
