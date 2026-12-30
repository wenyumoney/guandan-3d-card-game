// 曲目以同源媒体流按需播放，手机上只保留一个播放器。
export const tracks = {
  mist: { title: '溪桥夜话', file: 'misty-bridge.mp3', mobile: 'misty-bridge-mobile.mp3' },
  night: { title: '灯下慢茶', file: 'night-table.mp3', mobile: 'night-table-mobile.mp3' },
} as const

export type MusicTrack = keyof typeof tracks
export const defaultTrack: MusicTrack = 'mist'
