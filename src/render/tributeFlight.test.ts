import { afterEach, it, expect, vi } from 'vitest'
import * as THREE from 'three'
import { createTable, playFootprint } from './Table'
import { Tweens } from './tween'
import { makeDeck } from '../core/cards'
import { getCombos } from '../core/combos'
import { presentPlay, presentTransfer } from '../app/presentPlay'

// 保留 Three.js 的实体纸牌、位置、转动和投影。测试进程没有 DOM，省略画布纹理与桌沿雕花。
vi.mock('./textures', () => ({
  shadowTexture: () => null, feltTexture: () => null, cardBackTexture: () => null, tableFaceTexture: () => null,
}))
vi.mock('./Joinery', () => ({fitTableEdge: () => {}}))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('贡还从实际持牌点飞向另一只牌扇，双向同时飞行时轨迹横向分离并投影到台呢', () => {
  vi.stubGlobal('matchMedia', () => ({matches: false}))
  const anchors = [new THREE.Vector3(0,.9,3), new THREE.Vector3(3,.8,0),
    new THREE.Vector3(0,.8,-3), new THREE.Vector3(-3,.8,0)]
  const tweens = new Tweens()
  const table = createTable(new THREE.Scene(), tweens, s => anchors[s])
  const [a, b] = makeDeck()
  const land = vi.fn()
  const air = vi.fn()
  table.tributeFly(1,3,a,land,air)
  table.tributeFly(3,1,b,land,air)
  expect(air).not.toHaveBeenCalled()
  const flying = () => table.group.children.filter(m => m.name === '贡还 · 明牌')
  const shadows = () => table.group.children.filter(m => m.name === '贡还 · 投影')
  const pair = flying()
  expect(pair).toHaveLength(2)
  expect(pair[0].position.toArray()).toEqual([3,.8,0])
  expect(pair[1].position.toArray()).toEqual([-3,.8,0])
  for (let i=0; i<17; i++) tweens.update(1/60)
  expect(air.mock.calls).toEqual([[1],[1]])
  expect(pair[0].position.distanceTo(pair[1].position)).toBeGreaterThan(.5)
  expect(pair[0].position.y).toBeGreaterThan(1.3)
  expect(pair[0].scale.x).toBeGreaterThan(1.7)
  expect(shadows().map(s => s.position.y)).toEqual([.027,.027])
  expect(land).not.toHaveBeenCalled()
  for (let i=0; i<18; i++) tweens.update(1/60)
  expect(pair[0].position.toArray()).toEqual([-3,.8,0])
  expect(pair[1].position.toArray()).toEqual([3,.8,0])
  expect(land).toHaveBeenCalledTimes(2)
  expect(air).toHaveBeenCalledTimes(2)
  expect(flying()).toHaveLength(0)
  expect(shadows()).toHaveLength(0)
})

it('重连或换副清理在途贡牌、投影和落牌声，减少动态效果时只触发一次抵达', () => {
  const pref = {matches:false}
  vi.stubGlobal('matchMedia', () => pref)
  const tweens = new Tweens()
  const table = createTable(new THREE.Scene(),tweens)
  const before = table.group.children.length
  const air = vi.fn()
  const land = vi.fn()
  table.tributeFly(0,2,makeDeck()[0],land,air)
  expect(table.group.children.length).toBe(before+2)
  table.clearAllPlays('round')
  expect(table.group.children.length).toBe(before)
  for (let i=0; i<40; i++) tweens.update(1/60)
  expect(land).not.toHaveBeenCalled()
  pref.matches = true
  table.tributeFly(0,2,makeDeck()[0],land,air)
  expect(land).toHaveBeenCalledTimes(1)
  expect(air).not.toHaveBeenCalled()
  expect(table.group.children.length).toBe(before)
})

