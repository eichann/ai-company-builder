// The values read off sites, held for the consultation that read them until it uses them (shared/browser-carried.ts): main's
// memory only, by member × company × consultation, for two hours — then deleted, not only refused. Numbers start at the app's start in milliseconds (far more than are ever read) and go up for every
// consultation alike, so one still written in an old chat never names another value, a restart or a sign-out included; without a consultation nothing is held or found.
import { CARRIED_MS, carriedText, withCarriedValues, type CalcAnswer, type CalcFrom, type CarriedValue, type OwnPlace, type SiteFrom } from '../../../shared/browser-carried'
import type { WorkAnswered } from '../../../shared/browser-frame-writes'
import { said, type Pointed } from '../../../shared/browser-point'
import { pressValueShowable } from '../../../shared/shown-value'
import type { BrowserWorkInput } from './work'
import { BROWSER_ONE_TIME_CODE_WORDS } from '../../../shared/browser-browse-script'
import { isOwnWordsFragment } from '../../../shared/own-words'
import { isSecretFieldName } from '../../../../shared/core/browser-recording'
import { secretIn } from '../../../../shared/core/secret-patterns'

export const CARRIED_LIMITS = Object.freeze({ ms: CARRIED_MS, perConversation: 200, conversations: 100 })
/** How often what is over is looked for: by the clock, so a PC that slept through it deletes on waking. */
const SWEEP_MS = 60_000

/** More headings of a secret than the shared rules know. Here alone: elsewhere those rules also hide a value from the person who checks it. */
const MORE_SECRET_WORDS_RE = /認証番号|予備コード|バックアップ ?コード|リカバリー? ?コード|セキュリティ ?コード|(?:backup|recovery|security)[-_ ]?codes?(?![a-z])|(?<![a-z])pin(?![a-z])/i
const namesSecret = (words: string) => isSecretFieldName(words) || BROWSER_ONE_TIME_CODE_WORDS.test(words) || MORE_SECRET_WORDS_RE.test(words.normalize('NFKC'))
/**
 * The words of a line that may be the value's heading: up to and in the value's own cell, the value itself (`R-PW-123`) and
 * the cells after it left out. A value not found as written: the whole line.
 */
