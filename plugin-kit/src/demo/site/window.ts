/**
 * The window beside ACB in which a demo's site step plays (play.ts): the sample page in a closed frame, what the AI does
 * there line by line, and ACB's stop before a send the person presses (`confirm: person`). It runs in the exported demo
 * next to the app's page, which does not know of it: the step is read off the guide (`#step-count`), as `play.ts` and
 * `beside.ts` of the kit read it.
 *
 * - What the page was made from is always on view, folded or not: imagined from the hearing, or made from what someone
 *   showed. It is never the real site, and says so.
 * - ［次へ］ on a step not finished yet finishes it first (the entering at once, the person's press made for the viewer,
 *   as the guide does with every press) and then goes on: no press is added.
 * - What the page sends is compared with what the step says it sends; any other send, or a page that does not answer,
 *   stops the step and says so (`data-acb-demo-site="ng"`, which `export-demo` refuses).
 */
import type { SitePlay, SitePlayPage } from './play'

const LOOK = `html[data-site-window="shown"] .demo-acb { margin-right: min(46vw, 620px); }
#site-window { position: fixed; right: 8px; bottom: 8px; width: calc(min(46vw, 620px) - 16px); z-index: 2147482000; display: flex; flex-direction: column; overflow: hidden; border-radius: 12px; background: #fff; color: #1b2430; font-size: 13px; line-height: 1.6; box-shadow: 0 12px 40px rgb(0 0 0 / .25); border: 2px solid #2563eb; }
#site-window[data-from="hearing"] { border: 2px dashed #b45309; }
#site-window button { cursor: pointer; font: inherit; }
.site-head { padding: 8px 12px; background: #eff6ff; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; }
[data-from="hearing"] .site-head { background: #fef3c7; }
.site-mark { display: inline-block; padding: 1px 10px; border-radius: 999px; font-weight: 700; color: #fff; background: #2563eb; }
[data-from="hearing"] .site-mark { background: #b45309; }
.site-name { margin-left: 8px; font-weight: 700; }
.site-note { grid-column: 1 / -1; font-size: 12px; }
#site-fold { align-self: start; padding: 0; border: 0; background: transparent; color: #1d4ed8; text-decoration: underline; }
.site-body { flex: 1; min-height: 0; display: flex; flex-direction: column; position: relative; }
#site-window[data-folded="true"] { top: auto !important; }
#site-window[data-folded="true"] .site-body { display: none; }
.site-body iframe { flex: 1; min-height: 0; width: 100%; border: 0; background: #f6f6f4; pointer-events: none; }
#site-window[data-done="true"] iframe { pointer-events: auto; }
#site-log { max-height: 118px; overflow-y: auto; margin: 0; padding: 8px 12px; list-style: none; border-top: 1px solid #e2e8f0; color: #64748b; }
#site-log li:last-child { color: #1b2430; font-weight: 700; }
#site-log[data-state="ng"] li:last-child { color: #b91c1c; }
#site-card { margin: 0 12px 12px; padding: 12px; border-radius: 12px; border: 1px solid #cbd5e1; background: #fff; box-shadow: 0 -6px 24px rgb(0 0 0 / .16); }
#site-card h2 { margin: 0 0 6px; font-size: 14px; font-weight: 700; }
#site-card dl { margin: 0 0 8px; max-height: 30vh; overflow-y: auto; }
#site-card dl div { display: grid; grid-template-columns: 8em minmax(0, 1fr); gap: 8px; padding: 2px 0; }
#site-card dt { color: #64748b; }
#site-card dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
#site-press { margin: 8px 5px 5px; padding: 8px 20px; border: 0; border-radius: 8px; font-weight: 700; color: #fff; background: #b91c1c; outline: 3px solid #f5a524; outline-offset: 2px; }
@media (max-width: 860px) { html[data-site-window="shown"] .demo-acb { margin-right: 0; } #site-window { left: 8px; width: auto; top: 38vh !important; } #site-window[data-folded="true"] { top: auto !important; } }`

/** How long the page may take to answer one thing. */
const ANSWER_MS = 10_000
const plays = JSON.parse(document.getElementById('acb-demo-sites')!.textContent!) as Record<string, SitePlay>
const root = document.documentElement
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string>, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) el.setAttribute(k, v)
  el.append(...children)
  return el
}
type FromFrame = { type?: string; kind?: string; id?: number; ok?: boolean; method?: string; path?: string; body?: string }
type SendPage = Extract<SitePlayPage, { kind: 'send' }>

class Stop extends Error {}
const same = (a: Record<string, string>, b: Record<string, string>) => {
  const keys = Object.keys(a)
  // A text area's line breaks are compared as line breaks, whichever way they are written.
  return keys.length === Object.keys(b).length && keys.every(k => Object.prototype.hasOwnProperty.call(b, k) && a[k].replace(/\r\n?/g, '\n') === b[k].replace(/\r\n?/g, '\n'))
}

