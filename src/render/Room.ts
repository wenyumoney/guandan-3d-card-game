import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { mulberry32 } from '../core/rng'

type Point = [number, number, number]
type Profile = [number, number][]
const TAU = Math.PI * 2
const FLOOR = -4.8
const BACK = -9.35

/** 固定纹理坐标和随机种子，重进房间后木板、灯纱与釉色不跳变。 */
function texture(width: number, height: number, pixel: (u: number, v: number) => Point): THREE.DataTexture {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const rgb = pixel(x / width, y / height)
    const i = (y * width + x) * 4
    for (let c = 0; c < 3; c++) data[i + c] = THREE.MathUtils.clamp(rgb[c], 0, 255)
    data[i + 3] = 255
  }
  const map = new THREE.DataTexture(data, width, height)
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.anisotropy = 2
  map.needsUpdate = true
  return map
}

function walnut() {
  const random = mulberry32(813)
  return texture(512, 128, (u, v) => {
    const a = TAU * u, b = TAU * v
    const knot = Math.exp(5 * (Math.cos(a + 1.65) - 1) + 3 * (Math.cos(b - 2) - 1))
    const grain = b + .10 * Math.sin(a + Math.cos(b)) + .035 * Math.cos(a * 3 - b) + .45 * knot
    const growth = Math.sin(10 * grain + 2 * Math.sin(3 * grain))
    const pores = Math.pow(Math.max(0, Math.cos(37 * grain + Math.sin(4 * a))), 6)
    const tone = .90 + .075 * growth + .065 * Math.sin(3 * grain) - .10 * pores - .23 * knot + .09 * random()
    return [255 * tone, 235 * tone, 207 * tone]
  })
}

// 径向阴影和光晕共用遮罩，所有装饰随场景的深度测试被遮挡。
function falloff(): THREE.DataTexture {
  const size = 96
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const r2 = ((x + .5) * 2 / size - 1) ** 2 + ((y + .5) * 2 / size - 1) ** 2
    data[(y * size + x) * 4 + 1] = 255 * Math.max(0, 1 - r2) ** 3
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  tex.magFilter = tex.minFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}

