import type { AudioApi } from '../audio/audio'
import type { MusicState } from '../audio/WechatMusic'
import type { AvatarView } from '../render/AvatarView'

/** 仅在移动端设置内显示。换播放器、重建音频和重载模型都不重进房间。 */
export function mobileRecovery(settings: HTMLElement, avatars: AvatarView, audio: AudioApi,
  restoreLevels: () => void, musicState: () => MusicState) {
  const panel = document.createElement('div')
  panel.className = 'mobile-recovery'
  panel.innerHTML = `
    <div>
      <button type="button" id="btn-recover-sound">恢复声音并试听</button>
      <span id="mobile-sound-state" role="status"></span>
    </div>
    <div>
      <span id="mobile-model-state" role="status"></span>
      <button type="button" id="btn-retry-model">重载角色</button>
    </div>`
  settings.appendChild(panel)
  const sound = panel.querySelector<HTMLButtonElement>('#btn-recover-sound')!
  const status = panel.querySelector<HTMLElement>('#mobile-sound-state')!
  const retry = panel.querySelector<HTMLButtonElement>('#btn-retry-model')!
  const model = panel.querySelector<HTMLElement>('#mobile-model-state')!
  const models = { loading: '载入角色中', standby: '临时模型', standard: '标准模型', detail: '精细模型' }
  function updateModel() {
    const state = avatars.modelStatus()
    model.textContent = models[state]
    retry.hidden = state === 'standard' || state === 'detail'
    retry.disabled = state === 'loading'
  }
  retry.addEventListener('click', () => { void avatars.retryModels() })
  avatars.onModelStatus(updateModel)
  updateModel()

  const tracks = { off: '配乐关', starting: '配乐加载中', playing: '原生配乐', backup: '备用配乐', retry: '配乐待重试' }
  function updateSound() {
    const mix = audio.getMix()
    const fx = mix.fx === 0 ? '音效关' : mix.context !== 'running' ? '音效未启动'
      : mix.bank === 'error' ? '音效待重试' : mix.bank === 'ready' ? '音效就绪' : '音效加载中'
    const text = audio.isMuted() ? '已静音' : !mix.master ? '总音量关' : tracks[musicState()] + ' · ' + fx
    if (status.textContent !== text) status.textContent = text
  }
  sound.addEventListener('click', () => {
    // 只在明确点恢复时重新开启音量。先暂停，避免分别调整滑块时旧播放器抢先请求。
    sound.disabled = true
    audio.stopBgm()
    restoreLevels()
    audio.recoverSound?.()
    updateSound()
    window.setTimeout(() => { sound.disabled = false }, 1500)
  })
  // 音效采样库的解码独立于音乐，只有打开设置时才刷新状态。
  let timer: number | undefined
  const refresh = () => {
    window.clearInterval(timer)
    if (settings.classList.contains('show') && !document.hidden) {
      updateSound()
      updateModel()
      timer = window.setInterval(updateSound, 500)
    }
  }
  new MutationObserver(refresh).observe(settings, { attributes: true, attributeFilter: ['class'] })
  document.addEventListener('visibilitychange', refresh)
}
