import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { type Card } from '../core/cards'
import { cardFaceTexture, cardBackTexture, tableFaceTexture } from './textures'

export const CARD_W = 0.66
export const CARD_H = 0.968

// 同一张圆角牌面供手牌、出牌和角色共用；镂空角不写入深度。
export const cardGeometry = new THREE.PlaneGeometry(CARD_W, CARD_H)

// 亮面印刷与切边共用一次绘制。圆角由透明遮罩限定，边缘沿厚度方向变暗。
export const stock = new RoundedBoxGeometry(CARD_W, CARD_H, .009, 1, .003)
const xyz = stock.attributes.position
const shading = new THREE.BufferAttribute(new Float32Array(xyz.count * 3),3)
for (let i=0; i<xyz.count; i++) {
  const u = xyz.getX(i)/CARD_W+.5
  const v = xyz.getY(i)/CARD_H+.5
  stock.attributes.uv.setXY(i, Math.max(.018,Math.min(.982,u)), Math.max(.01,Math.min(.99,v)))
  const l = xyz.getZ(i) > .003 ? .977 : .38
  shading.setXYZ(i,l,l,l*.976)
}
stock.setAttribute('color', shading)

/** 封面的三张明牌与对局共用印刷材质，首手出牌无需重新编译。 */
export function printedFace(map: THREE.Texture) {
  return new THREE.MeshStandardMaterial({
    map, vertexColors: true, alphaTest: .45, color: 0xe3e4e6, roughness: .87,
    emissiveMap: map, emissive: 0x727575,
  })
}

/** 手牌保持固定白点，落桌的牌背光时由印刷纹理补光，仍可读到深色花色。 */
export function createCardMesh(card: Card, badge?: string, onTable = false): THREE.Mesh {
  const map = onTable ? tableFaceTexture(card,badge) : cardFaceTexture(card,badge)
  const mat = onTable
    ? printedFace(map)
    : new THREE.MeshBasicMaterial({ map, vertexColors:true, alphaTest:.45, toneMapped:false })
  const mesh = new THREE.Mesh(stock, mat)
  mesh.receiveShadow = onTable
  mesh.userData.card = card
  return mesh
}

export function createBackMesh(): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({ map: cardBackTexture(), alphaTest: .45, toneMapped: false })
  return new THREE.Mesh(cardGeometry, mat)
}

/** 给一张牌上高亮/置灰/锁定视觉状态（改材质颜色乘子）。 */
export function tintCard(mesh: THREE.Mesh, mode: 'normal' | 'dim' | 'select' | 'locked'): void {
  const mat = mesh.material as THREE.MeshBasicMaterial
  if (mode === 'dim') mat.color.setHex(0xb1bdc6) // 保留花色可辨（红黑区分不淹没）
  else if (mode === 'select') mat.color.setHex(0xffda80)
  else if (mode === 'locked') mat.color.setHex(0xffd89b) // 更暖更亮，区别于普通选中
  else mat.color.setHex(0xffffff)
}
