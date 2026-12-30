import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { BANK_BYTES, CUES, RATE } from './cues'
import { CueStream } from './CueStream'

const wav = new Uint8Array(readFileSync(new URL('../../public/audio/teahouse-foley.wav',import.meta.url)))
const end = (cue: keyof typeof CUES) => 44 + 2*(CUES[cue][0] + CUES[cue][1])

describe('慢网拟音', () => {
  it('跨包拼头、整段到齐才允许播放，临时片段与库中 PCM 一致并且可复用', async () => {
    expect(wav.byteLength).toBe(BANK_BYTES)
    expect(end('square')).toBeLessThan(96*1024)
    const split = [11,43,44,end('fanLight')-1,end('fanLight'),end('square'),end('fan'),BANK_BYTES]
    const response = new Response(new ReadableStream({
      start(controller) {
        let from = 0
        for (const to of split) {
          controller.enqueue(wav.slice(from,to))
          from = to
        }
        controller.close()
      },
    }))
    const ctx = { createBuffer: vi.fn((n:number, len:number, hz:number) => {
      const pcm = new Float32Array(len)
      return { numberOfChannels:n, length:len, sampleRate:hz, getChannelData:()=>pcm }
    }) }
    const stream = new CueStream()
    const call = () => stream.clip(ctx as unknown as AudioContext,'fanLight')
    const seen: boolean[] = []
    const result = await stream.read(response, () => {
      const bytes = split[seen.length]
      seen.push(!!call())
      expect(stream.has('square')).toBe(bytes >= end('square'))
      expect(stream.has('fan')).toBe(bytes >= end('fan'))
      if (stream.has('square')) {
        for (const key of ['fanLight','flick2','pick1','flick3','square'] as const) expect(stream.has(key)).toBe(true)
      }
    })
    expect(seen).toEqual([false,false,false,false,true,true,true])
    expect(Buffer.from(result).equals(wav)).toBe(true)
    expect(ctx.createBuffer).toHaveBeenCalledTimes(1)
    const clip = call()!
    expect(clip).toMatchObject({sampleRate:RATE,length:CUES.fanLight[1],numberOfChannels:1})
    const pcm = new DataView(wav.buffer)
    expect(clip.getChannelData(0).every((v,i) => v === pcm.getInt16(44+i*2,true)/32768)).toBe(true)
  })

  it.each([0,4,8,16,20,22,24,34,36,40])('拒绝 WAV 头字段 %i 损坏的版本', async i => {
    const data = wav.slice(0,96*1024)
    data[i] ^= 1
    const stream = new CueStream()
    const emit = vi.fn()
    await expect(stream.read(new Response(data),emit)).rejects.toThrow('格式或版本')
    expect(emit).not.toHaveBeenCalled()
    expect(stream.has('fanLight')).toBe(false)
  })

  it('过短、过长和失败响应都不能标记完整库就绪', async () => {
    await expect(new CueStream().read(new Response(wav.slice(0,-1)),vi.fn())).rejects.toThrow('不完整')
    const long = new Uint8Array(BANK_BYTES+1)
    long.set(wav)
    await expect(new CueStream().read(new Response(long),vi.fn())).rejects.toThrow('不匹配')
    await expect(new CueStream().read(new Response(null,{status:404}),vi.fn())).rejects.toThrow('未找到')
  })
})
