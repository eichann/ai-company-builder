/** The page of what the AI settled by itself: the lines nobody said, at once; everything else is a number to open. */
import { esc } from '../press-page'
import { kitText } from '../parts'
import { joined, type DecisionKind } from './decisions'
import { MOST_WRITTEN, type From, type Placed, type WrittenRule } from './find'

const BY_AI: Record<DecisionKind, string> = { money: '金額は AI が決めました', see: 'だれが見るかは AI が決めました', press: 'だれが押すかは AI が決めました', time: 'いつにするかは AI が決めました' }

const CSS = `*{box-sizing:border-box}body{margin:0;background:var(--color-bg);color:var(--color-text);font:15px/1.7 -apple-system,"Hiragino Sans","Yu Gothic UI","Noto Sans JP",sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px 48px}h1{font-size:20px;margin:0}p{margin:0}ul{margin:16px 0 0;padding:0;list-style:none}
.lines>li{border-top:1px solid var(--color-border);padding:10px 0}.by,.note{font-size:12px;color:var(--color-text-muted)}
summary{cursor:pointer}.lines summary{display:flex;justify-content:space-between;gap:16px;list-style:none}.lines summary::-webkit-details-marker{display:none}.lines summary>:last-child{flex:none;text-decoration:underline}.in{font-size:13px;color:var(--color-text-muted);padding-top:4px}
.more{border:1px solid var(--color-border);border-radius:8px;background:var(--color-surface);margin-top:8px;padding:8px 14px}
.more li{display:grid;grid-template-columns:1fr 1fr;gap:16px;border-top:1px solid var(--color-border);padding:8px 0;font-size:13px}.more q{color:var(--color-text-muted);white-space:pre-wrap}.end{margin-top:16px}`

export interface MadeUp { title: string; placed: readonly Placed[]; written: readonly WrittenRule[] }

/** What the page shows at once. */
export function shownLines(m: MadeUp): Array<{ text: string; by: string; details: string[] }> {
  const lines = joined(m.placed.filter(p => p.from === 'none' && !p.decision.aiStopped).map(p => p.decision)).map(l => ({ text: l.text, by: BY_AI[l.kind], details: l.details, time: l.kind === 'time' }))
  const written = m.written.map(w => ({ text: w.say, by: 'AI が決めました', details: [`手順や計算の文：${w.where}`], time: false }))
  return [...lines.filter(l => !l.time), ...written, ...lines.filter(l => l.time)].map(({ text, by, details }) => ({ text, by, details }))
}

export function madeUpPage(m: MadeUp): string {
  const lines = shownLines(m)
  const beside = (head: string, from: From) => {
    const some = m.placed.filter(p => p.from === from)
    return some.length === 0 ? '' : `<details class="more"><summary>${head} ${some.length}件</summary><ul>${some.map(p => `<li><span>${esc(p.decision.text)}</span><q>${esc(p.quote ?? '')}</q></li>`).join('')}</ul></details>`
  }
  const stopped = m.placed.filter(p => p.from === 'none' && p.decision.aiStopped)
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>AI が決めた事：${esc(m.title)}</title><style>${kitText('acb-tokens.css')}\n${CSS}</style></head><body><main><h1>${esc(m.title)}：AI が決めた事</h1>
<p>${lines.length === 0 ? '元の言葉が見つからない物は、ありませんでした。' : '元の言葉が見つからなかった物です。違う物があれば、作った AI に言葉で伝えてください。'}</p>
<ul class="lines">${lines.map(l => `<li><details><summary><span>${esc(l.text)} <span class="by">（${l.by}）</span></span><span class="by">くわしく</span></summary><div class="in">${l.details.map(d => `<p>${esc(d)}</p>`).join('')}</div></details></li>`).join('')}</ul>
${beside('元の言葉があった物', 'source')}${beside('元の言葉から、数や相手を言い換えた物', 'reworded')}${beside('報告で伝えてある物', 'told')}${stopped.length === 0 ? '' : `<details class="more"><summary>AI が止まった時の知らせ ${stopped.length}件</summary><ul>${stopped.map(p => `<li><span>${esc(p.decision.text)}</span><span></span></li>`).join('')}</ul></details>`}
<p class="note end">元の言葉は AI が探しました。手順の文と計算から挙げるのは、大事な順に${MOST_WRITTEN}つまでです。ふだんの操作をだれがするかは、流れの図で見られます。</p></main></body></html>`
}
