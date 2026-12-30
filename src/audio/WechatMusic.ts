import { defaultTrack, tracks, type MusicTrack } from './tracks'

export type MusicState = 'off' | 'starting' | 'playing' | 'backup' | 'retry'

// 微信中即使 Web Audio 存在，媒体接线也可能失败或静默。优先让媒体元素独立播放。
// 仅当播放失败、时间不走或用户手动切换时，才解码所选的一首。两种播放器互斥。
export class WechatMusic {
  private track: MusicTrack = defaultTrack
  private volume = 0
  private player?: HTMLAudioElement
  private probe?: ReturnType<typeof setTimeout>
  private alternate = false
  private request?: AbortController
  private buffer?: AudioBuffer
  private voice?: { source: AudioBufferSourceNode; gain: GainNode; start: number }
  private offset = 0
  private attempt = 0
  private state: MusicState = 'off'

  constructor(private context: () => AudioContext | null, private notify: (state: MusicState) => void) {}

  private status(state: MusicState) {
    if (this.state === state && state !== 'off') return
    this.state = state
    this.notify(state)
  }

  private get url() {
    return import.meta.env.BASE_URL + 'audio/' + tracks[this.track].file
  }

  mix(track: MusicTrack, volume: number) {
    if (this.track !== track) {
      this.stop()
      this.discard()
      this.buffer = undefined
      this.offset = 0
      this.track = track
      this.status('off')
    }
    this.volume = volume
    if (!volume) {
      this.stop()
      this.status('off')
    } else if (this.state !== 'retry') this.play()
  }

  // 仅由一次实际操作发起重试，避免网络故障时后台反复请求。
  retry(manual = false) {
    if (!this.volume) return
    if (manual) {
      const wasPlaying = this.state !== 'off'
      this.stop()
      this.discard()
      this.buffer = undefined
      this.status('off')
      this.alternate = wasPlaying && !this.alternate && this.context()?.state === 'running'
    } else {
      if (this.state === 'retry' && (this.player?.error || this.alternate)) return
      if (this.voice && this.voice.source.context === this.context() && this.context()?.state === 'running') return
    }
    this.play()
  }

  private stop() {
    this.attempt++
    clearTimeout(this.probe)
    if (this.player) {
      this.offset = this.player.currentTime || this.offset
      this.player.pause()
    }
    this.request?.abort()
    this.request = undefined
    if (this.voice) {
      const { source, start, gain } = this.voice
      this.offset += source.context.currentTime - start
      source.stop()
      source.disconnect()
      gain.disconnect()
      this.voice = undefined
    }
  }

  private discard() {
    if (!this.player) return
    const old = this.player
    this.player = undefined
    old.removeAttribute('src')
    try { old.load() } catch { /* 已销毁的媒体实例 */ }
    old.remove()
  }

  private fallback() {
    this.stop()
    const canDecode = this.context()?.state === 'running'
    if (!canDecode || this.alternate) {
      this.status('retry')
      return
    }
    this.discard()
    this.alternate = true
    this.play()
  }

  private play() {
    if (this.alternate) {
      const ctx = this.context()
      if (ctx?.state !== 'running' || (this.voice && this.voice.source.context !== ctx)) {
        this.stop()
        this.alternate = false
      } else {
        void this.playBuffer(ctx)
        return
      }
    }
    try {
      if (!this.player) {
        const media = new Audio()
        media.id = 'table-bgm'
        media.preload = 'none'
        media.loop = true
        media.setAttribute('playsinline', '')
        media.setAttribute('webkit-playsinline', '')
        media.addEventListener('error', () => {
          if (media === this.player && media.error && this.volume) this.fallback()
        })
        media.addEventListener('timeupdate', () => {
          if (media !== this.player || !this.volume || media.paused || !media.currentTime) return
          this.status('playing')
        })
        document.body.appendChild(media)
        this.player = media
        media.src = this.url
        if (this.offset > 0) {
          try { media.currentTime = this.offset } catch { /* 不可定位时从头播放 */ }
        }
      }
      const media = this.player
      try { media.volume = this.volume } catch { /* 设备仅支持系统音量 */ }
      if (this.state === 'starting' || (!media.paused && this.state !== 'retry')) return
      const attempt = ++this.attempt
      this.status('starting')
      // 部分内核 play() 一直不返回，或 paused 已经为 false 而播放时钟完全不动。
      const check = (at: number) => {
        clearTimeout(this.probe)
        this.probe = setTimeout(() => {
          if (attempt !== this.attempt || !this.volume || document.hidden) return
          if (media.paused || media.currentTime === at) this.fallback()
          else check(media.currentTime)
        }, 6500)
      }
      check(media.currentTime)
      void media.play()?.catch(() => {
        if (attempt === this.attempt && this.volume && !document.hidden) this.fallback()
      })
    } catch { this.fallback() }
  }

  private async playBuffer(ctx: AudioContext) {
    if (this.voice) {
      this.voice.gain.gain.setTargetAtTime(this.volume, ctx.currentTime, .025)
      return
    }
    if (this.request) return
    const request = this.request = new AbortController()
    const timer = setTimeout(() => request.abort(), 20_000)
    this.status('starting')
    try {
      if (!this.buffer) {
        const response = await fetch(this.url, { signal: request.signal })
        if (!response.ok) throw Error('配乐读取失败')
        const bytes = await response.arrayBuffer()
        if (request !== this.request) return
        // 24 kHz 立体声的最长曲目约 23 MiB。只留当前一首，避免占用双倍解码内存。
        const decoder = typeof OfflineAudioContext === 'function' ? new OfflineAudioContext(2, 1, 24000) : ctx
        const buffer = await decoder.decodeAudioData(bytes)
        if (request !== this.request) return
        if (request.signal.aborted || !buffer.duration) throw Error('配乐解码失败')
        this.buffer = buffer
      }
      if (ctx.state !== 'running' || ctx !== this.context()) throw Error('声音已中断')
      const source = ctx.createBufferSource()
      const gain = ctx.createGain()
      source.buffer = this.buffer
      source.loop = true
      gain.gain.value = this.volume
      source.connect(gain)
      gain.connect(ctx.destination)
      this.offset %= this.buffer.duration
      const start = ctx.currentTime
      source.start(start, this.offset)
      this.voice = { source, gain, start }
      this.status('backup')
    } catch {
      if (request === this.request) this.status('retry')
    } finally {
      clearTimeout(timer)
      if (request === this.request) this.request = undefined
    }
  }
}
