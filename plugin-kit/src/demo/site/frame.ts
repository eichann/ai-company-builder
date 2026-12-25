/**
 * Inside a sample page of the demo (the kit's part, not the page's): enters, chooses, points at and presses what the
 * window beside ACB (window.ts) asks, one thing at a time, and hands the page's send to it instead of the network
 * (the demo's policy refuses every request anyway). Talks only to its parent.
 */
type Ask =
  | { id: number; kind: 'enter' } | { id: number; kind: 'submit' }
  | { id: number; kind: 'fill'; name: string; value: string; slow: boolean }
  | { id: number; kind: 'read'; name: string } | { id: number; kind: 'answer'; number: string }

const say = (m: Record<string, unknown>) => parent.postMessage({ type: 'acb-demo-site-frame', ...m }, '*')
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
let answered: ((number: string) => void) | null = null

window.fetch = (path, init) => new Promise(resolve => {
  answered = number => resolve(new Response(JSON.stringify({ id: number }), { status: 201 }))
  say({ kind: 'send', method: init?.method ?? 'GET', path: String(path), body: String(init?.body ?? '') })
})
/** The entrance's button would go to the site's first page: here the window opens it. */
document.addEventListener('click', e => {
  if (e.target instanceof Element && e.target.closest('#enter')) { e.preventDefault(); e.stopImmediatePropagation() }
}, true)

function point(el: Element | null | undefined): el is HTMLElement {
  for (const old of Array.from(document.querySelectorAll<HTMLElement>('[data-pointed]'))) { old.removeAttribute('data-pointed'); old.style.outline = '' }
  if (!(el instanceof HTMLElement)) return false
  el.setAttribute('data-pointed', '')
  Object.assign(el.style, { outline: '3px solid #f5a524', outlineOffset: '2px' })
  el.scrollIntoView({ block: 'nearest' })
  return true
}
async function fill(name: string, value: string, slow: boolean): Promise<boolean> {
  const f = document.getElementsByName(name)[0]
  if (!point(f)) return false
  const typed = f instanceof HTMLTextAreaElement || (f instanceof HTMLInputElement && f.type === 'text')
  if (!typed && !(f instanceof HTMLInputElement) && !(f instanceof HTMLSelectElement)) return false
  // A long text grows in bigger pieces: no field takes much over half a second.
  const step = Math.max(1, Math.ceil(value.length / 15))
  if (typed && slow) for (let i = step; i < value.length; i += step) { f.value = value.slice(0, i); await sleep(40) }
  f.value = value
  return f.value === value.replace(/\r\n?/g, '\n')
}
async function done(ask: Ask): Promise<boolean> {
  if (ask.kind === 'enter') return point(document.getElementById('enter'))
  if (ask.kind === 'fill') return fill(ask.name, ask.value, ask.slow)
  if (ask.kind === 'read') return point(document.querySelector(`[data-shows="${CSS.escape(ask.name)}"]`)?.parentElement)
  if (ask.kind === 'submit') {
    const b = document.querySelector<HTMLButtonElement>('button[type=submit]')
    if (!point(b)) return false
    // The frame may not submit forms (its sandbox): a click would stop before the page hears of it, so the page is told itself.
    return !b.form?.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: b }))
  }
  answered?.(ask.number)
  for (let i = 0; i < 60 && document.getElementById('f'); i++) await sleep(50)
  return !document.getElementById('f')
}
addEventListener('message', e => {
  const m = e.data as (Ask & { type?: string }) | null
  if (e.source !== parent || m?.type !== 'acb-demo-site') return
  void done(m).then(ok => say({ kind: 'did', id: m.id, ok }))
})
addEventListener('load', () => say({ kind: 'ready' }))
