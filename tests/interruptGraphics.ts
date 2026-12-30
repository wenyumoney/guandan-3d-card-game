import type { Page } from '@playwright/test'

// 主动模拟浏览器因显存压力回收三维上下文，恢复时继续使用同一个 canvas。
export async function interruptGraphics(page: Page) {
  const handle = await page.evaluateHandle(() => {
    const gl = document.querySelector('canvas')!.getContext('webgl2')!
    const ext = gl.getExtension('WEBGL_lose_context')
    ext?.loseContext()
    return ext
  })
  if (!await handle.evaluate(ext => !!ext)) {
    await handle.dispose()
    return null
  }
  await page.locator('.graphics-status').waitFor({ state: 'visible' })
  return async () => {
    try {
      await handle.evaluate(ext => ext!.restoreContext())
      await page.locator('.graphics-status').waitFor({state:'detached'})
      await page.waitForFunction(() => {
        const d = window.__THREE_GAME_DIAGNOSTICS__!() as { renderer: { frame: number; calls: number } }
        return d.renderer.frame > 8 && d.renderer.calls > 60
      })
    } finally {
      await handle.dispose()
    }
  }
}
