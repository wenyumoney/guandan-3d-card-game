import { type Difficulty } from '../ai/ai'
import { type Stats, seenHelp, markHelpSeen } from '../app/prefs'

/**
 * 开局菜单（国风覆盖层）：难度选择 + 开始 + 玩法说明 + 战绩摘要。
 * 首次进游戏标记玩法入口。
 */
export interface MenuOpts {
  stats: Stats
  initialDifficulty: Difficulty
  onStart(d: Difficulty): void
  onOnline?: () => void
  onGallery(menu: HTMLElement): void
}

const HELP_HTML = `
  <h2 id="help-title">玩法说明</h2>
  <h3>四人两副牌 · 对家是队友</h3>
  <p>每人 27 张，从 2 打到 A。首副翻牌定首出，之后轮流跟牌，可以选择过牌。有人走完且无人压住最后一手，仍在场的搭档接风。</p>
  <h3>出牌与配牌</h3>
  <p>单张、对子、三张、三带对、五张顺子、三连对、二连三。同型比大小。普通点数 2 最小，A 最大，其上依次是级牌、小王、大王。连牌按原点数，A 可接 2 或 K，不能跨过 A。</p>
  <p>红桃级牌是逢人配，能代替王以外的牌。选牌后如有多种打法，可在出牌前切换牌型。炸弹由强到弱为四王、六张及以上炸、同花顺、五炸、四炸。同张数的炸弹再比点数。</p>
  <h3>贡还与升级</h3>
  <p>末游向头游进贡除逢人配外最大的牌，双下时两人都进贡。受贡方从原手牌里选一张不超过 10 的非级牌还贡，没有则还最小牌。单机可手选。联机默认自动还最小合法牌，支持手选的房间可在设置中切换，20 秒内未确认会自动还牌。进贡方合持两张大王可抗贡，由头游领出。</p>
  <p>头游的队友排第二、三、四名时，分别升 3、2、1 级。打本方的 A 时拿到头游且队友不是末游，才赢得整场。</p>
  <h3>操作</h3>
  <p>点按选牌，拖动连续选择，双击或长按选同点数。双击已选牌可锁定或解锁。理牌切换点数和同花顺排列。无牌可压会自动过。</p>
  <p>Enter 出牌　空格 过牌　H 提示　Esc 清空选择</p>
  <small>参照 2022 版《竞技掼蛋竞赛规则（试行）》 · 不限时单桌过 A</small>`

export function createMenu(root: HTMLElement, opts: MenuOpts): HTMLElement {
  const el = document.createElement('div')
  el.id = 'menu'
  const { stats } = opts
  const statLine = stats.rounds === 0 ? '' :
    `整场 ${stats.matchWins} 胜 / ${stats.matches} 场　单局 ${stats.roundWins} 胜 / ${stats.rounds} 局` +
    (stats.doubles ? `　双下 ${stats.doubles} 次` : '')
  el.innerHTML = `
    <div class="menu-card">
      <div class="menu-mark"><h1 class="menu-title">掼蛋</h1><span>茶叙</span></div>
      <p class="menu-sub">四人两副牌 · 携手过 A</p>
      <div class="menu-diff" role="group" aria-label="单机难度">
        <button data-d="easy">简单</button>
        <button data-d="normal">普通</button>
        <button data-d="hard">困难</button>
      </div>
      <button class="menu-start">开始游戏</button>
      <button class="menu-online">联机对战</button>
      <div class="menu-links">
        <button class="menu-gallery-btn">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 22 7.6v9L12 22 2 16.6v-9ZM2.5 7.8 12 13l9.5-5.2M12 13v8.5M7 5l10 5.2" /></svg>
          茶宠鉴赏
        </button>
        <button class="menu-help-btn" aria-haspopup="dialog">玩法说明</button>
      </div>
      <p class="menu-stats"></p>
    </div>
    <dialog class="menu-help" aria-labelledby="help-title">
      <div class="menu-help-card">${HELP_HTML}</div>
      <button class="menu-help-close">知道了</button>
    </dialog>`
  el.querySelector('.menu-stats')!.textContent = statLine
  root.appendChild(el)

  let difficulty = opts.initialDifficulty
  const diffBtns = [...el.querySelectorAll<HTMLButtonElement>('.menu-diff button')]
  const applyDiff = (): void =>
    diffBtns.forEach((b) => {
      b.classList.toggle('active', b.dataset.d === difficulty)
      b.setAttribute('aria-pressed', String(b.dataset.d === difficulty))
    })
  diffBtns.forEach((b) => b.addEventListener('click', () => {
    difficulty = b.dataset.d as Difficulty
    applyDiff()
  }))
  applyDiff()

  el.querySelector('.menu-gallery-btn')!.addEventListener('click', () => opts.onGallery(el))
  const helpEl = el.querySelector('.menu-help') as HTMLDialogElement
  const openHelp = (): void => helpEl.showModal()
  el.querySelector('.menu-help-btn')!.addEventListener('click', openHelp)
  el.querySelector('.menu-help-close')!.addEventListener('click', () => {
    helpEl.close()
    markHelpSeen()
    el.querySelector('.menu-help-btn')!.classList.remove('new')
  })

  el.querySelector('.menu-start')!.addEventListener('click', () => {
    el.remove()
    opts.onStart(difficulty)
  })

  if (opts.onOnline) {
    el.querySelector('.menu-online')!.addEventListener('click', () => {
      el.remove()
      opts.onOnline!()
    })
  } else {
    ;(el.querySelector('.menu-online')! as HTMLButtonElement).style.display = 'none'
  }

  if (!seenHelp()) el.querySelector('.menu-help-btn')!.classList.add('new')
  return el
}
