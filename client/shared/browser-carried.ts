/**
 * A value read off a site, or a 業務の関数's answer, carried to where it is used (a write on another site): the app keeps the
 * value with where it came from, and the consultation AI names it by its number (`<<読んだ値N>>`, `<<計算の答えN>>`: one
 * numbering), never by writing it. One shape for every source to
 * come (a file's cell, a number a write made): a reader puts one in, and whoever uses one gets the value and its source.
 *
 * The consultation AI is told a number and a date; of an identifier only that there is one, and the page's line never
 * (`carriedWordsForAi` is the one place that writes them). Pure.
 */
import type { PointValue } from './browser-point'
import { NOTE_MAX } from '../../shared/core/record-values'
import { emptyComputeInputs, type AiCompute } from '../../shared/core/plugin-compute-tools'

/** Read off a site: the person's card only (`line` is outside text). */
export interface SiteFrom {
  site: string
  /** When it was read (ISO). */
  at: string
  /** What it was read from: the page's own line, or the app's word for the site's answer to a write (`CARRIED_WORDS.answered`). */
  line: string
}
/** Answered by a 業務の関数 (its own label): on which values, as the person's card says them. */
export interface CalcFrom { calc: string; at: string; given: string }
export type CarriedFrom = SiteFrom | CalcFrom
export interface CarriedValue<F extends CarriedFrom = CarriedFrom> { number: number; label: string; kind: 'number' | 'date' | 'code' | 'text'; text: string; from: F }
/** A value of a write task; `from` is set by the app alone, for one it carried there (the tool's input has no such key). */
export interface WorkValue { label: string; value: string; from?: CarriedFrom; /** Went as an amount (the target's `money` field), as the app saw at the press. */ money?: true }

/** Where a value came from in its exact shape (main → the card), else null. */
export function readCarriedFrom(v: unknown): CarriedFrom | null {
  const f = v as Record<string, unknown> | null
  const str = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max
  if (typeof f !== 'object' || f === null || !str(f.at, 40)) return null
  if ('calc' in f) return str(f.calc, 200) && f.calc !== '' && str(f.given, 400) ? { calc: f.calc, at: f.at, given: f.given } : null
  return str(f.site, 300) && str(f.line, 400) ? { site: f.site, at: f.at, line: f.line } : null
}

/** A read value as it is typed into a site; null: nothing to carry (unsure, or a choice, whose id means something to its caller only). */
export function carriedText(v: PointValue): Pick<CarriedValue, 'kind' | 'text'> | null {
  switch (v.kind) {
    case 'number': return { kind: 'number', text: String(v.value) }
    case 'date':
    case 'code': return { kind: v.kind, text: v.value }
    default: return null
  }
}

