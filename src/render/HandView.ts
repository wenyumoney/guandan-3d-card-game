import { canvasPoint } from './pointer'
import * as THREE from 'three'
import { type Card, type NormalRank, singlePower, suitIndex } from '../core/cards'
import { findStraightFlushGroups } from '../core/combos'
import { createCardMesh, tintCard, CARD_W, CARD_H } from './CardMesh'
import { paperShade, setPrintLevel } from './textures'
import { Tweens, easeOutBack, easeOutCubic, linear } from './tween'

/**
 * 玩家（座位0）列式手牌视图：同点数竖叠成列、列间由小到大，hover 抬起、
 * 点选/拖选/双击同点数、双击已选牌锁定、理牌排序、非法置灰，raycast 拾取。
 * 只负责展示与选择；权威手牌与合法性由 GameSession 提供。
 */
export type HandGesture = 'add' | 'remove' | 'sort' | 'lock'

export interface HandView {
  setHand(cards: Card[], level: NormalRank, animate?: boolean): void
  /** 可选牌 id 集合；null = 全部可选。非集合内的牌置灰且不可选。 */
  setPlayable(ids: Set<string> | null): void
  getSelected(): Card[]
  /** 程序化选中一组牌（用于「提示」），仅选可选的。 */
  select(ids: string[]): void
  clearSelection(): void
  /** 是否已锁定选中（锁定后拖选不改变选中）。 */
  isLocked(): boolean
  /** 切换排序模式（点数→同花顺 循环）。 */
  cycleSortMode(): string
  onSelectionChange(cb: (sel: Card[], gesture?: HandGesture) => void): void
  /** 手牌组（调试/测量用）。 */
  getGroup(): THREE.Group
  /** 发牌动画是否进行中（测量/测试需等它结束）。 */
  isDealing(): boolean
  /** 牌权先于末张动画到达时，立即把剩余手牌摆到可点位置。 */
  finishDeal(): void
  dispose(): void
}

// 手牌平面朝向相机，以视口高度定义可读尺寸，避免宽屏手机透视畸变。
const DEPTH = 5.6

type SortMode = 'rank' | 'sflush'
const SORT_MODES: SortMode[] = ['rank', 'sflush']
const SORT_LABEL: Record<SortMode, string> = { rank: '点数', sflush: '同花顺' }

