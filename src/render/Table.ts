import * as THREE from 'three'
import { type Card } from '../core/cards'
import { type Seat } from '../core/deal'
import { createCardMesh, stock, CARD_W, CARD_H } from './CardMesh'
import { cardBackTexture, feltTexture, shadowTexture } from './textures'
import { fitTableEdge } from './Joinery'
import { Tweens, easeOutCubic, linear } from './tween'

/** 座位平面坐标 (x,z)：0=你(南) 1=下家(东) 2=队友(北) 3=上家(西)。 */
export const SEAT_POS: readonly [number, number][] = [
  [0, 3.4], [3.4, 0], [0, -3.4], [-3.4, 0],
]
// 各出牌区按屏幕上下左右分区，搭档与自己分居远近端。
const LANDING = [[0, 1.14], [2.713, -.615], [0, -2.19], [-2.713, -.615]] as const

/** 落牌位置、接触阴影与光圈共用牌组的实际边界。 */
export function playFootprint(seat: Seat, count: number) {
  const [x, z] = LANDING[seat]
  // 每带间隙至少留出牌叠厚度的投影，避免侧视时盖住另一家的牌头。
  const base = seat === 2 ? 1.54 : seat === 0 ? (count <= 2 ? 2.01 : 1.91) : 1.39
  // 六张以上的炸弹仍铺开牌头，限制各家最大占宽，避免整墩牌互相盖住。
  const spacing = count <= 4 ? .638 : count <= 6 ? .558 : count < 9 ? .47 : .422
  const scale = Math.min(base, (seat % 2 ? 3.28 : 4.59) / (CARD_W * (1 + (count - 1) * spacing)))
  const spread = CARD_W * spacing * scale
  const startX = (-(count - 1) / 2) * spread
  return { x, z, width: scale * CARD_W - 2*startX, height: scale * CARD_H, scale, spread, startX }
}

export interface TableView {
  group: THREE.Group
  /** 出牌落在该家座位前，保留至新一墩；onDone 落定回调（供音效/特效定时）。 */
  showPlay(cards: Card[], seat: Seat, onDone?: () => void, labels?: Map<string,string>): void
  /** 清掉全部四家出牌（新一墩领牌时调用）。 */
  clearAllPlays(reset?: 'round'): void
  /** 当前桌面（四家出牌槽）总牌数——供 QA 验证「出牌留桌」。 */
  shownCards(): number
  /** 进贡/还贡飞牌：一张牌从 from 家飞向 to 家（抛物）。 */
  tributeFly(from: Seat, to: Seat, card: Card, onDone?: () => void, onAir?: (speed: number) => void): void
  /** 返回本次发牌实际可见的进度。动画结束或被替换后为 1。 */
  dealFlourish(): (() => number) | undefined
  /** 中央出牌区组（调试/测量用）。 */
  getPlayGroup(): THREE.Group
}