const HEADS = { site: '読んだ値', calc: '計算の答え' } as const
const headOf = (from: CarriedFrom) => ('calc' in from ? HEADS.calc : HEADS.site)
const refOf = (v: Pick<CarriedValue, 'number' | 'from'>) => `<<${headOf(v.from)}${v.number}>>`
const REF_RE = /^<<(読んだ値|計算の答え)(\d{1,15})>>$/
/** The value a whole reference names; its word must be the value's own (a computed one is never taken for one read). */
function named(m: RegExpExecArray, find: (n: number) => CarriedValue | null): CarriedValue | null {
  const v = find(Number(m[2]))
  return v && headOf(v.from) === m[1] ? v : null
}
/** Anything that looks like a reference, wherever it stands and however its width and spaces are. */
const looksLikeRef = (text: string) => /<<(?:読んだ値|計算の答え)/.test(text.normalize('NFKC').replace(/[\s\p{Cf}]+/gu, ''))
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
  calcIntro: 'この答えをサイトに入れるときは、browser_work の values の value に、次の <<計算の答えN>> とだけ書いてください（アプリが答えに置き換え、どの計算の答えかを送る前のカードに出します）。答えを自分で書き写さないでください。',
  calcGone: (n: number) => `計算の答え${n} は、もう使えません（この相談の計算の答えではないか、計算してから時間がたっています）。サイトには何も書いていません。もう一度計算してから、新しい番号で頼み直してください。`,
  /** A record's field takes no computed answer by its number yet: written as it was answered. */
  calcInRecord: '<<計算の答えN>> は、サイトに入れるときだけ使えます。会社の記録には、計算の答えをそのまま書いてください。何も残していません。',
  /** The same two for a tool of the company's records: nothing was recorded. */
  recordMisplaced: '<<読んだ値N>> は、記録の操作の「文字」の欄に、それだけを書いてください（ほかの文字と混ぜない・メモや件名、新しく作る記録、ほかの道具には書かない）。何も残していません。直して、もう一度呼んでください。',
  recordGone: (n: number) => `読んだ値${n} は、もう使えません（この相談で読んだ値ではないか、読んでから時間がたっています）。何も残していません。元のサイトを読むだけでもう一度読み、新しい番号で呼び直してください。その欄を省ける操作なら、省いて先に進めてもかまいません。値を推測して書かないでください。`,
  /** The app's own words of where a value came from, claimed by the AI: nothing was recorded. */
  recordClaimed: '「アプリが入れた値」という言葉は、アプリだけが記録に付けます。その言葉を使わずに書き直して、もう一度呼んでください。何も残していません。',
  noteTooLong: 'note が長すぎます。短くして、もう一度呼んでください（どこで読んだ値かを、アプリが note に書き足します）。何も残していません。',
  /** 経緯's and the consultation's line of a value the app put into a record. */
  recorded: (label: string, value: string | null, site: string, when: string) => `「${label}」${value === null ? '' : `の「${value}」`}は、アプリが ${site} で ${when} に読んで、記録に入れた値です`,
  /** A Skill that writes with no card to look at first, given a carried value: what the person can do next. */
  noCard: 'この手順は、送る前のカードを出さずに書く設定なので、アプリが運ぶ値（サイトで読んだ値・計算の答え）を入れる前に止めました。サイトには何も書いていません。続けるには、skill を入れずに同じ作業を頼み直してください。係の AI が下見をして、ユーザーがカードで値を確かめて［任せる］を押すと書きます。そうしてよいか、ユーザーに聞いてください。',
  /** The write card. */
  cardHeading: 'サイトで読んだ値（送る前に、元の文と合っているか見てください）',
  /** The same values once the run ended: nothing is left to check before sending. */
  cardHeadingAfter: 'ほかのサイトで読んだ値',
  cardCalcHeading: '計算の答え（送る前に、計算に入れた値が合っているか見てください）',
  cardCalcHeadingAfter: '計算の答え',
  cardCalcTimes: '計算した時刻',
  cardFrom: (from: CarriedFrom, when: string) => ('calc' in from
    ? `計算「${from.calc}」の答え（入れた値：${from.given}）`
    : `${from.site} で ${when} に読んだ値（元の文：「${from.line}」）`),
  /** In place of a line, for a number the site answered to a write: its answer is no line of a page anyone saw. */
  answered: '送った時に、サイトが答えた番号',
  /** Added to a line of the page it ended on: the value stood on a page before the send too. */
  stoodBefore: '（送る前から画面にあった番号です）',
  answeredAsSent: '送った時に、サイトが答えた番号（送った値と同じ番号です）',
} as const

/** When each computed value was answered, a line each, for the card's ［くわしく］ (one read on a site says its time where it stands); '' for none. */
export const computedTimes = (values: readonly WorkValue[], readAt: (iso: string) => string): string =>
  values.flatMap(v => (v.from && 'calc' in v.from ? [`${v.label}：${readAt(v.from.at)}`] : [])).join('\n')

/** What the consultation AI is told of the values just read, and of the asked headings (`missing`) no value was read for; '' for neither. */
export function carriedWordsForAi(values: readonly CarriedValue[], missing: readonly string[] = []): string {
  return [
    ...(values.length > 0 ? [CARRIED_WORDS.intro, ...values.map(v => `・${refOf(v)}「${v.label}」：${v.kind === 'code' ? CARRIED_WORDS.code : v.text}`)] : []),
    ...(missing.length > 0 ? [CARRIED_WORDS.missing(missing)] : []),
  ].join('\n')
}

