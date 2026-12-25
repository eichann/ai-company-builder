// The headings' values off the page a run ended on, for the reading task and the writing task alike: a second closed AI only
// points at them, the app reads them from its own copy of the page (shared/browser-point.ts). Nothing pointed at, the run
// stopped meanwhile or this step failing costs only the values, never the run. What was not read is looked for once more
// (12/25: a number stood on the page, one step gave nothing, and nobody was told), and why is logged as a fixed word.
// A site may show its number only on the page right after a send, gone by the time the run ends: the words of the page after
// its last send are kept too (`createSentPages`) and read by themselves. A wrong number is worse than none: what stood on a
// page before that send is not taken from it, and a value two pages say differently is not chosen between.
import { BROWSER_BROWSE_LIMITS as L, type BrowserBrowseSurface } from '../../../shared/browser-browse'
import { carriedText } from '../../../shared/browser-carried'
import type { WorkReceipt } from '../../../shared/browser-frame-writes'
import { pointMaterial, pointPage, readPointed, said, type PointItem, type PointPage, type PointValue, type Pointed } from '../../../shared/browser-point'
import { logCode, logId, safeLog, type SafeLog } from '../../app-log'
import type { PreviewOperator, PreviewOperatorCli } from './preview'

/** Kept free at the end of a run's time, so reading its values never costs the run itself. */
const VALUES_MARGIN_MS = 5_000

/**
 * Why a look at the page gave no value for a label: the server did not let the run go on, the page's words could not be read,
 * no time left, the pointing AI ran out of its time or failed, its answer was not in its form, it was not sure (or what it
 * pointed at was not on the page), two pages of the run said it differently, or the run was stopped.
 */
type NotRead = 'not-renewed' | 'no-page' | 'no-time' | 'timeout' | 'failed' | 'bad-answer' | 'unsure' | 'differs' | 'stopped'
/** Nothing changes by looking again. */
const FINAL: readonly NotRead[] = ['no-time', 'stopped']

const UNREAD: Pointed = { value: { kind: 'unsure' }, line: null }

/** So many different pages before the last send's are held to compare with; past it the page after a send is not used. */
const MAX_EARLIER_PAGES = 8
/** A page that cannot answer now (it may wait for the very send that is held) is not waited for. */
const PAGE_WORDS_MS = 1_000

/** The page right after the run's last send, and every page seen before that send. */
export interface AfterLastSend { page: PointPage; earlier: readonly PointPage[] }
/** The words of the pages around a run's sends, in this run's memory only (never a file, never the log). */
export interface SentPages {
  /** The page as it is now, a send of it held and not gone yet. */
  before(): Promise<void>
  /** The page as it is now, right after a send the site took and before the AI acts on it again. */
  keep(): Promise<void>
  /** Null when there is none, or when what stood before the last send is not known whole. */
  last(): AfterLastSend | null
}
/** `words()` itself is bounded (a page too long gives null) and reads the run's own site only. */
export function createSentPages(win: Pick<BrowserBrowseSurface, 'words' | 'signingIn'>): SentPages {
  const earlier = new Map<string, PointPage>()
  let last: PointPage | null = null
  let known = true
  const read = async (): Promise<PointPage | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const seen = await Promise.race([win.words?.().catch(() => null), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), PAGE_WORDS_MS) })])
    clearTimeout(timer)
    return seen && !win.signingIn?.() ? pointPage(seen) : null
  }
  const stood = (page: PointPage) => { earlier.set(JSON.stringify(page), page) }
  return {
    async before() {
      const page = await read()
      if (page) stood(page)
      if (last) stood(last)
      // Not known whole (cut short, too many): a number that stood there could pass for a new one.
      if (!page || page.truncated || earlier.size > MAX_EARLIER_PAGES) known = false
    },
    async keep() { last = await read() },
    last: () => (last && known && earlier.size > 0 ? { page: last, earlier: [...earlier.values()] } : null),
  }
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The value stands somewhere on the page, however a number's commas or a date's marks are drawn. */
function standsOn(page: PointPage, value: PointValue): boolean {
  if (value.kind === 'unsure') return false
  const text = page.lines.map(l => l.text).join('\n')
  if (value.kind === 'number') return new RegExp(`(?<![\\p{N}.])${escaped(String(Math.abs(value.value)))}(?![\\p{N}]|\\.\\p{N})`, 'u').test(text.replace(/(\d),(?=\d{3})/g, '$1'))
  if (value.kind === 'date') {
    const [y, m, d] = value.value.split('-').map(Number)
    return new RegExp(`(?<!\\d)${y}\\D{1,3}0?${m}\\D{1,3}0?${d}(?!\\d)`).test(text)
  }
  return new RegExp(`(?<![A-Za-z0-9_-])${escaped(value.value)}(?![A-Za-z0-9_-])`).test(text)
}

type Read = { label: string; read: Pointed }
/**
 * One value under one heading: the number the site answered to a write and the one read off its page. The same value goes on
 * once, as the answer's; two that differ, neither (an answer may name an earlier thing, and so may a page).
 */
export function oneValuePerLabel(receipts: readonly WorkReceipt[], seen: readonly Read[]): { receipts: WorkReceipt[]; seen: Read[] } {
  const key = (label: string) => said(label)
  const texts = (label: string) => receipts.filter(r => key(r.label) === key(label)).map(r => said(r.value))
  const differs = new Set<string>()
  const left = seen.flatMap((s): Read[] => {
    const answered = texts(s.label)
    const text = carriedText(s.read.value)?.text
    if (answered.length === 0 || text === undefined) return [s]
    if (answered.includes(said(text))) return []
    differs.add(key(s.label))
    return [{ label: s.label, read: UNREAD }]
  })
  return { receipts: receipts.filter(r => !differs.has(key(r.label))), seen: left }
}