/** 分层实木桌沿、黄铜嵌条、绣边台呢。缩放只作用于桌体，不拉伸牌和角色。 */
export function createTable(
  scene: THREE.Scene,
  tweens: Tweens,
  origin?: (seat: Seat) => THREE.Vector3 | undefined,
): TableView {
  const group = new THREE.Group()
  scene.add(group)
  const frame = new THREE.Group()
  frame.scale.x = 1.36
  group.add(frame)
  fitTableEdge(frame)
  const shade = new THREE.Mesh(new THREE.PlaneGeometry(13.4, 13.4),
    new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }))
  shade.rotation.x = -Math.PI / 2
  shade.position.y = -.56
  frame.add(shade)
  const felt = new THREE.Mesh(new THREE.CircleGeometry(4.75, 128),
    new THREE.MeshStandardMaterial({ map: feltTexture(), roughness: .98 }))
  felt.rotation.x = -Math.PI / 2
  felt.position.y = .02
  felt.receiveShadow = true
  frame.add(felt)

  const playGroup = new THREE.Group()
  group.add(playGroup)

  // 每家一个出牌槽，落在各自座位前；一整墩内四家的牌都留着，新一墩领牌时才清空
  const slots: THREE.Group[] = []
  const shadows: THREE.Mesh[] = []
  const shadowMat = new THREE.MeshBasicMaterial({map: shadowTexture(), transparent:true, depthWrite:false, opacity:.74})
  const shadowGeo = new THREE.PlaneGeometry()

  for (let s = 0; s < 4; s++) {
    const g = new THREE.Group()
    playGroup.add(g)
    slots.push(g)
    // 移动端关闭实时阴影时仍保留接触阴影。
    const shade = new THREE.Mesh(shadowGeo, shadowMat)
    shade.rotation.x = -Math.PI/2
    shade.visible = false
    shadows.push(shade)
    group.add(shade)
  }

  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  // 切后台时浏览器会暂停绘制，但联机操作仍在继续。一旦隐藏就静默收尾。
  // 另用真实时间防止冻结后补播，按最慢 0.7 倍速留出完整行程和 600ms 余量。
  function motion(duration: number, frame: (t: number) => void, finish: (current: boolean) => void) {
    const page = globalThis.document
    const deadline = performance.now() + duration * 1000 / .7 + 600
    const stop = () => {
      cancel()
      page?.removeEventListener('visibilitychange', onVisibility)
    }
    const end = (current: boolean) => {
      stop()
      finish(current)
    }
    const onVisibility = () => { if (page.hidden) end(false) }
    const cancel = tweens.add(duration, t => {
      if (page?.hidden || performance.now() > deadline) { end(false); return }
      frame(t)
      if (t === 1) end(true)
    }, { ease: linear })
    page?.addEventListener('visibilitychange', onVisibility)
    return stop
  }

  // 每手牌共享一次飞行，冻结或被替换时连尚未起飞的尾牌一起处理。
  const flying: Array<(() => void) | undefined> = []
  const clearSlot = (s: number): void => {
    flying[s]?.()
    flying[s] = undefined
    shadows[s].visible = false
    for (const c of [...slots[s].children]) {
      slots[s].remove(c)
      ;((c as THREE.Mesh).material as THREE.Material | undefined)?.dispose()
    }
  }
  const transfers = new Set<() => void>()
  let finishDeal: (() => void) | undefined
  const clearAllPlays = (reset?: 'round'): void => {
    if (reset === 'round') {
      finishDeal?.()
      for (const cancel of transfers) cancel()
    }
    for (let s = 0; s < 4; s++) clearSlot(s)
  }

  const showPlay = (cards: Card[], seat: Seat, onDone?: () => void, labels?: Map<string,string>): void => {
    clearSlot(seat) // 只替换该家自己的上一手，别家保留
    const [seatX, seatZ] = SEAT_POS[seat]
    const source = origin?.(seat) ?? new THREE.Vector3(seatX * .9, 1.12, seatZ * .9)
    const hidden = globalThis.document?.hidden
    const instant = hidden || !onDone || reduced.matches
    const { x: px, z: pz, scale, spread, startX, width } = playFootprint(seat, cards.length)
    const shadow = shadows[seat]
    shadow.position.set(px+.044, .028, pz+.032)
    shadow.scale.set(width * 1.48, scale * 1.58,1)
    shadow.visible = instant && cards.length > 0
    const flight = .348
    const delay = (i: number) => Math.min(i * .023, .162)
    const poses = cards.map((card, i) => {
      const m = createCardMesh(card, labels?.get(card.id), true)
      m.scale.setScalar(scale)
      m.castShadow = true
      const fx = px + startX + i * spread
      const fz = pz
      // 从座位实际牌扇取牌，先向前旋开，再在桌面滑过最后几厘米。
      const startScale = seat === 0 ? 1.26 : .51
      const yaw = [0, -1.13, 0, 1.13][seat]
      const roll = (i - (cards.length - 1) / 2) * -.085 + (seat % 2 ? yaw * .16 : .062)
      const height = .041 + i * .0102 * scale
      const offset = delay(i)
      slots[seat].add(m)
      return (elapsed: number) => {
        const t = THREE.MathUtils.clamp((elapsed - offset) / flight, 0, 1)
        const arc = Math.min(1, t / .92)
        const flat = 1 - easeOutCubic(arc)
        const distance = 1 - (1 - t) ** 1.48
        m.position.set(
          source.x + (fx - source.x) * distance,
          source.y * (1 - arc) + height * arc + .395 * 4 * arc * (1 - arc),
          source.z + (fz - source.z) * distance,
        )
        m.rotation.set(-Math.PI / 2 + flat * .966, yaw * flat, roll * (1 - t), 'YXZ')
        m.scale.setScalar(startScale + (scale - startScale) * easeOutCubic(t))
        if (i === 0 && t > .68) shadow.visible = true
      }
    })
    const place = (elapsed: number) => { for (const pose of poses) pose(elapsed) }
    if (instant || cards.length === 0) {
      place(1)
      if (!hidden) onDone?.()
      return
    }
    const duration = delay(cards.length - 1) + flight
    let landed = false
    place(0)
    flying[seat] = motion(duration, t => {
      const elapsed = t * duration
      place(elapsed)
      if (!landed && elapsed >= duration - flight * .08) {
        landed = true
        onDone()
      }
    }, current => {
      flying[seat] = undefined
      if (!current) place(1)
    })
  }

  const tributeFly = (from: Seat, to: Seat, card: Card, onDone?: () => void, onAir?: (speed: number) => void): void => {
    if (globalThis.document?.hidden) return
    if (reduced.matches) { onDone?.(); return }
    const endpoint = (seat: Seat) => {
      const [x, z] = SEAT_POS[seat]
      return origin?.(seat) ?? new THREE.Vector3(x * .91, seat === 0 ? .95 : .78, z * .91)
    }
    const start = endpoint(from)
    const end = endpoint(to)
    const paper = createCardMesh(card, undefined, true)
    paper.name = '贡还 · 明牌'
    paper.castShadow = true
    const shadow = new THREE.Mesh(shadowGeo, shadowMat.clone())
    shadow.name = '贡还 · 投影'
    shadow.rotation.x = -Math.PI / 2
    group.add(paper, shadow)

    // 从真实牌扇起落，中段翻向牌桌。往返的牌沿相反方向侧偏，避免两张重合。
    const side = new THREE.Vector3(end.z - start.z, 0, start.x - end.x).normalize()
    const facing = [0, -1.07, 0, 1.07]
    let crossed = false
    const pose = (t: number) => {
      if (!crossed && t >= .22) {
        crossed = true
        if (t < .56) onAir?.(tweens.timeScale)
      }
      const arc = 4 * t * (1 - t)
      const slide = t * t * (3 - 2 * t)
      const size = THREE.MathUtils.lerp(from ? .52 : 1.16, to ? .52 : 1.16, slide) * (1 - arc) + 1.72 * arc
      paper.position.lerpVectors(start, end, slide).addScaledVector(side, .275 * arc)
      paper.position.y += .59 * arc
      paper.scale.setScalar(size)
      const yaw = THREE.MathUtils.lerp(facing[from], facing[to], slide)
      paper.rotation.set(-.60 - .6 * arc, yaw * (1 - arc), .12 * arc * side.x + .15 * Math.sin(2*Math.PI*t), 'YXZ')
      const height = paper.position.y
      shadow.position.set(paper.position.x + height * .13, .027, paper.position.z + height * .11)
      shadow.scale.set(CARD_W * size * 1.6, CARD_H * size * 1.33, 1)
      shadow.material.opacity = .38 - .18 * arc
    }
    pose(0)
    const clear = () => {
      group.remove(paper,shadow)
      ;(paper.material as THREE.Material).dispose()
      shadow.material.dispose()
      transfers.delete(cancel)
    }
    const stop = motion(.57, pose, current => { clear(); if (current) onDone?.() })
    const cancel = () => { stop(); clear() }
    transfers.add(cancel)
  }

  // 仅表演发牌动作，27 张手牌数据由会话单独传入。牌从一叠纸牌的顶端按座次交替
  // 飞出，送到各自牌扇。全部牌共用一个实例缓冲区，换副可取消之前的动画。
  const backs = new THREE.InstancedMesh(stock, new THREE.MeshStandardMaterial({
    map: cardBackTexture(), roughness:.71, side: THREE.DoubleSide, alphaTest:.5,
  }), 20)
  backs.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  backs.castShadow = true
  backs.frustumCulled = false
  backs.visible = false
  group.add(backs)
  const pose = new THREE.Object3D()
  const dealFlourish = () => {
    finishDeal?.()
    backs.visible = !globalThis.document?.hidden && !reduced.matches
    if (!backs.visible) return
    const ends = ([0,1,2,3] as const).map(seat => {
      const [x,z] = SEAT_POS[seat]
      return origin?.(seat) ?? new THREE.Vector3(x,seat === 0 ? 1.08 : .72,z)
    })
    let progress = 0
    function distribute(t:number) {
      progress = t
      let used = 0
      for (let i=0;i<20;i++) {
        const seat = (i+1)%4
        const u = Math.max(0,(t-i*.034)/.345)
        if (u >= 1) continue
        const thrown = 1-(1-u)**1.49
        const lift = Math.sin(u*Math.PI)
        const end = ends[seat]
        const start = .044 + (19-i)*.012
        const side = seat === 3 ? -1 : 1
        pose.position.set(end.x * thrown + (seat%2 ? 0 : .154*lift),
          start + (end.y-start)*thrown + .407*lift, end.z*thrown + side*.171*lift)
        pose.rotation.set(-Math.PI/2 + .838*thrown, [0,-1.13,0,1.13][seat]*thrown,
          .2*(1-thrown)+.22*lift*side+i*.003,'YXZ')
        const shrink = 1-THREE.MathUtils.smoothstep(u,.838,1)
        pose.scale.setScalar((1-.491*thrown)*shrink)
        pose.updateMatrix()
        backs.setMatrixAt(used++,pose.matrix)
      }
      backs.count = used
      backs.instanceMatrix.needsUpdate = true
    }
    distribute(0)
    const finish = () => {
      progress = 1
      backs.visible = false
      finishDeal = undefined
    }
    const cancel = motion(1, distribute, finish)
    finishDeal = () => { cancel(); finish() }
    return () => progress
  }

  return { group, showPlay, clearAllPlays, dealFlourish, shownCards: () => slots.reduce((n, g) => n + g.children.length, 0), tributeFly, getPlayGroup: () => playGroup }
}
