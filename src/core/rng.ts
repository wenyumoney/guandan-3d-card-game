// 确定性随机数用于单机、测试与电脑决策。联机洗牌使用服务端传入的整数抽样函数。
export function mulberry32(seed: number) {
  let a = seed >>> 0
  function next(): number {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return Object.assign(next, { state: () => a >>> 0 })
}

/** Fisher–Yates 洗牌（原地），使用注入的 rng，可复现。返回同一数组。 */
export function shuffleInPlace<T>(arr: T[], rng: () => number): T[] {
  return shuffleByIndex(arr, n => Math.floor(rng() * n))
}

/** 从 [0, exclusive) 抽取一个整数。 */
export type RandomIndex = (exclusive: number) => number

export function shuffleByIndex<T>(arr: T[], pick: RandomIndex): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = pick(i + 1)
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}