function headingWords(line: string, value: string): string {
  const text = said(value)
  const cells = line.split(' | ')
  const own = cells.map(c => c.includes(text)).lastIndexOf(true)
  return own < 0 ? line : cells.slice(0, own + 1).join(' | ').split(text).join(' ')
}
/** A name and what it names, both within the value itself (a sentence, an address). */
const holdsSecret = (text: string) => [...text.normalize('NFKC').matchAll(/([^:=?&#、。\n]{1,60})[:=] ?[^\s:=]/g)].some(m => namesSecret(m[1]))
/** Named a secret by its heading (on its whole line or over it), by its line or within itself, or shaped like a key: never carried, to a record or to a site. */
const isSecret = (label: string, { line, over }: { line: string; over: readonly string[] }, text: string) =>
  namesSecret(label) || over.some(namesSecret) || namesSecret(headingWords(line, text)) || holdsSecret(text) || secretIn(text) !== null
/** Something on the line is a secret, though the value is not: the person is told of the value without it (it stays in the consultation's history). */
const lineHasSecret = ({ line, over, row = over }: { line: string; over: readonly string[]; row?: readonly string[] }) => row.some(namesSecret) || namesSecret(line) || secretIn(line) !== null
/** The AI's reading as the person sees it: its line between the nearest ones that say a number, or none of them. */
const shownLine = ({ around, numbers }: Pointed, line: string) => {
  const lines = [numbers?.before, line, numbers?.after].filter(l => typeof l === 'string')
  return lineHasSecret(around ?? { line, over: [] }) || lines.some(l => l !== line && lineHasSecret({ line: l, over: [] })) ? '' : lines.join(' … ')
}
/** One text written in two ways (width, spaces, brackets as outside text shows them) reads as one. */
const sameText = (text: string) => said(text).replace(/\s+/g, '')

export interface CarriedScope { userId: string; companyId: string; conversationId: string | null }

export interface CarriedClock {
  now?: () => number
  /** The first number given (tests); absent: the clock's. */
  first?: number
  /** Calls `fn` again and again; answers how to stop it. */
  every?: (fn: () => void, ms: number) => () => void
}

export function createCarriedValues({ now = Date.now, first = now(), every = (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return () => clearInterval(t) } }: CarriedClock = {}) {
  const held = new Map<string, CarriedValue[]>()
  const gone = new Set<{ at: number; fn: () => void }>()
  let stop: (() => void) | null = null
  const over = (at: number) => now() - at > CARRIED_LIMITS.ms
  const sweep = () => {
    for (const [k, values] of held) {
      const left = values.filter(v => !over(Date.parse(v.from.at)))
      if (left.length > 0) held.set(k, left)
      else held.delete(k)
    }
    for (const g of gone) if (over(g.at)) { gone.delete(g); g.fn() }
    if (held.size === 0 && gone.size === 0) { stop?.(); stop = null }
  }
  let next = first
  const add = (k: string, added: readonly CarriedValue[]) => {
    const mine = [...(held.get(k) ?? []), ...added].slice(-CARRIED_LIMITS.perConversation)
    held.delete(k)
    held.set(k, mine)
    while (held.size > CARRIED_LIMITS.conversations) held.delete(held.keys().next().value as string)
    if (held.size > 0) stop ??= every(sweep, SWEEP_MS)
  }
  const key = (s: CarriedScope) => (s.conversationId ? JSON.stringify([s.userId, s.companyId, s.conversationId]) : null)
  return {
    /** Keeps what was read under `labels`; answers the ones that can be carried, each with its number. */
    keep(scope: CarriedScope, site: string, labels: readonly string[], read: readonly Pointed[], own: ReadonlyArray<{ own: OwnPlace; asked?: CarriedValue['asked']; shown: (choice: string) => string }> = []): Array<CarriedValue<SiteFrom>> {
      const k = key(scope)
      if (k === null) return []
      const at = new Date(now()).toISOString()
      const added = read.flatMap((r, i): Array<CarriedValue<SiteFrom>> => {
        // A choice's id means something only to the record it was read for.
        const v = own[i] && r.value.kind === 'choice' ? { kind: 'choice' as const, text: r.value.value, shown: own[i].shown(r.value.value) } : carriedText(r.value)
        return v && r.line !== null && pressValueShowable(v.text) && !isSecret(labels[i], r.around ?? { line: r.line, over: [] }, v.text) ? [{ number: next++, label: labels[i], ...v, ...(own[i] ? { own: own[i].own, ...(own[i].asked ? { asked: own[i].asked } : {}) } : {}), ...(r.byAi ? { byAi: r.byAi } : {}), from: { site, at, line: r.byAi ? shownLine(r, r.line) : r.line } }] : []
      })
      add(k, added)
      return added
    },
    /** Keeps what a 業務の関数 answered (`answers`: the server's own, never the AI's words); each with its number. */
    keepAnswers(scope: CarriedScope, answers: readonly CalcAnswer[]): Array<CarriedValue<CalcFrom>> {
      const k = key(scope)
      if (k === null) return []
      const at = new Date(now()).toISOString()
      const added = answers.filter(a => !namesSecret(a.label) && !namesSecret(a.from.answer ?? '') && secretIn(a.text) === null).map(a => ({ number: next++, ...a, from: { ...a.from, at } }))
      add(k, added)
      return added
    },
    /** `fn` runs when what is kept now is deleted for its age: how another copy of it (the read card) goes at the same time. */
    whenGone(fn: () => void): void {
      gone.add({ at: now(), fn })
      stop ??= every(sweep, SWEEP_MS)
    },
    find(scope: CarriedScope, n: number): CarriedValue | null {
      const k = key(scope)
      const v = k === null ? undefined : held.get(k)?.find(x => x.number === n)
      return v && !over(Date.parse(v.from.at)) ? v : null
    },
    /** The latest identifier or other text read in this consultation that reads as `text` (a number or a date may be the same by chance), for one written out instead of named by its number. */
    findText(scope: CarriedScope, text: string): CarriedValue | null {
      const k = key(scope)
      return (k === null ? undefined : held.get(k)?.filter(x => (x.kind === 'code' || x.kind === 'text') && sameText(x.text) === sameText(text) && !over(Date.parse(x.from.at))).at(-1)) ?? null
    },
    /** Sign-out: nothing of the previous account stays. */
    clear(): void { held.clear(); gone.clear(); stop?.(); stop = null },
  }
}
export type CarriedValues = ReturnType<typeof createCarriedValues>

/** The write task with its references to read values replaced before anything of it starts; one written out in the AI's words, not the person's, keeps its source too. */
export const workWithCarried = (work: (input: BrowserWorkInput) => Promise<WorkAnswered>, carried: CarriedValues, userId: () => string | null) =>
  async (input: BrowserWorkInput): Promise<WorkAnswered> => {
    const scope = { userId: userId() ?? '', companyId: input.companyId, conversationId: input.conversationId }
    const r = withCarriedValues(input, n => carried.find(scope, n), text => (isOwnWordsFragment(text, input.ownWords) ? null : carried.findText(scope, text)))
    return 'refused' in r ? { words: r.refused, notStarted: true } : work({ ...input, values: r.values })
  }
