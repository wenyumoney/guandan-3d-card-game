import { loadPrefs, savePrefs } from '../app/prefs'
import { defaultTrack, tracks, type MusicTrack } from './tracks'
import { compatibleAudio } from './readAudio'

export type MusicOutput = 'native' | 'decoded'
export type MusicState = 'off' | 'starting' | 'playing' | 'backup' | 'retry'

// 微信中即使 Web Audio 存在，媒体接线也可能失败或静默。优先让媒体元素独立播放。
// 仅当播放失败、时间不走或用户手动切换时，才解码所选的一首。两种播放器互斥。
export class WechatMusic {
  private track: MusicTrack = defaultTrack
  private volume = 0
  private player?: HTMLAudioElement
  private probe?: ReturnType<typeof setTimeout>
  private alternate = loadPrefs().wechatMusicBackup === true
  private waitingForContext = false
  private request?: AbortController
  private buffer?: AudioBuffer
  private voice?: { source: AudioBufferSourceNode; gain: GainNode; start: number }
  private offset = 0
  private attempt = 0
  private allowCompatibility = false
  private interrupted = false
  private bypassFetch = false
  private state: MusicState = 'off'

  constructor(private context: () => AudioContext | null, private notify: (state: MusicState) => void,
    private onMediaFailure: () => void) {}

  get output(): MusicOutput { return this.alternate ? 'decoded' : 'native' }

  resetOutput() {
    this.allowCompatibility = true
    this.bypassFetch = this.interrupted
    this.stop()
    this.volume = 0
    // 原生媒体的进度并不能证明扬声器有声。恢复时先改走解码通道，
    // 不覆盖玩家为下一次打开页面保存的选项。无混音器时 retry 会回到媒体。
    this.alternate = true
    this.discard()
    this.status('off')
  }

  selectOutput(output: MusicOutput) {
    this.stop()
    this.discard()
    this.buffer = undefined
    this.alternate = output === 'decoded' && !!this.context()
    savePrefs({ wechatMusicBackup: this.alternate })
    this.status('off')
    if (this.volume) this.play()
  }

  private status(state: MusicState) {
    if (this.state === state && state !== 'off') return
    if (state !== 'off') this.interrupted = state === 'starting' || state === 'retry'
    this.state = state
    this.notify(state)
  }

  private get url() {
    return import.meta.env.BASE_URL + 'audio/' + tracks[this.track].mobile
  }

  mix(track: MusicTrack, volume: number) {
    if (this.track !== track) {
      this.stop()
      this.discard()
      this.buffer = undefined
      this.offset = 0
      this.track = track
      this.interrupted = this.bypassFetch = false
      this.status('off')
    }
    this.volume = volume
    if (!volume) {
      this.stop()
      this.status('off')
    } else if (this.state !== 'retry') this.play()
  }

  contextChanged() {
    // 系统混音器恢复时，只接续等待中的播放。网络或解码故障仍由玩家重试。
    if (this.volume && this.alternate && (this.waitingForContext || this.voice || this.request)) this.play()
  }

  // 仅由一次实际操作发起重试，避免网络故障时后台反复请求。
  retry(manual = false) {
    if (!this.volume) return
    const ctx = this.context()
    if (manual) {
      const wasPlaying = this.state !== 'off'
      const failed = this.state === 'retry'
      const canDecode = !!ctx && ctx.state !== 'closed'
      const mixerPending = this.waitingForContext && ctx?.state !== 'running'
      this.stop()
      this.discard()
      this.buffer = undefined
      this.status('off')
      if (failed) {
        // 重试曲目保持原播放方式。混音器不可用时尝试现有原生播放器，保留已存偏好。
        this.alternate = this.alternate && canDecode && !mixerPending
      } else {
        this.alternate = wasPlaying && !this.alternate && canDecode
        savePrefs({ wechatMusicBackup: this.alternate })
      }
    } else {
      // 存档可能来自有 Web Audio 的设备。混音器不可用时仍允许原生播放。
      if (this.alternate && !ctx) {
        this.alternate = false
        this.waitingForContext = false
      }
      if (this.state === 'retry' && !this.waitingForContext && (this.player?.error || this.alternate)) return
      if (this.voice && this.voice.source.context === ctx && ctx.state === 'running') return
    }
    this.play()
  }

  private stop() {
    this.attempt++
    this.waitingForContext = false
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
    const ctx = this.context()
    if (!ctx || ctx.state === 'closed' || this.alternate) {
      this.status('retry')
      return
    }
    this.discard()
    // 原生播放失效后，普通请求也失败时才取一次独立原件，沿用当前已解锁的上下文。
    this.allowCompatibility = true
    this.onMediaFailure()
    this.alternate = true
    this.play()
  }

