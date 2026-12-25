/**
 * A value read off a site, carried to where it is used (a write on another site): the app keeps the value with where it came
 * from, and the consultation AI names it by its number (`<<読んだ値N>>`), never by writing it. One shape for every source to
 * come (a file's cell, a number a write made): a reader puts one in, and whoever uses one gets the value and its source.
 *
 * The consultation AI is told a number and a date; of an identifier only that there is one, and the page's line never
 * (`carriedWordsForAi` is the one place that writes them). Pure.
 */
import type { PointValue } from './browser-point'
import { NOTE_MAX } from '../../shared/core/record-values'

/** Where a carried value came from: the person's card only (`line` is outside text). */
export interface CarriedFrom {
  site: string
  /** When it was read (ISO). */
  at: string
  /** What it was read from: the page's own line, or the app's word for the site's answer to a write (`CARRIED_WORDS.answered`). */
  line: string
}
export interface CarriedValue { number: number; label: string; kind: 'number' | 'date' | 'code'; text: string; from: CarriedFrom }
/** A value of a write task; `from` is set by the app alone, for one it carried there (the tool's input has no such key). */
export interface WorkValue { label: string; value: string; from?: CarriedFrom; /** Went as an amount (the target's `money` field), as the app saw at the press. */ money?: true }

/** A read value as it is typed into a site; null: nothing to carry (unsure, or a choice, whose id means something to its caller only). */
export function carriedText(v: PointValue): Pick<CarriedValue, 'kind' | 'text'> | null {
  switch (v.kind) {
    case 'number': return { kind: 'number', text: String(v.value) }
    case 'date':
    case 'code': return { kind: v.kind, text: v.value }
    default: return null
  }
}

const refOf = (n: number) => `<<読んだ値${n}>>`
const REF_RE = /^<<読んだ値(\d{1,15})>>$/
/** Anything that looks like a reference, wherever it stands and however its width and spaces are. */
const looksLikeRef = (text: string) => /<<読んだ値/.test(text.normalize('NFKC').replace(/[\s\p{Cf}]+/gu, ''))
/** `test` holds for one of the texts in a tool's input, each looked at by itself (its keys too), at any depth. */
const anyText = (v: unknown, test: (text: string) => boolean): boolean =>
  typeof v === 'string' ? test(v) : Array.isArray(v) ? v.some(x => anyText(x, test))
    : typeof v === 'object' && v !== null && Object.entries(v).some(([k, x]) => test(k) || anyText(x, test))

