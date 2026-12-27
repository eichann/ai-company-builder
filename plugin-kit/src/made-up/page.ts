/** The page of what the AI settled by itself: the lines nobody said, at once; everything else is a number to open. */
import { esc } from '../press-page'
import { kitText } from '../parts'
import { joined, type Decision, type DecisionKind } from './decisions'
import { MOST_WRITTEN, type From, type Placed, type WrittenRule } from './find'

const CSS = `*{box-sizing:border-box}body{margin:0;background:var(--color-bg);color:var(--color-text);font:15px/1.7 -apple-system,"Hiragino Sans","Yu Gothic UI","Noto Sans JP",sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px 48px}h1{font-size:20px;margin:0}p{margin:0}h2{font-size:13px;font-weight:600;color:var(--color-text-muted);margin:24px 0 4px}ul{margin:0;padding:0;list-style:none}
.near{font-size:13px;color:var(--color-text-muted)}.lines>li{border-top:1px solid var(--color-border);padding:10px 0}.by,.note{font-size:12px;color:var(--color-text-muted)}
summary{cursor:pointer}.all{font-size:12px;color:var(--color-text-muted);margin:4px 0 8px}table{width:100%;border-collapse:collapse}th{font-size:12px;font-weight:400;color:var(--color-text-muted);text-align:left}th,td{padding:6px 16px 6px 0;border-top:1px solid var(--color-border);vertical-align:top}.lines summary{display:flex;justify-content:space-between;gap:16px;list-style:none}.lines summary::-webkit-details-marker{display:none}.lines summary>:last-child{flex:none;text-decoration:underline}.in{font-size:13px;color:var(--color-text-muted);padding-top:4px}
.more{border:1px solid var(--color-border);border-radius:8px;background:var(--color-surface);margin-top:8px;padding:8px 14px}section+.more{margin-top:32px}
.more li{display:grid;grid-template-columns:1fr 1fr;gap:16px;border-top:1px solid var(--color-border);padding:8px 0;font-size:13px}.more q{color:var(--color-text-muted);white-space:pre-wrap}.end{margin-top:16px}`

export interface MadeUp { title: string; placed: readonly Placed[]; written: readonly WrittenRule[] }

/** `near`: the person's words a line may have come from, shown under it: whether they say the same is a person's to see. */
export interface Section { head: string; lines: Array<{ text: string; details: string[]; near?: string }>; waits: Decision[] }

/** What the page shows at once, under its headings; one with nothing in it is left out. */
export function sectionsOf(m: MadeUp): Section[] {
  const none = m.placed.filter(p => p.from === 'none' && !p.decision.aiStopped).map(p => p.decision)
  const of = (kind: DecisionKind) => joined(none.filter(d => d.kind === kind && !d.wait))
  const section = (head: string, lines: Section['lines'], waits: Decision[] = []): Section => ({ head, lines, waits })
  return [
    section('お金', of('money')), section('見る人', of('see')), section('押す人', of('press')),
    section('手順の決まり', m.written.map(w => ({ text: w.say, details: [`手順や計算の文：${w.where}`], ...(w.near === null ? {} : { near: w.near }) }))),
    section('知らせる時・始める時', of('time'), none.filter(d => d.wait)),
  ].filter(s => s.lines.length + s.waits.length > 0)
}

function sectionHtml(s: Section): string {
  const more = (details: readonly string[]) => `<div class="in">${details.map(d => `<p>${esc(d)}</p>`).join('')}</div>`
  const table = s.waits.length === 0 ? '' : `<table><thead><tr><th>どこで止まると</th><th>どのくらいで</th><th>だれに知らせる</th></tr></thead><tbody>${s.waits.map(({ wait: w }) => `<tr><td>${esc(w!.state)}</td><td>${esc(w!.long)}</td><td>${esc(w!.told)}</td></tr>`).join('')}</tbody></table><details class="all"><summary>くわしく</summary>${more(s.waits.map(d => `${d.wait!.state}・${d.wait!.long}：${d.detail}`))}</details>`
  const lines = s.lines.length === 0 ? '' : `<ul class="lines">${s.lines.map(l => `<li><details><summary><span>${esc(l.text)}</span><span class="by">くわしく</span></summary>${more(l.details)}</details>${l.near === undefined ? '' : `<p class="near">近い元の言葉：<q>${esc(l.near)}</q></p>`}</li>`).join('')}</ul>`
  return `<section><h2>${s.head}</h2>${table}${lines}</section>`
}

export function madeUpPage(m: MadeUp): string {
  const sections = sectionsOf(m)
  const beside = (head: string, from: From) => {
    const some = m.placed.filter(p => p.from === from)
    return some.length === 0 ? '' : `<details class="more"><summary>${head} ${some.length}件</summary><ul>${some.map(p => `<li><span>${esc(p.decision.text)}</span><q>${esc(p.quote ?? '')}</q></li>`).join('')}</ul></details>`
  }
  const stopped = m.placed.filter(p => p.from === 'none' && p.decision.aiStopped)
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>AI が決めた事：${esc(m.title)}</title><style>${kitText('acb-tokens.css')}\n${CSS}</style></head><body><main><h1>${esc(m.title)}：AI が決めた事</h1>
<p>${sections.length === 0 ? '元の言葉が見つからない物は、ありませんでした。' : `元の言葉が見つからなかった物です。${sections.some(x => x.lines.some(l => l.near !== undefined)) ? '近い言葉があった物は、下に並べています。' : ''}違う物があれば、作った AI に言葉で伝えてください。`}</p>
${sections.map(sectionHtml).join('')}
${beside('元の言葉があった物', 'source')}${beside('元の言葉から、数や相手を言い換えた物', 'reworded')}${beside('報告で伝えてある物', 'told')}${stopped.length === 0 ? '' : `<details class="more"><summary>AI が止まった時の知らせ ${stopped.length}件</summary><ul>${stopped.map(p => `<li><span>${esc(p.decision.text)}</span><span></span></li>`).join('')}</ul></details>`}
<p class="note end">元の言葉は AI が探しました。手順の文と計算から挙げるのは、大事な順に${MOST_WRITTEN}つまでです。ふだんの操作をだれがするかは、流れの図で見られます。</p></main></body></html>`
}