/** The longest 「入れた値」 a card shows whole. */
const GIVEN_MAX = 300
/** The values a 業務の関数 was given, in the words a person knows them by; null: too long for the card to show whole. Its spaces and
 * line breaks stay as they are (the card keeps them): the function may tell them apart. */
function givenWords(c: Pick<AiCompute, 'inputs'>, input: Readonly<Record<string, unknown>>): string | null {
  const words = c.inputs.map(i => {
    const v = input[i.name]
    return `${i.label ?? i.name} ${v === true ? 'はい' : v === false ? 'いいえ' : String(v)}`
  }).join('、') || 'なし'
  return words.length <= GIVEN_MAX ? words : null
}

/**
 * What of a 業務の関数's answer may be carried, and what it was given. Nothing of one on an empty value (it is not the company's
 * answer). A number, a date or a text by its declared kind; a text only when the server says no record was read (else it may
 * be outside text); a list, yes / no and an empty value are not carried. The AI chose what it was asked on, so the person is
 * shown all of it: nothing is carried of one asked on more than the card shows.
 */
export function answersToCarry(served: unknown, c: Pick<AiCompute, 'label' | 'inputs' | 'outputs' | 'readsRecords'>, input: Readonly<Record<string, unknown>>): { from: Omit<CalcFrom, 'at'>; answers: Array<Pick<CarriedValue, 'label' | 'kind' | 'text'>> } | null {
  const answer = (served as { answer?: Record<string, unknown> } | null)?.answer
  if (typeof answer !== 'object' || answer === null || emptyComputeInputs(c.inputs, input).length > 0) return null
  const given = givenWords(c, input)
  if (given === null) return null
  const answers = c.outputs.flatMap(({ name, kind }): Array<Pick<CarriedValue, 'label' | 'kind' | 'text'>> => {
    const v = Object.prototype.hasOwnProperty.call(answer, name) ? answer[name] : undefined
    if (kind === 'number') return typeof v === 'number' && Number.isFinite(v) && !/e/.test(String(v)) ? [{ label: name, kind, text: String(v) }] : []
    if (kind !== 'date' && !(kind === 'text' && c.readsRecords === false)) return []
    return typeof v === 'string' && v.trim() !== '' ? [{ label: name, kind, text: v }] : []
  })
  return answers.length > 0 ? { from: { calc: c.label, given }, answers } : null
}

/** Keeps an answer for a consultation: each value of it with its number; none where nothing can be carried. */
export type KeepAnswers = (kept: NonNullable<ReturnType<typeof answersToCarry>>) => Array<CarriedValue<CalcFrom>>

/** What the consultation AI is told beside an answer it may carry: the number of each named value of it; undefined: none. */
export const calcWordsForAi = (values: ReadonlyArray<CarriedValue<CalcFrom>>): { carryNote: string; carry: Record<string, string> } | undefined =>
  values.length > 0 ? { carryNote: CARRIED_WORDS.calcIntro, carry: Object.fromEntries(values.map(v => [v.label, refOf(v)])) } : undefined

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
    const carried = named(m, find)
    if (!carried) return { refused: (m[1] === HEADS.calc ? CARRIED_WORDS.calcGone : CARRIED_WORDS.gone)(Number(m[2])) }
    values.push({ label: v.label, value: carried.text, from: { ...carried.from } })
  }
  return { values }
}

/** A value the app put into a record: the argument's own label, and what was read. */
export interface RecordedCarried { label: string; value: CarriedValue<SiteFrom> }
interface NotedCarried { label: string; value: { from: Pick<SiteFrom, 'site' | 'at'> } }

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
    if (m[1] === HEADS.calc) return { refused: CARRIED_WORDS.calcInRecord }
    const value = named(m, find)
    if (!value || 'calc' in value.from) return { refused: CARRIED_WORDS.recordGone(Number(m[2])) }
    out[f] = value.text
    carried.push({ label, value: { ...value, from: value.from } })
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
