// 本页的席位优先。只把最近一桌已确认的回座信息保存在同源设备上，不保存手牌。
const key = (code: string) => 'guandan-resume-' + code
const lastTable = 'guandan.recentTable'
const deviceSeat = 'guandan.seat.v1'
const seatGraceMs = 10 * 60_000

interface SeatRecord { code: string; token: string; expires: number }

export function readSeatToken(code: string): string | undefined {
  try { return sessionStorage.getItem(key(code)) ?? undefined } catch { return undefined }
}

function validTime(expires: number, now: number) {
  return Number.isSafeInteger(expires) && expires > now && expires <= now + seatGraceMs
}

function readDeviceSeat(now: number): SeatRecord | undefined {
  try {
    const raw = localStorage.getItem(deviceSeat)
    if (raw === null) return
    let seat
    try { seat = JSON.parse(raw) } catch { /* 破损的记录也要失效 */ }
    if (typeof seat?.code === 'string' && /^\d{4}$/.test(seat.code) &&
        typeof seat.token === 'string' && /^[\w-]{1,128}$/.test(seat.token) &&
        validTime(seat.expires, now)) {
      return { code: seat.code, token: seat.token, expires: seat.expires }
    }
    if (localStorage.getItem(deviceSeat) === raw) localStorage.removeItem(deviceSeat)
  } catch { /* 禁用本地存储时只使用原页会话。 */ }
  return undefined
}

export function storeSeatToken(code: string, token?: string, previous = readSeatToken(code)) {
  try {
    if (token) sessionStorage.setItem(key(code), token)
    else if (previous === readSeatToken(code)) {
      sessionStorage.removeItem(key(code))
      if (sessionStorage.getItem(lastTable)?.startsWith(code + '/')) sessionStorage.removeItem(lastTable)
    }
  } catch { /* 禁用会话存储时，仍可用本页内存中的凭证自动重连。 */ }
  // 旧页面迟到的失败或离桌不能清掉另一席的凭证，哪怕房号已复用。
  if (!token && previous) {
    const saved = readDeviceSeat(Date.now())
    if (saved?.code === code && saved.token === previous) {
      try { localStorage.removeItem(deviceSeat) } catch { /* 禁用存储 */ }
    }
  }
}

// 开局和同步成功时立即落盘。微信可能直接销毁页面，不保证触发 pagehide。
// 心跳和退到后台时也更新提示期限，实际有效性由服务端校验。
export function rememberTable(code: string, now = Date.now(), token = readSeatToken(code)) {
  if (!/^\d{4}$/.test(code) || !token) return
  const expires = now + seatGraceMs
  try { sessionStorage.setItem(lastTable, code + '/' + expires) } catch { /* 隐私模式 */ }
  try { localStorage.setItem(deviceSeat, JSON.stringify({ code, token, expires })) } catch { /* 存储不可用或已满 */ }
}

export function savedSeat(now = Date.now()): SeatRecord | undefined {
  const device = readDeviceSeat(now)
  try {
    const saved = sessionStorage.getItem(lastTable)
    if (saved) {
      const [code, stamp, extra] = saved.split('/')
      const expires = Number(stamp)
      const token = readSeatToken(code)
      if (extra === undefined && /^\d{4}$/.test(code) && validTime(expires, now) && token) {
        return { code, token, expires }
      }
      sessionStorage.removeItem(lastTable)
    }
  } catch { /* 两种存储独立降级 */ }
  return device
}

export function recentTable(now = Date.now()) {
  const seat = savedSeat(now)
  return seat && { code: seat.code, expires: seat.expires }
}
