// 原创背景音乐按需播放。牌局与茶宠拟音使用独立的 Web Audio 采样总线。
import { DEFAULT_MUSIC_VOLUME, DEFAULT_FX_VOLUME } from '../app/prefs'
import type { Seat } from '../core/deal'
import { Foley } from './Foley'
import { Rain } from './Rain'
import { WechatMusic, type MusicOutput, type MusicState } from './WechatMusic'
import { defaultTrack, tracks, type MusicTrack } from './tracks'
import type { HandGesture } from '../render/HandView'

export interface AudioApi {
  unlock(): void
  setMuted(m: boolean): void
  isMuted(): boolean
  /** 主音量 0~1（与静音相互独立）。 */
  setVolume(v: number): void
  setMusicTrack(track: MusicTrack): void
  setMusicVolume(v: number): void
  setFxVolume(v: number): void
  setRainVolume(v: number): void
  getMix(): Partial<ReturnType<Foley['getState']> & Rain['state']> & { master: number; music: number; context: AudioContextState | 'idle' }
  retryMusic?: () => void
  musicOutput?: () => MusicOutput
  selectMusicOutput?: (output: MusicOutput) => void
  recoverSound?: () => void
  startBgm(): void
  stopBgm(): void
  deal(speed?: number, progress?: () => number): void
  select(gesture?: HandGesture): void
  seated(): void
  play(seat?: Seat, count?: number, tier?: number): void
  transfer(from: Seat, to: Seat, speed: number): void
  land(seat: Seat, count: number): void
  inspect(kind: number): void
  fan(held: boolean): void
  pass(seat?: Seat): void
  /** 炸弹分级：tier 越大越炸裂（4炸=4 … 天王炸=1000）。 */
  bomb(tier: number, seat?: Seat): void
  wild(seat?: Seat): void
  win(match?: boolean): void
  lose(): void
}

const clampVolume = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(value, 1)) : 0

