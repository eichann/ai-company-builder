/**
 * 「返事の下調べ」 and the draft (owner decision 2026-12-18): the one copy of the rules the server checks a reply draft by
 * and the app shows it with. Pure.
 *
 * - `copiedRun`: a body that holds a run of `VERBATIM_RUN` characters of a company record's text (after `overlapKey`:
 *   NFKC, A–Z folded, spaces and punctuation dropped) copies it — the draft is refused (safe side: a short run, so a
 *   sentence with one word changed is still caught; a name or a date alone is shorter than the run).
 * - `parseDraftBasis`: what the AI says it used (`basis` on `mail_draft_create` / `mail_draft_update`): the refs it used,
 *   what it could not confirm, what it left out on purpose — short lines, kept with the draft's version, never sent.
 * - `basisLine`: the card's one line 「調べたこと：…」.
 */

/** What a look-up's item is (`shared/types/reply-context.ts`). The order of an answer follows this list. */
export const REPLY_CONTEXT_KINDS = ['counterpart', 'bundle', 'task', 'decision', 'meeting', 'exchange'] as const
export type ReplyContextKind = typeof REPLY_CONTEXT_KINDS[number]

/** A copied run this long (in `overlapKey` characters) refuses a draft. */
export const VERBATIM_RUN = 16

/** Spaces, punctuation and symbols do not count: a copy with its commas or brackets changed is still a copy. */
// eslint-disable-next-line no-control-regex
const IGNORED = /[\s\u0000-\u001f\u007f\p{P}\p{S}ー〜]/gu

/** The text as the overlap is judged: NFKC, A–Z folded, spaces / punctuation / symbols dropped. */
export function overlapKey(text: string): string {
  return text.normalize('NFKC').replace(/[A-Z]/g, c => c.toLowerCase()).replace(IGNORED, '')
}

/**
 * The first run of `run` characters of `body` that one of `texts` also holds (in `overlapKey` form), else null. Texts
 * shorter than the run never match (a name, a date, a state word).
 */
export function copiedRun(body: string, texts: readonly string[], run = VERBATIM_RUN): string | null {
  const grams = new Set<string>()
  for (const t of texts) {
    const k = overlapKey(t)
    for (let i = 0; i + run <= k.length; i++) grams.add(k.slice(i, i + run))
  }
  if (grams.size === 0) return null
  const b = overlapKey(body)
  for (let i = 0; i + run <= b.length; i++) {
    const g = b.slice(i, i + run)
    if (grams.has(g)) return g
  }
  return null
}

/** The first of `ids` (record ids) written in `body`, else null. */
export function namedRecordId(body: string, ids: readonly string[]): string | null {
  const text = body.normalize('NFKC').toLowerCase()
  return ids.find(id => id.length > 0 && text.includes(id.toLowerCase())) ?? null
}

/** What a draft's basis may hold. */
export const DRAFT_BASIS_LIMITS = { sources: 20, lines: 5, lineChars: 100 } as const
const RECORD_ID = /^[a-z][a-z0-9_]{0,39}-[0-9a-z]{6,32}$/
// eslint-disable-next-line no-control-regex
const LINE_BREAKS = /[\u0000-\u001f\u007f\u2028\u2029]/

/** What the AI says it used for a draft (its `basis`). */
export interface DraftBasis {
  /** The look-up's refs it used (the server keeps only refs the look-up answered for the member). */
  sources: string[]
  /** 確かめられなかったこと. */
  unconfirmed: string[]
  /** 書かなかったこと (and why), in a few words. */
  leftOut: string[]
}

