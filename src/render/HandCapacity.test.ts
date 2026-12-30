import { afterEach, expect, it, vi } from 'vitest'
import { InstancedMesh, Matrix4, PerspectiveCamera, Scene } from 'three'
import { deal, type Seat } from '../core/deal'
import { singlePower } from '../core/cards'
import { moveCard, prepareRound } from '../core/scoring'
import { createHandView } from './HandView'
import { Tweens } from './tween'

// 真实手牌网格、实例矩阵和发牌动画，无画布时只省略纹理。
vi.mock('./textures', () => ({
  paperShade: () => null, cardFaceTexture: () => null, setPrintLevel: () => {},
}))

afterEach(() => { vi.unstubAllGlobals() })

it('首出权到达时可随时收齐手牌，迟到的发牌帧不能覆盖跟牌限制和新选区', () => {
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('PointerEvent', Event)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const dom = Object.assign(new EventTarget(), { clientHeight: 390, clientWidth: 844 })
  const tweens = new Tweens()
  const hand = createHandView(new Scene(), new PerspectiveCamera(46, 844 / 390), dom as HTMLElement, tweens)
  try {
    const cards = deal(5).hands[0]
    const meshes = () => hand.getGroup().children.filter(m => !m.userData.decoration)
    const poses = () => meshes().map(m => m.matrixWorld.toArray())
    hand.setHand(cards, '2')
    const expected = poses()
    hand.setHand(cards, '2', true)
    hand.setPlayable(new Set([cards[0].id]))
    for (let frame = 0; frame < 18; frame++) tweens.update(1 / 60)
    expect(meshes().some(m => !m.visible)).toBe(true)
    expect(meshes().some(m => m.visible)).toBe(true)
    hand.finishDeal()
    expect(hand.isDealing()).toBe(false)
    expect(meshes().every(m => m.visible)).toBe(true)
    expect(poses()).toEqual(expected)
    expect(meshes().filter(m => m.userData.usable)).toHaveLength(1)
    hand.setPlayable(new Set([cards[1].id]))
    hand.select([cards[0].id, cards[1].id])
    for (let frame = 0; frame < 120; frame++) tweens.update(1 / 60)
    expect(hand.getSelected()).toEqual([cards[1]])
    expect(meshes().filter(m => m.userData.usable).map(m => m.userData.card.id)).toEqual([cards[1].id])
    expect(tweens.active).toBe(0)
  } finally {
    hand.dispose()
  }
})

it('单机收贡后第 28 张牌仍有阴影，只能选择原手牌还贡，随后恢复为 27 张', () => {
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('PointerEvent', Event)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const dom = Object.assign(new EventTarget(), { clientHeight: 390, clientWidth: 844 })
  const tweens = new Tweens()
  const hand = createHandView(new Scene(), new PerspectiveCamera(46, 844 / 390), dom as HTMLElement, tweens)
  try {
    const previous: Seat[] = [0, 1, 3, 2]
    const original = deal(5, previous).hands[0]
    const { hands, tribute, pending } = prepareRound(5, '3', previous, 0)
    const received = tribute!.transfers[0].card
    expect(received.rank).toBe('bj')
    expect(hands[0]).toEqual([...original, received])
    const choices = original.filter(card => singlePower(card, '3') <= 10)
    expect(pending!.choices).toEqual(choices)
    hand.setHand(hands[0], '3', true)
    hand.setPlayable(new Set(choices.map(c => c.id)))
    for (let i = 0; i < 100; i++) tweens.update(1 / 60)
    const shadow = hand.getGroup().getObjectByName('牌边阴影') as InstancedMesh
    expect(shadow.count).toBe(28)
    expect(shadow.instanceMatrix.count).toBeGreaterThanOrEqual(shadow.count)
    const last = new Matrix4()
    shadow.getMatrixAt(27, last)
    expect(last.elements.every(Number.isFinite)).toBe(true)
    expect(last.elements[0]).toBeGreaterThan(0)
    hand.select(hands[0].map(c => c.id))
    expect(hand.getSelected().map(c => c.id).sort()).toEqual(choices.map(c => c.id).sort())
    hand.select([received.id, choices[0].id])
    expect(hand.getSelected()).toEqual([choices[0]])
    moveCard(hands, 0, pending!.to, hand.getSelected()[0])
    hand.setHand(hands[0], '3')
    expect(shadow.count).toBe(27)
    expect(hands.map(h => h.length)).toEqual([27, 27, 27, 27])
    expect(hands[0]).toContain(received)
    expect(hands[pending!.to]).toContainEqual(choices[0])
  } finally {
    hand.dispose()
  }
})
