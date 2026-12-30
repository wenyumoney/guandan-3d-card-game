import { readAudio } from './readAudio'

/** 窗外的小雨与音乐分轨，静音或未启用时无需传输、解码。 */
export class Rain {
  private buffer?: AudioBuffer
  private current?: { source: AudioBufferSourceNode; gain: GainNode }
  private loading = false
  private coolUntil = 0
  private level = 0
  private offset = .5
  private started = 0

  constructor(private ctx: AudioContext, private master: GainNode) {}

  get state() {
    return { rain: this.level, rainPlaying: !!this.current, rainReady: !!this.buffer }
  }

  mix(volume: number) {
    this.level = volume
    const now = this.ctx.currentTime
    const voice = this.current
    if (volume <= 0) {
      if (voice) {
        this.offset = .5 + (this.offset - .5 + now - this.started) % 28
        voice.gain.gain.setTargetAtTime(0, now, .047)
        voice.source.stop(now + .27)
        this.current = undefined
      }
      return
    }
    if (voice) {
      voice.gain.gain.setTargetAtTime(volume, now, .054)
      return
    }
    if (!this.buffer) {
      this.retry()
      return
    }
    const source = this.ctx.createBufferSource()
    source.buffer = this.buffer
    source.loop = true
    // 循环区两端各有半秒连续的雨滴，避开 MP3 的编码延迟和尾部填充。
    source.loopStart = .5
    source.loopEnd = 28.5
    const gain = this.ctx.createGain()
    gain.gain.value = 0
    gain.gain.setTargetAtTime(volume, now, .26)
    source.connect(gain)
    gain.connect(this.master)
    this.current = {source, gain}
    source.onended = () => {
      source.disconnect()
      gain.disconnect()
      if (this.current?.source === source) this.current = undefined
    }
    this.started = now
    source.start(now, this.offset)
  }

  retry() {
    if (!this.level || this.loading || this.buffer || performance.now() < this.coolUntil) return
    this.loading = true
    void readAudio(import.meta.env.BASE_URL + 'audio/rain.mp3', 30_000, response => {
      if (!response.ok) throw Error('窗外雨声读取失败')
      return response.arrayBuffer()
    })
      .then(bytes => this.ctx.decodeAudioData(bytes))
      .then(buffer => {
        if (buffer.duration < 28.6) throw Error('雨声文件不完整')
        this.buffer = buffer
        this.mix(this.level)
      })
      .catch(() => {
        this.coolUntil = performance.now() + 15_000
        console.warn('雨声暂不可用，保留牌局声音。')
      })
      .finally(() => { this.loading = false })
  }
}
