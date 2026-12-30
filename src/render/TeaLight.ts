import * as THREE from 'three'

/**
 * 为釉面和金边准备一次环境光预过滤。近处映灯笼，背光来自窗外，
 * 下半球接收台呢反色。用低面数发光几何体，转动时不必逐帧重拍立方体贴图。
 */
function teaLight(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const capture = new THREE.Scene()
  const faces = new THREE.BoxGeometry()
  const bulb = new THREE.SphereGeometry(1, 20, 12)
  function source(color: number, energy: number) {
    const mat = new THREE.MeshBasicMaterial({ color, toneMapped: false })
    mat.color.multiplyScalar(energy)
    return mat
  }
  function plane(material: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number) {
    const mesh = new THREE.Mesh(faces, material)
    mesh.position.set(x,y,z)
    mesh.scale.set(w,h,d)
    capture.add(mesh)
    return mesh
  }

  const desk = source(0x447c68, .89)
  const moon = source(0xa8d6ff, 3.65)
  const wash = source(0xffe8c5, 2.27)
  const dark = source(0x65321c, .69)
  const canopy = source(0xffe7c8, 1.22)
  const paper = source(0xffe9c9, 15.1)
  const amber = source(0xff9942, 8.4)
  capture.background = new THREE.Color(0x5b4433)
  plane(desk,0,-1.42,0,19,.16,19)
  plane(canopy,0,4.3,0,11,.1,8)
  plane(moon,0,.76,-5,13,4.42,.05)
  plane(wash,-4.9,1.24,0,.05,4.36,10)
  for (let i = -3; i <= 3; i++) {
    plane(dark,i*1.86,1.1,-4.88,.13,4.7,.1)
    plane(dark,-4.75,1.1,i*1.65,.1,4.7,.14)
    plane(dark,i*1.61,4.21,0,.32,.12,8.3)
  }
  for (const h of [.2,2.4]) {
    plane(dark,0,h,-4.85,12,.08,.1)
    plane(dark,-4.75,h,0,.1,.087,10)
  }
  for (const [x,y,z,s] of [[-2.65,2.56,3.24,.735],[3.16,1.03,2.06,.46], [3.13,2.04,-2.3,.75]]) {
    const lamp = new THREE.Mesh(bulb,paper)
    lamp.position.set(x,y,z)
    lamp.scale.set(s,s*1.27,s)
    capture.add(lamp)
    for (const d of [-1,1]) {
      plane(amber, x,y+d*s,z,1.19*s,.086,1.22*s)
      plane(dark,x,y+d*s*.76,z,1.82*s,.038,1.71*s)
    }
    plane(dark,x,y,z,.044,2.27*s,2.1*s).rotation.y = Math.atan2(x,z)
  }

  const pmrem = new THREE.PMREMGenerator(renderer)
  const light = pmrem.fromScene(capture,.022,.1,32,{size:128})
  for (const m of [desk,moon,wash,dark,canopy,paper,amber]) m.dispose()
  faces.dispose()
  bulb.dispose()
  pmrem.dispose()
  return light
}


/** 只供脚本在本机重建灯光资源，生产产物会移除未用的导出。 */
export function bakeTeaLight() {
  const renderer = new THREE.WebGLRenderer()
  const target = teaLight(renderer)
  try {
    if (target.width !== 384 || target.height !== 512 || target.texture.type !== THREE.HalfFloatType)
      throw Error('环境纹理规格已变化，需要同步调整加载器')
    const bytes = new Uint16Array(target.width * target.height * 4)
    renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, bytes)
    return bytes
  } finally {
    target.dispose()
    renderer.dispose()
  }
}

function liveLight(renderer: THREE.WebGLRenderer) {
  // WebGL 2 可采样半浮点贴图，不代表能把每一面渲染到半浮点帧缓冲。
  // 仅在预烘焙文件不可用时检查能力，缺少扩展则保留桌面直接光照。
  const supported = () => renderer.extensions.has('EXT_color_buffer_float') ||
    renderer.extensions.has('EXT_color_buffer_half_float')
  if (!supported()) return null
  let target = teaLight(renderer)
  return {
    get texture() { return target.texture },
    restore() {
      // 驱动已回收旧上下文的纹理、帧缓冲和深度缓冲，不能用新上下文删除旧句柄。
      if (!supported()) return null
      target = teaLight(renderer)
      return target.texture
    },
    dispose: () => target.dispose(),
  }
}

/** 同一张 CubeUV 环境光可以在构建时预过滤。保留半浮点的亮度范围和全部粗糙度层。 */
export async function roomLight(renderer: THREE.WebGLRenderer) {
  if (typeof DecompressionStream !== 'function') return liveLight(renderer)
  const request = new AbortController()
  const timer = setTimeout(() => request.abort(), 2400)
  try {
    const file = await fetch(import.meta.env.BASE_URL + 'art/teahouse-light.bin', {signal: request.signal})
    if (!file.ok || !file.body) throw Error('无法读取环境光')
    const stream = file.body.pipeThrough(new DecompressionStream('gzip'))
    const packed = new Uint8Array(await new Response(stream).arrayBuffer())
    const n = 384 * 512 * 4
    if (packed.length !== 2*n) throw Error('环境光尺寸不符')
    const pixels = new Uint16Array(n)
    for (let i = 0; i < n; i++) pixels[i] = packed[i] | (packed[i+n] << 8)
    const texture = new THREE.DataTexture(pixels, 384, 512, THREE.RGBAFormat, THREE.HalfFloatType)
    texture.name = '茶室 · 预过滤环境光'
    texture.mapping = THREE.CubeUVReflectionMapping
    texture.colorSpace = THREE.LinearSRGBColorSpace
    texture.magFilter = texture.minFilter = THREE.LinearFilter
    texture.needsUpdate = true
    return { texture, restore: () => texture, dispose: () => texture.dispose() }
  } catch {
    // 旧服缺少二进制资源、链路超时或解压功能不可用时仍可还原相同照明。
    return liveLight(renderer)
  } finally {
    clearTimeout(timer)
  }
}
