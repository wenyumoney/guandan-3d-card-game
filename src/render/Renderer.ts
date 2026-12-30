import * as THREE from 'three'
import { roomLight } from './TeaLight'
import { createRoom } from './Room'
import { welcomeDeck } from './WelcomeDeck'

type SceneView = 'menu' | 'gallery' | 'table'
export type Quality = 'high' | 'medium' | 'low'

export interface RenderContext {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  domElement: HTMLCanvasElement
  onFrame(cb: (dt: number) => void): void
  prepare(root: THREE.Object3D): Promise<void>
  ready: Promise<void>
  getFps(): number
  inspect(enabled: boolean): void
  setView(scene: SceneView, detail?: boolean): void
  /** 相机屏震（炸弹用）。intensity 世界单位，dur 秒。 */
  shake(intensity: number, dur: number): void
  setRain(enabled: boolean): void
  setQuality(q: Quality): void
  getQuality(): Quality
  dispose(): void
}

const DPR_CAP: Record<Quality, number> = { high: 2, medium: 1.5, low: 1 }

/** 在同一页面重试不带多重采样的 WebGL 2，避免图形资源紧张时把玩家留在加载页。 */
function openGraphics() {
  for (const antialias of [true, false]) {
    try {
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('webgl2', {
        alpha: true, antialias, depth: true, stencil: false, premultipliedAlpha: true,
        powerPreference: antialias ? 'high-performance' : 'default',
      })
      if (context) return { renderer: new THREE.WebGLRenderer({ canvas, context }), antialias }
    } catch {
      // 个别 WebView 会直接抛异常。第二次使用浏览器默认的图形设备。
    }
  }
  return null
}

// 有的手机驱动提供并行编译扩展，完成标志却一直为 false。compileAsync
// 的内部轮询无法取消，改为提交材质后限时检查，超时交由第一次绘制完成链接。
async function warmMaterials(renderer: THREE.WebGLRenderer, camera: THREE.Camera,
  root: THREE.Object3D, scene: THREE.Scene) {
  const gl = renderer.getContext()
  if (gl.isContextLost()) return
  const info = renderer.info
  renderer.compile(root, camera, scene)
  const ext = gl.getExtension('KHR_parallel_shader_compile')
  if (!ext || !info.programs) return
  const programs = info.programs.slice()
  const deadline = performance.now() + 900
  while (performance.now() < deadline && renderer.info === info && !gl.isContextLost()) {
    const busy = programs.some(p => p.program &&
      !gl.getProgramParameter(p.program as WebGLProgram, ext.COMPLETION_STATUS_KHR))
    if (!busy) break
    await new Promise(resolve => setTimeout(resolve, 24))
  }
}