export function createAudio(onMusicError?: () => void, onMusicState?: (s: MusicState) => void): AudioApi {
  let ctx: AudioContext | null = null
  let master: GainNode | null = null
  let sounds: Foley | undefined
  let rain: Rain | undefined
  let rainVolume = 0
  let fxVolume = DEFAULT_FX_VOLUME
  let muted = false
  let volume = 1
  let bgmOn = false
  let musicVolume = DEFAULT_MUSIC_VOLUME
  let chosenTrack: MusicTrack = defaultTrack
  let loadedTrack: MusicTrack | undefined
  let switchTimer: ReturnType<typeof setTimeout> | undefined
  let music: HTMLAudioElement | null = null
  let musicGain: GainNode | null = null
  let musicNeedsGesture = false
  let musicRetried = false
  let nativeMusic = false
  let recovering = false
  let bypassFoleyFetch = false
  // 部分安卓浏览器在接入 MediaElementSource 后会无声，即使并非从微信进入。
  const wechat = /MicroMessenger|Android|HarmonyOS|OpenHarmony|iPhone|iPad|iPod/i.test(navigator.userAgent)
    ? new WechatMusic(() => ctx, state => onMusicState?.(state), () => sounds?.allowCompatibility()) : undefined

  const masterGain = (): number => muted || document.hidden ? 0 : 0.9 * volume

  function ensure(): boolean {
    if (ctx && ctx.state !== 'closed') return true
    if (ctx) {
      // 系统回收了混音器。旧媒体元素已绑定失效的上下文，不能在新总线上再次接线。
      music?.pause()
      music?.remove()
      music = musicGain = master = ctx = null
      nativeMusic = false
      loadedTrack = undefined
      musicRetried = false
      clearSounds()
      clearTimeout(switchTimer)
      switchTimer = undefined
    }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    // 部分内嵌浏览器没有 Web Audio，但可以通过原生媒体播放器播配乐。
    if (!AC || nativeMusic) {
      nativeMusic = true
      return true
    }
    // 设备可能暂时被占用。总线就绪后才保留上下文，失败时允许下一次手势重试。
    let audio: AudioContext | undefined
    try {
      audio = new AC()
      const output = audio.createGain()
      output.gain.value = masterGain()
      // 只让密集叠加的峰值触发限制，常规抽牌与擦过桌面的弱音保持原动态。
      if (!recovering && typeof audio.createDynamicsCompressor === 'function') {
        const limiter = audio.createDynamicsCompressor()
        limiter.threshold.value = -5
        limiter.knee.value = 4
        limiter.ratio.value = 14
        limiter.attack.value = .002
        limiter.release.value = .16
        output.connect(limiter)
        limiter.connect(audio.destination)
      } else output.connect(audio.destination)
      sounds = new Foley(audio, output, !!wechat, recovering, bypassFoleyFetch)
      rain = new Rain(audio, output)
      master = output
      ctx = audio
      audio.addEventListener('statechange', () => {
        if (ctx === audio) wechat?.contextChanged()
      })
      nativeMusic = typeof audio.createMediaElementSource !== 'function'
    } catch {
      void audio?.close?.()?.catch(() => {})
      return false
    }
    rain.mix(masterGain() ? rainVolume : 0)
    sounds.mix(fxVolume, masterGain() > 0)
    return true
  }

  function syncMusic(): void {
    if (wechat) {
      wechat.mix(chosenTrack, bgmOn ? masterGain() * musicVolume : 0)
      return
    }
    if (!bgmOn || (!nativeMusic && (!ctx || !master || ctx.state === 'closed')) || !masterGain() || !musicVolume) {
      music?.pause()
      return
    }
    if (switchTimer !== undefined || musicNeedsGesture) return
    if (!music) {
      // 能使用媒体节点时始终先接通总线，临时接线失败不绕开音量控制。
      try {
        const player = new Audio()
        player.id = 'table-bgm'
        player.hidden = true
        player.loop = true
        player.preload = 'none'
        player.onerror = () => { if (player.error) onMusicError?.() }
        player.onplaying = () => { musicRetried = false }
        if (!nativeMusic && ctx && master) {
          const gain = ctx.createGain()
          gain.gain.value = musicVolume
          ctx.createMediaElementSource(player).connect(gain)
          gain.connect(master)
          musicGain = gain
        }
        document.body.appendChild(player)
        music = player
      } catch {
        musicNeedsGesture = true
        return
      }
    }
    if (nativeMusic) {
      // 不接受媒体音量设置的设备仍通过 pause 响应静音、音量归零与切后台。
      try { music.volume = masterGain() * musicVolume } catch { /* 仅系统音量可用 */ }
    }
    if (loadedTrack !== chosenTrack) {
      const change = !!loadedTrack
      loadedTrack = chosenTrack
      music.src = import.meta.env.BASE_URL + 'audio/' + tracks[chosenTrack].file
      if (change && ctx && musicGain) {
        const gain = musicGain.gain
        gain.cancelScheduledValues(ctx.currentTime)
        gain.setValueAtTime(0, ctx.currentTime)
        gain.setTargetAtTime(musicVolume, ctx.currentTime, .072)
      }
    }
    if (music.paused && !music.error) {
      // 切后台或自动播放策略可能中断 play，下一次用户手势会继续尝试。
      try { void music.play()?.catch(() => {}) } catch { musicNeedsGesture = true }
    }
  }

  function setMusicTrack(next: MusicTrack): void {
    if (wechat) {
      chosenTrack = next
      syncMusic()
      return
    }
    if (chosenTrack === next && !music?.error) return
    chosenTrack = next
    musicRetried = false
    if (switchTimer !== undefined) clearTimeout(switchTimer)
    switchTimer = undefined
    // 用户点选失效曲目时允许重试。后台、静音或关闭配乐时只记录选择。
    if (music?.error) loadedTrack = undefined
    if (!ctx || !music || !musicGain || music.paused || !masterGain() || !musicVolume) {
      syncMusic()
      return
    }
    const gain = musicGain.gain
    gain.cancelScheduledValues(ctx.currentTime)
    // 快速切回原曲时保留播放进度，不重启媒体流。
    if (loadedTrack === next) {
      gain.setTargetAtTime(musicVolume, ctx.currentTime, .05)
      return
    }
    // 先在音乐总线淡出，保留牌声与雨声。换源后重新淡入，避免两首重叠。
    gain.setTargetAtTime(0, ctx.currentTime, .021)
    switchTimer = setTimeout(() => {
      switchTimer = undefined
      syncMusic()
    }, 107)
  }

  function syncMix(): void {
    if (!ctx || ctx.state === 'closed') {
      syncMusic()
      return
    }
    rain?.mix(masterGain() ? rainVolume : 0)
    sounds?.mix(fxVolume, masterGain() > 0)
    master?.gain.setTargetAtTime(masterGain(), ctx.currentTime, 0.025)
    musicGain?.gain.cancelScheduledValues(ctx.currentTime)
    musicGain?.gain.setTargetAtTime(musicVolume, ctx.currentTime, 0.025)
    syncMusic()
  }

  function settle(won: boolean, match = false): void {
    sounds?.finish(won, match)
    if (!musicGain || !ctx || ctx.state !== 'running' || !fxVolume || !masterGain() || sounds?.getState().bank !== 'ready') return
    const now = ctx.currentTime
    const gain = musicGain.gain
    gain.cancelScheduledValues(now)
    gain.setTargetAtTime(musicVolume * .27, now + .26, .13)
    gain.setTargetAtTime(musicVolume, now + (match ? 3.03 : 2.47), .37)
  }

  function resumeContext(): void {
    if (ctx && ctx.state !== 'running' && ctx.state !== 'closed' && !document.hidden) {
      try { void ctx.resume?.()?.catch(() => {}) } catch { /* 等待下一次手势 */ }
    }
  }

  function syncVisibility(): void {
    if (!document.hidden) resumeContext()
    syncMix()
  }
  document.addEventListener('visibilitychange', syncVisibility)
  window.addEventListener('pageshow', event => {
    if (event.persisted) syncVisibility()
  })

  function unlock(): void {
    if (!ensure() && !wechat) return
    resumeContext()
    sounds?.retry()
    rain?.retry()
    if (wechat) {
      wechat.retry()
      return
    }
    musicNeedsGesture = false
    // 初次媒体请求失败后，下一个手势允许原曲重试一次。连续操作不重复请求失败的曲目。
    if (music?.error && !musicRetried && bgmOn && musicVolume && masterGain()) {
      musicRetried = true
      loadedTrack = undefined
    }
    if (!music || music.paused || music.error) syncMusic()
  }

  function clearSounds() {
    sounds = rain = undefined
  }

  // 仅由显式“恢复声音”手势触发。部分 WebView 切回来后仍报告 running，
  // 但输出端已失效。断开旧总线，使用精简的新上下文，避免复用损坏的节点。
  function recoverSound(): void {
    if (!wechat || !masterGain()) return
    const bank = sounds?.getState().bank
    bypassFoleyFetch = bank === 'loading' || bank === 'error'
    recovering = true
    wechat.resetOutput()
    const old = ctx
    master?.disconnect()
    sounds?.mix(0, false)
    rain?.mix(0)
    ctx = master = null
    clearSounds()
    nativeMusic = false
    try { void old?.close?.()?.catch(() => {}) } catch { /* 已被系统回收 */ }
    ensure()
    resumeContext()
    bgmOn = true
    syncMusic()
    if (!ctx) wechat.retry()
    sounds?.testSound()
  }

  // 微信可能在首次触控后才开放媒体能力。只补试已经请求的声音，不替未操作的玩家开播。
  document.addEventListener('WeixinJSBridgeReady', () => {
    if (bgmOn && masterGain()) unlock()
  }, { once: true })

  return {
    unlock,
    musicOutput: wechat ? () => wechat.output : undefined,
    selectMusicOutput: wechat ? output => { ensure(); resumeContext(); wechat.selectOutput(output) } : undefined,
    recoverSound: wechat ? recoverSound : undefined,
    retryMusic: wechat ? () => { ensure(); resumeContext(); wechat.retry(true) } : undefined,
    setMuted(m) {
      muted = m
      syncMix()
    },
    isMuted: () => muted,
    setVolume(v) {
      volume = clampVolume(v)
      syncMix()
    },
    setRainVolume(v) {
      rainVolume = clampVolume(v)
      rain?.mix(masterGain() ? rainVolume : 0)
    },
    setFxVolume(v) {
      fxVolume = clampVolume(v)
      syncMix()
    },
    setMusicTrack,
    setMusicVolume(v) {
      musicVolume = clampVolume(v)
      syncMix()
    },
    getMix: () => ({
      ...sounds?.getState(),
      ...rain?.state,
      master: master?.gain.value ?? (nativeMusic || wechat ? masterGain() : 0),
      music: musicGain?.gain.value ?? (wechat || (nativeMusic && music) ? musicVolume : 0),
      context: ctx?.state ?? 'idle',
    }),
    startBgm() {
      if (bgmOn) return
      bgmOn = true
      syncMusic()
    },
    stopBgm() {
      bgmOn = false
      syncMusic()
    },
    deal(speed = 1, progress) {
      if (musicGain && ctx) {
        musicGain.gain.cancelScheduledValues(ctx.currentTime)
        musicGain.gain.setTargetAtTime(musicVolume, ctx.currentTime, .14)
      }
      sounds?.deal(speed, progress)
    },
    select: gesture => sounds?.select(gesture),
    seated: () => sounds?.seated(),
    play: (seat = 0, count = 1, tier = 0) => sounds?.play(seat, count, tier),
    transfer: (from, to, speed) => sounds?.transfer(from, to, speed),
    land: (seat, count) => sounds?.land(seat, count),
    pass: (seat = 0) => sounds?.pass(seat),
    bomb: (tier, seat = 0) => sounds?.bomb(tier, seat),
    wild: (seat = 0) => sounds?.wild(seat),
    inspect: kind => sounds?.inspect(kind),
    fan: held => sounds?.fan(held),
    win: match => settle(true, match),
    lose: () => settle(false),
  }
}