function prepareStage() {
  const page = Object.assign(new EventTarget(), {hidden:false})
  vi.stubGlobal('document', page)
  vi.stubGlobal('matchMedia', () => ({matches:false}))
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  const added = vi.spyOn(page, 'addEventListener')
  const removed = vi.spyOn(page, 'removeEventListener')
  const tweens = new Tweens()
  const table = createTable(new THREE.Scene(), tweens)
  const audio = {play:vi.fn(), wild:vi.fn(), land:vi.fn(), transfer:vi.fn(), bomb:vi.fn()}
  const render = {shake:vi.fn()}
  const effects = {bomb:vi.fn()}
  const avatars = {react:vi.fn(), watchPlay:vi.fn(), passCard:vi.fn()}
  const stage = {table, audio, render, effects, avatars} as unknown as Parameters<typeof presentPlay>[0]
  const cards = makeDeck().filter(c => c.rank === '6' || (c.rank === '2' && c.suit === 'H'))
  const combo = getCombos(cards, '2').find(c => c.type === 'bomb')!
  const play = () => presentPlay(stage, cards, combo, '2', 3)
  const transfer = () => presentTransfer(stage, 0, 2, cards[0])
  const visible = (show: boolean) => {
    page.hidden = !show
    page.dispatchEvent(new Event('visibilitychange'))
  }
  const settled = () => {
    const slot = table.getPlayGroup().children[3]
    const {z, scale, x, startX, spread} = playFootprint(3, cards.length)
    expect(slot.children).toHaveLength(10)
    slot.children.forEach((mesh,i) => {
      expect(mesh.position.x).toBeCloseTo(x + startX + i * spread)
      expect(mesh.position.y).toBeCloseTo(.041 + i * .0102 * scale)
      expect(mesh.position.z).toBeCloseTo(z)
      expect(mesh.rotation.x).toBeCloseTo(-Math.PI / 2)
    })
    expect(table.group.children.some(m => m.name.startsWith('贡还'))).toBe(false)
    expect(table.group.children.find(m => m instanceof THREE.InstancedMesh)?.visible).toBe(false)
    expect(removed.mock.calls).toHaveLength(added.mock.calls.length)
  }
  return {table, tweens, clock, audio, render, effects, avatars, play, transfer, visible, settled}
}

it('在后台收到新动作只摆好明牌，无起手声、飞牌、角色反应或落牌特效', () => {
  const {table, tweens, audio, render, effects, avatars, play, transfer, visible, settled} = prepareStage()
  visible(false)
  expect(table.dealFlourish()).toBeUndefined()
  play()
  transfer()
  visible(true)
  tweens.update(.05)
  settled()
  expect(tweens.active).toBe(0)
  for (const callback of Object.values({...audio, ...render, ...avatars})) expect(callback).not.toHaveBeenCalled()
  expect(effects.bomb).not.toHaveBeenCalled()
})

it.each(['切换标签页', '前台冻结'])('%s后静默清掉飞牌和投影，十炸含尚未起飞的尾牌直接到位', reason => {
  const {table, tweens, clock, audio, render, effects, avatars, play, transfer, visible, settled} = prepareStage()
  const progress = table.dealFlourish()!
  play()
  transfer()
  tweens.update(.05)
  expect(audio.play).toHaveBeenCalledTimes(2)
  expect(audio.wild).toHaveBeenCalledTimes(1)
  expect(table.group.children.filter(m => m.name.startsWith('贡还'))).toHaveLength(2)
  if (reason === '切换标签页') {
    visible(false)
    settled() // 浏览器停止绘制前已清理，快速切回也不会补播。
    visible(true)
  } else {
    clock.mockReturnValue(4000) // 页面仍可见，下一帧 dt 被渲染器限制到 50ms。
  }
  tweens.update(.05)
  settled()
  expect(progress()).toBe(1)
  expect(tweens.active).toBe(0)
  tweens.update(2)
  for (const callback of [audio.transfer, audio.land, audio.bomb, render.shake, effects.bomb, avatars.watchPlay, avatars.react]) {
    expect(callback).not.toHaveBeenCalled()
  }
})

it.each([.7, 1, 1.5])('%s 倍速下末张落定和传牌声各一次，发牌正常收尾', speed => {
  const {table, tweens, clock, audio, render, effects, play, transfer, settled} = prepareStage()
  tweens.timeScale = speed
  const progress = table.dealFlourish()!
  play()
  transfer()
  for (let i=1; i<=100; i++) {
    clock.mockReturnValue(i * 1000/60)
    tweens.update(1/60)
    if (i * speed / 60 < .48) expect(audio.bomb).not.toHaveBeenCalled()
  }
  expect(progress()).toBe(1)
  expect(tweens.active).toBe(0)
  expect(audio.transfer.mock.calls).toEqual([[0, 2, speed]])
  expect(audio.land.mock.calls).toEqual([[3, 10],[2, 1]])
  expect(audio.bomb).toHaveBeenCalledTimes(1)
  expect(effects.bomb).toHaveBeenCalledTimes(1)
  expect(render.shake).toHaveBeenCalledTimes(1)
  settled()
})
