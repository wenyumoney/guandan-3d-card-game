/** 只调度桌面上的贡还表演。换副、切后台或长时间冻结时不会追播旧牌。 */
export class TransferQueue {
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private onVisibility = () => {
    if (globalThis.document?.hidden) this.clear()
  }

  schedule(wait: number, show: () => void): void {
    const page = globalThis.document
    if (page?.hidden) return
    if (!this.timers.size) page?.addEventListener('visibilitychange', this.onVisibility)
    const deadline = performance.now() + wait + 350
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      if (!this.timers.size) page?.removeEventListener('visibilitychange', this.onVisibility)
      if (!page?.hidden && performance.now() <= deadline) show()
    }, wait)
    this.timers.add(timer)
  }

  clear(): void {
    if (!this.timers.size) return
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    globalThis.document?.removeEventListener('visibilitychange', this.onVisibility)
  }
}
