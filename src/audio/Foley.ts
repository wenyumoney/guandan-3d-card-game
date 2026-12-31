import { compatibleAudio, readAudio } from './readAudio'
import type { HandGesture } from '../render/HandView'
import { CueStream } from './CueStream'
import { CUES, RATE, type Cue } from './cues'
import type { Seat } from '../core/deal'

type Note = {
  at: number
  cue: Cue
  gain: number
  pan: number | [number, number]
  rate: number
  deadline: number
}

const priority: Partial<Record<Cue, number>> = {
  fan: 1, fanLight: 1, packet1: 1, packet2: 1, jadePair: 1, strike: 2, gong: 2, boom: 2,
  resolve: 3, advance: 3, victory: 3,
}
const side = [0, .52, 0, -.52]
const distance = [1, .88, .77, .88]

/** 首包到达即可播放纸牌声，之后共享整库 PCM。每次播放只分配短命的声源、声像和增益节点。 */
export class Foley {
  private bank: AudioBuffer | null = null
  private preview?: CueStream
  private failedAt = 0
  private failures = 0
  private status: 'idle' | 'loading' | 'ready' | 'error' = 'idle'
  private queue: Note[] = []
  private opening?: { speed: number; progress: () => number; deadline: number }
  private active = new Map<AudioBufferSourceNode, { gain: AudioParam; rank: number }>()
  private last = -1
  private count = 0
  private variants: Partial<Record<Cue, number>> = {}
  private lastPan = 0
  private lastCue: Cue | null = null
  private enabled = false
  private bus: GainNode
  private clockStarted: boolean
  private compatibleRetry = false

  constructor(private ctx: AudioContext, master: GainNode, private readonly mobile = false,
    private readonly recovery = false, private bypassFetch = false) {
    this.clockStarted = ctx.state === 'running'
    // 来电、设备切换等可以在前台冻结音频时钟，页面本身仍会收到牌局消息。
    ctx.addEventListener('statechange', () => {
      if (ctx.state === 'running') {
        this.clockStarted = true
        this.flush()
      } else if (!this.accepting()) {
        this.opening = undefined
        this.queue = []
        this.last = -1
        this.fadeVoices()
      }
    })
    this.bus = ctx.createGain()
    this.bus.gain.value = 0
    this.bus.connect(master)
    // 近处的牌边保留干声。两侧木墙只返回一次低通反射，短尾音给耳机一点房间的宽度。
    // 声像与反射是可选效果。移动内嵌浏览器缺少这些节点时仍保留干声和总线。
    if (this.recovery || !ctx.createStereoPanner || !ctx.createDelay || !ctx.createBiquadFilter) return
    const wall = ctx.createBiquadFilter()
    wall.type = 'lowpass'
    wall.frequency.value = 3950
    wall.Q.value = -.8
    this.bus.connect(wall)
    for (const [time, level, pan] of [[.018,.108,-.73],[.031,.084,.78]] as const) {
      const delay = ctx.createDelay(.05)
      delay.delayTime.value = time
      const attenuation = ctx.createGain()
      attenuation.gain.value = level
      const side = ctx.createStereoPanner()
      side.pan.value = pan
      wall.connect(delay)
      delay.connect(attenuation)
      attenuation.connect(side)
      side.connect(master)
    }
  }

  mix(volume: number, audible: boolean): void {
    this.enabled = audible && volume > 0
    // 没有输入时，部分浏览器会暂停更新 GainNode 的渐变。空闲总线直接设值。
    const gain = this.bus.gain
    const now = this.ctx.currentTime
    gain.cancelScheduledValues(now)
    if (this.active.size) {
      gain.setValueAtTime(gain.value, now)
      gain.linearRampToValueAtTime(volume, now + .018)
    } else gain.value = volume
    if (!this.enabled) {
      this.queue = []
      this.opening = undefined
      this.fadeVoices()
      return
    }
    if (this.status === 'idle') this.load()
    else this.retry()
  }

  // 首次失效后只在新的手势或回到前台时重试，最短间隔从 5 秒递增到 60 秒。
  retry() {
    if (!this.enabled || this.status !== 'error') return
    const delay = Math.min(60000, 5000 * 2 ** (this.failures - 1))
    if (performance.now() - this.failedAt >= delay) this.load()
  }

  // 初次手势解锁可能稍晚于发牌。保留原来的时间限额，等时钟运行后再排声源。
  private accepting() {
    return this.ctx.state === 'running' || (!this.clockStarted && this.ctx.state === 'suspended')
  }