/** 茶室静态布景。按材质烘焙局部变换并合批，避免每根窗棂、流苏各发一次绘制。 */
export function createRoom(scene: THREE.Scene) {
  const room = new THREE.Group()
  room.name = '茶室'
  const random = mulberry32(231)
  const batches = new Map<THREE.Material, THREE.BufferGeometry[]>()
  const grain = walnut()
  const wood = new THREE.MeshStandardMaterial({ map: grain, color: 0xc5b6ae, roughness: .48, vertexColors: true })
  const metal = new THREE.MeshStandardMaterial({ roughness: .31, metalness: .46, vertexColors: true })
  const matte = new THREE.MeshLambertMaterial({ vertexColors: true })
  const glaze = new THREE.MeshPhysicalMaterial({
    vertexColors: true, roughness: .23, clearcoat: .63, clearcoatRoughness: .14,
  })
  const clay = new THREE.MeshStandardMaterial({ vertexColors:true, roughness:.5, envMapIntensity:.54 })
  const tea = new THREE.MeshLambertMaterial({ vertexColors: true })
  const porcelain = new THREE.MeshPhysicalMaterial({
    vertexColors: true, roughness: .22, clearcoat: .6, clearcoatRoughness: .15,
    map: texture(192, 128, (u, v) => {
      // 素坯外壁绘一周青花缠枝纹，留白内壁反射茶色。
      const a = u * TAU * 6
      const line = .38 + .043 * Math.sin(a)
      const leaf = Math.abs(v - line - .034 * Math.cos(a)) < .021 * Math.max(0, Math.sin(2 * a))
      if (leaf || Math.abs(v - line) < .007 || Math.abs(v - .49) < .008) return [65, 112, 125]
      const n = random() * 8
      return [235 + n, 245 + n, 237 + n]
    }),
  })
  const silk = texture(384, 128, (u, v) => {
    const rib = Math.sin(Math.PI * 8 * u) ** 2
    const light = Math.sin(Math.PI * v) ** .75 * (.72 + .28 * rib)
    const thread = 5 * Math.cos(34 * Math.PI * v) + 9 * (random() - .5)
    return [210 + 94 * light + thread, 63 + 154 * light + thread, 16 + 110 * light + thread]
  })
  const paper = new THREE.MeshStandardMaterial({
    map: silk, emissive: 0xffedcc, emissiveMap: silk, emissiveIntensity: 1.25,
    roughness: .85, vertexColors: true,
  })
  const mask = falloff()
  const shadow = new THREE.MeshBasicMaterial({
    alphaMap: mask, color: 0x140b09, transparent: true, opacity: .78, depthWrite: false, vertexColors: true,
  })
  const glow = new THREE.MeshBasicMaterial({
    alphaMap: mask, transparent: true, depthWrite: false, opacity: .34, blending: THREE.AdditiveBlending, vertexColors: true,
  })

  function add(mat: THREE.Material, geo: THREE.BufferGeometry, tint: number, p: Point, rotation?: THREE.Euler) {
    if (rotation) geo.applyQuaternion(new THREE.Quaternion().setFromEuler(rotation))
    geo.translate(...p)
    const rgb = new THREE.Color(tint)
    const colors = new Float32Array(geo.attributes.position.count * 3)
    for (let i = 0; i < colors.length; i += 3) rgb.toArray(colors, i)
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    const list = batches.get(mat)
    if (list) list.push(geo)
    else batches.set(mat, [geo])
  }

  // 木纹沿构件长边，逐件改变切料位置。地板、窗棂共用木纹与微表面材质。
  function timber(at: Point, size: Point, color: number, angle = 0) {
    const g = new THREE.BoxGeometry(...size)
    const pos = g.attributes.position
    const uv = g.attributes.uv
    const offset = random()
    const [w, h, d] = size
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
      const vertical = h > w && h > d
      const length = vertical ? y : w > d ? x : z
      const width = vertical ? x + z : w > d ? z + y : x + y
      uv.setXY(i, offset + length / 5.8, width * 1.15 + offset)
    }
    add(wood, g, color, at, new THREE.Euler(0, 0, angle))
  }

  function turn(mat: THREE.Material, p: Point, profile: Profile, color: number, sides = 24) {
    const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), sides)
    add(mat, g, color, p)
  }

  function band(p: Point, r: number, width: number, color = 0xd7a259, sides = 28) {
    add(metal, new THREE.TorusGeometry(r, width, 4, sides), color, p, new THREE.Euler(-Math.PI / 2, 0, 0))
  }

  function wash(mat: THREE.Material, p: Point, w: number, h: number, color = 0xffffff, tilt = -Math.PI / 2) {
    add(mat, new THREE.PlaneGeometry(w, h), color, p, new THREE.Euler(tilt, 0, 0))
  }

  // 错缝铺装，板间留明缝，下层深色基板防止缝内漏出远景。
  add(matte, new THREE.BoxGeometry(58, .1, 18), 0x130e10, [0, FLOOR - .17, -.8])
  const boards = [0x4d342d, 0x3c2925, 0x402b26, 0x412a23, 0x452d26]
  for (let i = 0; i < 20; i++) {
    const z = BACK + i * .86 + .43
    let start = -27
    while (start < 27) {
      const end = Math.min(27, start + (start === -27 ? 2 + (i % 3) * 1.6 : 5.5 + 1.7 * random()))
      if (end - start > .025) {
        timber([(end + start) / 2, FLOOR - .06, z], [end - start - .016, .12, .841],
          boards[Math.floor(random() * boards.length)])
      }
      start = end
    }
  }
  wash(shadow, [0, FLOOR + .008, 0], 23, 18)

  // 车木桌腿、铜箍和横枨。桌板底面在 -0.49 附近。
  for (const sx of [-1, 1]) {
    timber([sx * 4.15, -3.66, 0], [.22, .22, 6.46], 0x58342b)
    timber([0, -3.66, sx * 3.23], [8.3, .22, .22], 0x58342b)
    for (const sz of [-1, 1]) {
      const x = sx * 4.15, z = sz * 3.23
      const foot: Point = [x, FLOOR, z]
      turn(wood, foot, [[0,0],[.24,0],[.29,.07],[.29,.20],[.23,.31],[.21,.47],
        [.26,.58],[.26,.71],[.19,.84],[.26,2.95],[.33,3.13],[.35,3.4],[.29,3.58],[.3,4.36]], 0x663c2a, 12)
      for (const y of [.17, .69, 3.43]) band([x, FLOOR + y, z], y > 3 ? .35 : .276, .025, 0xb98747, 12)
      timber([x, -.78, z], [.66, .60, .66], 0x64392a)
      wash(shadow, [x, FLOOR + .014, z], 1.78, 1.49)
    }
  }

  // 低窗槛以上中央留空。两侧透雕槅扇以通长立梃配短横枨，压边和榫头分层。
  timber([0, -3.93, BACK], [72, 1.75, .32], 0x5d3229)
  timber([0, -3.02, BACK], [72, .16, .53], 0x884a33)
  timber([0, 3.52, BACK], [72, .68, .58], 0x5a3023)
  timber([0, 3.24, BACK + .3], [72, .066, .058], 0x965435)
  timber([0, 6.84, BACK], [72, 6, .28], 0x291716)
  for (const sign of [-1, 1]) {
    timber([sign*29.75, 1, BACK], [12.6, 12,.4], 0x361e16)
    for (let panel = 0; panel < 5; panel++) {
      const middle = sign * (6.9 + (panel + .5) * 3.32)
      for (const y of [-2.73, -.75, 1.48, 3.2]) {
        timber([middle, y, BACK], [3.32, .15, .20], 0x613527)
        timber([middle, y - .087, BACK + .076], [3.32, .034, .075], 0x925439)
      }
      for (const side of [-1, 1]) {
        const x = middle + side * 1.27
        timber([x, .18, BACK], [.1, 5.88, .18], 0x69382a)
        for (const y of [-2.55, -.57, 1.3]) {
          const dir = y > 0 ? -1 : 1
          timber([x - side * .28, y, BACK + .02], [.57,.064,.11], 0x633226)
          timber([x - side * .56, y + .24 * dir, BACK + .02], [.064,.54,.11], 0x633226)
          timber([x - side * .40, y + .47 * dir, BACK + .02], [.33,.065,.11], 0x633226)
          timber([x - side * .24, y + .33 * dir, BACK + .02], [.065,.28,.11], 0x633226)
        }
      }
      const post = middle - sign * 1.66
      timber([post, -.4, BACK], [.35, 8.8, .48], 0x653c2a)
      timber([post, -.4, BACK + .27], [.21, 8.8, .08], 0x884934)
      for (const y of [-2.86, -.75, 1.48]) {
        add(metal, new THREE.BoxGeometry(.24, .178, .055), 0xab7745, [post, y, BACK + .32])
        add(metal, new THREE.SphereGeometry(.055, 8, 4), 0xf1b967, [post, y, BACK + .356])
      }
    }
    // 远窗竹影。细枝与尖叶都是有深度的几何体，不遮中央的山水远景。
    for (let stalk = 0; stalk < 3; stalk++) {
      const x = sign * (6.3 + stalk * 3.74)
      const angle = sign * (.16 + .09 * random())
      const z = BACK - .58 - .05 * stalk
      add(matte, new THREE.CylinderGeometry(.03, .088, 7, 6), 0x172320, [x, -.4, z], new THREE.Euler(0,0,angle))
      for (let j = 0; j < 5; j++) {
        const y = -2.2 + j * .86 + random() * .3
        const axis = x - (y + .4) * Math.tan(angle)
        const dir = j % 2 === 0 ? sign : -sign
        add(matte, new THREE.CylinderGeometry(.011, .035, 1.16, 5), 0x182923,
          [axis + dir * .5, y + .275, z], new THREE.Euler(0, 0, -dir * 1.06))
        for (let k = 0; k < 6; k++) {
          const f = .42 + .21 * (k % 3), tilt = (k < 3 ? .52 : -.58) + .46 * random()
          const leaf = new THREE.PlaneGeometry(1, 1, 2, 1)
          const positions = leaf.attributes.position
          for (let i = 0; i < 6; i++) {
            const t = (i % 3) * .5
            positions.setXYZ(i, dir * t * .66, t * tilt - t * t * .33 +
              (t === .5 ? (i < 3 ? .07 : -.07) : 0), t * .14)
          }
          if (dir < 0) leaf.setIndex([0,1,3,1,4,3,1,2,4,2,5,4])
          leaf.computeVertexNormals()
          add(matte, leaf, k % 2 ? 0x243830 : 0x172f2c, [axis + dir * f, y + .55 * f, z])
        }
      }
    }

    // 暖色灯纱，八根弧形框骨、木盖、铜饰、穗结均为独立建模后合批。
    const x = sign * 8.8, y = .7, z = -6.65
    const body: Profile = [[.39,-.74],[.51,-.64],[.62,-.48],[.67,-.24],[.69,0],
      [.67,.24],[.62,.48],[.51,.64],[.39,.74]]
    turn(paper, [x,y,z], body, 0xffc27c, 32)
    for (let i = 0; i < 8; i++) {
      const a = TAU * i / 8
      const curve = new THREE.CatmullRomCurve3(body.map(([r, h]) =>
        new THREE.Vector3(Math.sin(a) * r, h, Math.cos(a) * r)))
      add(wood, new THREE.TubeGeometry(curve, 8, .021, 4, false), 0x562613, [x,y,z])
    }
    for (const d of [-1, 1]) {
      const cap: Profile = [[.395,.725],[.47,.739],[.47,.806],[.335,.838],[.29,.904],[0,.904]]
      if (d < 0) cap.reverse()
      turn(wood, [x,y,z], cap.map(([r,h]) => [r,h*d]), 0x733421, 16)
      band([x,y + d * .775,z], .47, .019, 0xe5b156, 16)
      band([x,y + d * .638,z], .512, .015, 0xc18943, 24)
    }
    add(matte, new THREE.CylinderGeometry(.02, .022, 2.7, 6), 0x492011, [x, y + 2.25, z])
    add(metal, new THREE.SphereGeometry(.109, 10, 6), 0xd69849, [x, y - .98, z])
    turn(matte, [x,y,z], [[.074,-1.79],[.049,-1.23],[.083,-1.17],[.046,-1.06]], 0xb83218, 10)
    band([x,y - 1.22,z], .063, .014, 0xe7b354, 10)
    for (let i = 0; i < 7; i++) {
      add(matte, new THREE.CylinderGeometry(.014, .011, .63 + random() * .18, 4),
        i % 2 ? 0xdf451d : 0xa92b19, [x + .025 * (i - 3), y - 1.54, z + .043],
        new THREE.Euler(0, 0, (i - 3) * .029))
    }
    wash(glow, [x,y,z], 4.5, 4.9, 0xff8f32, -.40)
    wash(glow, [x, FLOOR + .012, z], 6.5, 7.6, 0xd46a26)

    // 青白瓷盏：碟足、折沿、杯内壁、薄金口、茶汤液面与弯月面高光。
    const cx = sign * 3.6, cz = -2.8
    const base: Point = [cx, .024, cz]
    wash(shadow, [cx - .045, .023, cz - .014], 1.54, 1.38)
    turn(glaze, base, [[0,0],[.215,0],[.23,.024],[.26,.039],[.36,.054],[.431,.084],
      [.456,.117],[.453,.129],[.425,.121],[.35,.09],[.23,.067],[0,.067]], 0xaccfc1, 28)
    band([cx,.15,cz], .449, .009)
    turn(porcelain, base, [[0,.068],[.143,.068],[.153,.083],[.153,.117],[.187,.135],
      [.226,.169],[.254,.219],[.277,.293],[.298,.393],[.304,.422],[.302,.435],
      [.286,.435],[.275,.404],[.26,.32],[.237,.235],[.19,.184],[.135,.15],[0,.15]], 0xfff6df, 32)
    band([cx,.456,cz], .297, .0095, 0xdba447, 32)
    // 杯口反光，边缘被内壁遮住，中央茶汤透亮。让亮斑只占液面一小角。
    turn(tea, base, [[.274,.387],[.267,.379],[.248,.376]], 0x57240c, 32)
    turn(tea, base, [[.248,.376],[0,.376]], 0x6a2c0b, 32)
    // 液面上映出的短亮弧与窗格倒影。
    add(glaze,new THREE.SphereGeometry(1,14,6).scale(.077,.003,.016),
      0xb56d2e,[cx-.056, .403, cz-.154],new THREE.Euler(0,-.28,0))
    add(metal, new THREE.TorusGeometry(.239,.009,4,11,.85), 0xffe8ac,
      [cx, .405, cz], new THREE.Euler(-Math.PI / 2, 0, .5))
  }

  // 紫砂壶落在窗边的木托上。倒水端由壶腹逐渐收束，卷口内侧另作深色内壁。
  const pot: Point = [-2.28,.024,-3.73]
  const [px,py,pz] = pot
  const yaw = .39
  const spot = (x:number, y:number, z=0):Point =>
    [px+x*Math.cos(yaw)+z*Math.sin(yaw), py+y, pz+z*Math.cos(yaw)-x*Math.sin(yaw)]
  const oxide = 0x943e29
  wash(shadow, spot(.042,0,.04), 2,1.72)
  turn(wood,pot, [[0,.001],[.491,.001],[.536,.026],[.545,.056],[.54,.076],[.527,.084],[.501,.061],[0,.061]],0x7b3621,32)
  band(spot(0,.068),.546,.009,0xc28a4d)
  turn(clay,pot,[[0,.063],[.314,.063],[.317,.104],[.369,.124],[.414,.166],[.451,.227],
    [.468,.303],[.461,.39],[.421,.466],[.378,.511],[.305,.554],[.292,.589],[.294,.62],[.275,.631],[0,.631]],oxide,40)
  turn(clay,pot,[[0,.63],[.289,.63],[.311,.641],[.302,.662],[.246,.674],
    [.159,.703],[.061,.718],[.054,.752],[.088,.782],[.093,.808],[.067,.843],[0,.855]],0xae5536,32)
  band(spot(0,.618),.30,.009,0xc58444)
  band(spot(0,.743),.061,.008)
  add(matte,new THREE.SphereGeometry(.015,8,6),0x2c150e,spot(.132,.704,.064))
  const sweep = (pts: Point[],radius:number) => new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(pts.map(p=>new THREE.Vector3(...spot(...p)))), 20, radius, 10)
  const atOrigin:Point = [0,0,0]
  add(clay,sweep([[.289,.531,0],[.54,.582,0],[.702,.547,0],[.76,.435,0],[.693,.282,0],[.513,.19,0],[.39,.182,0]],.049),oxide,atOrigin)
  // 口沿、外壁与内孔由同一条截面曲线生成。
  const spout = new THREE.LatheGeometry([
    [.153,.0],[.134,.088],[.104,.159],[.076,.26],[.054,.403],[.066,.49],
    [.074,.514],[.064,.528],[.049,.518],[.038,.407],[.011,.298],
  ].map(([r,y])=>new THREE.Vector2(r,y)),20)
  const v = spout.attributes.position
  for (let i=0;i<v.count;i++) {
    const t = v.getY(i)/.528
    v.setX(i, v.getX(i) - .422*t - .048*Math.sin(t*2*Math.PI))
    v.setY(i, v.getY(i)*.735)
  }
  spout.computeVertexNormals()
  add(clay,spout,0x9b4028,spot(-.348,.293),new THREE.Euler(0,yaw,0))
  add(matte,new THREE.CircleGeometry(.045,16),0x391505,spot(-.769,.671),new THREE.Euler(-Math.PI/2,0,0))
  // 壶腹上的折枝梅与茶宠头饰呼应。
  const front = (x:number,h:number):Point=>[x,h,.472*Math.sqrt(Math.max(.1,1-(x/.469)**2-((h-.309)/.319)**2))]
  for (const pts of [[[-.215,.219],[-.116,.245],[.009,.37],[.135,.406],[.183,.464]],
    [[-.032,.337],[.105,.313],[.17,.267]]]) {
    add(metal,sweep(pts.map(([x,y])=>front(x,y)),.009),0xd49042,atOrigin)
  }
  for (const [x,y] of [[.009,.37],[.136,.401],[.168,.275],[-.138,.262]]) {
    for (let j=0; j<5; j++) {
      const a=j*TAU/5
      add(glaze,new THREE.SphereGeometry(.024,7,5),0xfce6ab,spot(...front(x+.035*Math.sin(a),y+.035*Math.cos(a))))
    }
    add(metal,new THREE.SphereGeometry(.023,8,5),0xf2ac45,spot(...front(x,y)))
  }

  // 高屏能看到室内的檐枋和梁头。与窗口保持不同进深，在镜头移动时产生视差。
  for (const h of [3.84,5.19,6.67,8.16,9.58]) {
    timber([0,h,BACK+.14],[48,.296,.51],0x45251b)
    timber([0,h-.146,BACK+.336],[48,.043,.203],0x805332)
  }
  for (let k=-7; k<=7; k++) {
    const x = k * 2.51
    timber([x,6.69,BACK+.152],[.167,5.74,.316],0x492820)
    timber([x,4.826,BACK+.958],[.348,.314,2.11],0x593022)
    timber([x,4.72,BACK+1.799],[.407,.26,.355],0x723926)
    add(metal,new THREE.BoxGeometry(.26,.143,.043),0xb57b44,[x,4.724,BACK+1.982])
  }

  for (const [material, parts] of batches) {
    const merged = mergeGeometries(parts)
    const mesh = new THREE.Mesh(merged, material)
    mesh.name = '茶室 · ' + material.type
    mesh.receiveShadow = material === wood
    mesh.castShadow = material === porcelain || material === glaze || material === clay
    mesh.matrixAutoUpdate = false
    room.add(mesh)
    for (const g of parts) g.dispose()
  }
  scene.add(room)
  const vapor = warmTea()
  const rain = rainOutside()
  room.add(vapor, rain)
  return (dt: number, animate: boolean, wet: number) => {
    rain.visible = animate && wet > .01
    if (rain.visible) {
      rain.material.uniforms.seconds.value += dt
      rain.material.uniforms.strength.value = wet
    }
    vapor.visible = animate
    if (animate) vapor.material.uniforms.seconds.value += dt
  }
}