class SiteRun {
  state: 'working' | 'press' | 'done' | 'ng' = 'working'
  finishing = false
  readonly ended: Promise<void>
  private live = true
  private asked = 0
  private url = ''
  private heard = new Set<(m: FromFrame) => void>()
  private readonly frame = make('iframe', { sandbox: 'allow-scripts', tabindex: '-1' })
  private readonly log = make('ol', { id: 'site-log', 'aria-live': 'polite' })
  private readonly body = make('div', { class: 'site-body' }, this.frame, this.log)
  private readonly box: HTMLElement
  private pressCard: (() => void) | null = null
  private readonly listen = (e: MessageEvent) => {
    const m = e.data as FromFrame | null
    if (m?.type === 'acb-demo-site-frame' && e.source === this.frame.contentWindow) for (const h of [...this.heard]) h(m)
  }

  constructor(private readonly play: SitePlay) {
    const imagined = play.from === 'hearing'
    this.frame.title = `${play.label}（見本の画面）`
    const fold = make('button', { id: 'site-fold', type: 'button', 'aria-expanded': 'true' }, 'たたむ')
    this.box = make('aside', { id: 'site-window', 'data-from': play.from, 'data-folded': 'false', 'aria-label': `${play.label}の見本の画面` },
      make('div', { class: 'site-head' },
        make('div', {}, make('span', { class: 'site-mark' }, imagined ? '想像で作った画面' : '見せてもらった画面から'), make('span', { class: 'site-name' }, play.label)), fold,
        make('div', { class: 'site-note' }, `見本の画面です。本物のサイトではありません。${imagined ? '聞き取りだけで作ったので、本物とは違うことがあります。' : `見せてもらった操作の記録から作りました（この見本を使えるのは ${play.expires} まで）。`}中身は架空です。`)),
      this.body)
    fold.addEventListener('click', () => {
      const folded = this.box.dataset.folded !== 'true'
      this.box.dataset.folded = String(folded)
      fold.textContent = folded ? '開く' : 'たたむ'
      fold.setAttribute('aria-expanded', String(!folded))
      root.dataset.siteWindow = folded ? 'folded' : 'shown'
    })
    window.addEventListener('message', this.listen)
    document.body.append(this.box)
    root.dataset.siteWindow = 'shown'
    this.place()
    this.ended = this.go().catch((e: unknown) => {
      if (!this.live) return
      const why = e instanceof Stop ? e.message : '見本の画面を動かせませんでした'
      this.tell(`ここで止まりました：${why}`)
      this.log.dataset.state = 'ng'
      root.dataset.acbDemoSiteProblem = why
      this.state = 'ng'
    })
  }

  /** Below the guide's line, however high it is now. */
  place() { this.box.style.top = `${Math.round((document.querySelector('.demo-acb')?.getBoundingClientRect().top ?? 0) + 8)}px` }
  close() {
    this.live = false
    window.removeEventListener('message', this.listen)
    this.box.remove()
    URL.revokeObjectURL(this.url)
    delete root.dataset.siteWindow
    delete root.dataset.acbDemoSiteProblem
  }
  /** ［次へ］: the rest at once, the person's press made for the viewer. */
  finish() { this.finishing = true; this.pressCard?.() }

