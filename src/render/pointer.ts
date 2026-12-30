import type { Vector2 } from 'three'

/** 同一画布的手牌和茶宠共用指针映射。竖屏锁定横向布局时要先逆转 CSS 的 90°。 */
export function canvasPoint(out: Vector2, canvas: HTMLElement, ev: MouseEvent): Vector2 {
  const bounds = canvas.getBoundingClientRect()
  const u = (ev.clientX - bounds.left) / bounds.width
  const v = (ev.clientY - bounds.top) / bounds.height
  if (bounds.width < bounds.height && canvas.clientWidth > canvas.clientHeight) {
    return out.set(v * 2 - 1, u * 2 - 1)
  }
  return out.set(u * 2 - 1, 1 - v * 2)
}
