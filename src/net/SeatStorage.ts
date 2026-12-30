/** 房号和临时凭证只在当前标签页保留。入口没有手牌、昵称、玩家 ID 或凭证。 */
const key = (code: string) => 'guandan-resume-' + code
const lastTable = 'guandan.recentTable'
const seatGraceMs = 10 * 60_000

export function readSeatToken(code: string): string | undefined {
  try { return sessionStorage.getItem(key(code)) ?? undefined } catch { return undefined }
}

export function storeSeatToken(code: string, token?: string) {
  try {
    if (token) sessionStorage.setItem(key(code), token)
    else {
      sessionStorage.removeItem(key(code))
      if (sessionStorage.getItem(lastTable)?.startsWith(code + '/')) sessionStorage.removeItem(lastTable)
    }
  } catch { /* 禁用存储时，仍可用本页内存中的凭证自动重连。 */ }
}

// 只记录已上桌的房间。收到服务端心跳、开局和快照，或在线时离开页面，刷新提示期限。
// 这不会延长服务端保座。服务端始终根据原凭证和实际连接状态决定能否恢复。
export function rememberTable(code: string, now = Date.now()) {
  if (!/^\d{4}$/.test(code) || !readSeatToken(code)) return
  try { sessionStorage.setItem(lastTable, code + '/' + (now + seatGraceMs)) } catch { /* 隐私模式 */ }
}

export function recentTable(now = Date.now()) {
  try {
    const saved = sessionStorage.getItem(lastTable)
    if (!saved) return undefined
    const [code, stamp, extra] = saved.split('/')
    const expires = Number(stamp)
    if (extra === undefined && /^\d{4}$/.test(code) && Number.isSafeInteger(expires) &&
        expires > now && expires <= now + seatGraceMs && readSeatToken(code)) {
      return { code, expires }
    }
    sessionStorage.removeItem(lastTable)
  } catch { /* 禁用存储时仅隐藏快捷入口。 */ }
  return undefined
}
