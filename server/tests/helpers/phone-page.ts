/**
 * The phone page (server/src/phone/phone.js) run under plain Node: a very small stand-in for the browser's DOM, enough for
 * the page to draw and be pressed (no HTML is ever parsed), and its `fetch` handed to the caller — canned answers
 * (phone.test.ts) or the real server's routes (approvals.test.ts: what the page draws from what the server answers).
 */
import { readFileSync } from 'fs'
import { join } from 'path'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

export const PHONE_PAGE_JS = readFileSync(join(__dirname, '../../src/phone/phone.js'), 'utf8')

/** One element of the stand-in DOM. */
export class FakeEl {
  children: FakeEl[] = []
  parent: FakeEl | null = null
  textContent = ''
  className = ''
  hidden = false
  disabled = false
  value = ''
  type = ''
  rows = 0
  maxLength = 0
  placeholder = ''
  attrs: Record<string, string> = {}
  listeners: Record<string, Array<(e: unknown) => unknown>> = {}
  constructor(public tag: string, public id = '') {}
  get childElementCount() { return this.children.length }
  get lastChild() { return this.children[this.children.length - 1] ?? null }
  append(...xs: Array<FakeEl | string>) { for (const x of xs) { const c = typeof x === 'string' ? Object.assign(new FakeEl('#text'), { textContent: x }) : x; c.parent = this; this.children.push(c) } }
  replaceChildren(...xs: FakeEl[]) { this.children = []; this.append(...xs) }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this) }
  after(x: FakeEl) { const p = this.parent!; x.remove(); p.children.splice(p.children.indexOf(this) + 1, 0, x); x.parent = p }
  setAttribute(k: string, v: string) { this.attrs[k] = v }
  addEventListener(k: string, f: (e: unknown) => unknown) { (this.listeners[k] ??= []).push(f) }
  querySelector() { return null }
  reset() {}
  text(): string { return this.textContent + this.children.map(c => c.text()).join('') }
  all(): FakeEl[] { return [this, ...this.children.flatMap(c => c.all())] }
  async click() { for (const f of this.listeners.click ?? []) await f({}) }
}

export interface PhoneCall { path: string; method: string; body: Json; credentials: string; headers: Record<string, string> }

/** Runs the page once; `fetch` answers each of its requests (`status` and the JSON body). */
export async function runPhonePage(fetch: (call: PhoneCall) => Promise<{ status: number; json: Json }>) {
  const ids: Record<string, FakeEl> = {}
  for (const id of ['notice', 'company', 'ask', 'reload', 'works', 'checks', 'approvals', 'words', 'done-when', 'due', 'ask-start', 'ask-submit', 'ask-section', 'checks-section', 'approvals-section']) ids[id] = new FakeEl('x', id)
  // The page's order (index.html): the notice, the form to ask for work, the works, the checks, the requests to approve.
  const main = new FakeEl('main')
  main.append(ids.notice, ids['ask-section'], ids['checks-section'], ids['approvals-section'])
  const calls: PhoneCall[] = []
  const document = { getElementById: (id: string) => ids[id], createElement: (t: string) => new FakeEl(t), createTextNode: (t: string) => Object.assign(new FakeEl('#text'), { textContent: t }) }
  const window = {
    crypto: { getRandomValues: (a: Uint8Array) => a },
    location: { href: '' },
    confirm: () => true,
    fetch: async (path: string, init: { method?: string; body?: string; credentials: string; headers?: Record<string, string> }) => {
      const call: PhoneCall = { path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null, credentials: init.credentials, headers: init.headers ?? {} }
      calls.push(call)
      const r = await fetch(call)
      return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.json }
    },
  }
  new Function('document', 'window', PHONE_PAGE_JS)(document, window)
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await new Promise(r => setTimeout(r, 10))
  return { ids, calls, main }
}

/** Opens the first request's card (［中身を見て決める］) and answers what a member then sees and may press. */
export async function openFirstApproval(ids: Record<string, FakeEl>) {
  const li = ids.approvals.children[0]
  await li.all().find(e => e.tag === 'button' && e.textContent === '中身を見て決める')!.click()
  for (let i = 0; i < 20; i++) await Promise.resolve()
  return { li, reason: li.all().find(e => e.tag === 'textarea') ?? null, buttons: li.all().filter(e => e.tag === 'button').map(e => e.textContent) }
}
