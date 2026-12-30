import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { woodTexture, shadowTexture } from './textures'

type Profile = [number, number][]
const tau = 2 * Math.PI

/** 将同种材质的铜圈、花钉、木线脚合并，桌沿曲面沿周长展开木纹。 */
function lathe(group: THREE.Group, segments: number) {
  const batches = new Map<THREE.Material, THREE.BufferGeometry[]>()
  function add(mat: THREE.Material, geo: THREE.BufferGeometry) {
    const batch = batches.get(mat)
    if (batch) batch.push(geo)
    else batches.set(mat, [geo])
  }

  function turn(mat: THREE.Material, points: Profile, repeat = 1) {
    const shell = new THREE.LatheGeometry(points.map(([r,y]) => new THREE.Vector2(r, y)), segments)
    const uv = shell.attributes.uv
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * repeat)
    add(mat, shell)
  }

  function wire(mat: THREE.Material, radius: number, h: number, width: number) {
    add(mat, new THREE.TorusGeometry(radius, width, 6, segments).rotateX(-Math.PI / 2).translate(0, h, 0))
  }

  function flush() {
    for (const [material, parts] of batches) {
      const merged = mergeGeometries(parts)
      const mesh = new THREE.Mesh(merged,material)
      mesh.receiveShadow = true
      group.add(mesh)
      parts.forEach(p => p.dispose())
    }
    batches.clear()
  }
  return {add, turn, wire, flush}
}

export function fitTableEdge(frame: THREE.Group) {
  const wood = woodTexture()
  const walnut = new THREE.MeshStandardMaterial({
    color: 0xe8cab2, map: wood, roughness: .30, bumpMap: wood, bumpScale: .063,
  })
  const bronze = new THREE.MeshStandardMaterial({color: 0xf4b55d, metalness: .83, roughness: .278})
  const black = new THREE.MeshStandardMaterial({color: 0x351616, roughness: .38})
  const {turn, wire, add, flush} = lathe(frame, 144)
  turn(walnut, [
    [0,-.53],[4.89,-.53],[4.98,-.484],[5.019,-.425],[5.013,-.364],
    [4.987,-.322],[4.987,-.237],[5.061,-.181],[5.065,-.087],[5.127,-.065],
    [5.15,.004],[5.145,.059],[5.099,.107],[5.027,.13],[4.91,.14],[4.829,.125],
    [4.786,.102],[4.765,.074],[4.749,.012],[4.73,-.009],[0,-.009],
  ], 7)
  turn(black, [[5.129,-.062],[5.137,-.014],[5.149,.011],[5.154,.035],[5.149,.061],[5.128,.08]])
  for (const [r,h,w] of [[5.02,-.412,.027],[5.062,-.149,.016],[5.15,.054,.014],
    [5.081,.116,.009],[4.836,.126,.009],[4.750,.047,.025],[4.70,.024,.006]]) wire(bronze, r,h,w)
  // 包铜接头按八方对称分布，花钉嵌入接缝，避免侵占出牌区域。
  for (let i = 0; i < 8; i++) {
    const a = (i + .5) * tau / 8
    const band = new THREE.LatheGeometry([
      [5.138,-.062],[5.162,.014],[5.155,.064],[5.104,.118],[5.013,.142],
      [4.913,.15],[4.83,.136],[4.777,.108],[4.755,.068],[4.745,.029],
    ].map(([r,y]) => new THREE.Vector2(r,y)), 4, a - .031, .062)
    add(bronze,band)
    add(black, new THREE.SphereGeometry(1,16,8).scale(.104,.021,.087)
      .translate(0,.151,4.966).rotateY(a))
    add(bronze,new THREE.SphereGeometry(1,12,6).scale(.045,.027,.045)
      .translate(0,.166,4.966).rotateY(a))
    for (const sign of [-1,1]) {
      add(bronze, new THREE.SphereGeometry(1,12,6).scale(.168,.012,.034)
        .translate(0,.141,4.958).rotateY(a + sign * .074))
    }
  }
  flush()
}

/** 鉴赏视图专用的漆木托座。脚底真实贴合托面，低画质也有近接触阴影。 */
export function makePlinth(): THREE.Group {
  const group = new THREE.Group()
  group.name = '茶宠 · 回纹漆座'
  const lacquer = new THREE.MeshStandardMaterial({color: 0x72301f, map: woodTexture(), roughness: .25})
  const brass = new THREE.MeshStandardMaterial({color: 0xf7b866, metalness: .82, roughness: .26})
  const slate = new THREE.MeshStandardMaterial({color: 0x1c3e3c, roughness: .69})
  const {turn,wire,flush} = lathe(group, 96)
  turn(lacquer,[[1.067,.024],[1.105,.051],[1.087,.076],[1.062,.102],[1.146,.121],
    [1.162,.145],[1.14,.165],[1.112,.171],[1.053,.168],[1.03,.16],[0,.159]], 2)
  turn(slate,[[1.04,.159],[1.036,.172],[0,.172]])
  wire(brass,1.105,.052,.008)
  wire(brass,1.16,.143,.01)
  wire(brass,1.051,.17,.007)
  wire(brass,.962,.173,.004)
  flush()
  const shade = new THREE.Mesh(new THREE.PlaneGeometry(3.7,3.7),
    new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }))
  shade.position.y = .022
  shade.rotation.x = -Math.PI / 2
  group.add(shade)
  return group
}
