/** 切换网络时已经建立的连接可能一直没有新字节。限制无进展时长，允许慢速连续下载。
 * 只在读取网络数据期间计时。解码和重试策略仍分别由音效与雨声管理。
 */
export async function readAudio(
  url: string,
  idleMs: number,
  receive: (response: Response, progress: () => void) => Promise<ArrayBuffer>,
  init?: RequestInit,
): Promise<ArrayBuffer> {
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const progress = () => {
    clearTimeout(timer)
    timer = setTimeout(() => abort.abort(), idleMs)
  }
  progress()
  try {
    const response = await fetch(url, { ...init, signal: abort.signal })
    progress()
    return await receive(response, progress)
  } finally {
    clearTimeout(timer)
  }
}

// 某些内置浏览器的媒体请求和 fetch 都会拿到截断数据。常规播放失败
// 或用户主动恢复声音时，从同源兼容入口请求一次完整二进制文件。
export function compatibleAudio(name: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', import.meta.env.BASE_URL + 'compat/' + name + '.bin')
    xhr.responseType = 'arraybuffer'
    xhr.timeout = 30_000
    const abort = () => xhr.abort()
    const fail = () => reject(new Error('备用音频读取失败'))
    if (signal?.aborted) return fail()
    xhr.onload = () => {
      const bytes = xhr.response
      const size = Number(xhr.getResponseHeader('content-length'))
      if (xhr.status !== 200 || !(bytes instanceof ArrayBuffer) || !bytes.byteLength ||
          (size > 0 && !xhr.getResponseHeader('content-encoding') && size !== bytes.byteLength)) {
        return fail()
      }
      resolve(bytes)
    }
    xhr.onerror = xhr.onabort = xhr.ontimeout = fail
    xhr.onloadend = () => signal?.removeEventListener('abort', abort)
    signal?.addEventListener('abort', abort, { once: true })
    xhr.send()
  })
}