  private play() {
    if (this.alternate) {
      const ctx = this.context()
      if (ctx?.state !== 'running') {
        this.waitingForContext = true
        this.status('retry')
        return
      }
      if (this.voice && this.voice.source.context !== ctx) this.stop()
      this.waitingForContext = false
      void this.playBuffer(ctx)
      return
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
          // 媒体时钟会正常前进，但某些内核自动将播放元素的音量置零。
          // 应用自身静音时 volume 已为零，不切换播放器或更改用户设置。
          if (media.muted || media.volume === 0) this.fallback()
          else this.status('playing')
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
      let waitingSince = performance.now()
      const check = (at: number) => {
        clearTimeout(this.probe)
        this.probe = setTimeout(() => {
          if (attempt !== this.attempt || !this.volume || document.hidden) return
          // 网络仍在接收首段时不要打断慢请求，再从头下载同一曲目。
          const now = performance.now()
          if (media.currentTime !== at) waitingSince = now
          const buffering = !media.paused && media.networkState === media.NETWORK_LOADING &&
            media.readyState < media.HAVE_FUTURE_DATA && now - waitingSince < 30_000
          if (!buffering && (media.paused || media.currentTime === at)) this.fallback()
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
      this.status('backup')
      return
    }
    if (this.request) return
    const request = this.request = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    request.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    const progress = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (request !== this.request) return
        // 解码不响应 AbortSignal。放开当前请求，迟到的解码结果会自行失效。
        this.request = undefined
        request.abort()
        this.status('retry')
      }, 30_000)
    }
    this.status('starting')
    try {
      if (!this.buffer) {
        progress()
        // 原生播放器可能只缓存了 MP3 开头一段。内嵌浏览器复用同一 URL 时，
        // 即使报告 200 也可能只返回这段残缺数据。解码请求使用独立地址，且不复用缓存。
        const compat = () => compatibleAudio(tracks[this.track].mobile.replace(/\.mp3$/, ''), request.signal)
        let bytes: ArrayBuffer
        if (this.bypassFetch) {
          // 旧请求仍卡住或已出错，用户主动恢复时不再从相同入口等待整轮超时。
          this.bypassFetch = false
          bytes = await compat()
        } else {
          try {
            const response = await fetch(this.url + '?playback=decoded', {
              signal: request.signal, priority: 'high', cache: 'no-store',
            })
            if (!response.ok || response.status === 206) throw Error('配乐读取失败')
            bytes = await musicBytes(response, progress)
          } catch (error) {
            if (!this.allowCompatibility || request !== this.request) throw error
            progress()
            bytes = await compat()
          }
        }
        if (request !== this.request) return
        // 24 kHz 立体声的最长曲目约 23 MiB。只留当前一首，避免占用双倍解码内存。
        let decoder: BaseAudioContext = ctx
        // 内嵌浏览器可能暴露了构造函数但不支持离线上下文。
        try {
          if (typeof OfflineAudioContext === 'function') decoder = new OfflineAudioContext(2, 1, 24000)
        } catch { /* 直接由播放上下文解码 */ }
        progress()
        const buffer = await decoder.decodeAudioData(bytes)
        if (request !== this.request) return
        if (request.signal.aborted || !buffer.duration) throw Error('配乐解码失败')
        this.buffer = buffer
      }
      if (ctx.state !== 'running' || ctx !== this.context()) {
        this.waitingForContext = true
        this.status('retry')
        return
      }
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

// 只对持续无进展的请求超时。兼容没有流式响应体的旧版微信。
async function musicBytes(response: Response, progress: () => void): Promise<ArrayBuffer> {
  progress()
  const size = Number(response.headers.get('content-length'))
  const checkLength = Number.isSafeInteger(size) && size > 0 && !response.headers.get('content-encoding')
  if (!checkLength || size > 2_000_000 || !response.body?.getReader) {
    const bytes = await response.arrayBuffer()
    if (checkLength && bytes.byteLength !== size) throw Error('配乐传输中断')
    return bytes
  }
  const reader = response.body.getReader()
  const data = new Uint8Array(size)
  let offset = 0
  try {
    while (true) {
      const {value, done} = await reader.read()
      if (done) break
      if (!value.length) continue
      data.set(value, offset)
      offset += value.length
      progress()
    }
  } finally { reader.releaseLock() }
  if (offset !== size) throw Error('配乐传输中断')
  return data.buffer
}