  private flush() {
    if (this.ctx.state !== 'running') return
    const now = performance.now()
    const opening = this.opening
    if (opening) {
      const phase = opening.progress()
      if (now > opening.deadline || phase >= 1) this.opening = undefined
      else if (this.available('fan')) {
        this.opening = undefined
        this.spread(opening.speed, phase)
      }
    }
    // 早到的小段只播放一次，未到的继续等，任何过期的操作都不补播。
    this.queue = this.queue.filter(note => {
      // 移动端首次启动音频时钟可能滞后。仍在时钟未来的分层可以按时调度，
      // 但额外等待最多 180ms，避免切换设备后追播旧事件。
      if (now > note.deadline && (this.ctx.currentTime >= note.at || now > note.deadline + 180)) return false
      if (!this.available(note.cue)) return true
      this.emit(note)
      return false
    })
  }

  private available(cue: Cue) {
    return !!this.bank || !!this.preview?.has(cue === 'fan' ? 'fanLight' : cue)
  }

  // 音乐原生通道已失效。仅在音效请求也失败时追加一次原件请求，
  // 不重建上下文、不改变音量，不打断仍在下载或已就绪的音效库。
  allowCompatibility() {
    if (!this.enabled || this.recovery || this.status === 'ready' || this.ctx.state === 'closed') return
    if (this.status === 'error') {
      this.bypassFetch = true
      this.load()
    } else this.compatibleRetry = true
  }

  private load() {
    this.status = 'loading'
    let preview = new CueStream()
    const publish = () => {
      this.preview = preview
      if (this.opening || this.queue.length) this.flush()
    }
    // 给本地缓存最多 80ms 送到完整洗牌声。即使收到首包后网络停住，短音也按时可用。
    const timer = setTimeout(publish,80)
    const compatibleBank = async () => {
      this.compatibleRetry = false
      this.preview = undefined
      preview = new CueStream()
      const bytes = await compatibleAudio('teahouse-foley')
      return preview.read(new Response(bytes), () => {})
    }
    const load = this.bypassFetch ? compatibleBank() :
      readAudio(import.meta.env.BASE_URL + 'audio/teahouse-foley.wav', this.recovery ? 4000 : 12_000,
        (response, progress) => preview.read(response, () => {
          progress()
          if (this.preview || preview.has('fan')) publish()
        }), { priority: this.mobile ? 'low' : 'high' })
        .catch(error => {
          if (!(this.recovery || this.compatibleRetry) || !this.enabled || this.ctx.state === 'closed') throw error
          return compatibleBank()
        })
    this.bypassFetch = false
    void load
      .then(bytes => {
        clearTimeout(timer)
        // 手机端的 WAV 解码有时不会返回。CueStream 已核验 PCM16 头、长度
        // 和采样率，直接按需读取原始片段，避免额外解码整库或等待系统解码器。
        if (this.mobile) {
          this.preview = preview
          return null
        }
        this.preview = undefined
        return this.ctx.decodeAudioData(bytes)
      })
      .then(bank => {
        this.bank = bank
        this.status = 'ready'
        this.flush()
      })
      .catch(() => {
        clearTimeout(timer)
        this.preview = undefined
        this.queue = []
        this.opening = undefined
        this.status = 'error'
        this.failedAt = performance.now()
        this.failures++
        console.warn('音效资源未能载入。牌局与背景音乐仍可使用。')
      })
  }

  getState() {
    return { bank: this.status, fx: this.bus.gain.value, voices: this.active.size,
      samples: this.count, lastCue: this.lastCue, pan: this.lastPan }
  }

  private release(source: AudioBufferSourceNode, gain: AudioParam) {
    if (this.ctx.state === 'running') {
      gain.setTargetAtTime(0, this.ctx.currentTime, .006)
      source.stop(this.ctx.currentTime + .032)
    } else {
      // 暂停时渐弱曲线同样被冻结，须直接切断，避免恢复时再响一小截。
      source.stop()
      source.disconnect()
    }
    this.active.delete(source)
  }

  private fadeVoices() {
    for (const [source, voice] of this.active) this.release(source, voice.gain)
  }

