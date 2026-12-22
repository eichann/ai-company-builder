/**
 * `acb-kit browser try`: a business plugin's browser step run once against the site sample, in Chromium (Playwright), with
 * the core's own rules deciding each send (browser design 12-22 §4-4). Nothing leaves this computer: every request to
 * another host is refused, and the sample's host is answered by the kit.
 *
 * What is the same as the app: the Skill's `browser.yaml` read by the core, the write target a send fits
 * (`browserFrameMismatch`), a bound field holding the value promised under its heading, a target the person sends
 * (`confirm: person`) carrying only fields the card can explain and sent only after the press. What is not: the window's
 * own guards (Electron's), the server's permit (decided here with the same rules), the operator (the sample's values are
 * filled in the page's order — no AI).
 */
import { chromium, type Browser, type Route } from '@playwright/test'
import { browserFrameMismatch } from '../../../shared/core/browser-frame-match'
import { browserPromiseImplicitField, browserPromiseLabelKey } from '../../../shared/core/browser-run-promise'
import { browserConfirmUnexplained, parseBrowserSkillDeclaration, type BrowserSkillWrite } from '../../../shared/core/browser-skill'
import { buildReplica } from './replica'
import { siteExpired, type SiteShape } from './site'

export interface TryCard {
  page: string
  /** What the person would see before pressing 「申請する」: each field under its heading, the fixed fields counted. */
  lines: Array<{ heading: string; value: string }>
  fixed: number
}
export interface TryResult {
  ok: boolean
  /** In order: what happened at each send and each refusal (plain words). */
  log: string[]
  cards: TryCard[]
  /** The numbers the sample answered (R-0001 …). */
  numbers: string[]
  /** Requests to anywhere but the sample's host: refused (counted). */
  outside: number
}

export interface TryInput {
  site: SiteShape
  skillText: string
  /** The values by heading (a `bind` label, a `show` heading or the field's own label). */
  values: Record<string, string>
  /** Press 「申請する」 on a card (false: the card is shown, nothing is sent). */
  press: boolean
  today: string
}

const formFields = (body: string): Map<string, string> => {
  const out = new Map<string, string>()
  for (const [k, v] of new URLSearchParams(body)) out.set(k, v)
  return out
}

/** The kit's own answer to a send of a target: what the permit would decide, then the sample's answer. */
function decide(frame: BrowserSkillWrite, idx: number, sent: Map<string, string>, values: Record<string, string>, press: boolean, card: (c: TryCard) => void, pageTitle: string): { send: boolean; why: string } {
  const byKey = new Map(Object.entries(values).map(([k, v]) => [browserPromiseLabelKey(k), v]))
  for (const [field, label] of Object.entries(frame.bind ?? {})) {
    const promised = byKey.get(browserPromiseLabelKey(label))
    if (promised === undefined) return { send: false, why: `「${label}」の値が約束にありません（送りません）。` }
    if (sent.get(field) !== promised) return { send: false, why: `「${label}」が約束した値と違います（送りません）。` }
  }
  if (frame.confirm !== 'person') return { send: true, why: `書き込み先 ${idx} に合いました。` }
  const unexplained = browserConfirmUnexplained(frame, [...sent.keys()], browserPromiseImplicitField)
  if (unexplained.length > 0) return { send: false, why: `説明できない項目（${unexplained.join('・')}）があるので、聞かずに送りません。` }
  const lines = [
    ...Object.entries(frame.bind ?? {}).map(([f, h]) => ({ heading: h, value: sent.get(f) ?? '' })),
    ...Object.entries(frame.show ?? {}).map(([f, h]) => ({ heading: h, value: sent.get(f) ?? '' })),
  ]
  card({ page: pageTitle, lines, fixed: Object.keys(frame.fields).length })
  return press ? { send: true, why: '［申請する］が押されたので送りました。' } : { send: false, why: '［申請する］を押していないので、送っていません。' }
}

