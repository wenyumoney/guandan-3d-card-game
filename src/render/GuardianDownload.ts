const STALL_MS = 7000
const DOWNLOAD_MS = 45000
const MAX_MODEL_BYTES = 12 * 1024 * 1024

/** 传输停滞或文件不完整时，不能将部分网格交给解析器。 */
async function download(controller: AbortController,
  transfer: (progress: () => void) => Promise<ArrayBuffer>, stallMs = STALL_MS): Promise<ArrayBuffer> {
  const { signal } = controller
  let idle: ReturnType<typeof setTimeout> | undefined
  const fail = () => controller.abort()
  const progress = () => {
    clearTimeout(idle)
    if (!signal.aborted) idle = setTimeout(fail, stallMs)
  }
  const overall = setTimeout(fail, DOWNLOAD_MS)
  let cancelled!: () => void
  const abort = new Promise<never>((_, reject) => {
    cancelled = () => reject(new Error('茶宠下载中断或超时'))
    if (signal.aborted) cancelled()
    else signal.addEventListener('abort', cancelled, { once: true })
  })
  try {
    progress()
    const bytes = await Promise.race([transfer(progress), abort])
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 20 || bytes.byteLength > MAX_MODEL_BYTES) throw new Error('茶宠模型大小无效')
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

export function fetchGuardian(url: string, controller: AbortController, retry: boolean): Promise<ArrayBuffer> {
  const {signal} = controller
  return download(controller, async progress => {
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
  })
}

// 一些 WebView 通过 fetch 获取 .glb 时反复收到不完整的响应。只在手机重试失败
// 后换用原件入口和 XHR。仍校验 GLB 的魔数、版本、声明长度和响应范围。
export function fetchCompatibleGuardian(url: string, controller: AbortController): Promise<ArrayBuffer> {
  const {signal} = controller
  return download(controller, progress => new Promise<ArrayBuffer>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('茶宠下载已取消'))
    const request = new XMLHttpRequest()
    request.open('GET', url)
    request.responseType = 'arraybuffer'
    const cancel = () => request.abort()
    request.onprogress = event => {
      if (event.loaded > MAX_MODEL_BYTES || event.total > MAX_MODEL_BYTES) controller.abort()
      else progress()
    }
    request.onerror = request.onabort = () => reject(new Error('茶宠原件下载中断'))
    request.onload = () => {
      const data = request.response
      const range = request.getResponseHeader('Content-Range')
      const size = data?.byteLength
      const whole = size && range === 'bytes 0-' + (size - 1) + '/' + size
      if (request.status !== 200 && !(request.status === 206 && whole)) {
        reject(new Error('茶宠原件 HTTP ' + request.status))
      } else resolve(data)
    }
    request.onloadend = () => signal.removeEventListener('abort', cancel)
    signal.addEventListener('abort', cancel, {once:true})
    request.send()
  }), 15000)
}
