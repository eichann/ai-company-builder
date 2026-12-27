/**
 * `acb-kit browser try`: a business plugin's browser step run once against the site sample, in Chromium (Playwright), with
 * the core's own rules deciding each send (browser design 12-22 §4-4). Nothing leaves this computer: every request to
 * another host is refused, and the sample's host is answered by the kit.
 *
 * What is the same as the app: the Skill's `browser.yaml` read by the core, the write target a send fits
 * (`browserFrameMismatch`), a bound field holding the value promised under its heading, a target the person sends
 * (`confirm: person`) carrying only fields the card can explain and sent only after the press. What is not: the window's
 * own guards (Electron's), the server's permit (decided here with the same rules), the operator (the sample's values are
 * filled in the page's order — no AI). A page that is only read is opened and what it shows is told; nothing is sent there.
 */
import { chromium, type Browser, type Route } from '@playwright/test'
import { browserFrameMismatch, browserNeverReadFits } from '../../../shared/core/browser-frame-match'
import { browserPromiseImplicitField } from '../../../shared/core/browser-run-promise'
import { browserConfirmUnexplained, parseBrowserSkillDeclaration, type BrowserSkillWrite } from '../../../shared/core/browser-skill'
import { buildReplica, heldCard, NO_CARD, pageFills, replicaPageProblem, valueFinder } from './replica'
import { siteExpired, type SitePage, type SiteSendPage, type SiteShape, type SiteValues } from './site'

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
  /** What was read on the pages that are only read, in order. */
  reads: Array<{ page: string; lines: Array<{ heading: string; value: string }> }>
  /** Requests to anywhere but the sample's host: refused (counted). */
  outside: number
  /** What the sample cannot show (`buildReplica`'s `notYet`): `ok` is false while any is here. */
  notYet: string[]
}

export interface TryInput {
  site: SiteShape
  /** Null: the sample has no `browser.yaml` (every page is only read). */
  skillText: string | null
  /** The values by heading (a `bind` label, a `show` heading or the field's own label; a table's rows under its own). */
  values: SiteValues
  /** Press 「申請する」 on a card (false: the card is shown, nothing is sent). */
  press: boolean
  today: string
  /** Tests only: run in the page once it is open (to show that a request elsewhere is refused). */
  onPage?: (tab: import('@playwright/test').Page) => Promise<void>
}

const formFields = (body: string): Map<string, string> => {
  const out = new Map<string, string>()
  for (const [k, v] of new URLSearchParams(body)) out.set(k, v)
  return out
}

/** The kit's own answer to a send of a target: what the permit would decide, then the sample's answer. */
function decide(frame: BrowserSkillWrite, idx: number, sent: Map<string, string>, values: SiteValues, press: boolean, card: (c: TryCard) => void, page: SiteSendPage): { send: boolean; why: string } {
  const find = valueFinder(values)
  for (const [field, label] of Object.entries(frame.bind ?? {})) {
    const promised = find(label)
    // The app asks the person once here; the sample is stricter and stops, so the values file is completed instead.
    if (promised === undefined) return { send: false, why: `「${label}」の値が値のファイルにありません（本物のアプリでは人に一度聞きます。見本では送りません）。` }
    if (sent.get(field) !== promised) return { send: false, why: `「${label}」が約束した値と違います（送りません）。` }
  }
  if (frame.confirm !== 'person') return { send: true, why: `書き込み先 ${idx} に合いました。` }
  const unexplained = browserConfirmUnexplained(frame, [...sent.keys()], browserPromiseImplicitField)
  if (unexplained.length > 0) return { send: false, why: `説明できない項目（${unexplained.join('・')}）があるので、聞かずに送りません。` }
  // The button as the person's card names it (the frame's `button`, else the app's default), never a fixed 「申請する」.
  const held = heldCard(frame, sent, page)
  if (held === null) return { send: false, why: NO_CARD }
  const { lines, fixed, button } = held
  card({ page: page.title, lines, fixed })
  return press ? { send: true, why: `［${button}］を押した形で、見本に送りました。` } : { send: false, why: `［${button}］を押していないので、送っていません。` }
}

