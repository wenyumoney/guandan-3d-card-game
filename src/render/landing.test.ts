import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { playFootprint } from './Table'
import { createEffects } from './effects'
import { Tweens } from './tween'
import { makeDeck } from '../core/cards'
import { getCombos } from '../core/combos'
import { presentPlay } from '../app/presentPlay'

afterEach(() => vi.unstubAllGlobals())

describe('桌面牌与声画同步', () => {
  it('每席一至十张牌均保留读牌空间和四家之间的间隙', () => {
    for (let n=1;n<=10;n++) {
      const a = playFootprint(0,n)
      const b = playFootprint(2,n)
      for (let m=1;m<=10;m++) {
        const s = playFootprint(1,m)
        const t = playFootprint(3,m)
        expect(s.x-s.width/2).toBeGreaterThan(t.x+t.width/2)
        expect(s.x+s.width/2).toBeLessThan(4.39)
        expect(b.z+b.height/2+.1).toBeLessThan(s.z-s.height/2)
        expect(s.z+s.height/2+.1).toBeLessThan(a.z-a.height/2)
        expect(s.spread/s.scale).toBeGreaterThan(.27)
      }
    }
  })
  it('配牌参与炸弹，先起牌与玉响，末张落桌后鼓点、动作和光圈只触发一次', () => {
    const deck = makeDeck()
    const cards = [...deck.filter(c=>c.rank==='6').slice(0,3),...deck.filter(c=>c.suit==='H' && c.rank==='2')]
    const combo = getCombos(cards,'2').find(c=>c.type==='bomb')!
    const stage = {
      table:{showPlay:vi.fn()}, audio:{play:vi.fn(),land:vi.fn(),bomb:vi.fn(),wild:vi.fn()},
      effects:{bomb:vi.fn(),wild:vi.fn()}, render:{shake:vi.fn()}, avatars:{react:vi.fn(), watchPlay:vi.fn()},
    }
    presentPlay(stage as unknown as Parameters<typeof presentPlay>[0],cards,combo,'2',3)
    const [ordered, seat, land, labels] = stage.table.showPlay.mock.calls[0]
    expect(ordered).toHaveLength(5)
    expect(labels.size).toBe(2)
    expect(seat).toBe(3)
    expect(stage.audio.play).toHaveBeenCalledWith(3,5,5)
    expect(stage.audio.wild).toHaveBeenCalledWith(3)
    expect(stage.avatars.watchPlay).not.toHaveBeenCalled()
    expect(stage.audio.land).not.toHaveBeenCalled()
    expect(stage.render.shake).not.toHaveBeenCalled()
    expect(stage.effects.bomb).not.toHaveBeenCalled()
    land()
    expect(stage.audio.land).toHaveBeenCalledWith(3,5)
    expect(stage.audio.bomb).toHaveBeenCalledWith(5,3)
    expect(stage.avatars.react).toHaveBeenCalledWith(3)
    expect(stage.avatars.watchPlay).toHaveBeenCalledWith(3,5,5)
    expect(stage.effects.bomb).toHaveBeenCalledWith(5,3,5)
    expect(stage.effects.bomb).toHaveBeenCalledTimes(1)
    expect(stage.effects.wild).not.toHaveBeenCalled()
  })
  it('连续炸弹只占相应座位的两个网格，结束后离开场景，下一次可复用', () => {
    vi.stubGlobal('matchMedia',()=>({matches:false}))
    const scene = new THREE.Scene()
    const tweens = new Tweens()
    const effects = createEffects(scene,tweens)
    effects.bomb(5,1,5)
    const first = scene.children[0]
    expect(first.children).toHaveLength(2)
    effects.bomb(6,1,6)
    effects.wild(2,3)
    expect(scene.children).toHaveLength(2)
    expect(first.position.x).toBeGreaterThan(0)
    expect(scene.children[1].position.z).toBeLessThan(-2)
    tweens.update(1.3)
    expect(scene.children).toHaveLength(0)
    effects.bomb(1000,1,4)
    expect(scene.children[0]).toBe(first)
    tweens.update(1.3)
    expect(tweens.active).toBe(0)
    expect(scene.children).toHaveLength(0)
  })
  it('减少动态效果时不添加光圈或粒子', () => {
    vi.stubGlobal('matchMedia',()=>({matches:true}))
    const scene = new THREE.Scene()
    const tweens = new Tweens()
    const effects = createEffects(scene,tweens)
    effects.bomb(1000,0,4)
    effects.wild()
    expect(scene.children).toHaveLength(0)
    expect(tweens.active).toBe(0)
  })
})
