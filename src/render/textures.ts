import * as THREE from 'three'
import type { Card, NormalRank } from '../core/cards'
import { mulberry32 } from '../core/rng'

type Brush = CanvasRenderingContext2D
const cache = new Map<string, THREE.CanvasTexture>()

// 普通牌面全场复用。级牌徽记和红桃配牌声明只在本级使用，避免长局累积十几套画布。
const levelPrints = new Map<string, THREE.CanvasTexture>()
let currentLevel: NormalRank | undefined

export function setPrintLevel(level: NormalRank) {
  if (level === currentLevel) return
  currentLevel = level
  for (const t of levelPrints.values()) t.dispose()
  levelPrints.clear()
}

function texture(key: string, w: number, h: number, paint: (g: Brush) => void, pool = cache): THREE.CanvasTexture {
  const found = pool.get(key)
  if (found) return found
  const cv = document.createElement('canvas')
  cv.width = w
  cv.height = h
  paint(cv.getContext('2d')!)
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  pool.set(key, tex)
  return tex
}

// 部分 Android WebView 已支持 WebGL 2，但二维画布尚无 roundRect。
// 牌面、徽记和牌背只使用正尺寸与单半径，沿相同圆弧绘制即可。
function rounded(g: Brush, x: number, y: number, width: number, height: number, radius: number) {
  if (typeof g.roundRect === 'function') {
    g.roundRect(x, y, width, height, radius)
    return
  }
  const right = x + width, bottom = y + height
  g.moveTo(x + radius, y)
  g.arcTo(right, y, right, bottom, radius)
  g.arcTo(right, bottom, x, bottom, radius)
  g.arcTo(x, bottom, x, y, radius)
  g.arcTo(x, y, right, y, radius)
  g.closePath()
}

function box(g: Brush, inset: number, radius: number) {
  g.beginPath()
  rounded(g, inset, inset, g.canvas.width - inset * 2, g.canvas.height - inset * 2, radius)
}

const pip = { S: '♠', H: '♥', D: '♦', C: '♣' }
const red = '#c52330'
const ink = '#142332'

