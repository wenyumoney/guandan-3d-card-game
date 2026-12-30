// 先启动本机开发服务。只读取本项目自行创建的灯光场景，不需要外部 HDRI 或插件。
import { chromium } from '@playwright/test'
import { gzipSync } from 'node:zlib'
import { writeFile } from 'node:fs/promises'

const url = 'http://127.0.0.1:5173/__light'
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH })
try {
  const page = await browser.newPage()
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>茶室灯光</title>' }))
  await page.goto(url)
  const b64 = await page.evaluate(async () => {
    const { bakeTeaLight } = await import('/src/render/TeaLight.ts')
    const bits = bakeTeaLight()
    // 分离半浮点数的低位、高位字节，以提升无损压缩率。
    const raw = new Uint8Array(2 * bits.length)
    for (let i = 0; i < bits.length; i++) {
      raw[i] = bits[i] & 255
      raw[bits.length + i] = bits[i] >> 8
    }
    const reader = new FileReader()
    return new Promise((resolve, reject) => {
      reader.onerror = () => reject(reader.error)
      reader.onload = () => resolve(reader.result.split(',')[1])
      reader.readAsDataURL(new Blob([raw]))
    })
  })
  const data = gzipSync(Buffer.from(b64, 'base64'), { level: 9 })
  if (data.length < 8192) throw Error('未捕获到有效环境光，保留原文件')
  const file = new URL('../public/art/teahouse-light.bin', import.meta.url)
  await writeFile(file, data)
  console.log(file.pathname, data.length)
} finally {
  await browser.close()
}