/** A `basis` as sent, checked; `{ error }` (plain words for the AI) when it is not one. Absent → null. */
export function parseDraftBasis(raw: unknown): DraftBasis | null | { error: string } {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'basis: { sources, unconfirmed, leftOut }' }
  const o = raw as Record<string, unknown>
  for (const k of Object.keys(o)) if (!['sources', 'unconfirmed', 'leftOut'].includes(k)) return { error: `basis.${k}: unknown` }
  const list = (v: unknown, name: string, max: number, ok: (s: string) => boolean): string[] | { error: string } => {
    if (v === undefined) return []
    if (!Array.isArray(v) || v.length > max || !v.every(s => typeof s === 'string' && ok(s))) return { error: `basis.${name}: up to ${max} short lines` }
    return [...new Set((v as string[]).map(s => s.normalize('NFC').trim()))].filter(s => s !== '')
  }
  const line = (s: string) => s.length <= DRAFT_BASIS_LIMITS.lineChars && !LINE_BREAKS.test(s)
  const sources = list(o.sources, 'sources', DRAFT_BASIS_LIMITS.sources, s => RECORD_ID.test(s))
  if ('error' in sources) return sources
  const unconfirmed = list(o.unconfirmed, 'unconfirmed', DRAFT_BASIS_LIMITS.lines, line)
  if ('error' in unconfirmed) return unconfirmed
  const leftOut = list(o.leftOut, 'leftOut', DRAFT_BASIS_LIMITS.lines, line)
  if ('error' in leftOut) return leftOut
  return { sources, unconfirmed, leftOut }
}

/** What is kept with a draft's version: the sources (checked against the look-up) and the two lists. Never sent. */
export interface StoredDraftBasis {
  sources: Array<{ id: string; kind: ReplyContextKind }>
  unconfirmed: string[]
  leftOut: string[]
}

/** How each kind is counted on the card's line. */
export const BASIS_KIND_WORDS: Record<ReplyContextKind, string> = {
  counterpart: '相手', bundle: '案件', task: 'やること', decision: '決めたこと', meeting: '会議', exchange: '前のやりとり',
}

/** What the card shows of a draft's basis (`OutboundMailView.basis`). */
export interface DraftBasisView {
  /** False: the AI wrote it without looking anything up (an AI draft made without the look-up, or by an older app). */
  lookedUp: boolean
  /** The sources it used that the member reads now (newest reading; one the member no longer reads is left out). */
  sources: Array<{ id: string; kind: ReplyContextKind; title: string }>
  unconfirmed: string[]
  leftOut: string[]
}

/** The card's one line: 「調べたこと：相手1・案件1・やること2　確かめられなかったこと1・書かなかったこと1」. */
export function basisLine(b: DraftBasisView): string {
  if (!b.lookedUp) return '調べたこと：なし（AI が記録を調べずに書きました。中身を確かめてから送ってください）'
  const counts = (Object.keys(BASIS_KIND_WORDS) as ReplyContextKind[])
    .map(k => [k, b.sources.filter(s => s.kind === k).length] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${BASIS_KIND_WORDS[k]}${n}`)
  const used = counts.length > 0 ? counts.join('・') : '使った記録なし'
  const rest = [
    ...(b.unconfirmed.length > 0 ? [`確かめられなかったこと${b.unconfirmed.length}`] : []),
    ...(b.leftOut.length > 0 ? [`書かなかったこと${b.leftOut.length}`] : []),
  ]
  return `調べたこと：${used}${rest.length > 0 ? `　${rest.join('・')}` : ''}`
}

/** What of the line stands on the card by itself, not behind ［くわしく］, in the attention colour; null: nothing. */
export function basisCare(b: DraftBasisView): string | null {
  if (!b.lookedUp) return basisLine(b)
  return b.unconfirmed.length > 0 ? `確かめられなかったこと：${b.unconfirmed.join('、')}` : null
}

/** Pieces of a text that tell what it is about: pairs of kanji, words in katakana, letters and digits. 「確認」 says nothing. */
function pieces(text: string): string[] {
  return [...text.normalize('NFKC').toLowerCase().matchAll(/[\u4e00-\u9fff々]{2,}|[ァ-ヶー]{2,}|[a-z0-9]{2,}/g)]
    .flatMap(([run]) => (/^[\u4e00-\u9fff々]/.test(run) ? [...run].slice(1).map((c, i) => run[i] + c) : [run]))
    .filter(p => p !== '確認')
}

/**
 * 確かめられなかったこと in the order they are shown: first those that share a word with what goes out (`written`: subject,
 * body, file names). Only the order: a free line cannot be told for sure to be about nothing in the mail — a department
 * guessed in it shares no word with 「部署名」 — so none is ever hidden for it.
 */
export function unconfirmedWrittenFirst(lines: readonly string[], written: string): string[] {
  const text = written.normalize('NFKC').toLowerCase()
  const about = (line: string) => pieces(line).some(p => text.includes(p))
  return [...lines.filter(about), ...lines.filter(l => !about(l))]
}