/** 牌头并排放点数及花色，纵向叠牌时只需要露出一行。 */
export function cardFaceTexture(card: Card, badge?: string, layout: 'hand' | 'full' = 'hand'): THREE.CanvasTexture {
  const full = layout === 'full'
  return texture([layout,card.suit,card.rank,badge].join('-'), 240, 352, g => {
    const joker = card.suit === 'JOKER'
    const wild = badge && badge !== '级'
    const color = card.suit === 'H' || card.suit === 'D' || card.rank === 'bj' ? red : ink
    const bg = g.createLinearGradient(0, 0, 78, 352)
    bg.addColorStop(0, badge ? '#fff1c7' : '#fffefa')
    bg.addColorStop(.28, '#fffefb')
    bg.addColorStop(1, badge ? '#ffda7b' : '#eee9de')
    g.fillStyle = bg
    box(g, 1, 15)
    g.fill()
    g.strokeStyle = badge ? '#e28a1b' : '#71685e'
    g.lineWidth = badge ? 6 : 2.75
    g.stroke()
    g.save()
    box(g,6,12)
    g.clip()
    const paper = g.createLinearGradient(0,2,240,6)
    paper.addColorStop(0,'#ffffffcf')
    paper.addColorStop(.036,'#ffffff00')
    paper.addColorStop(.70,'#ffffff00')
    paper.addColorStop(1,'#9b633313')
    g.fillStyle = paper
    g.fillRect(0,0,240,352)
    g.restore()
    g.fillStyle = color
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    if (joker) {
      g.font = '900 64px "Microsoft YaHei",sans-serif'
      g.fillText(card.rank === 'bj' ? '大王' : '小王', 83, 51, 134)
      g.font = 'bold 146px "KaiTi",serif'
      g.fillText('王', 103, 176)
      g.font = 'bold 24px Georgia'
      g.fillText('J O K E R', 103, 291)
    } else {
      const suit = pip[card.suit]
      g.font = 'bold 90px Arial,sans-serif'
      g.fillText(card.rank, 48, 52, 77)
      g.font = '82px "Times New Roman",serif'
      g.fillText(suit, 121, 49, 57)
      // 浅色双线水印，仅围绕中央花色，保留上下牌头的白底。
      g.save()
      // 手牌右侧和下沿经常被叠牌、按钮遮住，中心花色靠近牌头，封面仍保留双向印刷。
      const cx = full || badge ? 120 : 99
      const cy = full ? 188 : 157
      g.translate(cx,cy)
      g.strokeStyle = color
      g.globalAlpha = .134
      for (let j=0;j<12;j++) {
        g.rotate(Math.PI/6)
        g.lineWidth = 1.56
        g.beginPath()
        g.ellipse(0,-31,19,56,0,0,Math.PI * 2)
        g.stroke()
      }
      g.restore()
      g.font = (full ? 182 : 158) + 'px "Times New Roman",serif'
      g.fillText(suit, cx, cy + 2)
      if (full) {
        g.save()
        g.translate(194, 308)
        g.rotate(Math.PI)
        g.font = 'bold 62px Arial'
        g.fillText(card.rank, 0, 0, 62)
        g.font = '60px "Times New Roman"'
        g.fillText(suit, 60, 0)
        g.restore()
      } else {
        // 同色细线与牌背的金边呼应。只占空白处，倒置牌头不会被右邻切断。
        g.strokeStyle = badge ? '#bf792a70' : '#b0905b50'
        g.lineWidth = 2
        g.beginPath()
        g.moveTo(22, 306)
        g.lineTo(cx-10, 306)
        g.moveTo(cx+10, 306)
        g.lineTo(218, 306)
        g.moveTo(cx-5,306)
        g.lineTo(cx,300)
        g.lineTo(cx+5,306)
        g.lineTo(cx,312)
        g.lineTo(cx-5,306)
        g.stroke()
      }
    }
    if (badge) {
      const declared = badge !== '级' && badge !== '配'
      g.fillStyle = wild ? '#b62229' : '#925407'
      g.beginPath()
      rounded(g, 155, 8, 75, 81, 10)
      g.fill()
      g.fillStyle = '#fff7d7'
      g.font = 'bold 54px "Microsoft YaHei",sans-serif'
      g.fillText(badge, 192, 49, 70)
      if (declared) {
        g.fillStyle = '#b62229'
        g.fillRect(6, 102, 228, 139)
        g.fillStyle = 'white'
        g.font = 'bold 110px Arial'
        g.fillText(badge, 81, 177, 126)
      }
    }
  }, badge ? levelPrints : cache)
}

