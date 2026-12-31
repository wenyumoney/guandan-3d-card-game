import { renderTribute, type TributeDisplay } from './Tribute'
import { tracks, type MusicTrack } from '../audio/tracks'
import { displayResult, type RoundResult } from './Result'
import { soundIcon, adjustIcon, orientIcon } from './icons'
import { type NormalRank } from '../core/cards'
import { type Difficulty } from '../ai/ai'
import { type Quality } from '../render/Renderer'

export interface HudApi {
  setSeatNames(names: (string | null)[]): void
  onView(cb: (side: boolean) => void): void
  onLeave(cb: () => void): void
  onSeatUpdate(cb: (seat: number, counts: number[]) => void): void
  chooseCombo(signature: string, items: { key: string; text: string }[]): string
  preferCombo(key: string): void
  setLevels(you: NormalRank, opp: NormalRank, banker: 0 | 1): void
  setCounts(counts: number[], active: number): void
  setTurn(text: string): void
  message(text: string): void
  setControls(opts: { canPlay: boolean; canPass: boolean; canHint: boolean; returnHint?: string; received?: string }): void
  setTribute(summary?: TributeDisplay, show?: boolean, flightMs?: number): void
  closeTribute(): void
  setReturnMode?(manual?: boolean): void
  onReturnMode?(cb: (manual: boolean) => void): void
  setActiveDifficulty(d: Difficulty): void
  setActiveQuality(q: Quality): void
  setMuted(m: boolean): void
  setVolume(v: number): void
  setMusicTrack(track: MusicTrack): void
  setMusicVolume(v: number): void
  setFxVolume(v: number): void
  setRainVolume(v: number): void
  setActiveSpeed(s: number): void
  showBanner(result: RoundResult, proceed: () => void): void
  hideBanner(): void
  setTrickLog(entries: { seat: number; text: string; isLead: boolean }[]): void
  onPlay(cb: () => void): void
  onPass(cb: () => void): void
  onHint(cb: () => void): void
  onDifficulty(cb: (d: Difficulty) => void): void
  onQuality(cb: (q: Quality) => void): void
  onMute(cb: (muted: boolean) => void): void
  onVolume(cb: (v: number) => void): void
  onMusicTrack(cb: (track: MusicTrack) => void): void
  onMusicVolume(cb: (v: number) => void): void
  onFxVolume(cb: (v: number) => void): void
  onRainVolume(cb: (v: number) => void): void
  onSpeed(cb: (s: number) => void): void
  onSort(cb: () => void): void
  onClear(cb: () => void): void
  setRoomCode(code: string): void
  setConnectionState(state: 'connected' | 'reconnecting' | 'disconnected'): void
}

