import { NORMAL_RANKS, type NormalRank } from '../core/cards'
import { teamOf, type Seat } from '../core/deal'
import type { MatchState } from '../core/scoring'

export function resultForSeat(finished: Seat[], names: string[], us: 0 | 1, previous: NormalRank, match: MatchState, online: boolean) {
  const winner = teamOf(finished[0])
  const win = winner === us
  const double = teamOf(finished[1]) === winner
  const over = match.winner !== null
  const gained = NORMAL_RANKS.indexOf(match.levels[winner]) - NORMAL_RANKS.indexOf(previous)
  const [first, second, third, last] = finished.map(seat => names[seat])
  const advance = over ? '赢下整场' : gained > 0 ? `升 ${gained} 级` : '下副打 A'
  const tribute = over ? '新一场从 2 开始' : double
    ? `预计双贡　${third}、${last} 进贡`
    : `下副预计由 ${last} 向 ${first} 进贡`
  return {
    win, double, over, online, advance, tribute, previous,
    heading: (win ? '你方' : '对方') + (over ? '过 A' : '获胜'),
    order: double ? [first, second] : [first, second, third, last],
    levels: [match.levels[us], match.levels[1-us]],
  }
}
export type RoundResult = ReturnType<typeof resultForSeat>

// 与桌沿的金色竹叶呼应。只插入静态图形与标签，联机昵称一律用 textContent。
const sprig = `<svg aria-hidden="true" width="86" height="44" viewBox="0 0 86 44" fill="currentColor">
  <path d="M4 15Q36 34 80 23M35 26Q48 32 56 38" fill="none" stroke="currentColor" stroke-width="1.3"/>
  <path d="M22 23Q13 14 2 16Q10 24 22 23M27 24Q25 12 15 5Q16 20 27 24M40 27Q25 25 17 35Q35 33 40 27M48 27Q44 15 30 10Q36 23 48 27M64 26Q57 19 48 18Q56 27 64 26M62 26Q73 26 82 34Q69 34 62 26M47 33Q57 33 66 43Q55 41 47 33"/>
</svg>`

export function displayResult(root: HTMLElement, view: RoundResult, proceed: () => void) {
  const panel = document.createElement('section')
  panel.className = 'result-card' + (view.win ? ' result-won' : '')
  panel.setAttribute('aria-labelledby', 'result-heading')
  panel.innerHTML = `
    <header>${sprig}<h2 id="result-heading"></h2>${sprig}</header>
    <div class="result-score"><span>你方 <b></b></span><em></em><span>对方 <b></b></span></div>
    <div class="result-order-title">本局名次</div>
    <ol></ol>
    <div class="result-tribute"></div>
    <footer><button id="btn-replay" class="primary"></button></footer>`
  panel.querySelector('h2')!.textContent = view.heading
  panel.querySelector('em')!.textContent = view.advance
  panel.querySelectorAll('.result-score span').forEach((item,i) => {
    const winner = (i === 0) === view.win
    item.classList.toggle('result-lead',winner)
    const rank = item.querySelector('b')!
    rank.textContent = view.levels[i]
    if (winner && view.previous !== view.levels[i]) {
      const old = document.createElement('small')
      old.textContent = view.previous + ' → '
      rank.before(old)
    }
  })
  const order = panel.querySelector('ol')!
  const labels = ['头游','二游','三游','末游']
  view.order.forEach((name,i) => {
    const row = document.createElement('li')
    const rank = document.createElement('span')
    rank.textContent = labels[i]
    row.append(rank, name)
    order.appendChild(row)
  })
  if (view.double) panel.querySelector('.result-order-title')!.textContent += view.win ? ' · 对方双下' : ' · 你方双下'
  panel.querySelector('.result-tribute')!.textContent = view.tribute
  const button = panel.querySelector('button')!
  if (view.online) {
    const note = document.createElement('span')
    note.textContent = view.over ? '即将自动开始新一场' : '即将自动发下一副'
    button.before(note)
    button.textContent = '收起'
  } else button.textContent = view.over ? '再开一场' : '下一副'
  button.addEventListener('click', () => {
    root.classList.remove('show')
    proceed()
  }, {once:true})
  root.setAttribute('aria-live','polite')
  root.replaceChildren(panel)
  root.classList.add('show')
}