export function cardBackTexture(): THREE.CanvasTexture {
  return texture('back', 240, 352, g => {
    g.fillStyle = '#fff6dc'
    box(g, 1, 16)
    g.fill()
    box(g, 11, 10)
    const lacquer = g.createRadialGradient(120, 176, 0, 120, 176, 196)
    lacquer.addColorStop(0, '#c93335')
    lacquer.addColorStop(1, '#761222')
    g.fillStyle = lacquer
    g.fill()
    g.clip()
    g.translate(120, 176)
    // 扑克纸底纹、双金丝压线和八瓣团花。正反方向保持对称。
    g.strokeStyle = '#f4b56365'
    g.lineWidth = 1.05
    for (const direction of [-1,1]) for (let i=-16;i<=16;i++) {
      g.beginPath()
      g.moveTo(-120, 120 * direction + i * 18)
      g.lineTo(120, -120 * direction + i * 18)
      g.stroke()
    }
    const rim = g.createLinearGradient(-120,-162,120,162)
    rim.addColorStop(0,'#bf8333')
    rim.addColorStop(.28,'#ffe590')
    rim.addColorStop(.62,'#e2a751')
    rim.addColorStop(1,'#ffdc8d')
    g.strokeStyle = rim
    g.fillStyle = rim
    for (const s of [0,5]) {
      g.lineWidth = s ? 1.2 : 3
      g.beginPath()
      rounded(g, -101+s,-157+s,202-2*s,314-2*s,9)
      g.stroke()
    }
    function bead(x:number,y:number,r:number) {
      g.beginPath()
      g.arc(x,y,r,0,Math.PI*2)
      g.fill()
    }
    for (const ix of [-1,1]) for (const iy of [-1,1]) {
      g.save()
      g.scale(ix,iy)
      g.translate(88,144)
      g.lineWidth = 2
      g.beginPath()
      g.moveTo(-65,0)
      g.lineTo(-34,0)
      g.lineTo(-34,-15)
      g.lineTo(-15,-15)
      g.lineTo(-15,-34)
      g.lineTo(0,-34)
      g.lineTo(0,-72)
      g.stroke()
      g.beginPath()
      g.moveTo(0,-34)
      g.bezierCurveTo(-49,-48,-50,0,-69,-30)
      g.bezierCurveTo(-86,-54,-38,-58,-51,-35)
      g.stroke()
      bead(-55,-35,3)
      bead(-5,-6,5)
      g.restore()
    }
    g.save()
    g.fillStyle = '#8f1423'
    g.beginPath()
    g.arc(0,0,81,0,Math.PI*2)
    g.fill()
    g.restore()
    for (const r of [16,64,72,81]) {
      g.lineWidth = r===64 ? 3.5 : 1.75
      g.beginPath()
      g.arc(0,0,r,0,Math.PI*2)
      g.stroke()
    }
    for (let j=0;j<8;j++) {
      g.lineWidth = 3
      g.beginPath()
      g.moveTo(0,-14)
      g.bezierCurveTo(-15,-25,-19,-40,0,-57)
      g.bezierCurveTo(19,-40,15,-25,0,-14)
      g.stroke()
      g.beginPath()
      g.moveTo(0,-15)
      g.quadraticCurveTo(-9,-35,0,-43)
      g.quadraticCurveTo(9,-35,0,-15)
      g.fill()
      bead(0,-76,3)
      g.rotate(Math.PI/8)
      bead(0,-47,3.4)
      g.rotate(Math.PI/8)
    }
    bead(0,0,10)
    for (const d of [-1,1]) {
      g.save()
      g.scale(1,d)
      g.lineWidth = 2.2
      g.beginPath()
      g.moveTo(0,91)
      g.bezierCurveTo(-21,113,-14,119,0,137)
      g.bezierCurveTo(14,119,21,113,0,91)
      g.stroke()
      bead(0,114,5)
      g.restore()
    }
  })
}

/** 平放的牌在纵向被透视压缩。点数与花色竖排，长炸露出左侧四成即可认牌。 */
export function tableFaceTexture(card: Card, declared?: string): THREE.CanvasTexture {
  return texture(['table',card.suit,card.rank,declared].join('-'),168,246,g => {
    g.scale(.7,246/352)
    const joker = card.suit === 'JOKER'
    const redSuit = card.suit === 'H' || card.suit === 'D' || card.rank === 'bj'
    const tint = redSuit ? '#b11927' : '#0e1b27'
    const suit = joker ? '王' : pip[card.suit]
    const index = declared ?? (joker ? card.rank === 'bj' ? '大' : '小' : card.rank)
    const face = g.createLinearGradient(0,0,80,350)
    face.addColorStop(0,declared ? '#ffefb3' : '#fffef9')
    face.addColorStop(.34,'#fffdf6')
    face.addColorStop(1,declared ? '#fac462' : '#efe6d4')
    g.fillStyle = face
    g.beginPath()
    rounded(g, 2.5,2.5,235,347,14)
    g.fill()
    g.strokeStyle = declared ? '#a5560d' : '#8c806f'
    g.lineWidth = declared ? 5 : 3.25
    g.stroke()
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    if (declared) {
      g.fillStyle = red
      g.beginPath()
      rounded(g, 6,7,88,147,11)
      g.fill()
    }
    g.fillStyle = declared ? '#ffffef' : tint
    g.font = joker ? 'bold 107px "Microsoft YaHei", sans-serif' : 'bold 149px Arial, sans-serif'
    g.fillText(index,50,91,81)
    g.fillStyle = tint
    g.font = joker ? 'bold 114px KaiTi, serif' : '126px "Times New Roman", serif'
    g.fillText(suit,49,216,87)
    if (declared) {
      g.font = 'bold 71px Arial'
      g.fillText(card.rank,50,304,78)
    }
    // 保留整叠最右侧的装饰花色。被压住的左栏不混入邻牌图案。
    g.save()
    g.translate(167,181)
    g.strokeStyle = tint
    g.globalAlpha = .105
    for (let i=0;i<12;++i) {
      g.rotate(Math.PI/6)
      g.lineWidth = 2
      g.beginPath()
      g.ellipse(0,-24,19,39,0,0,Math.PI*2)
      g.stroke()
    }
    g.restore()
    g.font = joker ? 'bold 99px KaiTi, serif' : '141px "Times New Roman", serif'
    g.fillText(suit,166,181,112)
    g.translate(185,290)
    g.rotate(Math.PI)
    g.font = 'bold 77px Arial, sans-serif'
    g.fillText(index,0,0,76)
  }, declared ? levelPrints : cache)
}