  private emit(note: Note) {
    if (!this.enabled || document.hidden) return
    const {gain, rate, pan, at} = note
    const compact = note.cue === 'fan' && !this.bank && !this.preview?.has('fan')
    const cue = compact ? 'fanLight' : note.cue
    const buffer = this.bank ?? this.preview?.clip(this.ctx,cue)
    if (!buffer) return
    const rank = priority[cue] ?? 0
    // 结算和炸弹不能被连续选牌挤掉。在 16 路内优先释放最早的轻音。
    if (this.active.size >= 16) {
      const victim = [...this.active].reduce((a,b) => a[1].rank <= b[1].rank ? a : b)
      if (victim[1].rank >= rank) return
      this.release(victim[0], victim[1].gain)
    }
    const [offset, length] = CUES[cue]
    const source = this.ctx.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = compact ? rate * .64 : rate
    const level = this.ctx.createGain()
    level.gain.value = gain
    const stereo = this.recovery ? undefined : this.ctx.createStereoPanner?.()
    const start = Math.max(this.ctx.currentTime, at)
    source.connect(level)
    if (stereo) {
      if (typeof pan === 'number') stereo.pan.value = pan
      else {
        stereo.pan.setValueAtTime(pan[0], start)
        stereo.pan.linearRampToValueAtTime(pan[1], start + length / RATE / rate * .9)
      }
      level.connect(stereo)
      stereo.connect(this.bus)
    } else level.connect(this.bus)
    this.active.set(source, { gain: level.gain, rank })
    source.onended = () => {
      source.disconnect()
      level.disconnect()
      stereo?.disconnect()
      this.active.delete(source)
    }
    source.start(start, this.bank ? offset / RATE : 0, length / RATE)
    this.count++
    this.lastPan = typeof pan === 'number' ? pan : pan[1]
    this.lastCue = cue
  }

  private sound(cue: Cue, seat: Seat, gain: number, rate = 1, delay = 0, pan: Note['pan'] = side[seat], grace = .12): void {
    if (!this.enabled || document.hidden || this.status === 'error' || !this.accepting()) return
    const note = {
      cue, rate, pan, gain: gain * distance[seat], at: this.ctx.currentTime + delay,
      deadline: performance.now() + (delay + grace)*1000,
    }
    if (this.ctx.state === 'running' && this.available(cue)) this.emit(note)
    else if (this.queue.length < 12) this.queue.push(note)
  }

  private choose(...cues: Cue[]): Cue {
    // 抽牌、拂袖、落牌各有独立轮次，连续出多张牌不再总是碰到同一个起音。
    const key = cues[0]
    const i = this.variants[key] ?? 0
    this.variants[key] = (i + 1) % cues.length
    return cues[i]
  }

  deal(speed: number, progress?: () => number) {
    this.opening = undefined
    this.queue = []
    this.fadeVoices()
    if (!this.enabled || document.hidden || !this.accepting()) return
    // 首次编译着色器时，游戏时间可能只走了一帧。只在首声尚未到达时跟踪这一次发牌。
    // 不阻塞出牌或网络，超过 1.35 秒、重连换桌、静音或开始操作即作废。
    if (progress && (this.ctx.state !== 'running' || (this.status === 'loading' && !this.available('fan')))) {
      this.opening = { speed, progress, deadline: performance.now() + 1350 }
      return
    }
    this.spread(speed, 0)
  }

  private spread(speed: number, phase: number) {
    // 牌刚离开桌心时，稍微缩短间隔，仍让最后一声与牌扇合拢对齐。
    // 动画过半就只保留尚未发生的动作，避免一齐响起。
    if (phase <= .42) {
      const spacing = (1 - phase / .93) / speed
      const short = phase > .12
      this.sound(short ? 'fanLight' : 'fan', 0, .40, (short ? 1.146 : 1.79) * Math.sqrt(speed), 0, 0, .52)
      this.sound('flick2', 3, .18, .98, .18 * spacing)
      this.sound('pick1', 1, .28, 1.05, .31 * spacing)
      this.sound('flick3', 2, .23, .94, .57 * spacing)
    } else if (phase <= .57) {
      this.sound('flick3', 2, .23, .94, (.57 - phase) / speed)
    }
    if (phase <= .93) this.sound('square', 0, .25, .83, (.93 - phase) / speed)
  }

  testSound() {
    // 仅试音允许等待资源到达。普通牌局动作仍遵守原时限，静音和隐藏都会清空。
    this.sound('jade', 0, .38, .95, 0, 0, 8)
  }

  seated() {
    this.sound('tap2',0,.145,1.28)
    this.sound('jade',0,.174,.942,.043,0,.34)
  }

  select(gesture: HandGesture = 'add') {
    if (!this.accepting()) return
    this.opening = undefined
    const now = this.ctx.currentTime
    if (gesture === 'sort') {
      this.sound('swish3',0,.19,.83,0,-.22)
      this.sound('square',0,.22,.94,.084,.144)
      return
    }
    if (gesture === 'lock') {
      this.sound('jade',0,.149,1.21)
      return
    }
    if (now - this.last < .046) return
    this.last = now
    if (gesture === 'remove') {
      this.sound(this.choose('rub1','rub2'),0,.164,.81)
      this.sound('flick4',0,.128,.746,.026)
      return
    }
    this.sound(this.choose('flick1','flick3','flick2','flick4'), 0, .243, .94 + Math.random()*.15)
    this.sound(this.choose('rub1','rub2'), 0, .066, 1.32)
  }

