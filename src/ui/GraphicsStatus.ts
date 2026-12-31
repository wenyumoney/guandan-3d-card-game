/** 只有 WebGL 2 初始化失败或图形上下文丢失时才出现。未进入游戏时可以原页重试。 */
function notice(app: HTMLElement, title: string, help: string) {
  const layer = document.createElement('section')
  layer.className = 'graphics-status'
  layer.setAttribute('role', 'status')
  const heading = document.createElement('h1')
  heading.textContent = title
  const copy = document.createElement('p')
  copy.textContent = help
  layer.append(heading, copy)
  app.append(layer)
  return layer
}

export function offerGraphicsRetry(app: HTMLElement, retry: () => void) {
  document.getElementById('preparing')?.remove()
  const layer = notice(app, '暂时无法打开 3D 牌桌',
    '牌桌需要 WebGL 2。请先关闭其他占用图形资源的页面并重试。若仍无法打开，请在支持硬件加速的浏览器里进入。')
  const button = document.createElement('button')
  button.textContent = '重新检测'
  button.onclick = () => {
    layer.remove()
    retry()
  }
  layer.append(button)
  button.focus({preventScroll: true})
}

export function watchGraphics(app: HTMLElement, canvas: HTMLCanvasElement, canRejoin: () => boolean) {
  let layer: HTMLElement | undefined
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined
  // 画面尚未恢复时拦截快捷键，避免玩家对着空白牌桌误出牌。
  const block = (e: KeyboardEvent) => {
    if (e.target instanceof Node && layer?.contains(e.target)) return
    if (e.ctrlKey || e.metaKey || e.altKey || ![' ', 'Enter', 'h', 'Escape'].includes(e.key)) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault()
    if (layer) return
    const status = notice(app, '正在恢复 3D 画面', '请保留此页面。可以关闭其他占用图形资源的应用，画面恢复后会自动返回。')
    layer = status
    window.addEventListener('keydown', block, true)
    recoveryTimer = setTimeout(() => {
      status.querySelector('p')!.textContent = canRejoin()
        ? '画面恢复后会自动返回。也可以重新加载，从首页回到原来的牌桌。'
        : '画面恢复后会自动返回。重新加载会回到首页，当前单机牌局将结束。'
      const reload = document.createElement('button')
      reload.textContent = '重新加载'
      reload.onclick = () => location.reload()
      status.append(reload)
    }, 5000)
  })
  canvas.addEventListener('webglcontextrestored', () => {
    clearTimeout(recoveryTimer)
    const focused = layer?.contains(document.activeElement)
    layer?.remove()
    layer = undefined
    window.removeEventListener('keydown', block, true)
    if (focused) canvas.focus({ preventScroll: true })
  })
}