export async function tryBrowserStep(input: TryInput): Promise<TryResult> {
  const result: TryResult = { ok: true, log: [], cards: [], numbers: [], outside: 0 }
  if (siteExpired(input.site, input.today)) return { ...result, ok: false, log: ['元の記録の期限が過ぎた見本なので、試せません（新しい記録から作り直してください）。'] }
  const built = buildReplica(input.site, input.skillText)
  if (!built.ok) return { ...result, ok: false, log: built.problems }
  const parsed = parseBrowserSkillDeclaration(input.skillText)
  if (!parsed.ok) return { ...result, ok: false, log: ['browser.yaml を読めません。'] }
  const writes = parsed.declaration.writes
  const pages = new Map(built.pages.map(p => [p.path, p.html]))
  const host = input.site.host
  let n = 0
  let browser: Browser | null = null
  try {
    browser = await chromium.launch()
    const context = await browser.newContext({ ignoreHTTPSErrors: true })
    await context.route('**/*', async (route: Route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.hostname !== host || url.protocol !== 'https:') { result.outside++; await route.abort('blockedbyclient'); return }
      if (req.method() === 'GET') {
        const html = pages.get(url.pathname)
        if (html === undefined) { await route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', body: '記録に無いページなので作っていません。' }); return }
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
        return
      }
      const sent = formFields(req.postData() ?? '')
      const page = input.site.pages.find(p => p.submit.path === url.pathname && p.submit.method === req.method())
      const fitting = writes.findIndex(w => {
        const fields = Object.fromEntries(Object.keys(w.fields).filter(k => sent.has(k)).map(k => [k, sent.get(k) as string]))
        return browserFrameMismatch(w, { method: req.method(), path: url.pathname + (url.search ? url.search : ''), fields }) === null
      })
      if (fitting === -1 || !page) {
        result.ok = false
        result.log.push(`${req.method()} ${url.pathname}：browser.yaml のどの書き込み先にも合わないので、送りません。`)
        await route.abort('blockedbyclient')
        return
      }
      const d = decide(writes[fitting], fitting + 1, sent, input.values, input.press, c => result.cards.push(c), page.title)
      result.log.push(`「${page.title}」：${d.why}`)
      if (!d.send) { result.ok = false; await route.abort('blockedbyclient'); return }
      const number = page.done.number ? page.done.number.replace('{n}', String(++n).padStart(4, '0')) : ''
      if (number) result.numbers.push(number)
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: number }) })
    })
    const tab = await context.newPage()
    if (input.site.login === 'shared') {
      await tab.goto(`https://${host}/`)
      await tab.click('#enter')
      await tab.waitForURL(`https://${host}${input.site.pages[0].path}`)
      result.log.push('会社の共通ログインの入口（見本）から入りました。')
    }
    const frameOf = (p: SiteShape['pages'][number]) => writes.find(w => browserFrameMismatch(w, { method: p.submit.method, path: p.submit.path, fields: { ...w.fields } }) === null)
    for (const p of input.site.pages) {
      if (tab.url() !== `https://${host}${p.path}`) await tab.goto(`https://${host}${p.path}`)
      const w = frameOf(p)
      const headingOf = (name: string) => w?.bind?.[name] ?? w?.show?.[name] ?? p.fields.find(f => f.name === name)?.label ?? name
      for (const f of p.fields) {
        if (f.kind === 'file') continue
        const value = input.values[headingOf(f.name)] ?? input.values[f.label]
        if (value === undefined) continue
        const sel = `[name="${f.name}"]`
        if (f.kind === 'select') await tab.selectOption(sel, value)
        else await tab.fill(sel, value)
      }
      const answered = tab.waitForResponse(r => new URL(r.url()).pathname === p.submit.path, { timeout: 5000 }).catch(() => null)
      await tab.click('button[type=submit]')
      const r = await answered
      if (r && r.ok()) await tab.waitForSelector('h1', { timeout: 5000 })
    }
  } finally {
    await browser?.close()
  }
  return result
}