  play(seat: Seat, count: number, tier: number) {
    this.opening = undefined
    this.sound(this.choose('pick1','pick2','pick3'), seat, count > 1 ? .30 : .25, 1.04 + .08 * Math.random())
    if (count > 1) this.sound(this.choose('swish1','swish2','swish3'), seat, .108, .87, .045)
    if (tier >= 4) this.sound('rise', seat, tier >= 6 ? .26 : .16, 1.32, 0, side[seat]*.5)
  }

  transfer(from: Seat, to: Seat, speed: number) {
    // 牌经过桌面中段时才产生这一层擦过声，起手和接牌分别由 play、land 对齐。
    const rate = .64 * Math.pow(Math.min(1.5, Math.max(.7, speed)), .74)
    this.sound(this.choose('swish2','swish3','swish1'), from, .136, rate, 0,
      [side[from] * .82, side[to] * .82], .06)
  }

  land(seat: Seat, count: number) {
    const tilt = Math.random() * .11
    if (count === 1) {
      this.sound(this.choose('flick4','flick1','flick3'), seat, .42, .76 + tilt, 0, side[seat]*.64)
      this.sound('tap2', seat, .071, .72 + tilt, .01, side[seat]*.64)
    } else {
      // 两张轻落，厚牌叠沉一些。毡面把敲击尾音压在纸面声下。
      const weight = Math.min(1, (count - 2) / 5)
      this.sound(this.choose('packet1', 'packet2'), seat, .389 + weight*.099, .97 - .175*weight + tilt, 0, side[seat]*.64)
      this.sound('tap1', seat, .063 + .041*weight, .8 - .113*weight, .014, side[seat]*.64)
    }
  }

  pass(seat: Seat) {
    this.opening = undefined
    this.sound(this.choose('tap1','tap2','tap3'), seat, .205, [1,1.14,.9,1.03][seat] + .036*Math.random())
  }

  bomb(tier: number, seat: Seat) {
    const strength = Math.min(1, Math.max(0,(tier-4)/5))
    // 落牌后才听见饰物随惯性回摆。自己出炸时对面的鸮略动羽梢，其余三席使用各自的质感。
    // 四王已有长锣声，给它留出尾音空间。
    if (tier < 1000) {
      if (seat === 0) this.sound('wing', 2, .097, 1.23, .142)
      if (seat === 1) this.sound('china', 1, .099, .94, .235)
      if (seat === 2) this.sound('wing', 2, .143, 1.05, .123)
      if (seat === 3) this.sound('charm', 3, .095, 1.12, .204)
    }
    this.sound('strike', seat, .45 + .13*strength, 1.08-.24*strength, 0, side[seat]*.32)
    if (tier >= 5.5) this.sound('boom', seat, .25, .85, .07, 0)
    if (tier >= 1000) this.sound('gong', seat, .32, 1.12, .21)
  }

  wild(seat: Seat) {
    this.sound('jadePair', seat, .165, 1.18, .032)
    this.sound('charm', seat, .19, 1.15, .079)
  }

  finish(won: boolean, match = false) {
    this.opening = undefined
    if (won) {
      if (match) this.sound('gong', 0, .23, 1.15, .49)
      this.sound(match ? 'victory' : 'advance', 0, match ? .43 : .385, 1, .64)
      this.sound('bells', 0, match ? .168 : .12, 1.06, match ? 1.27 : .97, .17)
    } else {
      this.sound('swish2', 0, .088, .77, .32)
      this.sound('lid', 0, .167, .88, .44)
      this.sound('resolve', 0, .34, 1, .68)
    }
  }

  fan(held: boolean) {
    // 鉴赏页的收展动作长 310 毫秒。扇开时听到纸边，合拢时最后轻触掌心。
    if (held) {
      this.sound('swish1',0,.114,1.26,0,.13)
      this.sound('flick3',0,.224,.91,.074,.08)
      this.sound('flick2',0,.148,1.02,.139,-.12)
    } else {
      this.sound('swish3',0,.142,1.07,0,-.17)
      this.sound('square',0,.197,1.04,.116,.11)
      this.sound('tap3',0,.112,.83,.287,.13)
    }
  }

  inspect(kind: number) {
    // 耳坠、羽梢与爪铃分别从动作的一侧传来。
    const pan = kind === 1 ? .28 : kind === 3 ? -.20 : 0
    this.sound(kind === 2 ? 'wing' : kind === 3 ? 'swish3' : 'swish1', 0, .14, .92, 0, -pan * .5)
    this.sound(kind === 2 ? 'jade' : kind === 3 ? 'charm' : 'china', 0, .18, 1.05, .12, pan)
  }
}
