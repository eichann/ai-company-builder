/**
 * A stand-in for the site the fifty rows go into, and for the window its page is in: it keeps what it was sent apart from
 * what it took. It refuses a row without a day and a thing it does not offer, and it takes everything else — the same row
 * twice, and a name two people have — as many sites do: what must not go in twice is for the app to know.
 */
import { readBrowserPageSnapshot, type BrowserBrowseSurface } from '../../shared/browser-browse'
import { PARTS, type Fifty, type FiftyShape, type Values } from './data'

type Hooks = Parameters<BrowserBrowseSurface['enter']>[1]
const SEND = 1
const MORE = 2
const FIELD = 10

export function fiftySite(shape: FiftyShape, fifty: Fifty, page: { host: string; path: string; submit: string; done: string; more: string }) {
  const rows: Values[] = fifty.there.map(v => ({ ...v }))
  const sends: Values[] = []
  const took: Values[] = []
  /** Every send as the lists' harness reads it. */
  const raw: Array<{ path: string; body: string }> = []
  let fields: Record<string, string> = {}
  let text = ''
  let hooks: Hooks
  const take = (body: string): { status: number; body: string } => {
    const f = new URLSearchParams(body)
    const v = Object.fromEntries(PARTS.map(p => [p, f.get(shape.parts[p].field) ?? ''])) as Values
    raw.push({ path: page.path, body })
    sends.push(v)
    if (v.no === '' || v.who === '' || v.day === '' || !shape.offered.includes(v.what)) return { status: 422, body: '{"error":"入力を確かめてください"}' }
    rows.push(v)
    took.push(v)
    return { status: 201, body: `{"id":${rows.length}}` }
  }
  const surface: BrowserBrowseSurface = {
    async enter(_stopped, work) { hooks = work; return true },
    async leave() { hooks = undefined },
    async snapshot() {
      return readBrowserPageSnapshot(JSON.stringify({
        address: `https://${page.host}${page.path}`, title: '登録', text, truncated: false,
        elements: [
          { ref: SEND, role: 'button', name: page.submit, logLabel: page.submit },
          ...(text === page.done ? [{ ref: MORE, role: 'button', name: page.more, logLabel: page.more }] : []),
          ...PARTS.map((p, i) => ({ ref: FIELD + i, role: 'textbox', name: shape.parts[p].label, value: fields[p] ?? '', logLabel: shape.parts[p].label })),
        ],
      }), page.host)
    },
    async act(action) {
      if (action.do === 'type' && action.ref !== undefined) fields[PARTS[action.ref - FIELD]] = action.text
      if (action.do !== 'click' || !('ref' in action)) return { outcome: 'ok' }
      if (action.ref === MORE) { fields = {}; text = '' }
      if (action.ref === SEND && hooks) {
        const body = new URLSearchParams(PARTS.map(p => [shape.parts[p].field, fields[p] ?? ''])).toString()
        const answer = await hooks.holdWrite({
          method: 'POST', url: `https://${page.host}${page.path}`, contentType: 'application/x-www-form-urlencoded', body: { kind: 'text', text: body },
          async send(steps) {
            if (!(await steps.ready())) return { sent: false, stage: 'ready' }
            if (!steps.beforeSend()) return { sent: false, stage: 'before-send' }
            const a = take(body)
            return { sent: true, answer: { ...a, headers: [], bytes: new TextEncoder().encode(a.body) } }
          },
        })
        text = answer.kind === 'fulfill' && answer.status < 400 ? page.done : '登録できませんでした'
      }
      return { outcome: 'ok' }
    },
    async settled() {},
    pageClean: () => true,
    closed: () => false,
  }
  /** As much of the app's window as the lists' harness opens (browser-window-harness/rows-list.ts). */
  const shell = {
    open: () => ({
      browse: surface, async whenLoaded() {}, webContents: { async loadURL() { fields = {}; text = '' } },
      preview: { async read() { return { status: 404, body: '' } }, closed: () => false },
    }),
  }
  return { rows, sends, took, raw, shell }
}