  private tell(text: string) { this.log.append(make('li', {}, text)); this.log.scrollTop = this.log.scrollHeight }
  private async pause(ms: number) {
    for (let t = 0; t < ms && !this.finishing; t += 50) await sleep(50)
    if (!this.live) throw new Stop('')
  }
  private hear<T>(pick: (m: FromFrame) => T | undefined, start: () => void, why: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const end = () => { clearTimeout(timer); this.heard.delete(on) }
      const on = (m: FromFrame) => { const v = pick(m); if (v !== undefined) { end(); resolve(v) } }
      const timer = setTimeout(() => { end(); reject(new Stop(why)) }, ANSWER_MS)
      this.heard.add(on)
      start()
    })
  }
  private async open(html: string, title: string) {
    await this.hear(m => (m.kind === 'ready' ? true : undefined), () => {
      URL.revokeObjectURL(this.url)
      this.url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
      this.frame.src = this.url
    }, `「${title}」が開きません`)
  }
  private async ask(m: Record<string, unknown>, why: string) {
    const id = ++this.asked
    const ok = await this.hear(a => (a.kind === 'did' && a.id === id ? a.ok === true : undefined), () => this.frame.contentWindow?.postMessage({ type: 'acb-demo-site', id, ...m }, '*'), why)
    if (!ok) throw new Stop(why)
  }

  private async go() {
    if (this.play.signIn !== null) {
      await this.open(this.play.signIn, this.play.label)
      this.tell('会社の共通ログインの入口から入ります（見本なので、パスワードは入れません）')
      await this.ask({ kind: 'enter' }, '入口のボタンがありません')
      await this.pause(900)
    }
    for (const page of this.play.pages) {
      await this.open(page.html, page.title)
      this.tell(`「${page.title}」を開きました`)
      await this.pause(500)
      if (page.kind === 'read') {
        for (const r of page.reads) {
          await this.ask({ kind: 'read', name: r.name }, `「${r.label}」が画面にありません`)
          this.tell(`「${r.label}」は「${r.value}」と読みました`)
          await this.pause(700)
        }
      } else await this.send(page)
    }
    this.box.dataset.done = 'true'
    this.state = 'done'
  }
  private async send(page: SendPage) {
    for (const f of page.fills) {
      this.tell(`「${f.label}」に「${f.value}」を${f.kind === 'select' ? '選んでいます' : '入れています'}`)
      await this.ask({ kind: 'fill', name: f.name, value: f.value, slow: !this.finishing }, `「${f.label}」に「${f.value}」が入りません`)
      await this.pause(150)
    }
    this.tell(`サイトの［${page.submit.label}］を押します`)
    await this.pause(400)
    const sent = await this.hear(m => (m.kind === 'send' ? m : undefined), () => { void this.ask({ kind: 'submit' }, '').catch(() => {}) }, `［${page.submit.label}］を押しても、何も送られません`)
    const pairs = [...new URLSearchParams(sent.body ?? '')]
    const fields = Object.fromEntries(pairs)
    if (sent.method !== page.submit.method || sent.path !== page.submit.path || pairs.length !== Object.keys(fields).length || !same(page.sent, fields)) throw new Stop(`「${page.title}」から、台本と違う中身が送られようとしました`)
    if (page.card) await this.personPresses(page.card)
    await this.ask({ kind: 'answer', number: page.number }, '送った後の画面が出ません')
    this.tell(`見本のサイトに送りました${page.number ? `（番号：${page.number}）` : ''}`)
    await this.pause(900)
  }
  /** ACB's stop before the send: the content under its headings, and the one button the person presses. */
  private async personPresses(card: NonNullable<SendPage['card']>) {
    this.tell(`ACB が、送る前に止めました。中身を確かめて［${card.button}］を押すまで、送りません`)
    const press = make('button', { id: 'site-press', type: 'button' }, card.button)
    const box = make('section', { id: 'site-card', 'aria-label': 'ACB の送る前の確かめ（見本）' },
      make('h2', {}, 'ACB の送る前の確かめ（見本）'),
      make('dl', {}, ...card.lines.map(l => make('div', {}, make('dt', {}, l.heading), make('dd', {}, l.value === '' ? '（空のまま）' : l.value)))),
      ...(card.fixed > 0 ? [make('p', { class: 'site-note' }, `ほかに、いつも同じ項目が ${card.fixed} つあります`)] : []), press)
    this.log.before(box)
    this.state = 'press'
    if (!this.finishing) await new Promise<void>(resolve => { this.pressCard = resolve; press.addEventListener('click', () => resolve()) })
    this.pressCard = null
    this.state = 'working'
    box.remove()
    if (!this.live) throw new Stop('')
    this.tell(`［${card.button}］が押されました`)
  }
}

let at = -1
let run: SiteRun | null = null
/** Follow the guide: its step's play open, any other closed. What the step is doing is on the page for the kit's trial. */
function follow() {
  const ended = document.getElementById('check')?.textContent === 'デモはここまでです'
  const now = Number.parseInt(document.getElementById('step-count')?.textContent ?? '', 10) - 1
  if (Number.isNaN(now)) return
  const want = ended ? -2 : now
  if (want !== at) {
    at = want
    run?.close()
    run = plays[want] ? new SiteRun(plays[want]) : null
  }
  run?.place()
  root.dataset.acbDemoSite = run?.state ?? 'none'
  root.dataset.acbDemoSiteStep = String(at)
}
let passing = false
document.addEventListener('click', e => {
  if (passing || !(e.target instanceof Element) || !e.target.closest('#next')) return
  follow()
  const mine = run
  if (!mine || mine.state === 'done' || mine.state === 'ng') return
  e.preventDefault()
  e.stopImmediatePropagation()
  if (mine.finishing) return
  mine.finish()
  void mine.ended.then(() => sleep(900)).then(() => {
    if (run !== mine || mine.state !== 'done') return
    passing = true
    document.getElementById('next')?.click()
    passing = false
  })
}, true)
document.head.append(make('style', {}, LOOK))
setInterval(follow, 100)
