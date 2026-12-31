import type { AvatarView, Guardian } from '../render/AvatarView'
import type { RenderContext } from '../render/Renderer'
import type { AudioApi } from '../audio/audio'
import './gallery.css'

const pieces = [
  { seat: 1, name: '望月', kind: '兔', finish: '青花白瓷', mark: '新月衔梅，蓝穗垂耳。', color: '#a4cce6' },
  { seat: 2, name: '听竹', kind: '鸮', finish: '孔雀青釉', mark: '金翎覆玉，琥珀凝眸。', color: '#81dac4' },
  { seat: 3, name: '照霞', kind: '猫', finish: '朱漆描金', mark: '云纹绕颈，雪色染尾。', color: '#fc9a74' },
] as const

/** 只在菜单打开。退出后还原同一组 GLB 和相机，联机座位仍由服务端分配。 */
export function openGallery(menu: HTMLElement, avatars: AvatarView, renderer: RenderContext, audio: AudioApi, onExit: () => void, initial: Guardian = 1) {
  const gallery = document.createElement('section')
  gallery.className = 'gallery'
  gallery.setAttribute('aria-label', '茶宠鉴赏')
  gallery.innerHTML = `
    <button class="gallery-close" aria-label="返回主菜单"><span aria-hidden="true">‹</span> 返回</button>
    <div class="gallery-copy">
      <div class="gallery-kicker">茶叙 <i></i> 茶宠鉴赏</div>
      <div aria-live="polite">
        <header><h2></h2><b></b></header>
        <p class="gallery-finish"></p>
        <p class="gallery-mark"></p>
      </div>
      <div class="gallery-choose" role="group" aria-label="选择茶宠">
        ${pieces.map(p => `<button data-guardian="${p.seat}" style="--glaze:${p.color}">${p.name}</button>`).join('')}
      </div>
    </div>
    <div class="gallery-stage" aria-label="左右拖动或按方向键旋转，轻触互动" tabindex="0" role="button"></div>
    <div class="gallery-tip" role="status">正在取出茶宠…</div>
    <button class="gallery-zoom" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15.25 15.25 6 6M6 10h8M10 6v8"/></svg>
      <span>近看</span>
    </button>
    <button class="gallery-fan" aria-pressed="false" disabled>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 20 6 6l10-3 5 14-10 3Z M7.5 19l-4 1L2 7l2-.3 M11 9l2-1"/></svg>
      <span>收牌</span>
    </button>`
  menu.classList.add('viewing')
  menu.appendChild(gallery)
  const query = <T extends HTMLElement = HTMLElement>(s: string) => gallery.querySelector<T>(s)!
  const stage = query('.gallery-stage')
  const close = query<HTMLButtonElement>('.gallery-close')
  const zoom = query<HTMLButtonElement>('.gallery-zoom')
  const fan = query<HTMLButtonElement>('.gallery-fan')
  const buttons = [...gallery.querySelectorAll<HTMLButtonElement>('.gallery-choose button')]
  let current: Guardian = initial
  let detail = false
  let loaded = false
  let waiting: Promise<boolean> | undefined
  let held = true
  const react = () => {
    if (!loaded) return
    avatars.react()
    audio.inspect(current)
  }
  function select(seat: Guardian) {
    const p = pieces[seat - 1]
    current = seat
    query('h2').textContent = p.name
    query('header b').textContent = p.kind
    query('.gallery-finish').textContent = p.finish
    query('.gallery-mark').textContent = p.mark
    gallery.style.setProperty('--tone', p.color)
    buttons.forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.guardian) === seat)))
    const next = avatars.exhibit(seat)
    if (loaded) audio.inspect(current)
    else {
      query('.gallery-tip').textContent = '正在载入茶宠，暂用轻量模型…'
      zoom.disabled = fan.disabled = true
      waiting = next
      void next.then(ok => {
        if (gallery.isConnected && waiting === next && !loaded) finishLoad(ok)
      })
    }
  }
  function finishLoad(ok: boolean) {
    loaded = ok
    query('.gallery-tip').textContent = ok
      ? '左右拖动旋转  ·  轻触互动'
      : '载入失败，继续显示轻量模型。点茶宠名重试。'
    zoom.disabled = fan.disabled = !ok
    if (ok) audio.inspect(current)
  }
  const stopReady = avatars.onReady(() => {
    if (!loaded && avatars.isLoaded()) finishLoad(true)
  })
  function leave() {
    stopReady()
    void avatars.exhibit(null)
    gallery.remove()
    menu.classList.remove('viewing')
    onExit()
    menu.querySelector<HTMLButtonElement>('.menu-gallery-btn')?.focus({ preventScroll: true })
  }
  close.addEventListener('click', leave)
  zoom.addEventListener('click', () => {
    detail = !detail
    zoom.setAttribute('aria-pressed', String(detail))
    query('.gallery-zoom span').textContent = detail ? '全貌' : '近看'
    renderer.setView('gallery', detail)
  })
  fan.addEventListener('click', () => {
    held = !held
    fan.setAttribute('aria-pressed', String(!held))
    query('.gallery-fan span').textContent = held ? '收牌' : '展牌'
    avatars.holdFan(held)
    audio.fan(held)
  })
  gallery.addEventListener('keydown', e => {
    if (e.key === 'Escape') leave()
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') avatars.rotate(e.key === 'ArrowLeft' ? -.28 : .28)
    else if (e.target === stage && (e.key === ' ' || e.key === 'Enter')) react()
    else return
    e.preventDefault()
    e.stopPropagation()
  })
  buttons.forEach((b, i) => b.addEventListener('click', () => {
    const seat = pieces[i].seat
    if (seat === current && loaded) react()
    else select(seat)
  }))

  // 竖屏时 #app 转过 90°，沿屏幕纵轴拖动才是桌面的横向。
  let drag: { id: number; rotated: boolean; last: number; time: number; speed: number; travel: number } | null = null
  stage.addEventListener('pointerdown', e => {
    if (e.button !== 0 || drag || !e.isPrimary) return
    const rotated = menu.clientWidth > menu.clientHeight && menu.getBoundingClientRect().width < menu.getBoundingClientRect().height
    stage.setPointerCapture(e.pointerId)
    avatars.rotate(0)
    drag = { id: e.pointerId, rotated, last: rotated ? e.clientY : e.clientX, time: e.timeStamp, speed: 0, travel: 0 }
  })
  stage.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId) return
    const pos = drag.rotated ? e.clientY : e.clientX
    const dx = pos - drag.last
    const delta = dx * 5.4 / menu.clientHeight
    const seconds = Math.max(.008, (e.timeStamp - drag.time) / 1000)
    drag.speed = drag.speed * .55 + delta / seconds * .45
    drag.time = e.timeStamp
    drag.travel += Math.abs(dx)
    drag.last = pos
    avatars.rotate(delta)
  })
  stage.addEventListener('pointerup', e => {
    if (!drag || drag.id !== e.pointerId) return
    if (drag.travel < 7) react()
    else if (e.timeStamp - drag.time < 85) avatars.rotate(0, drag.speed)
    drag = null
  })
  stage.addEventListener('lostpointercapture', e => {
    if (drag?.id === e.pointerId) drag = null
  })

  select(current)
  renderer.setView('gallery')
  close.focus({ preventScroll: true })
}
