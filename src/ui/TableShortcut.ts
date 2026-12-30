import { savedSeat } from '../net/SeatStorage'

/** 刷新或重开后由玩家主动恢复，避免复制标签页或另开一局时自动抢占已在线的座位。 */
export function showTableShortcut(controls: HTMLElement, join: (code: string, token: string) => void) {
  const previous = savedSeat()
  if (!previous) return
  const button = document.createElement('button')
  button.id = 'front-rejoin'
  button.textContent = '回到 ' + previous.code + ' 桌'
  button.title = '尝试恢复上次联机的座位和手牌'
  const timer = window.setTimeout(remove, Math.max(0, previous.expires - Date.now()))
  function remove() {
    window.clearTimeout(timer)
    button.remove()
  }
  button.addEventListener('click', () => {
    // 页面可能在后台停留很久。过期时不发起普通加入，避免误占新房间的座位。
    const current = savedSeat()
    remove()
    if (current?.code === previous.code && current.token === previous.token) join(current.code, current.token)
  }, { once: true })
  controls.prepend(button)
  return remove
}
