// 使用 Node 内置编码器在构建时压缩。静态托管和不支持 br 的浏览器仍使用原文件。
import { brotliCompressSync, constants } from 'node:zlib'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))
for (const folder of ['assets', 'models']) {
  for (const name of readdirSync(join(dist, folder))) {
    if (!/\.(js|css)$|^guardians(-detail)?\.glb$/.test(name)) continue
    const path = join(dist, folder, name)
    const raw = readFileSync(path)
    const compressed = brotliCompressSync(raw, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
    })
    if (compressed.length >= raw.length) continue
    writeFileSync(path + '.br', compressed)
    console.log(name, raw.length, '→', compressed.length, 'bytes')
  }
}