/** One answer per label, in their order (`unsure` where nothing was read). */
export async function readPageValues(o: {
  win: BrowserBrowseSurface
  task: string
  labels: readonly string[]
  /** The labels (by place) the operator said are not on the page it ended on: read off `sent` alone. */
  notHere?: readonly number[]
  sent?: Pick<SentPages, 'last'> | null
  operator: PreviewOperator
  cli: PreviewOperatorCli
  parentEnv: Readonly<Record<string, string | undefined>>
  signal: AbortSignal
  /** The server lets the run go on (its lease renewed), asked before the page is read. */
  renew: () => Promise<boolean>
  current: () => boolean
  timeLeft: () => number
  runId: string
  log?: Pick<SafeLog, 'info'>
}): Promise<Pointed[]> {
  const out = o.labels.map(() => UNREAD)
  if (o.labels.length === 0 || !o.win.words) return out
  const words = o.win.words.bind(o.win)
  const timeLeft = () => o.timeLeft() - VALUES_MARGIN_MS
  /** The page the AI was last asked about. */
  let asked = ''
  const pageNow = async () => {
    const seen = await words().catch(() => null)
    return seen ? pointPage(seen) : null
  }

  /** The AI asked once where these labels' answers stand on this page; the app reads them there. */
  const ask = async (page: PointPage, at: readonly number[]): Promise<Pointed[] | NotRead> => {
    if (page.lines.length === 0) return 'no-page'
    const left = timeLeft()
    if (left <= 0) return 'no-time'
    const items = at.map((i): PointItem => ({ label: o.labels[i], kind: 'any' }))
    const step = await o.operator.step({
      cli: o.cli, model: o.operator.model, signal: o.signal, timeoutMs: Math.min(L.roundMs, left), parentEnv: o.parentEnv, prompt: 'point', material: pointMaterial(o.task, items, page),
    }).catch(() => ({ ok: false as const, code: 'failed' as const }))
    if (!o.current()) return 'stopped'
    if (!step.ok) return step.code === 'timeout' ? 'timeout' : 'failed'
    return readPointed(step.text, items, page) ?? 'bad-answer'
  }
  const mayGoOn = async (): Promise<NotRead | null> => {
    if (timeLeft() <= 0) return 'no-time'
    if (!(await o.renew().catch(() => false))) return o.current() ? 'not-renewed' : 'stopped'
    return o.current() ? null : 'stopped'
  }
  const tell = (page: 'last' | 'after-send', look: number, why: NotRead, missing: number) =>
    (o.log ?? safeLog).info('[browser] values not read off the page', { run: logId(o.runId), page: logCode(page), look, why: logCode(why), missing })

  const here = o.labels.flatMap((_, i) => (o.notHere?.includes(i) ? [] : [i]))
  const missingHere = () => here.filter(i => out[i].value.kind === 'unsure')
  /** One look at the page the run ended on, for the labels still without a value; why any is left, or null. */
  const look = async (): Promise<NotRead | null> => {
    const no = await mayGoOn()
    if (no) return no
    const page = await pageNow()
    if (!o.current()) return 'stopped'
    if (!page) return 'no-page'
    asked = JSON.stringify(page)
    const at = missingHere()
    const read = await ask(page, at)
    if (typeof read === 'string') return read
    read.forEach((p, n) => { out[at[n]] = p })
    return missingHere().length === 0 ? null : 'unsure'
  }

  for (const n of here.length > 0 ? [1, 2] : []) {
    const why = await look()
    if (why === null) break
    tell('last', n, why, missingHere().length)
    if (n === 2 || FINAL.includes(why)) break
    // A page still drawing itself is a likely reason: it settles before the second look.
    await o.win.settled?.(o.signal).catch(() => {})
    // Not sure, and the page is the same: not asked about twice (a second look is no second chance to guess).
    if (why === 'unsure' && (!o.current() || JSON.stringify(await pageNow()) === asked)) break
  }

  // The page right after the last send, for every label: one already read too, only then is a value said differently noticed.
  // What stood on a page before that send is of something earlier (a page not changed yet, 「前回の番号」 on an error): not taken.
  const all = o.labels.map((_, i) => i)
  const differs = new Set<number>()
  const after = o.sent?.last() ?? null
  // The page it ended on is that very page: read above, and what the operator said is not there is not asked again.
  if (after && JSON.stringify(after.page) !== (asked || JSON.stringify(await pageNow()))) {
    for (const n of [1, 2]) {
      const read = await mayGoOn() ?? await ask(after.page, all)
      if (typeof read !== 'string') {
        read.forEach((p, i) => {
          if (p.value.kind === 'unsure' || after.earlier.some(page => standsOn(page, p.value))) return
          if (out[i].value.kind === 'unsure') out[i] = p
          else if (JSON.stringify(out[i].value) !== JSON.stringify(p.value)) differs.add(i)
        })
        break
      }
      tell('after-send', n, read, all.length)
      if (FINAL.includes(read)) break
    }
  }
  if (differs.size > 0) tell('after-send', 1, 'differs', differs.size)
  // Stopped meanwhile: nothing of it is used, as before.
  return o.current() ? out.map((p, i) => (differs.has(i) ? UNREAD : p)) : o.labels.map(() => UNREAD)
}