const SEAT_NAMES = ['你', '下家', '队友', '上家']
export function createHud(root: HTMLElement): HudApi {
  const hud = document.createElement('div')
  hud.id = 'hud'
  hud.innerHTML = `
    <div class="topbar">
      <div class="top-status">
        <span class="brand">掼蛋</span>
        <span class="room-code" id="hud-room-code"></span>
        <span class="stat">你方 <b id="hud-lv-you">2</b> · 对方 <b id="hud-lv-opp">2</b> <span id="hud-banker" class="banker"></span></span>
        <span class="sep"></span>
        <span id="hud-turn">发牌中…</span>
      </div>
      <div class="top-actions">
        <span class="group diff">
          <span class="glabel">难度</span>
          <button data-d="easy">简单</button>
          <button data-d="normal">普通</button>
          <button data-d="hard">困难</button>
        </span>
        <span class="group qual">
          <span class="glabel">画质</span>
          <button data-q="high" title="精细茶宠与高清阴影">高</button>
          <button data-q="medium" title="平衡画质与流畅度">中</button>
          <button data-q="low" title="轻量模型，关闭阴影贴图与雨滴">低</button>
        </span>
        <button id="btn-view" aria-pressed="false" title="切换牌桌视角">视角</button>
        <button id="btn-mute" class="mute" aria-label="全部静音" aria-pressed="false" title="全部静音">${soundIcon}</button>
        <button id="btn-settings" class="mute" aria-controls="hud-settings" aria-expanded="false" title="设置" aria-label="设置">${adjustIcon}</button>
        <button id="btn-orient" class="mute" title="切换横竖屏" aria-label="切换横竖屏">${orientIcon}</button>
      </div>
    </div>
    <div class="settings" id="hud-settings" role="region" aria-label="牌桌设置">
      <header><strong>牌桌设置</strong>
        <span class="tracks" role="group" aria-label="切换背景音乐">
          <span>曲目</span>
          ${Object.entries(tracks).map(([key, track]) =>
            `<button type="button" data-track="${key}" aria-pressed="false">${track.title}</button>`).join('')}
        </span>
        <button id="btn-settings-close" class="settings-close" aria-label="关闭设置" title="关闭">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m2 2 12 12M14 2 2 14"/></svg>
        </button>
      </header>
      <div class="mix-controls">
        <div class="srow">
          <label for="set-vol">总音量</label>
          <input id="set-vol" type="range" min="0" max="100">
          <output id="vol-label" for="set-vol"></output>
        </div>
        <div class="srow">
          <label for="set-music">背景音乐</label>
          <input id="set-music" type="range" min="0" max="100">
          <output id="music-label" for="set-music"></output>
        </div>
        <div class="srow">
          <label for="set-fx">游戏音效</label>
          <input id="set-fx" type="range" min="0" max="100">
          <output id="fx-label" for="set-fx"></output>
        </div>
        <div class="srow">
          <label for="set-rain">窗外听雨</label>
          <input id="set-rain" type="range" min="0" max="100">
          <output id="rain-label" for="set-rain"></output>
        </div>
      </div>
      <div class="play-controls">
        <div class="srow"><span class="glabel">动画速度</span><span class="group speed">
          <button data-s="0.7">慢</button>
          <button data-s="1">正常</button>
          <button data-s="1.5">快</button>
        </span></div>
        <div class="srow"><span class="glabel">难度</span><span class="group diff">
          <button data-d="easy">简单</button>
          <button data-d="normal">普通</button>
          <button data-d="hard">困难</button>
        </span></div>
        <div class="srow"><span class="glabel">画质</span><span class="group qual">
          <button data-q="high" title="精细茶宠与高清阴影">高</button>
          <button data-q="medium" title="平衡画质与流畅度">中</button>
          <button data-q="low" title="轻量模型，关闭阴影贴图与雨滴">低</button>
        </span></div>
        <div class="srow" id="return-mode" hidden><span class="glabel">联机还贡</span>
          <button id="btn-return-mode" aria-pressed="false" title="本桌下一次收贡时，限时 20 秒手选还牌">自动 · 最小牌</button>
        </div>
        <button id="btn-leave-table">返回主菜单</button>
      </div>
    </div>
    <div class="msg" id="hud-msg" role="status"></div>
    <div id="tribute-panel" role="status" hidden></div>
    <div id="return-details" role="status" hidden>
      <strong id="return-received"></strong><div id="return-guide"></div>
    </div>
    <select id="combo-choice" aria-label="选择配牌打法" hidden></select>
    <div class="controls">
      <button id="btn-sort" class="sort" title="循环切换排列：点数→同花顺">理牌</button>
      <button id="btn-clear" class="sort" title="取消选择">重选</button>
      <button id="btn-log-toggle" class="sort log-toggle" title="本副贡牌和本圈出牌记录">记录</button>
      <button id="btn-hint" disabled>提示</button>
      <button id="btn-pass" disabled>过</button>
      <button id="btn-play" disabled class="primary">出牌</button>
    </div>
    <div class="banner" id="hud-banner"></div>
    <div class="conn-status" id="hud-conn-status" style="display:none">
      <span class="conn-dot"></span>
      <span class="conn-text">连接断开，重连中…</span>
    </div>
    <div class="reconnect-overlay" id="hud-reconnect" style="display:none">
      <div class="reconnect-spinner"></div>
      <div class="reconnect-text" role="status">正在恢复座位</div>
      <div class="reconnect-sub">重连后将同步手牌和出牌顺序</div>
      <button id="btn-stop-reconnect">离开牌桌</button>
    </div>
    <div class="tricklog" id="hud-log" style="display:none"><div id="tribute-log" hidden></div><div class="tricklog-inner"></div></div>
    <div class="rotate-hint" id="rotate-hint">请横放手机</div>`
  root.appendChild(hud)

  const seatEls: HTMLDivElement[] = []
  let notifySeat: (seat: number, counts: number[]) => void = () => {}
  const setSeatNames = (names: (string | null)[]): void => {
    names.forEach((name, i) => {
      const el = seatEls[i]
      el.querySelector('.sname')!.textContent = i === 0 ? '你' : name || SEAT_NAMES[i]
      el.querySelector('.role')!.textContent = i === 0 ? '' : name ? SEAT_NAMES[i] : 'AI'
      el.title = name || SEAT_NAMES[i]
    })
  }
  for (let s = 0; s < 4; s++) {
    const el = document.createElement('div')
    el.className = 'seat'
    el.dataset.seat = String(s)
    el.innerHTML = '<span class="role"></span><span class="sname"></span><span class="cnt">27</span>'
    hud.appendChild(el)
    seatEls.push(el)
  }
  setSeatNames(['你', null, null, null])

  const $ = <T extends HTMLElement>(id: string): T => hud.querySelector(`#${id}`) as T
  const lvYou = $('hud-lv-you')
  const lvOpp = $('hud-lv-opp')
  const bankerEl = $('hud-banker')
  const turnEl = $('hud-turn')
  const msgEl = $('hud-msg')
  const returnDetails = $('return-details')
  const receivedEl = $('return-received')
  const returnGuide = $('return-guide')
  const returnMode = $('return-mode')
  const toggleReturn = $<HTMLButtonElement>('btn-return-mode')
  const bannerEl = $<HTMLDivElement>('hud-banner')
  const logEl = $<HTMLDivElement>('hud-log')
  const tributePanel = $('tribute-panel')
  const tributeLog = $('tribute-log')
  const logInner = logEl.querySelector('.tricklog-inner') as HTMLDivElement
  const btnPlay = $<HTMLButtonElement>('btn-play')
  const btnPass = $<HTMLButtonElement>('btn-pass')
  const btnHint = $<HTMLButtonElement>('btn-hint')
  const btnSort = $<HTMLButtonElement>('btn-sort')
  const btnMute = $<HTMLButtonElement>('btn-mute')
  const btnSettings = $<HTMLButtonElement>('btn-settings')
  const settingsEl = $<HTMLDivElement>('hud-settings')
  const trackButtons = hud.querySelectorAll<HTMLButtonElement>('[data-track]')
  const btnSettingsClose = $<HTMLButtonElement>('btn-settings-close')
  const btnOrient = $<HTMLButtonElement>('btn-orient')
  const btnClear = $<HTMLButtonElement>('btn-clear')
  const roomCodeEl = $('hud-room-code')
  const btnLogToggle = $<HTMLButtonElement>('btn-log-toggle')
  const volSlider = $<HTMLInputElement>('set-vol')
  const musicSlider = $<HTMLInputElement>('set-music')
  const fxSlider = $<HTMLInputElement>('set-fx')
  function volumeControl(slider: HTMLInputElement, label: HTMLOutputElement) {
    function render(): void {
      label.value = slider.value === '0' ? '关闭' : `${slider.value}%`
      slider.setAttribute('aria-valuetext', label.value)
    }
    return {
      set(v: number) { slider.value = String(Math.round(v * 100)); render() },
      onInput(cb: (v: number) => void) {
        slider.addEventListener('input', () => { render(); cb(slider.valueAsNumber / 100) })
      },
    }
  }
  const volume = volumeControl(volSlider, $<HTMLOutputElement>('vol-label'))
  const music = volumeControl(musicSlider, $<HTMLOutputElement>('music-label'))
  const fx = volumeControl(fxSlider, $<HTMLOutputElement>('fx-label'))
  const rain = volumeControl($<HTMLInputElement>('set-rain'), $<HTMLOutputElement>('rain-label'))
  const diffBtns = [...hud.querySelectorAll<HTMLButtonElement>('.diff button')]
  const qualBtns = [...hud.querySelectorAll<HTMLButtonElement>('.qual button')]
  const speedBtns = [...hud.querySelectorAll<HTMLButtonElement>('.speed button')]
  let muted = false

  const setSettings = (expanded: boolean) => {
    settingsEl.classList.toggle('show',expanded)
    btnSettings.setAttribute('aria-expanded',String(expanded))
  }
  document.addEventListener('keydown', (e) => {
    const open = settingsEl.classList.contains('show')
    // 窗口级牌局快捷键不能穿过设置。保留按钮和滑块原生的键盘操作。
    if (open && ['Enter', ' ', 'h'].includes(e.key)) e.stopPropagation()
    if (e.key === 'Escape' && (open || logEl.classList.contains('show-mobile'))) {
      e.stopPropagation()
      setSettings(false)
      logEl.classList.remove('show-mobile')
    }
  })
  btnSettings.addEventListener('click', () => setSettings(!settingsEl.classList.contains('show')))
  btnSettingsClose.addEventListener('click', () => setSettings(false))
  // 快速划牌后立即点按钮，移动 Chromium 有时只发 touchend，省略合成 click。
  // 单指在同一按钮上轻触抬起时激活一次，取消浏览器随后可能合成的重复点击。
  const controls = hud.querySelector<HTMLElement>('.controls')!
  let press: Touch | null = null
  controls.addEventListener('touchstart', e => {
    press = e.touches.length === 1 ? e.touches[0] : null
  }, { passive: true })
  controls.addEventListener('touchcancel', () => { press = null })
  controls.addEventListener('touchend', e => {
    const start = press
    press = null
    const end = e.changedTouches[0]
    if (!start || !end || e.touches.length || !e.cancelable || end.identifier !== start.identifier) return
    const button = start.target
    if (!(button instanceof HTMLButtonElement) || button.disabled) return
    e.preventDefault()
    if (Math.hypot(start.clientX - end.clientX, start.clientY - end.clientY) > 16) return
    if (button.contains(document.elementFromPoint(end.clientX, end.clientY))) button.click()
  }, { passive: false })

  // 鼠标点过提示、理牌等按钮后，Enter 仍然出牌。用键盘导航时保留焦点。
  hud.addEventListener('click', event => {
    if (event.detail > 0 && event.target instanceof HTMLButtonElement) event.target.blur()
  })
  const showMessage = (text: string) => {
    msgEl.textContent = text
    msgEl.getAnimations().forEach(animation => animation.cancel())
    msgEl.animate([{ opacity: 1 }, { opacity: 1, offset: .83 }, { opacity: 0 }], { duration: 2900, fill: 'forwards' })
  }
  btnLogToggle.addEventListener('click', () => {
    if (!logInner.children.length && tributeLog.hidden) { showMessage('本圈暂无出牌'); return }
    logEl.classList.toggle('show-mobile')
    logInner.scrollTop = logInner.scrollHeight
  })

  // ── 横竖屏切换 ──
  const updateOrientIcon = (): void => {
    const type = screen.orientation?.type ?? ''
    btnOrient.classList.toggle('landscape',type.startsWith('landscape'))
    btnOrient.title = type.startsWith('landscape') ? '切换至竖屏' : '切换至横屏'
  }
  if (!screen.orientation?.lock) {
    btnOrient.style.display = 'none' // 不支持则隐藏
  } else {
    updateOrientIcon()
    screen.orientation.addEventListener('change', updateOrientIcon)
    btnOrient.addEventListener('click', async () => {
      try {
        const current = screen.orientation.type
        if (current.startsWith('landscape')) {
          await screen.orientation.lock('portrait-primary')
        } else {
          if (!document.fullscreenElement) {
            await document.documentElement.requestFullscreen()
          }
          await screen.orientation.lock('landscape-primary')
        }
      } catch {
        // 用户取消或浏览器不支持 — 静默忽略
      }
    })
  }

  const applyMuteIcon = (): void => {
    btnMute.title = muted ? '恢复声音' : '全部静音'
    btnMute.setAttribute('aria-pressed', String(muted))
    btnMute.classList.toggle('off', muted)
  }

  const picker = $<HTMLSelectElement>('combo-choice')
  let signature = ''
  let preference = ''
  // 配牌解释由两种会话共用。提示优先匹配其明确牌型，手选后保留本次声明。
  return {
    setSeatNames,
    onView: cb => {
      const view = $('btn-view')
      view.addEventListener('click', () => {
        const side = view.getAttribute('aria-pressed') !== 'true'
        view.setAttribute('aria-pressed', String(side))
        cb(side)
      })
    },
    onLeave: cb => {
      const leave = () => { if (window.confirm('离开当前牌桌并返回主菜单？')) cb() }
      $('btn-leave-table').addEventListener('click', leave)
      $('btn-stop-reconnect').addEventListener('click', leave)
    },
    onSeatUpdate: cb => { notifySeat = cb },
    preferCombo: key => { preference = key },
    chooseCombo: (selection, items) => {
      const key = preference || (selection === signature ? picker.value : '')
      signature = selection
      preference = ''
      const chosen = items.find(item => item.key === key) ?? items[0]
      picker.hidden = items.length < 2
      if (!picker.hidden) {
        picker.replaceChildren(...items.map(item => new Option(item.text, item.key)))
        picker.value = chosen.key
      }
      return chosen?.key ?? ''
    },
    setLevels: (you, opp, banker) => {
      lvYou.classList.toggle('dealer', banker === 0)
      lvOpp.classList.toggle('dealer', banker === 1)
      lvYou.textContent = String(you)
      lvOpp.textContent = String(opp)
      bankerEl.textContent = `打 ${banker === 0 ? you : opp}`
    },
    setCounts: (counts, active) => {
      notifySeat(active, counts)
      counts.forEach((c, s) => {
        const cnt = seatEls[s].querySelector('.cnt')
        if (cnt) cnt.textContent = String(c)
        seatEls[s].classList.toggle('low', c > 0 && c <= 10)
        seatEls[s].classList.toggle('active', s === active)
      })
    },
    setTurn: (text) => { turnEl.textContent = text },
    message: showMessage,
    setControls: ({ canPlay, canPass, canHint, returnHint = '', received = '' }) => {
      if (receivedEl.textContent !== received) receivedEl.textContent = received
      if (returnGuide.textContent !== returnHint) {
        returnGuide.textContent = returnHint
        returnDetails.hidden = !returnHint
        btnPlay.textContent = returnHint ? '还贡' : '出牌'
      }
      if (!canPlay) { picker.hidden = true; signature = ''; preference = '' }
      btnPlay.disabled = !canPlay
      btnPass.disabled = !canPass
      btnHint.disabled = !canHint
    },
    setReturnMode: manual => {
      returnMode.hidden = manual == null
      toggleReturn.setAttribute('aria-pressed', String(!!manual))
      toggleReturn.textContent = manual ? '手选 · 20 秒' : '自动 · 最小牌'
    },
    onReturnMode: cb => toggleReturn.addEventListener('click', () => {
      cb(toggleReturn.getAttribute('aria-pressed') !== 'true')
    }),
    setActiveDifficulty: (d) => {
      diffBtns.forEach((b) => b.classList.toggle('active', b.dataset.d === d))
    },
    setActiveQuality: (q) => {
      qualBtns.forEach((b) => b.classList.toggle('active', b.dataset.q === q))
    },
    setMuted: (m) => {
      muted = m
      applyMuteIcon()
    },
    setVolume: volume.set,
    setMusicTrack: track => trackButtons.forEach(b => b.setAttribute('aria-pressed',String(b.dataset.track === track))),
    setMusicVolume: music.set,
    setFxVolume: fx.set,
    setRainVolume: rain.set,
    setActiveSpeed: (s) => {
      speedBtns.forEach((b) => b.classList.toggle('active', Number(b.dataset.s) === s))
    },
    showBanner: (result, proceed) => displayResult(bannerEl, result, proceed),
    hideBanner: () => bannerEl.classList.remove('show'),
    setTribute(summary, show = true, flightMs = 0) {
      tributePanel.getAnimations().forEach(a => a.cancel())
      logEl.classList.remove('show-mobile')
      renderTribute(tributeLog, summary)
      renderTribute(tributePanel, show ? summary : undefined)
      if (summary && show) {
        const hint = document.createElement('small')
        hint.textContent = '点「记录」可回看'
        tributePanel.append(hint)
        // 等飞牌经过桌心再显示明细，文字记录始终可查，不依赖动画回调。
        if (flightMs && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          tributePanel.animate([{ opacity: 0 }, { opacity: 1 }],
            { delay: flightMs, duration: 120, fill: 'backwards' })
        }
      }
      logEl.style.display = summary || logInner.children.length ? 'block' : 'none'
    },
    closeTribute() { tributePanel.hidden = true },
    setTrickLog(entries) {
      if (entries.length === 0) {
        logEl.classList.remove('show-mobile')
        logEl.style.display = tributeLog.hidden ? 'none' : 'block'
        logInner.replaceChildren()
        return
      }
      tributePanel.hidden = true
      logEl.style.display = 'block'
      const items = entries.slice(-30) // 最多显示 30 条
      logInner.innerHTML = items
        .map((e, i) => {
          const prefix = e.isLead ? '<span class="lead-dot">●</span> ' : ''
          const cls = e.seat === 0 ? 'me' : ''
          return `<div class="tlog-entry ${cls}${i === items.length - 1 ? ' latest' : ''}">${prefix}${SEAT_NAMES[e.seat]} ${e.text}</div>`
        })
        .join('')
      logInner.scrollTop = logInner.scrollHeight
    },
    onPlay: (cb) => btnPlay.addEventListener('click', cb),
    onPass: (cb) => btnPass.addEventListener('click', cb),
    onHint: (cb) => btnHint.addEventListener('click', cb),
    onDifficulty: (cb) => diffBtns.forEach((b) => b.addEventListener('click', () => cb(b.dataset.d as Difficulty))),
    onQuality: (cb) => qualBtns.forEach((b) => b.addEventListener('click', () => cb(b.dataset.q as Quality))),
    onSort: (cb) => btnSort.addEventListener('click', cb),
    onClear: (cb) => btnClear.addEventListener('click', cb),
    setRoomCode: (code) => {
      hud.classList.add('online')
      roomCodeEl.textContent = `房间 ${code}`
      hud.querySelector('.reconnect-text')!.textContent = code ? `正在恢复 ${code} 桌的座位` : '正在恢复座位'
    },
    setConnectionState: (state) => {
      const el = $<HTMLDivElement>('hud-conn-status')
      const overlay = $<HTMLDivElement>('hud-reconnect')
      for (const child of hud.children) {
        if (child instanceof HTMLElement && child !== overlay && child !== el) child.inert = state === 'reconnecting'
      }
      if (state === 'connected') {
        el.style.display = 'none'
        if (overlay.style.display !== 'none') {
          overlay.style.display = 'none'
          showMessage('已重新连接到牌桌')
        }
      } else {
        el.style.display = 'flex'
        const textEl = el.querySelector('.conn-text') as HTMLSpanElement
        textEl.textContent = state === 'reconnecting' ? '连接断开，重连中…' : '连接已断开'
        el.classList.toggle('blink', state === 'reconnecting')
        overlay.style.display = state === 'reconnecting' ? 'flex' : 'none'
      }
    },
    onMute: (cb) => btnMute.addEventListener('click', () => {
      muted = !muted
      applyMuteIcon()
      cb(muted)
    }),
    onVolume: volume.onInput,
    onMusicTrack: cb => trackButtons.forEach(b => b.addEventListener('click', () => cb(b.dataset.track as MusicTrack))),
    onMusicVolume: music.onInput,
    onFxVolume: fx.onInput,
    onRainVolume: rain.onInput,
    onSpeed: (cb) => speedBtns.forEach((b) => b.addEventListener('click', () => cb(Number(b.dataset.s)))),
  }
}