export async function tryBrowserStep(input: TryInput): Promise<TryResult> {
  const result: TryResult = { ok: true, log: [], cards: [], numbers: [], reads: [], outside: 0, notYet: [] }
  if (siteExpired(input.site, input.today)) return { ...result, ok: false, log: ['元の記録の期限が過ぎた見本なので、試せません（新しい記録から作り直してください）。'] }
  const built = buildReplica(input.site, input.skillText, input.values)
  if (!built.ok) return { ...result, ok: false, log: built.problems }
  const parsed = input.skillText === null ? null : parseBrowserSkillDeclaration(input.skillText)
  if (parsed && !parsed.ok) return { ...result, ok: false, log: ['browser.yaml を読めません。'] }
  const writes = parsed?.ok ? parsed.declaration.writes : []
  const neverRead = parsed?.ok ? parsed.declaration.neverRead : []
  for (const p of built.pages) {
    const problem = replicaPageProblem(p.html, input.site.host)
    if (problem) return { ...result, ok: false, log: [`${p.path}：${problem}`] }
  }
  result.notYet = built.notYet
  if (built.notYet.length > 0) result.ok = false
  const pages = new Map(built.pages.map(p => [p.path, p.html]))
  const used = new Map<number, number>()
  const decided = new Set<string>()
  let current: SitePage | null = null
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
        const never = neverRead.find(n => browserNeverReadFits(n, url.pathname + url.search))
        if (never !== undefined) {
          result.ok = false
          result.log.push(`${url.pathname}：browser.yaml で開かない決まりのページなので、開きません。`)
          await route.abort('blockedbyclient')
          return
        }
        const html = pages.get(url.pathname)
        if (html === undefined) { await route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', body: '見本に無いページです。' }); return }
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
        return
      }
      const sent = formFields(req.postData() ?? '')
      // The page the run is on (two pages may send to one address): its own send only.
      const page = current?.kind === 'send' && current.submit.path === url.pathname && current.submit.method === req.method() ? current : undefined
      // The fields the app hands the permit: the target's fixed ones and `_method` whenever the body has one.
      const fitting = writes.findIndex(w => {
        const fields = Object.fromEntries([...Object.keys(w.fields), '_method'].filter(k => sent.has(k)).map(k => [k, sent.get(k) as string]))
        return browserFrameMismatch(w, { method: req.method(), path: url.pathname + (url.search ? url.search : ''), fields }) === null
      })
      if (fitting === -1 || !page) {
        result.ok = false
        result.log.push(`${req.method()} ${url.pathname}：browser.yaml のどの書き込み先にも合わないので、送りません。`)
        await route.abort('blockedbyclient')
        return
      }
      decided.add(page.path)
      if ((used.get(fitting) ?? 0) >= writes[fitting].max) {
        result.ok = false
        result.log.push(`「${page.title}」：書き込み先 ${fitting + 1} は ${writes[fitting].max} 回までなので、送りません。`)
        await route.abort('blockedbyclient')
        return
      }
      const d = decide(writes[fitting], fitting + 1, sent, input.values, input.press, c => result.cards.push(c), page)
      result.log.push(`「${page.title}」：${d.why}`)
      if (!d.send) { result.ok = false; await route.abort('blockedbyclient'); return }
      used.set(fitting, (used.get(fitting) ?? 0) + 1)
      const number = page.done.number ? page.done.number.replace('{n}', String(++n).padStart(4, '0')) : ''
      if (number) result.numbers.push(number)
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: number }) })
    })
    const tab = await context.newPage()
    await walk(tab)
  } catch {
    // A page that would not open (refused above, or the sample's own fault): told, never called working.
    result.ok = false
    result.log.push('見本のページを開けなかったので、ここで止めました。')
  } finally {
    await browser?.close()
  }
  return result

  async function walk(tab: import('@playwright/test').Page): Promise<void> {
    if (input.site.login === 'shared') {
      await tab.goto(`https://${host}/`)
      await tab.click('#enter')
      await tab.waitForURL(`https://${host}${input.site.pages[0].path}`, { timeout: 5000 })
      result.log.push('会社の共通ログインの入口（見本）から入りました。')
    }
    const frameOf = (p: SiteSendPage) => writes.find(w => browserFrameMismatch(w, { method: p.submit.method, path: p.submit.path, fields: { ...w.fields } }) === null)
    for (const p of input.site.pages) {
      current = p
      if (tab.url() !== `https://${host}${p.path}`) await tab.goto(`https://${host}${p.path}`)
      if (p.kind === 'read') {
        const lines: Array<{ heading: string; value: string }> = []
        for (const x of p.shows) {
          const given = valueFinder(input.values)(x.label)
          const value = !x.columns ? (await tab.textContent(`[data-shows="${x.name}"]`)) ?? '' : await tab.locator(`[data-shows="${x.name}"] tr`).evaluateAll(rows => rows.map(r => Array.from(r.children, c => c.textContent ?? '').join(' | ')).join('\n'))
          if (given === undefined) { result.ok = false; result.log.push(`「${p.title}」：「${x.label}」の値が値のファイルにありません。`) }
          else lines.push({ heading: x.label, value })
        }
        result.reads.push({ page: p.title, lines })
        result.log.push(`「${p.title}」：${lines.map(l => `${l.heading}は「${l.value}」`).join('、')} と読みました（何も送りません）。`)
        if (input.onPage) await input.onPage(tab)
        continue
      }
      for (const f of pageFills(p, frameOf(p), input.values)) {
        const sel = `[name="${f.name}"]`
        if (f.kind === 'select') await tab.selectOption(sel, f.value)
        else await tab.fill(sel, f.value)
      }
      const answered = tab.waitForResponse(r => new URL(r.url()).pathname === p.submit.path, { timeout: 5000 }).catch(() => null)
      await tab.click('button[type=submit]')
      const r = await answered
      if (r && r.ok()) await tab.waitForSelector('h1', { timeout: 5000 })
      if (!decided.has(p.path)) { result.ok = false; result.log.push(`「${p.title}」：送る操作が起きませんでした（見本の画面を確かめてください）。`) }
      if (input.onPage) await input.onPage(tab)
    }
  }
}