export function shadowTexture(): THREE.CanvasTexture {
  return texture('shadow', 128, 128, g => {
    const grad = g.createRadialGradient(64,64,1,64,64,64)
    grad.addColorStop(0, '#020710db')
    grad.addColorStop(.44, '#0711238c')
    grad.addColorStop(1, '#001a2600')
    g.fillStyle = grad
    g.fillRect(0,0,128,128)
  })
}

/**
 * 茶宠的接触阴影固定在脚底。宽域是台呢的天光遮挡，足跟和六枚趾尖
 * 各有一个窄暗部。光源投射的长阴影由实时投影单独负责。
 */
export function guardianFootprint(): THREE.CanvasTexture {
  return texture('paw-contact', 256, 256, g => {
    g.translate(128, 128)
    g.scale(256/3.5, 256/3.1)
    g.translate(0, -.18)
    function contact(x: number, z: number, rx: number, rz: number, opacity: number) {
      g.save()
      g.translate(x, z)
      g.scale(rx, rz)
      const falloff = g.createRadialGradient(0,0,0,0,0,1)
      falloff.addColorStop(0,'#030b12')
      falloff.addColorStop(.32,'#020e17d0')
      falloff.addColorStop(.68,'#0319234c')
      falloff.addColorStop(1,'#02182400')
      g.fillStyle = falloff
      g.globalAlpha = opacity
      g.fillRect(-1,-1,2,2)
      g.restore()
    }
    contact(.04,.068,1.6,1.383,.71)
    contact(0,-.01,.847,.696,.87)
    for (const d of [-1,1]) {
      contact(d*.394,.338,.349,.438,.78)
      for (const j of [-1,0,1]) contact(d*(.396+.113*j),.512-.013*Math.abs(j),.117,.168,.70)
    }
  })
}

