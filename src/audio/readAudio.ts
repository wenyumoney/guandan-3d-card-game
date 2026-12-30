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
