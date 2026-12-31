const STALL_MS = 7000
const DOWNLOAD_MS = 45000
const MAX_MODEL_BYTES = 12 * 1024 * 1024

/** 只接收完整的 GLB。部分响应或长时间没有数据时，把控制权交还给调用方。 */
export async function fetchGuardian(url: string, controller: AbortController, retry: boolean): Promise<ArrayBuffer> {
  const { signal } = controller
  let idle: ReturnType<typeof setTimeout> | undefined
  const fail = () => controller.abort()
  const progress = () => {
    clearTimeout(idle)
    if (!signal.aborted) idle = setTimeout(fail, STALL_MS)
  }
  const overall = setTimeout(fail, DOWNLOAD_MS)
  let cancelled!: () => void
  const abort = new Promise<never>((_, reject) => {
    cancelled = () => reject(new Error('茶宠下载中断或超时'))
    if (signal.aborted) cancelled()
    else signal.addEventListener('abort', cancelled, { once: true })
  })
  const transfer = async () => {
    progress()
    const response = await fetch(url, { signal, cache: retry ? 'reload' : 'default' })
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {})
      throw new Error('茶宠模型 HTTP ' + response.status)
    }
    progress()
    if (!response.body?.getReader) return response.arrayBuffer()
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let length = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        if (!value.length) continue
        length += value.length
        if (length > MAX_MODEL_BYTES) {
          void reader.cancel().catch(() => {})
          throw new Error('茶宠模型超出大小上限')
        }
        chunks.push(value)
        progress()
      }
    } finally {
      reader.releaseLock()
    }
    const merged = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.length
    }
    return merged.buffer
  }

  try {
    const bytes = await Promise.race([transfer(),abort])
    if (bytes.byteLength < 20 || bytes.byteLength > MAX_MODEL_BYTES) throw new Error('茶宠模型大小无效')
    const header = new DataView(bytes)
    if (header.getUint32(0,true) !== 0x46546c67 || header.getUint32(4,true) !== 2 ||
        header.getUint32(8,true) !== bytes.byteLength) throw new Error('茶宠模型文件不完整')
    return bytes
  } finally {
    clearTimeout(idle)
    clearTimeout(overall)
    signal.removeEventListener('abort',cancelled)
  }
}
