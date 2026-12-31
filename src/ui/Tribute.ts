import type { Seat } from '../core/deal'
import type { CardExport, PublicTribute } from '../net/protocol'

const names = ['你', '下家', '队友', '上家']
const suits: Record<string, string> = { S: '♠', H: '♥', C: '♣', D: '♦' }

export function face(card: Pick<CardExport, 'suit' | 'rank'>): string {
  if (card.suit === 'JOKER') return card.rank === 'bj' ? '大王' : '小王'
  return (suits[card.suit] ?? '') + card.rank
}

interface Pair { payer: string; paid: string; receiver: string; returned: string; automatic: boolean }
export interface TributeDisplay { title: string; lead: string; pairs: Pair[] }

// 座位按观看者转换。旧服没有结构化首出信息，仍可用贡牌方向或抗贡通知回显。
export function describeTribute(data: PublicTribute & { openingNotice?: string }, local: Seat): TributeDisplay | undefined {
  const { tributeInfo: info, tribute = [], openingNotice } = data
  const name = (s: Seat) => names[(s - local + 4) % 4]
  if (info?.kang || openingNotice?.startsWith('抗贡')) {
    return {
      title: info ? (info.double ? '双贡 · 抗贡' : '单贡 · 抗贡') : '抗贡',
      lead: info ? name(info.firstSeat) + '先出' : openingNotice!.split('·').at(-1)!.trim(),
      pairs: [],
    }
  }
  if (tribute.length !== 2 && tribute.length !== 4) return
  const pairs = tribute.slice(0, tribute.length / 2).map(({ from, to, card }, i) => ({
    payer: name(from), paid: face(card), receiver: name(to),
    returned: face(tribute[tribute.length / 2 + i].card), automatic: !!info?.automatic.includes(to),
  }))
  return { title: pairs.length === 2 ? '双贡' : '单贡', lead: name(info?.firstSeat ?? tribute[0].from) + '先出', pairs }
}

export function renderTribute(el: HTMLElement, summary?: TributeDisplay): void {
  el.replaceChildren()
  el.hidden = !summary
  if (!summary) return
  const heading = document.createElement('strong')
  heading.textContent = summary.title + ' · ' + summary.lead
  el.append(heading)
  if (!summary.pairs.length) {
    const reason = document.createElement('div')
    reason.textContent = '进贡方持双大王，免进还贡'
    el.append(reason)
  }
  for (const p of summary.pairs) {
    const row = document.createElement('div')
    row.className = 'tribute-pair'
    for (const [label, card] of [[p.payer + '进贡', p.paid], [p.receiver + (p.automatic ? '自动还贡' : '还贡'), p.returned]]) {
      const side = document.createElement('span')
      const chip = document.createElement('b')
      chip.textContent = card
      if (/^[♥♦]|大王/.test(card)) chip.className = 'red-face'
      side.append(label, chip)
      row.append(side)
    }
    el.append(row)
  }
}