/** 每盏三缕极淡的热气，共用一次绘制。条带从液面升起，沿高度错开波相。 */
function warmTea() {
  const strips = new THREE.InstancedBufferGeometry()
  const sheet = new THREE.PlaneGeometry(1,1,1,18)
  strips.setAttribute('position',sheet.getAttribute('position'))
  strips.setIndex(sheet.index)
  strips.instanceCount = 6
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped:false,
    uniforms: {seconds:{value:0}},
    vertexShader: `
      uniform float seconds;
      varying vec2 st;
      varying float density;
      void main(){
        float i = float(gl_InstanceID);
        float column = mod(i,3.)-1.;
        float t = seconds*.93 + i*5.28;
        float v = position.y+.5;
        float phase = 8.4*v-t*1.8;
        float x = i<3.?-3.6:3.6;
        float y = .401 + v*(.813 + .13*cos(t));
        float z = -2.804 + column*.075 + .053*v*cos(phase);
        x += column*.086 + (.046 + .059*v)*sin(phase) + .091*v*sin(t*.7);
        x += position.x*(.081+.384*v);
        density = .062+.046*sin(t+v*2.1);
        st = vec2(position.x*2.,v);
        gl_Position = projectionMatrix*modelViewMatrix*vec4(x,y,z,1.);
      }
    `,
    fragmentShader: `
      varying vec2 st;
      varying float density;
      void main(){
        float w = exp(-5.4*st.x*st.x) * smoothstep(0.,.17,st.y) * (1.-smoothstep(.23,1.,st.y));
        gl_FragColor = vec4(.976,.928,.898,density*w);
      }
    `,
  })
  const mesh = new THREE.Mesh(strips,material)
  mesh.frustumCulled = false
  mesh.name = '茶盏 · 水汽'
  return mesh
}