const two = (n: number) => String(n).padStart(2, '0')
/** 「12/25 11:40」, on this PC's clock. */
export function carriedTime(iso: string): string {
  const d = new Date(iso)
  return `${d.getMonth() + 1}/${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** 「2026-12-25 11:40」, on this PC's clock. */
export function localMinute(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

export const CARRIED_WORDS = {
  intro: '次の値だけは、アプリがサイトから読みました。別のサイトに入れるときは、browser_work の values の value に <<読んだ値N>> とだけ書いてください（アプリが元の値に置き換え、どこで読んだかを送る前のカードに出します）。会社の記録に残すときも、記録の操作の文字の欄に <<読んだ値N>> とだけ書けば、アプリが元の値を入れます。値を自分で書き写さないでください。',
  code: '番号（ここには書いていません）',
  /** Asked for by its heading and not read: said as it is, never filled in. */
  missing: (labels: readonly string[]) => `次のサイトへ渡せる値として読めなかったもの：${labels.map(l => `「${l}」`).join('、')}。値を推測して書かないでください。`,
  misplaced: '<<読んだ値N>> は、browser_work の values の value に、それだけを書いてください（ほかの文字と混ぜない・task や said や items や label には書かない）。サイトには何も書いていません。直して、もう一度呼んでください。',
  gone: (n: number) => `読んだ値${n} は、もう使えません（この相談で読んだ値ではないか、読んでから時間がたっています）。サイトには何も書いていません。元のサイトをもう一度読んでから、新しい番号で頼み直してください。`,
  /** The same two for a tool of the company's records: nothing was recorded. */
  recordMisplaced: '<<読んだ値N>> は、記録の操作の「文字」の欄に、それだけを書いてください（ほかの文字と混ぜない・メモや件名、新しく作る記録、ほかの道具には書かない）。何も残していません。直して、もう一度呼んでください。',
  recordGone: (n: number) => `読んだ値${n} は、もう使えません（この相談で読んだ値ではないか、読んでから時間がたっています）。何も残していません。元のサイトを読むだけでもう一度読み、新しい番号で呼び直してください。その欄を省ける操作なら、省いて先に進めてもかまいません。値を推測して書かないでください。`,
  /** The app's own words of where a value came from, claimed by the AI: nothing was recorded. */
  recordClaimed: '「アプリが入れた値」という言葉は、アプリだけが記録に付けます。その言葉を使わずに書き直して、もう一度呼んでください。何も残していません。',
  noteTooLong: 'note が長すぎます。短くして、もう一度呼んでください（どこで読んだ値かを、アプリが note に書き足します）。何も残していません。',
  /** 経緯's and the consultation's line of a value the app put into a record. */
  recorded: (label: string, value: string | null, site: string, when: string) => `「${label}」${value === null ? '' : `の「${value}」`}は、アプリが ${site} で ${when} に読んで、記録に入れた値です`,
  /** A Skill that writes with no card to look at first, given a carried value: what the person can do next. */
  noCard: 'この手順は、送る前のカードを出さずに書く設定なので、サイトで読んだ値を入れる前に止めました。サイトには何も書いていません。続けるには、skill を入れずに同じ作業を頼み直してください。係の AI が下見をして、ユーザーがカードで値を確かめて［任せる］を押すと書きます。そうしてよいか、ユーザーに聞いてください。',
  /** The write card. */
  cardHeading: 'サイトで読んだ値（送る前に、元の文と合っているか見てください）',
  /** The same values once the run ended: nothing is left to check before sending. */
  cardHeadingAfter: 'ほかのサイトで読んだ値',
  cardFrom: (from: CarriedFrom, when: string) => `${from.site} で ${when} に読んだ値（元の文：「${from.line}」）`,
  /** In place of a line, for a number the site answered to a write: its answer is no line of a page anyone saw. */
  answered: '送った時に、サイトが答えた番号',
  /** Added to a line of the page it ended on: the value stood on a page before the send too. */
  stoodBefore: '（送る前から画面にあった番号です）',
  answeredAsSent: '送った時に、サイトが答えた番号（送った値と同じ番号です）',
} as const

/** What the consultation AI is told of the values just read, and of the asked headings (`missing`) no value was read for; '' for neither. */
export function carriedWordsForAi(values: readonly CarriedValue[], missing: readonly string[] = []): string {
  return [
    ...(values.length > 0 ? [CARRIED_WORDS.intro, ...values.map(v => `・${refOf(v.number)}「${v.label}」：${v.kind === 'code' ? CARRIED_WORDS.code : v.text}`)] : []),
    ...(missing.length > 0 ? [CARRIED_WORDS.missing(missing)] : []),
  ].join('\n')
}

/** A write task's values with each reference replaced by the value it names, or why the task does not start. */
export function withCarriedValues(
  input: { task: string; said?: readonly string[]; items: readonly string[]; values?: readonly WorkValue[] },
  find: (n: number) => CarriedValue | null,
  /** The value read in this consultation that reads just so, for one written out instead of named; null: none (or the person's own words). */
  same: (text: string) => CarriedValue | null = () => null,
): { values: WorkValue[] } | { refused: string } {
  const given = input.values ?? []
  if ([input.task, ...(input.said ?? []), ...input.items, ...given.map(v => v.label)].some(looksLikeRef)) return { refused: CARRIED_WORDS.misplaced }
  const values: WorkValue[] = []
  for (const v of given) {
    if (!looksLikeRef(v.value)) {
      const from = same(v.value)?.from
      values.push(from ? { ...v, from: { ...from } } : v)
      continue
    }
    const m = REF_RE.exec(v.value.trim())
    if (!m) return { refused: CARRIED_WORDS.misplaced }
    const carried = find(Number(m[1]))
    if (!carried) return { refused: CARRIED_WORDS.gone(Number(m[1])) }
    values.push({ label: v.label, value: carried.text, from: { ...carried.from } })
  }
  return { values }
}

/** A value the app put into a record: the argument's own label, and what was read. */
export interface RecordedCarried { label: string; value: CarriedValue }
interface NotedCarried { label: string; value: { from: Pick<CarriedFrom, 'site' | 'at'> } }

/**
 * Where a recorded value came from, in the entry's note: the one form the app writes and 経緯 reads (`splitCarriedNote`), a
 * line each after the AI's own words. The site and the time only: the value is the entry's change, and the page's line is
 * outside text. Older apps show the note as it is.
 */
const NOTE_HEAD = 'アプリが入れた値'
const NOTE_LINE_RE = /^【アプリが入れた値】(.+)：(\S+) で (\d{4}-\d\d-\d\d \d\d:\d\d) に読みました$/
const noteLine = ({ label, value: { from } }: NotedCarried): string => `【${NOTE_HEAD}】${label.replace(/\s+/g, ' ')}：${from.site} で ${localMinute(from.at)} に読みました`
/** The note of an entry that holds nothing but values the app read (features/browser/seen.ts). */
export const carriedNote = (carried: readonly NotedCarried[]): string => carried.map(noteLine).join('\n')
/** The app's words, however spaced, marked or wide they are written. */
const claimsNote = (text: string) => text.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '').includes(NOTE_HEAD)

/** An AI entry's note as its own words and the app's lines of where a value came from. Only for an entry of an AI: a person's note is theirs whole. */
export function splitCarriedNote(note: string): { own: string; carried: Array<{ label: string; site: string; at: string }> } {
  const carried: Array<{ label: string; site: string; at: string }> = []
  const own = note.split('\n').filter(line => {
    const m = NOTE_LINE_RE.exec(line)
    if (m) carried.push({ label: m[1], site: m[2], at: m[3].replace(' ', 'T') })
    return !m
  })
  return { own: own.join('\n'), carried }
}

/** Why a tool that keeps or sends something is not run: its input names a read value where none is put in, or says in the app's words where one came from. */
export const carriedMisuse = (input: unknown): string | null =>
  anyText(input, looksLikeRef) ? CARRIED_WORDS.recordMisplaced : anyText(input, claimsNote) ? CARRIED_WORDS.recordClaimed : null

/**
 * A record tool's input with each reference in one of its `fields` (the record type's own text arguments, with their
 * labels) replaced by the value it names and its source written into the note, or why nothing is recorded. A reference
 * anywhere else is refused, so none is ever kept as if it were a value.
 */
export function recordInputWithCarried(
  input: Record<string, unknown>, fields: Readonly<Record<string, string>>, find: (n: number) => CarriedValue | null,
): { input: Record<string, unknown>; carried: RecordedCarried[] } | { refused: string } {
  const out = { ...input }
  const carried: RecordedCarried[] = []
  for (const [f, label] of Object.entries(fields)) {
    const v = input[f]
    const m = typeof v === 'string' ? REF_RE.exec(v.trim()) : null
    if (!m) continue
    const value = find(Number(m[1]))
    if (!value) return { refused: CARRIED_WORDS.recordGone(Number(m[1])) }
    out[f] = value.text
    carried.push({ label, value })
  }
  const misuse = carriedMisuse(out)
  if (misuse) return { refused: misuse }
  if (carried.length > 0) {
    out.note = [...(typeof input.note === 'string' && input.note !== '' ? [input.note] : []), carriedNote(carried)].join('\n')
    if ((out.note as string).length > NOTE_MAX) return { refused: CARRIED_WORDS.noteTooLong }
  }
  return { input: out, carried }
}

/** A run that would send a carried value with no card for the person to see first (a pre-approved Skill none of whose writes waits for a press). */
export const carriedUnseen = (values: readonly WorkValue[] | undefined, run: { needsApproval: boolean; trial?: boolean; frames: ReadonlyArray<{ confirm?: 'person' }> }): boolean =>
  !run.needsApproval && run.trial !== true && (values ?? []).some(v => v.from !== undefined) && !run.frames.every(f => f.confirm === 'person')