/** 渲染器 + 可变透视相机、窗光、局部照明、环境反射与可分档投影。 */
export function createRenderer(container: HTMLElement): RenderContext | null {
  const graphics = openGraphics()
  if (!graphics) return null
  const { renderer, antialias } = graphics
  renderer.setSize(container.clientWidth, container.clientHeight)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.06
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.info.autoReset = false // 手动 reset：让 info.render 累计一帧内所有 pass 的真实 draw call
  container.appendChild(renderer.domElement)

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x081724)
  const updateRoom = createRoom(scene)
  const deck = welcomeDeck()
  scene.add(deck)
  // 灯光贴图只负责反射，设备不能生成半浮点目标时仍有主灯、补光和环境灯。
  const environment = roomLight(renderer).catch(() => {
    console.warn('环境反射暂不可用，沿用牌桌灯光。')
    return null
  })
  const illuminated = new Promise<void>(resolve => {
    // 少数 WebView 取消请求后仍不结束解压流，迟到的灯光只更新场景。
    const timer = setTimeout(resolve, 2600)
    void environment.then(light => {
      clearTimeout(timer)
      if (light && !disposed) {
        scene.environment = light.texture
        invalidated = true
      }
      resolve()
    })
  })
  scene.environmentIntensity = .51
  // 远景仅在窗外。桌面、机关兽、木地板、茶具、灯笼与窗棂均为实时网格。
  const view = new THREE.TextureLoader().load(import.meta.env.BASE_URL + 'art/pavilion.webp', () => { invalidated = true })
  view.colorSpace = THREE.SRGBColorSpace
  const outside = new THREE.Mesh(new THREE.PlaneGeometry(92, 35),
    new THREE.MeshBasicMaterial({map:view, color:0x7d909c, toneMapped:false}))
  outside.position.set(0,-11,-19)
  scene.add(outside)
  const clearSky = outside.material.color.clone()
  const rainSky = new THREE.Color(0x5c7895)
  let wet = 0
  let raining = false

  const camera = new THREE.PerspectiveCamera(46, container.clientWidth / container.clientHeight, 0.1, 100)
  const basePos = new THREE.Vector3(0, 7.6, 9.5)
  camera.position.copy(basePos)
  camera.lookAt(0, 0, 0.4)

  scene.add(new THREE.HemisphereLight(0xe3efff, 0x8aa294, .57))
  const key = new THREE.DirectionalLight(0xffe4c0, 2.36)
  key.position.set(-5.56, 8.6, 4.75)
  key.castShadow = true
  Object.assign(key.shadow.camera, { left:-8, right:8, bottom:-7.5, top:7.5, near:.5, far:25 })
  key.shadow.camera.updateProjectionMatrix()
  key.shadow.bias = -.00025
  key.shadow.normalBias = .016
  key.shadow.intensity = .82
  scene.add(key)
  const fill = new THREE.DirectionalLight(0x95c9ff, 1.78)
  fill.position.set(2.4, 3, -7)
  scene.add(fill)
  for (const side of [-1,1]) {
    const lamp = new THREE.PointLight(0xffab5c, 46, 10, 2)
    lamp.position.set(side*7.4, 3.4, -3.6)
    scene.add(lamp)
  }
  renderer.shadowMap.type = THREE.PCFShadowMap
  let quality: Quality = antialias ? 'medium' : 'low'
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const pointer = new THREE.Vector2()
  const offset = new THREE.Vector2()
  let inspect = false
  let orbit = 0
  let mode: SceneView = 'table'
  let activeUntil = 0
  let invalidated = true
  let closer = false
  let detail = 0
  function follow(event: PointerEvent): void {
    if (event.pointerType !== 'mouse' || event.buttons || reduced.matches) return
    if (mode === 'menu') activeUntil = performance.now() + 8000
    const y = event.clientY / window.innerHeight
    if (y > .63) return
    pointer.set(event.clientX / window.innerWidth * 2 - 1, y - .35)
  }
  container.addEventListener('pointermove', follow)

  const onResize = (): void => {
    invalidated = true
    const w = container.clientWidth || 1
    const h = container.clientHeight || 1
    const ratio = Math.min(window.devicePixelRatio, DPR_CAP[quality])
    // 单纯切换视角不必重分配默认帧缓冲。
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio)
    if (renderer.domElement.width !== Math.floor(w*ratio) || renderer.domElement.height !== Math.floor(h*ratio)) {
      renderer.setSize(w, h)
    }
    camera.clearViewOffset()
    camera.aspect = w / h
    // 保持相机姿态不变，窄屏拉开垂直视角，避免切出边座。
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(23 * Math.PI / 180) * Math.max(1, 1.5 / camera.aspect)))
    if (mode === 'menu') {
      camera.setViewOffset(w,h,-w * .176,0,w,h)
      camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(.317 * Math.max(1,1.74/camera.aspect)))
    } else if (mode === 'gallery') {
      camera.setViewOffset(w, h, -w * .167, 0, w, h)
      camera.fov = 28
    }
    camera.updateProjectionMatrix()
    const size = quality === 'high' ? 2048 : 1024
    // 高档分辨率提升时同步放大 PCF 采样半径，保留桌面半影的实际宽度。
    key.shadow.radius = 2.65 * size / 1024
    renderer.shadowMap.enabled = quality === 'high' || (quality === 'medium' && h > 540)
    if (key.shadow.mapSize.width !== size) {
      key.shadow.mapSize.setScalar(size)
      key.shadow.map?.dispose()
      key.shadow.map = null
    }
  }
  onResize()
  window.addEventListener('resize', onResize)
  // 手机地址栏、键盘和横竖屏切换可能先发 resize 再改变容器尺寸。
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (disposed || !container.clientWidth || !container.clientHeight) return
    if (renderer.domElement.clientWidth === container.clientWidth &&
        renderer.domElement.clientHeight === container.clientHeight) return
    onResize()
    renderer.domElement.dispatchEvent(new Event('resize'))
  }) : undefined
  observer?.observe(container)
  function restoreGraphics() {
    renderer.info.autoReset = false
    onResize()
    // DataTexture 有内存副本。旧浏览器用 GPU 生成的反射贴图需在图形恢复后重建。
    void environment.then(light => {
      if (!light || disposed || renderer.getContext().isContextLost()) return
      try { scene.environment = light.restore() }
      catch { scene.environment = null }
      invalidated = true
    })
  }
  renderer.domElement.addEventListener('webglcontextrestored', restoreGraphics)

  let shakeAmt = 0
  let shakeT = 0
  let shakeDur = 0

  const cbs: ((dt: number) => void)[] = []
  let last = performance.now()
  let fps = 0
  let acc = 0
  let frames = 0
  let raf = 0
  let disposed = false
  let warmed = false
  function updateCamera(dt: number): void {
    // 观察模式绕桌移动，平常仅随鼠标作小范围视差。手牌始终以相机为参考系。
    orbit = THREE.MathUtils.damp(orbit, inspect ? 1 : 0, reduced.matches ? 200 : 5.8, dt)
    offset.lerp(pointer, 1 - Math.exp(-dt * 4.6))
    if (mode === 'menu') {
      camera.position.set(-.72 + offset.x * .68, 3.57 + offset.y * .68, 8.96)
      camera.lookAt(0, 1.05, .23)
    } else if (mode === 'gallery') {
      // 与牌局共用相机和光照。偏轴取景让左侧题签不挤占模型的投影。
      detail = THREE.MathUtils.damp(detail, closer ? 1 : 0, reduced.matches ? 500 : 7.1, dt)
      const depth = Math.max(1, (1.23 + .25 * detail) / camera.aspect)
      camera.position.set(offset.x * .32, 2.16 + offset.y * .36, (7.32 - detail * 2.01) * depth)
      camera.lookAt(0, 1.51 + .444 * detail, 0)
    } else {
      const a = orbit * .255 + offset.x * .064
      camera.position.set(Math.sin(a)*basePos.z, basePos.y - orbit*1.32 + offset.y*.44, Math.cos(a)*basePos.z + orbit*(.8 + .539*THREE.MathUtils.clamp((1.8-camera.aspect)/.3,0,1)))
      if (dt > 0 && shakeT > 0 && !reduced.matches) {
        shakeT -= dt
        const k = shakeAmt * Math.max(shakeT / shakeDur, 0)
        camera.position.x += (Math.random() * 2 - 1) * k
        camera.position.y += (Math.random() * 2 - 1) * k
      }
      camera.lookAt(orbit * .293,.03, .4)
    }
    camera.updateMatrixWorld()
  }

  const tick = (now: number): void => {
    // 完全被封面与大厅遮住时仅预热首帧。图形恢复前不向已丢失的上下文提交绘制。
    if (renderer.getContext().isContextLost() ||
        (warmed && mode === 'table' && (document.getElementById('menu') || document.getElementById('lobby')))) {
      last = now
      raf = requestAnimationFrame(tick)
      return
    }
    // 封面只在前 20 秒和鼠标互动时更新。移动端闲置后保留最后一帧。
    if (mode === 'menu' && !invalidated && (now - last < 39 || now > activeUntil || reduced.matches)) {
      raf = requestAnimationFrame(tick)
      return
    }
    invalidated = false
    renderer.info.reset() // 帧首重置，本帧内所有 pass 累计，读数时反映上一完整帧
    const elapsed = Math.max(0, (now - last) / 1000)
    // 镜头震动最长半秒。长时间离开再返回时，牌桌应直接稳定。
    if (elapsed > .6) shakeT = 0
    const dt = Math.min(elapsed, 0.05)
    last = now
    acc += elapsed
    frames++
    if (acc >= 0.5) {
      fps = Math.round(frames / acc)
      acc = 0
      frames = 0
    }
    updateCamera(dt)
    wet = reduced.matches ? Number(raining) : THREE.MathUtils.damp(wet, Number(raining), 3.1, dt)
    outside.material.color.lerpColors(clearSky, rainSky, wet)
    updateRoom(dt,quality !== 'low' && !reduced.matches, wet)
    for (const cb of cbs) cb(dt)
    renderer.render(scene, camera)
    warmed = true
    raf = requestAnimationFrame(tick)
  }

  // 在同一套灯光、阴影和环境反射下并行链接着色器。覆盖暂时隐藏的
  // 眼睑、翼羽与发牌实例，避免首次眨眼或切换角色时阻塞一整帧。
  async function prepare(root: THREE.Object3D) {
    await illuminated
    if (disposed) return
    try {
      await warmMaterials(renderer, camera, root, scene)
    } catch {
      // 驱动不支持预编译时仍可退回首次绘制。
      console.warn('该设备无法预编译场景，将在绘制时初始化材质。')
    }
    // 即使封面已经暂停或系统要求减少动态效果，也要显示刚准备好的精细模型。
    invalidated = true
  }
  // 等同步构造完成后一次遍历茶室和牌桌。不阻塞菜单、音频、房间连接或模型请求。
  const ready = Promise.resolve().then(() => prepare(scene)).then(() => {
    if (disposed) return
    last = performance.now()
    raf = requestAnimationFrame(tick)
  })

  return {
    prepare, ready,
    renderer,
    scene,
    camera,
    domElement: renderer.domElement,
    onFrame: (cb) => cbs.push(cb),
    getFps: () => fps,
    inspect: enabled => { inspect = enabled },
    setView(next, zoom = false) {
      closer = zoom
      if (mode === next) return
      mode = next
      deck.visible = mode === 'menu'
      const visible = next !== 'table'
      if (next === 'menu') activeUntil = performance.now() + 20_000
      scene.environmentIntensity = visible ? .627 : .51
      key.intensity = visible ? 2.81 : 2.36
      key.position.x = visible ? -6.68 : -5.56
      fill.intensity = visible ? 2.4 : 1.78
      detail = 0
      pointer.set(0, 0)
      offset.set(0, 0)
      last = performance.now()
      onResize()
      // 返回封面后，下一次指针输入可能早于下一帧。投影与相机姿态必须同时切换。
      updateCamera(0)
    },
    shake: (intensity, dur) => {
      shakeAmt = intensity
      shakeDur = Math.max(dur, 0.05)
      shakeT = shakeDur
    },
    setRain(enabled) {
      raining = enabled
      invalidated = true
      if (mode === 'menu') activeUntil = performance.now() + 20_000
    },
    setQuality: (q) => {
      quality = q
      onResize()
    },
    getQuality: () => quality,
    dispose: () => {
      disposed = true
      cancelAnimationFrame(raf)
      observer?.disconnect()
      window.removeEventListener('resize', onResize)
      renderer.domElement.removeEventListener('webglcontextrestored', restoreGraphics)
      container.removeEventListener('pointermove', follow)
      deck.traverse(item => {
        if (item instanceof THREE.InstancedMesh) item.dispose()
        if (item instanceof THREE.Mesh) { item.geometry.dispose(); item.material.dispose() }
      })
      void environment.then(light => light?.dispose())
      view.dispose()
      key.shadow.dispose()
      renderer.dispose()
      if (renderer.domElement.parentElement === container) container.removeChild(renderer.domElement)
    },
  }
}