/** 雨丝在窗棂后、湖景前的空间中下落。不同深度有不同的视差，避免覆盖人物或牌面。 */
function rainOutside() {
  const plane = new THREE.PlaneGeometry(1,1)
  const strips = new THREE.InstancedBufferGeometry()
  strips.setAttribute('position',plane.getAttribute('position'))
  strips.setIndex(plane.index)
  strips.instanceCount = 1680
  const random = mulberry32(7089)
  const seeds = Float32Array.from({ length: 4*strips.instanceCount }, () => random())
  strips.setAttribute('seed',new THREE.InstancedBufferAttribute(seeds, 4))
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false,
    uniforms: { seconds: {value: 0}, strength: {value: 0} },
    vertexShader: `
      uniform float seconds, strength;
      attribute vec4 seed;
      varying vec2 xy;
      varying float density;
      void main() {
        float wind = .107 + .051 * sin(.53*seconds + 3.*seed.z) + seed.y*.051;
        float v = fract(seconds*(.664 + seed.w * .577) + seed.y);
        float y = 3.61 - v * 7.18;
        float x = (seed.x-.5)*37. + (3.61-y)*wind;
        float z = -10.36 - seed.z*7.88;
        vec4 p = modelViewMatrix*vec4(x,y,z,1.);
        float l = (.096+.211*seed.w)*position.y;
        p.xy += vec2(-l*wind + position.x*(.018+.016*seed.w),l);
        gl_Position = projectionMatrix*p;
        xy = position.xy*2.;
        density = strength*(.127+.207*seed.w)*(1.-.69*seed.z)
          * smoothstep(0.,.106,v) * (1.-smoothstep(.83,1.,v));
      }`,
    fragmentShader: `
      varying vec2 xy;
      varying float density;
      void main(){
        float a = (1.-abs(xy.x)) * (1.-smoothstep(.13,1.,abs(xy.y)));
        gl_FragColor = vec4(.679,.862,.973,density*a);
      }`,
  })
  const mesh = new THREE.Mesh(strips, material)
  mesh.name = '窗外 · 夜雨'
  mesh.frustumCulled = false
  mesh.visible = false
  return mesh
}
