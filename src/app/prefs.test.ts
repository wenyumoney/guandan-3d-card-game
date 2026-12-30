import { describe, it, expect, beforeEach } from 'vitest'
import { Tweens } from '../render/tween'
import {
  loadPrefs, savePrefs, DEFAULT_PREFS,
  loadStats, recordRound, DEFAULT_STATS,
  seenHelp, markHelpSeen,
} from './prefs'

// node 环境无 localStorage：用内存 stub
const store = new Map<string, string>()
;(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
} as Storage

beforeEach(() => store.clear())

describe('prefs 偏好设置', () => {
  it('无存储时返回默认值', () => {
    expect(loadPrefs()).toEqual(DEFAULT_PREFS)
  })

  it('save/load 往返', () => {
    savePrefs({ difficulty: 'hard', volume: 0.5, speed: 1.5, muted: true, quality: 'low' })
    expect(loadPrefs()).toEqual({ difficulty: 'hard', volume: 0.5, speed: 1.5, muted: true, quality: 'low' })
  })

  it('部分补丁合并已有设置', () => {
    savePrefs({ difficulty: 'easy' })
    savePrefs({ volume: 0.3 })
    const p = loadPrefs()
    expect(p.difficulty).toBe('easy')
    expect(p.volume).toBe(0.3)
    expect(p.speed).toBe(DEFAULT_PREFS.speed)
  })

  it('界面的所有速度与音量值均可保存，曲目和画质不丢失', () => {
    for (const speed of [0.7, 1, 1.5]) {
      for (let n = 0; n <= 100; n++) {
        const prefs = {
          difficulty: (['easy', 'normal', 'hard'] as const)[n % 3],
          quality: (['low', 'medium', 'high'] as const)[n % 3],
          muted: n % 2 === 0, musicTrack: n % 2 === 0 ? 'mist' as const : 'night' as const,
          speed, volume: n / 100, musicVolume: (100 - n) / 100,
          fxVolume: (n * 7 % 101) / 100, rainVolume: (n * 11 % 101) / 100,
        }
        savePrefs(prefs)
        expect(loadPrefs()).toStrictEqual(prefs)
      }
    }
  })

  it('坏速度和未知画质单独回退，发牌仍能完成，已保存的静音与分轨设置保留', () => {
    const valid = { muted: true, musicVolume: 0, fxVolume: .62, rainVolume: .3, musicTrack: 'night' }
    for (const speed of [0, null, -1, 'fast', 99]) {
      store.set('guandan.prefs', JSON.stringify({ ...valid, speed, quality: 'auto', difficulty: false }))
      const prefs = loadPrefs()
      expect(prefs).toStrictEqual({ ...DEFAULT_PREFS, ...valid })
      const tweens = new Tweens()
      tweens.timeScale = prefs.speed
      tweens.add(.384, () => {}, { delay: .121 })
      for (let i = 0; i < 60; i++) tweens.update(1 / 60)
      expect(tweens.active).toBe(0)
      savePrefs({ volume: .45 })
      expect(JSON.parse(store.get('guandan.prefs')!)).toEqual({ ...DEFAULT_PREFS, ...valid, volume: .45 })
    }
  })

  it('拒绝无效音量、伪布尔值与非本曲库键名，合法字段仍生效', () => {
    for (const musicTrack of ['constructor', 'old', ['night']]) {
      store.set('guandan.prefs', JSON.stringify({
        musicTrack, muted: 'false', volume: 2, musicVolume: -.1, fxVolume: '0', rainVolume: null, speed: .7,
      }))
      expect(loadPrefs()).toStrictEqual({ ...DEFAULT_PREFS, speed: .7 })
    }
    savePrefs({ volume: 0, musicVolume: .3, fxVolume: .1 })
    savePrefs({ volume: NaN, musicVolume: Infinity, fxVolume: -1, muted: true })
    expect(loadPrefs()).toStrictEqual({ ...DEFAULT_PREFS, speed: .7, volume: 0, musicVolume: .3, fxVolume: .1, muted: true })
  })

  it('隐私模式阻止读取或写入时仍能使用当前操作的设置', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true, get() { throw new Error('storage disabled') },
      })
      expect(loadPrefs()).toStrictEqual(DEFAULT_PREFS)
      expect(savePrefs({ speed: 1.5, muted: true })).toStrictEqual({ ...DEFAULT_PREFS, speed: 1.5, muted: true })
    } finally {
      Object.defineProperty(globalThis, 'localStorage', descriptor)
    }
  })

  it('损坏 JSON 回退默认值', () => {
    store.set('guandan.prefs', '{not json!!')
    expect(loadPrefs()).toEqual(DEFAULT_PREFS)
  })
})

describe('stats 战绩统计', () => {
  it('无存储时返回默认值', () => {
    expect(loadStats()).toEqual(DEFAULT_STATS)
  })

  it('recordRound 累计单局与双下', () => {
    recordRound(true, false, false)
    recordRound(true, true, false) // 我方双下
    recordRound(false, true, false) // 对方双下：不计
    const s = loadStats()
    expect(s.rounds).toBe(3)
    expect(s.roundWins).toBe(2)
    expect(s.doubles).toBe(1)
    expect(s.matches).toBe(0)
  })

  it('matchEnd 记整场胜负', () => {
    recordRound(true, false, true)
    recordRound(false, false, true)
    const s = loadStats()
    expect(s.matches).toBe(2)
    expect(s.matchWins).toBe(1)
  })
})

describe('帮助标记', () => {
  it('首次未看过，标记后已看过', () => {
    expect(seenHelp()).toBe(false)
    markHelpSeen()
    expect(seenHelp()).toBe(true)
  })
})
