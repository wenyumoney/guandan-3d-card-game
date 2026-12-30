import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { CARD_H, CARD_W, printedFace, stock as printedStock } from './CardMesh'
import { cardBackTexture, cardFaceTexture, paperShade } from './textures'

/** 封面前景的实体纸牌。独立于对局的发牌顺序与手牌数据。 */
export function welcomeDeck() {
  const deck = new THREE.Group()
  deck.name = '封面 · 叠牌'
  deck.visible = false

  const sheet = printedStock.clone()
  const stock = new RoundedBoxGeometry(CARD_W-.007,.013,CARD_H-.007,1,.005)
  const material = new THREE.MeshStandardMaterial({roughness: .62})
  const stack = new THREE.InstancedMesh(stock,material,28)
  stack.castShadow = stack.receiveShadow = true
  const tmp = new THREE.Object3D()
  const paper = new THREE.Color()
  for (let j=0; j<stack.count; j++) {
    tmp.position.set(.009 * Math.sin(j*7.71),.008 + j*.013, .004 * Math.sin(j*18.7))
    tmp.rotation.y = .016 * Math.sin(j*6.61)
    tmp.updateMatrix()
    stack.setMatrixAt(j,tmp.matrix)
    stack.setColorAt(j,paper.set(j % 3 ? 0xeedabc : 0xc8b8a4))
  }
  const packet = new THREE.Group()
  packet.position.set(1.28,.024,2.37)
  packet.rotation.y = -.35
  packet.add(stack)
  deck.add(packet)
  const top = new THREE.Mesh(sheet, new THREE.MeshStandardMaterial({
    map: cardBackTexture(), roughness: .67, vertexColors: true, alphaTest: .4,
  }))
  top.rotation.x = -Math.PI / 2
  top.position.y = .369
  top.receiveShadow = true
  packet.add(top)
  const contact = new THREE.PlaneGeometry(CARD_W * 1.206, CARD_H * 1.145)
  const shade = new THREE.MeshBasicMaterial({map:paperShade(), transparent:true, depthWrite:false})
  const footprint = new THREE.Mesh(contact,shade)
  footprint.rotation.x = -Math.PI/2
  footprint.position.set(.032,.001,.019)
  packet.add(footprint)
  for (const [i,suit] of (['S','H','D'] as const).entries()) {
    const map = cardFaceTexture({ id:suit + '-A-0', rank:'A', suit }, undefined, 'full')
    const front = new THREE.Mesh(sheet, printedFace(map))
    front.position.set(-1.33 + i * .346, .03+i*.014, 2.38+.036*(i-1)**2)
    front.rotation.set(-Math.PI/2, 0, .388-i*.295)
    front.castShadow = front.receiveShadow = true
    deck.add(front)
    const contactShadow = footprint.clone()
    contactShadow.rotation.copy(front.rotation)
    contactShadow.position.copy(front.position)
    contactShadow.position.add(new THREE.Vector3(.009,-.007,.008))
    deck.add(contactShadow)
  }
  return deck
}
