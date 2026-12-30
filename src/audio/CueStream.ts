import { BANK_BYTES, CUES, RATE, type Cue } from './cues'

const HEADER = 44

/** 本项目的单声道 PCM16 文件。只在下载过程中，按需读取已完整到达的片段。 */
export class CueStream {
  private bytes = new Uint8Array(BANK_BYTES)
  private view = new DataView(this.bytes.buffer)
  private received = 0
  private clips = new Map<Cue, AudioBuffer>()

  private append(data: Uint8Array) {
    if (this.received + data.length > BANK_BYTES) throw Error('音效库与索引不匹配')
    this.bytes.set(data, this.received)
    if (this.received < HEADER && this.received + data.length >= HEADER) {
      const v = this.view
      const tag = (start:number, size:number) => String.fromCharCode(...this.bytes.subarray(start, start+size))
      if (tag(0,4) !== 'RIFF' || v.getUint32(4,true) !== BANK_BYTES-8 ||
          tag(8,8) !== 'WAVEfmt ' || v.getUint32(16,true) !== 16 ||
          v.getUint16(20,true) !== 1 || v.getUint16(22,true) !== 1 ||
          v.getUint32(24,true) !== RATE || v.getUint16(34,true) !== 16 ||
          tag(36,4) !== 'data' || v.getUint32(40,true) !== BANK_BYTES-HEADER) {
        throw Error('音效格式或版本不匹配')
      }
    }
    this.received += data.length
  }

  async read(response: Response, progress: () => void): Promise<ArrayBuffer> {
    if (!response.ok) throw Error('音效文件未找到')
    if (!response.body?.getReader) {
      this.append(new Uint8Array(await response.arrayBuffer()))
    } else {
      const reader = response.body.getReader()
      try {
        for (;;) {
          const {done,value} = await reader.read()
          if (done) break
          this.append(value)
          if (this.received < BANK_BYTES) progress()
        }
      } catch (error) {
        await reader.cancel().catch(() => {})
        throw error
      } finally {
        reader.releaseLock()
      }
    }
    if (this.received !== BANK_BYTES) throw Error('音效库不完整')
    return this.bytes.buffer
  }

  has(cue: Cue): boolean {
    const [start,count] = CUES[cue]
    return HEADER + 2*(start+count) <= this.received
  }

  clip(ctx: AudioContext, cue: Cue): AudioBuffer | undefined {
    if (!this.has(cue)) return
    const cached = this.clips.get(cue)
    if (cached) return cached
    const [start,count] = CUES[cue]
    const clip = ctx.createBuffer(1, count, RATE)
    const pcm = clip.getChannelData(0)
    for (let i=0; i<count; i++) pcm[i] = this.view.getInt16(HEADER + (start+i)*2,true) / 32768
    this.clips.set(cue,clip)
    return clip
  }
}