/** 椭圆台呢，中央保持素净，金线与竹叶仅绣在外沿。 */
export function feltTexture(): THREE.CanvasTexture {
  const size = 1536
  // 手机横屏下桌面高度通常不到 800 个渲染像素。缩小最大一张画布，
  // 给手牌留出纹理空间，仍按原坐标画金线，保持所有牌面分辨率。
  const raster = matchMedia('(pointer: coarse) and (max-width: 960px)').matches ? 1024 : size
  return texture('felt', raster, raster, g => {
    g.scale(raster / size, raster / size)
    const n = size / 2
    g.translate(n,n)
    const grad = g.createRadialGradient(0,-100,30,0,0,n)
    // 底染比成品暗 12 级，叠加纤维时再补回。仅生成一小块无缝织纹，
    // 由画布平铺，不再读回、遍历和改写约 236 万个台呢像素。
    grad.addColorStop(0, '#17574a')
    grad.addColorStop(.78, '#043b34')
    grad.addColorStop(.95, '#062825')
    grad.addColorStop(1, '#002225')
    g.fillStyle = grad
    g.fillRect(-n,-n,size,size)
    const tile = document.createElement('canvas')
    const side = tile.width = tile.height = 320
    const ctx = tile.getContext('2d')!
    const image = ctx.createImageData(side, side)
    const random = mulberry32(312)
    for (let y=0; y<side; y++) for (let x=0; x<side; x++) {
      const yarn = (x + 2*y) % 5 < 2 ? 1 : -1
      const i = (y*side + x)*4
      const grain = 12 + (random() - .5) * 19 + yarn * 2.4
      image.data[i] = image.data[i+1] = image.data[i+2] = grain
      image.data[i+3] = 255
    }
    ctx.putImageData(image,0,0)
    g.save()
    g.globalCompositeOperation = 'lighter'
    g.fillStyle = g.createPattern(tile,'repeat')!
    g.fillRect(-n,-n,size,size)
    g.restore()
    g.strokeStyle = '#edc479b0'
    for (const r of [n - 14, n - 23, n - 78]) {
      g.lineWidth = r === n-14 ? 4 : 1.6
      g.beginPath()
      g.arc(0, 0, r, 0, 2 * Math.PI)
      g.stroke()
    }
    g.fillStyle = '#e3b16c77'
    for (let k = 0; k < 24; k++) {
      g.rotate(Math.PI / 12)
      for (const d of [-1, 1]) {
        g.save()
        g.scale(d, 1)
        g.translate(0, n-51)
        g.beginPath()
        g.moveTo(0, 3)
        g.quadraticCurveTo(38, -6, 77, -6)
        g.stroke()
        for (let j=0; j<5; j++) {
          const x = j * 12 + 3
          const y = 2 - j * 1.5
          const a = (j % 2 ? 1 : -1) * 16
          g.beginPath()
          g.moveTo(x, y)
          g.quadraticCurveTo(x+12, y+a, x+32, y+a)
          g.quadraticCurveTo(x+14, y+a*.24, x, y)
          g.fill()
        }
        g.restore()
      }
    }
  })
}

export function woodTexture(): THREE.CanvasTexture {
  const tex = texture('wood', 512, 256, g => {
    const random = mulberry32(692)
    const pixels = g.createImageData(512,256)
    for (let y = 0; y < 256; y++) for (let x = 0; x < 512; x++) {
      const u = x * Math.PI / 256
      const v = y * Math.PI / 128
      const curl = Math.exp((Math.cos(u - 2.71) - 1) * 6 + (Math.cos(v - 1.6) - 1) * 2.35)
      const a = v + .22 * curl + .041 * Math.sin(u * 3 + v) + .058 * Math.sin(2 * u - v * 2)
      const b = 12 * a + .41 * Math.cos(a * 8) + .38 * Math.sin(u * 4 - a * 10)
      const scratch = Math.pow(Math.max(0, Math.sin(b * 3 + u)), 15)
      const noise = random()
      const bands = .132 * Math.sin(a * 5) + .087 * Math.cos(b) - .111 * scratch
      const luma = .896 + bands + .09 * noise - .225 * curl
      const ptr = (x + y * 512) * 4
      pixels.data[ptr] = 140 * luma
      pixels.data[ptr+1] = 66 * luma + bands * 19
      pixels.data[ptr+2] = 38 * luma
      pixels.data[ptr+3] = 255
    }
    g.putImageData(pixels,0,0)
  })
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  return tex
}

/** 牌边到背景的有符号距离。透明边只投到后面一张牌上。 */
export function paperShade(): THREE.CanvasTexture {
  return texture('shade-edge', 192, 272, g => {
    const pixels = g.createImageData(192,272)
    for (let y=0;y<272;y++) for (let x=0;x<192;x++) {
      const dx = Math.max(0, Math.abs(x - 96) - 71)
      const dy = Math.max(0, Math.abs(y - 136) - 109)
      const d = Math.hypot(dx,dy) - 9
      const p = (y * 192 + x) * 4
      pixels.data[p] = 33
      pixels.data[p+1] = 21
      pixels.data[p+2] = 14
      pixels.data[p+3] = 107 * Math.exp(-Math.max(d,0) * .177)
    }
    g.putImageData(pixels,0,0)
  })
}
