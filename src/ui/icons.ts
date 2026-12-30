/** 顶栏和菜单在不同平台上使用同一套线形图标。 */
function icon(body: string) {
  return `<svg class="control-icon" width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
    focusable="false" aria-hidden="true">${body}</svg>`
}

export const soundIcon = icon(`
  <path d="M3 9h4l5-5v16l-5-5H3z"/>
  <path class="sound-on" d="M15.5 8.5a5 5 0 0 1 0 7M18 5a9 9 0 0 1 0 14"/>
  <path class="sound-off" d="m16 9 6 6m0-6-6 6"/>`)
export const adjustIcon = icon(`
  <path d="M3 5h5m4 0h9M3 12h10m4 0h4M3 19h3m4 0h11"/>
  <circle cx="10" cy="5" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="19" r="2"/>`)
export const orientIcon = icon(`
  <rect x="7" y="4" width="10" height="16" rx="2" transform="rotate(-40 12 12)"/>
  <path d="M15 2.5a8 8 0 0 1 6.4 7m0 0L18 7M9 21.5a8 8 0 0 1-6.4-7m0 0L6 17"/>`)

export const rainIcon = icon(`
  <path d="M6 14a4 4 0 0 1 .4-8A6 6 0 0 1 17 8h.8a3.6 3.6 0 1 1 0 7.2"/>
  <path d="m10 12-1.9 4m6.8-4-1.4 3m3.5 3-1.6 3m-4.3-2.8L10 21M5 18l-1 2"/>`)