export function createHandView(scene: THREE.Scene, camera: THREE.PerspectiveCamera, dom: HTMLElement, tweens: Tweens): HandView {
  const group = new THREE.Group()
  if (!camera.parent) scene.add(camera)
  camera.add(group)

  let meshes: THREE.Mesh[] = []
  let level: NormalRank = '2'
  const selected = new Set<string>()
  let locked = false
  let playable: Set<string> | null = null
  let hovered: THREE.Mesh | null = null
  let selCb: (sel: Card[], gesture?: HandGesture) => void = () => {}
  let dealing = false
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let pendingPlayable: Set<string> | null | undefined  // 发牌动画期间缓存的 playable，动画完再应用
  const dealCancels: (() => void)[] = [] // 发牌动画的取消句柄
  let sortMode: SortMode = 'rank'
  let nCols = 1
  let markedGaps = 0
  let cancelLift: (() => void) | undefined
  // 拖动连选（paint）
  let dragging = false
  let paintMode: 'add' | 'remove' = 'add'
  let lastPainted: string | null = null
  // 只接收开始划牌的那一根手指。其他手指的移动和抬起都不能改变这笔选择。
  let pointerOwner: number | null = null
  const trail = new THREE.Vector2()
  const sample = new THREE.Vector2()
  const stride = new THREE.Vector2(1, 1)
  // 双击和长按检测
  let lastTapId: string | null = null
  let lastTapTime = 0
  let longPressTimer: ReturnType<typeof setTimeout> | null = null
  let tapWasSelected = false
  let pointerStart = [0, 0]

  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()

  const cardOf = (m: THREE.Mesh): Card => m.userData.card as Card
  const isUsable = (m: THREE.Mesh): boolean => playable === null || playable.has(cardOf(m).id)

  // 圆角接触阴影只有一次额外绘制。与纸面使用同一组世界变换，避免 27 个透明子网格。
  const shadow = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(CARD_W * 1.2, CARD_H * 1.138),
    new THREE.MeshBasicMaterial({ map: paperShade(), transparent: true, depthWrite: false, toneMapped: false }),
    28, // 单机收贡后，选定还牌前会短暂持有 28 张。
  )
  shadow.name = '牌边阴影'
  shadow.userData.decoration = true
  shadow.count = 0
  shadow.frustumCulled = false
  const shadeMatrix = new THREE.Matrix4()
  const shadePosition = new THREE.Vector3()
  group.add(shadow)
  function paperShadows() {
    shadow.count = dealing ? 0 : meshes.length
    for (let i=0; i<shadow.count; i++) {
      const m = meshes[i]
      shadePosition.copy(m.position)
      shadePosition.x -= m.scale.x * .007
      shadePosition.y -= m.scale.y * .012
      shadePosition.z -= m.scale.z * .006
      shadow.setMatrixAt(i, shadeMatrix.compose(shadePosition, m.quaternion, m.scale))
    }
    shadow.instanceMatrix.needsUpdate = true
  }

  function stopDeal(): void {
    for (const c of dealCancels) c()
    dealCancels.length = 0
    dealing = false
  }

  function finishDeal(): void {
    if (!dealing) return
    stopDeal()
    // 切后台、低帧率或慢速动画下，末尾几张可能还没开始飞入。
    for (const m of meshes) m.visible = true
    if (pendingPlayable !== undefined) {
      playable = pendingPlayable
      pendingPlayable = undefined
      if (playable) for (const id of selected) if (!playable.has(id)) selected.delete(id)
    }
    layout(false)
  }

  function clearMeshes(): void {
    cancelLift?.()
    cancelLift = undefined
    shadow.count = 0
    stopDeal()
    for (const m of meshes) {
      group.remove(m)
      ;(m.material as THREE.Material).dispose()
    }
    onUp()
    lastTapId = null
    meshes = []
    hovered = null
  }

  function layout(smooth = true): void {
    cancelLift?.()
    cancelLift = undefined
    const moving: { card: THREE.Mesh; from: number; to: number }[] = []
    let rise = 0
    const span = DEPTH * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
    const small = dom.clientHeight <= 540
    // 普通列可以压住右边空白。后面还有王或另一列时，给级牌和逢人配的徽记留出整列。
    const available = span * camera.aspect * .88
    const ordinary = nCols - 1 - markedGaps
    const maxWidth = available / (1 + markedGaps + ordinary * .677)
    const height = Math.min(span * (small ? .203 : .163), maxWidth * CARD_H / CARD_W)
    const k = height / CARD_H
    const width = CARD_W * k
    const pitch = Math.min(.935 * width, (available - width * (1 + markedGaps)) / Math.max(1, ordinary))
    const center = (pitch * ordinary + markedGaps * width) / 2
    // NDC 横纵范围均为 2，取半列宽、半行高作为最大采样间隔。
    stride.set(Math.max(.001, pitch / (span * camera.aspect)), Math.min(.272 * height / span, small ? .054 : .0555))
    group.position.set(0, 0, -DEPTH)
    for (const m of meshes) {
      const { col, row, len, marked } = m.userData.slot as { col: number; row: number; len: number; marked: number }
      const c = cardOf(m)
      const sel = selected.has(c.id)
      const hov = m === hovered
      const dim = !isUsable(m)
      const step = Math.min(.272 * height, span * (small ? .108 : .111) / Math.max(len - 1, 1))
      const x = (col - marked) * pitch + marked * width - center
      // 手牌沿浅弧展开，纸张仍有实体厚度。抵消列间深度对投影宽度的影响。
      const u = x / (available * .5)
      const angle = -.053 * u
      const z = (col - (nCols-1)/2)*.011 - row*.014
      const depth = 1 - z/DEPTH
      const y = -span * (small ? .435 : .406) + height / 2 + row * step - span * (small ? .006 : .011) * u*u
      // 下层上提时让上层纸牌一同让位，选中状态和可点区域始终分开。
      if (!row) rise = 0
      rise = Math.max(rise, sel ? .013 : hov ? .006 : 0)
      const target = (y + span * rise) * depth
      const sliding = smooth && !reduced.matches && m.userData.hit && Math.abs(target - m.position.y) > .0001
      if (sliding) moving.push({card:m,from:m.position.y,to:target})
      m.position.set((x - row * step * angle) * depth, sliding ? m.position.y : target, z)
      m.rotation.set(0,0,angle)
      m.scale.setScalar(k * depth)
      m.userData.hit = { x: -CARD_W * .24, y: CARD_H * .5 - (row ? step / k : .28) * .48 }
      tintCard(m, dim ? 'dim' : (sel && locked) ? 'locked' : sel ? 'select' : 'normal')
      m.userData.usable = !dim
    }
    paperShadows()
    group.updateMatrixWorld(true)
    // 一次手势共用一条短动画。连续划选从当前姿态接续，不等待动作结束。
    if (moving.length) cancelLift = tweens.add(.147, t => {
      const pose = easeOutBack(t)
      const curl = -.012 * Math.sin(t * Math.PI)
      for (const {card, from, to} of moving) {
        card.position.y = from + (to - from) * pose
        card.rotation.x = curl
      }
      paperShadows()
    }, { ease: linear, onComplete: () => { cancelLift = undefined } })
  }

  function resize(): void {
    onUp()
    if (!dealing) layout(false)
  }
  window.addEventListener('resize', resize)
  dom.addEventListener('resize', resize)

  function pickAt(position: THREE.Vector2): THREE.Mesh | null {
    raycaster.setFromCamera(position, camera)
    const hits = raycaster.intersectObjects(meshes, false)
    // 取最近命中 = 渲染上最前面的牌（列内下牌/悬停/选中牌均更靠近相机）
    return hits.length > 0 ? (hits[0].object as THREE.Mesh) : null
  }

  /** 按当前 paintMode 设定一张牌的选中态（仅可选牌，锁定状态下忽略）。 */
  function applyPaint(m: THREE.Mesh): void {
    if (!isUsable(m) || locked) return
    const id = cardOf(m).id
    if (paintMode === 'add') selected.add(id)
    else selected.delete(id)
  }

  // 高频输入可能被浏览器合并。一笔内沿牌面列距和露出的行高补点，仍由三维射线
  // 决定最前面的牌。每次移动合并一次排版和拟音，避免快速掠过多列时叠音。
  function paintPath(ev: PointerEvent): void {
    if (!dragging || locked) return
    const before = selected.size
    function segment(event: PointerEvent) {
      canvasPoint(ndc, dom, event)
      const dx = Math.abs(ndc.x - trail.x) / stride.x
      const dy = Math.abs(ndc.y - trail.y) / stride.y
      const steps = Math.min(64, Math.ceil(Math.max(dx, dy)))
      for (let step = 1; step <= steps; step++) {
        const card = pickAt(sample.lerpVectors(trail, ndc, step / steps))
        if (card && cardOf(card).id !== lastPainted) {
          applyPaint(card)
          lastPainted = cardOf(card).id
        }
      }
      trail.copy(ndc)
    }
    const points = ev.getCoalescedEvents?.() ?? []
    const skip = Math.max(1, Math.ceil(points.length / 8))
    for (let i = 0; i < points.length; i += skip) segment(points[i])
    segment(ev)
    if (selected.size !== before) {
      lastTapId = null
      layout()
      selCb(getSelected(), paintMode)
    }
  }

  function onMove(ev: PointerEvent): void {
    if (dealing || !ev.isPrimary || (pointerOwner !== null && ev.pointerId !== pointerOwner)) return
    if (longPressTimer && Math.hypot(ev.clientX - pointerStart[0], ev.clientY - pointerStart[1]) > 7) {
      clearTimeout(longPressTimer)
      longPressTimer = null
      lastTapId = null
    }
    if (dragging) {
      paintPath(ev)
      return
    }
    const m = pickAt(canvasPoint(ndc, dom, ev))
    const usable = ev.pointerType !== 'touch' && m && isUsable(m) ? m : null
    if (usable !== hovered) {
      hovered = usable
      layout()
      dom.style.cursor = usable ? 'pointer' : 'default'
    }
  }

  function onDown(ev: PointerEvent): void {
    if (dealing || !ev.isPrimary || ev.button !== 0 || pointerOwner !== null) return
    pointerOwner = ev.pointerId
    ev.preventDefault()
    dom.focus({ preventScroll: true })
    pointerStart = [ev.clientX, ev.clientY]
    dom.setPointerCapture(ev.pointerId)

    const m = pickAt(canvasPoint(trail, dom, ev))
    if (!m || !isUsable(m)) {
      // 点击空白/置灰牌 → 解锁并清除选中
      lastTapId = null
      if (locked || selected.size > 0) {
        locked = false
        selected.clear()
        layout()
        selCb([], 'remove')
      }
      return
    }
    const id = cardOf(m).id

    const selectRank = (): void => {
      locked = false
      for (const other of meshes) {
        if (cardOf(other).rank === cardOf(m).rank && isUsable(other)) selected.add(cardOf(other).id)
      }
    }
    // 统一 pointer 事件，避免桌面 dblclick 再把刚刚锁定的牌解锁。
    if (id === lastTapId && performance.now() - lastTapTime < 380) {
      lastTapId = null
      if (tapWasSelected) {
        selected.add(id)
        locked = !locked
      } else selectRank()
      layout()
      selCb(getSelected(), tapWasSelected ? 'lock' : 'add')
      return
    }
    lastTapId = id
    lastTapTime = performance.now()
    tapWasSelected = selected.has(id)
    if (longPressTimer) clearTimeout(longPressTimer)
    longPressTimer = setTimeout(() => {
      longPressTimer = null
      lastTapId = null
      selectRank()
      layout()
      selCb(getSelected(), 'add')
    }, 500)

    // 锁定时：点击已选牌 → 不解锁（故意），点击非已选牌 → 解锁并切换选择
    if (locked) {
      if (!selected.has(id)) {
        locked = false
        selected.clear()
        dragging = true
        paintMode = 'add'
        applyPaint(m)
        lastPainted = id
        layout()
        selCb(getSelected(), 'add')
      }
      // 点击已锁定的牌 → 无操作
      return
    }
    // 首张决定 paintMode：未选→加选，已选→取消（单击不拖 = 一次 toggle）
    dragging = true
    paintMode = selected.has(id) ? 'remove' : 'add'
    applyPaint(m)
    lastPainted = id
    layout()
    selCb(getSelected(), paintMode)
  }

  function onUp(event?: Event): void {
    if (event instanceof PointerEvent) {
      if (event.pointerId !== pointerOwner) return
      if (event.type === 'pointerup') paintPath(event)
      else lastTapId = null
    } else lastTapId = null
    pointerOwner = null
    if (longPressTimer) {
      clearTimeout(longPressTimer)
      longPressTimer = null
    }
    dragging = false
    lastPainted = null
  }

  /** 切后台（来电/系统手势/切应用）时清掉拖拽态，避免回前台后 pointermove 误涂选。 */
  function onVisibilityChange(): void {
    if (document.hidden) {
      onUp()
      finishDeal()
    }
  }

  const getSelected = (): Card[] => meshes.map(cardOf).filter((c) => selected.has(c.id))

  dom.tabIndex = -1
  dom.addEventListener('pointermove', onMove)
  dom.addEventListener('pointerdown', onDown)
  dom.addEventListener('lostpointercapture', onUp)
  dom.addEventListener('webglcontextlost', onUp)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
  window.addEventListener('blur', onUp)
  document.addEventListener('visibilitychange', onVisibilityChange)

  // ── 分列 ──
  /** 按牌力分组成列：同点数一列（级牌/王各自成列），列间升序，列内按花色再 id。 */
  function rankColumns(cards: Card[]): Card[][] {
    const byPower = new Map<number, Card[]>()
    for (const c of cards) {
      const p = singlePower(c, level)
      const arr = byPower.get(p)
      if (arr) arr.push(c)
      else byPower.set(p, [c])
    }
    return [...byPower.keys()].sort((a, b) => a - b).map((p) =>
      byPower.get(p)!.sort((a, b) => suitIndex(a.suit) - suitIndex(b.suit) || a.id.localeCompare(b.id)),
    )
  }

  /** 当前模式下的列划分；sflush 模式：同花顺组靠左，其余按点数列。 */
  function computeColumns(cards: Card[]): Card[][] {
    if (sortMode === 'sflush') {
      const sf = findStraightFlushGroups(cards, level)
      const used = new Set(sf.flat().map((c) => c.id))
      return [...sf, ...rankColumns(cards.filter((c) => !used.has(c.id)))]
    }
    return rankColumns(cards)
  }

  /** 按列划分重建全部牌 mesh（列主序），slot 记录 (col,row) 供 layout 使用。 */
  function buildMeshes(cards: Card[]): void {
    clearMeshes()
    // 拆分高列，保留每一张叠牌的点数、花色和触控区。
    const cols = computeColumns(cards).flatMap(column => {
      if (column.length <= 3) return [column]
      const chunks: Card[][] = []
      for (let i=0; i<column.length; i+=3) chunks.push(column.slice(i,i+3))
      return chunks
    })
    nCols = Math.max(cols.length, 1)
    markedGaps = 0
    cols.forEach((colCards, col) => {
      colCards.forEach((c, row) => {
        const m = createCardMesh(c, c.rank === level ? c.suit === 'H' ? '配' : '级' : undefined)
        m.userData.slot = { col, row, len: colCards.length, marked: markedGaps }
        meshes.push(m)
        group.add(m)
      })
      if (col < nCols-1 && colCards.some(c => c.rank === level)) markedGaps++
    })
  }

  function relayout(): void {
    const cards = meshes.map(cardOf)
    buildMeshes(cards)
    layout()
  }

  return {
    setHand(cards, lv, animate = false) {
      playable = null
      pendingPlayable = undefined
      level = lv
      setPrintLevel(level)
      selected.clear()
      locked = false
      buildMeshes(cards)
      layout() // 落到最终列位
      if (animate && !document.hidden && !reduced.matches && meshes.length > 0) {
        dealing = true
        shadow.count = 0
        const n = meshes.length
        meshes.forEach((m, i) => {
          const tx = m.position.x
          const ty = m.position.y
          const tz = m.position.z
          const trz = m.rotation.z
          // 从自己这一侧翻到手上。未到发牌时刻的牌保持隐藏，避免牌面在桌心闪叠。
          const size = m.scale.x
          const roll = ((i*13)%7-3)*.057
          m.visible = false
          dealCancels.push(tweens.add(
            .384,
            (u) => {
              const t = easeOutCubic(u)
              const arc = Math.sin(u*Math.PI)
              m.visible = true
              m.position.set(tx*t,-1.09*(1-t)+ty*t+.082*arc,-2.77*(1-t)+tz*t)
              m.rotation.set(-.875*(1-t),.18*arc,roll*(1-t)+trz*t)
              m.scale.setScalar(size * (.579 + .421*t))
            },
            {
              ease: linear,
              delay: .121 + i * .022,
              onComplete: i === n - 1 ? finishDeal : undefined,
            },
          ))
        })
      }
    },
    setPlayable(ids) {
      // 发牌动画期间：缓存 playable 状态，动画完成回调会应用
      if (dealing) {
        pendingPlayable = ids
        return
      }
      playable = ids
      // 取消已选中的非法牌
      if (ids) for (const id of [...selected]) if (!ids.has(id)) selected.delete(id)
      layout()
    },
    getSelected,
    select(ids) {
      selected.clear()
      locked = false
      const valid = new Set(meshes.map(cardOf).map((c) => c.id))
      for (const id of ids) if (valid.has(id) && (playable === null || playable.has(id))) selected.add(id)
      if (!dealing) layout()
      // 即使在 dealing 中也通知选中变化（不影响视觉 tint，但 callback 需要）
      selCb(getSelected(), selected.size ? 'add' : undefined)
    },
    clearSelection() {
      lastTapId = null
      onUp()
      const audible = selected.size > 0
      selected.clear()
      locked = false
      if (!dealing) layout()
      selCb([], audible ? 'remove' : undefined)
    },
    isLocked: () => locked,
    cycleSortMode() {
      if (dealing) return SORT_LABEL[sortMode]
      const idx = SORT_MODES.indexOf(sortMode)
      sortMode = SORT_MODES[(idx + 1) % SORT_MODES.length]
      relayout()
      selCb(getSelected(), 'sort')
      return SORT_LABEL[sortMode]
    },
    onSelectionChange(cb) {
      selCb = cb
    },
    getGroup: () => group,
    isDealing: () => dealing,
    finishDeal,
    dispose() {
      dom.removeEventListener('pointermove', onMove)
      dom.removeEventListener('pointerdown', onDown)
      dom.removeEventListener('resize', resize)
      window.removeEventListener('resize', resize)
      dom.removeEventListener('lostpointercapture', onUp)
      dom.removeEventListener('webglcontextlost', onUp)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('blur', onUp)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      clearMeshes()
      shadow.dispose()
      shadow.geometry.dispose()
      shadow.material.dispose()
      camera.remove(group)
    },
  }
}
