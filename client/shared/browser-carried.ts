/**
 * A value read off a site, or a 業務の関数's answer, carried to where it is used (a write on another site): the app keeps the
 * value with where it came from, and the consultation AI names it by its number (`<<読んだ値N>>`, `<<計算の答えN>>`: one
 * numbering), never by writing it. One shape for every source to
 * come (a file's cell, a number a write made): a reader puts one in, and whoever uses one gets the value and its source.
 *
 * The consultation AI is told a number and a date; of an identifier or other words only that they are there, and the page's line never
 * (`carriedWordsForAi` is the one place that writes them). Pure.
 */
import type { ByAi, PointValue } from './browser-point'
import { NOTE_MAX } from '../../shared/core/record-values'
import { COMPUTE_LIMITS } from '../../shared/core/plugin-compute-declaration'
import { emptyComputeInputs, type AiCompute } from '../../shared/core/plugin-compute-tools'
import { pressValueShowable } from './shown-value'

/** The longest 「入れた値」 a card shows whole. */
const GIVEN_MAX = 300

/** Read off a site: the person's card only (`line` is outside text). */
export interface SiteFrom {
  site: string
  /** When it was read (ISO). */
  at: string
  /** What it was read from: the page's own line, or the app's word for the site's answer to a write (`CARRIED_WORDS.answered`). */
  line: string
  /** The AI's reading (`CarriedValue.byAi`): set where the value goes into a write, for the card before it is sent. */
  byAi?: ByAi
}
/** Answered by a 業務の関数, by the names a person knows it by: which value of its answer (null: it has the one), on which values. */
export interface CalcFrom {
  calc: string; answer: string | null; at: string; given: ReadonlyArray<{ label: string; value: string }>
  /** It read the company's records: the answer is of that moment. */
  reads: boolean
}
export type CarriedFrom = SiteFrom | CalcFrom
/** The computation a value answers, as the server asks to have it back when it puts the value into a record (`computed` on the AI's writes). */
export interface ComputedCall { plugin: string; name: string; input: Record<string, unknown>; answer: Record<string, unknown> }
export interface CarriedValue<F extends CarriedFrom = CarriedFrom> {
  number: number; label: string; kind: 'number' | 'date' | 'code' | 'text' | 'choice'; text: string; from: F
  /** Read for one record by a company's Skill (features/browser/part.ts): it goes into that record as it was then, into that field, and into no other. */
  own?: OwnPlace
  /** The AI's reading: the app found the words on the page, not that they are what was asked. Said wherever the value goes. */
  byAi?: ByAi
  /** The record's field and what stood in it, by which the thing was looked up on the site: for the person's card alone. */
  asked?: { field: string; value: string }
  /** A choice in the site's words, for the person (`text` is the company's own id of it). */
  shown?: string
  /** A computed value a record may take (`output`: its name in the answer); absent: read off a site, or the server does not take it. */
  record?: { call: ComputedCall; output: string }
}
export interface OwnPlace { record: string; version: number; field: string }
/** How long what was read off a site is kept, in main and on every card that shows it. */
export const CARRIED_MS = 2 * 60 * 60_000

/** A value of a write task; `from` is set by the app alone, for one it carried there (the tool's input has no such key). */
export interface WorkValue { label: string; value: string; from?: CarriedFrom; /** Went as an amount (the target's `money` field), as the app saw at the press. */ money?: true }

/** Where a value came from in its exact shape (main → the card), else null. */
export function readCarriedFrom(v: unknown): CarriedFrom | null {
  const f = v as Record<string, unknown> | null
  const str = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max
  if (typeof f !== 'object' || f === null || !str(f.at, 40)) return null
  if ('calc' in f) {
    const given = Array.isArray(f.given) ? f.given as Array<Record<string, unknown> | null> : null
    if (!str(f.calc, 200) || f.calc === '' || !(f.answer === null || (str(f.answer, 200) && f.answer !== '')) || typeof f.reads !== 'boolean') return null
    if (!given || given.length > COMPUTE_LIMITS.inputs || !given.every(g => g && str(g.label, 200) && str(g.value, GIVEN_MAX))) return null
    return { calc: f.calc, answer: f.answer, at: f.at, given: given.map(g => ({ label: g!.label as string, value: g!.value as string })), reads: f.reads }
  }
  if (f.byAi !== undefined && f.byAi !== 'whole' && f.byAi !== 'part') return null
  return str(f.site, 300) && str(f.line, 400) ? { site: f.site, at: f.at, line: f.line, ...(f.byAi ? { byAi: f.byAi } : {}) } : null
}

/** A read value as it is typed into a site; null: nothing to carry (unsure, or a choice, whose id means something to its caller only). */
export function carriedText(v: PointValue): Pick<CarriedValue, 'kind' | 'text'> | null {
  switch (v.kind) {
    case 'number': return { kind: 'number', text: String(v.value) }
    case 'date':
    case 'code':
    case 'text': return { kind: v.kind, text: v.value }
    default: return null
  }
}

const HEADS = { site: '読んだ値', calc: '計算の答え' } as const
const headOf = (from: CarriedFrom) => ('calc' in from ? HEADS.calc : HEADS.site)
const refOf = (v: Pick<CarriedValue, 'number' | 'from'>) => `<<${headOf(v.from)}${v.number}>>`
/** A whole reference, alone. */
export const CARRIED_REF_RE = /^\s*<<(?:読んだ値|計算の答え)\d{1,15}>>\s*$/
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
  text: '文字（ここには書いていません）',
  byAi: { whole: '（画面の書き方が説明書と違うので、係の AI の読みです）', part: '（係の AI の読みです。画面では、この値の前後に別の字も書いてあります。どんな字かはここには書いていないので、ユーザーに画面の行を見てもらってください）' },
  /** Asked for by its heading and not read: said as it is, never filled in. */
  missing: (labels: readonly string[]) => `次のサイトへ渡せる値として読めなかったもの：${labels.map(l => `「${l}」`).join('、')}。値を推測して書かないでください。`,
  misplaced: '<<読んだ値N>> は、browser_work の values の value に、それだけを書いてください（ほかの文字と混ぜない・task や said や items や label には書かない）。サイトには何も書いていません。直して、もう一度呼んでください。',
  gone: (n: number) => `読んだ値${n} は、もう使えません（この相談で読んだ値ではないか、読んでから時間がたっています）。サイトには何も書いていません。元のサイトをもう一度読んでから、新しい番号で頼み直してください。`,
  calcIntro: 'この答えをサイトに入れるときは、browser_work の values の value に、次の <<計算の答えN>> とだけ書いてください（アプリが答えに置き換え、どの計算の答えかを送る前のカードに出します）。答えを自分で書き写さないでください。',
  calcGone: (n: number) => `計算の答え${n} は、もう使えません（この相談の計算の答えではないか、計算してから時間がたっています）。サイトには何も書いていません。もう一度計算してから、新しい番号で頼み直してください。`,
  /** More than one value answers and no word says which is which: the person could not check it on the card. */
  calcUnnamed: (names: readonly string[]) => `次の答えには番号がありません：${names.join('、')}。答えが2つ以上あるのに日本語の見出しが無く、送る前のカードでどれか分からないためです。サイトに入れる必要があるときは、どの答えの値かをユーザーに伝えて確かめてください。番号を付けるには、この計算を作った人が、宣言の output に label（見出し）を書きます。`,
  /** The server is older than the one that puts an answer into a record: written as it was answered. */
  calcInRecord: '<<計算の答えN>> は、サイトに入れるときだけ使えます。会社の記録には、計算の答えをそのまま書いてください。何も残していません。',
  calcRecordIntro: 'この答えを会社の記録に入れるときは、記録の操作の欄か、records_create の fields に、次の <<計算の答えN>> とだけ書いてください（文字・数・日付・選ぶ欄。サーバーが計算し直し、同じ答えのときだけ入れて、どの計算の答えかを経緯に残します）。答えを自分で書き写さないでください。',
  /** Two computations in one write: the server holds one to its answer. */
  calcRecordTwo: '1回の操作で番号にできるのは、1つの計算の答えだけです。金額など、間違えると困る方だけを <<計算の答えN>> にし、もう1つの計算の答えはそのまま（変えずに）書いて、もう一度呼んでください。何も残していません。',
  /** An answer of one kind for a field of another: the server would refuse it. */
  calcRecordKind: (label: string) => `「${label}」の欄は、答えと種類（数・文字・日付）が違うので、<<計算の答えN>> では入れられません。この欄には、答えをそのまま書いてください（欄が違っていないかも確かめてください）。何も残していません。`,
  calcRecordGone: (n: number) => `計算の答え${n} は、もう使えません（この相談の計算の答えではないか、計算してから時間がたっています）。何も残していません。もう一度計算してから、新しい番号で呼び直してください。`,
  /** The same two for a tool of the company's records: nothing was recorded. */
  recordMisplaced: '<<読んだ値N>> は記録の操作の「文字」の欄に、<<計算の答えN>> は記録の操作か新しく作る記録の、文字・数・日付・選ぶ欄に、それだけを書いてください（ほかの文字と混ぜない・メモや件名、ほかの道具には書かない）。何も残していません。直して、もう一度呼んでください。',
  recordGone: (n: number) => `読んだ値${n} は、もう使えません（この相談で読んだ値ではないか、読んでから時間がたっています）。何も残していません。元のサイトを読むだけでもう一度読み、新しい番号で呼び直してください。その欄を省ける操作なら、省いて先に進めてもかまいません。値を推測して書かないでください。`,
  /** The app's own words of where a value came from, claimed by the AI: nothing was recorded. */
  recordClaimed: '「アプリが入れた値」という言葉は、アプリだけが記録に付けます。その言葉を使わずに書き直して、もう一度呼んでください。何も残していません。',
  noteTooLong: 'note が長すぎます。短くして、もう一度呼んでください（どこで読んだ値かを、アプリが note に書き足します）。何も残していません。',
  /** 経緯's and the consultation's line of a value the app put into a record. */
  recorded: (label: string, value: string | null, site: string, when: string) => `「${label}」${value === null ? '' : `の「${value}」`}は、アプリが ${site} で ${when} に読んで、記録に入れた値です`,
  /** Added to it for the AI's reading: what to look at (`line`: the page's own, on the person's card alone). */
  recordedByAi: (how: ByAi, line?: string) => (line === undefined ? (how === 'part' ? '（AI の読み。前後に別の字あり）' : '（AI の読み）') : `。AI の読みなので、合っているか見てください。${how === 'part' ? '画面では、前後に別の字もあります。' : ''}画面の行：「${line}」`),
  /** The same of a computed one (`calc`: the function's label; null: the reader does not use its plugin). */
  recordedCalc: (label: string, value: string | null, calc: string | null) => `「${label}」${value === null ? '' : `の「${value}」`}は、${calc === null ? '計算' : `計算「${calc}」`}の答えです`,
  /** A value read for one record, named anywhere else. */
  ownIntro: '次の値は、アプリがサイトから、この記録のために読みました。同じ記録の操作を1回だけ呼び、それぞれの欄に <<読んだ値N>> とだけ書いてください（expectedVersion は下の version のまま。アプリが元の値を入れます）。値を自分で書き写さないでください。',
  lookedUp: (label: string, value: string) => `調べた${/\p{N}/u.test(value) ? '番号' : '物'}：${label}＝${value}`,
  ownLine: (field: string) => `欄 ${field} に入れる`,
  ownOther: (own: OwnPlace) => `この読んだ値は、記録 ${own.record}（version ${own.version}）の欄 ${own.field} のために読んだ物です。ほかの記録・ほかの欄には入れられません。記録が変わっていたら、もう一度読んでから入れてください。何も残していません。`,
  ownKind: (label: string) => `「${label}」の欄は、読んだ値と種類か選択肢が違うので入れられません。値を自分で書かず、欄の作りが合っていないことをユーザーに伝えてください。何も残していません。`,
  choiceToSite: '読んだ値のうち、会社が決めた選択肢は、サイトには入れられません（記録の欄だけに使えます）。サイトには何も書いていません。',
  /** Beside a question before the write: what would go in, that the AI only named. */
  willRecord: (label: string, value: string, from: string) => `「${label}」に入る値：${value}（${from}）`,
  /** A Skill that writes with no card to look at first, given a carried value: what the person can do next. */
  noCard: 'この手順は、送る前のカードを出さずに書く設定なので、アプリが運ぶ値（サイトで読んだ値・計算の答え）を入れる前に止めました。サイトには何も書いていません。続けるには、skill を入れずに同じ作業を頼み直してください。係の AI が下見をして、ユーザーがカードで値を確かめて［任せる］を押すと書きます。そうしてよいか、ユーザーに聞いてください。',
  /** The write card. */
  cardHeading: 'サイトで読んだ値（送る前に、元の文と合っているか見てください）',
  /** The same values once the run ended: nothing is left to check before sending. */
  cardHeadingAfter: 'ほかのサイトで読んだ値',
  cardCalcHeading: '計算の答え（送る前に、計算に入れた値が合っているか見てください）',
  cardCalcHeadingAfter: '計算の答え',
  cardCalcTimes: '計算した時刻',
  /** An input its maker gave no heading: never its machine name on the card. */
  calcNoLabel: '（名前の無い値）',
  /** `absent`: whether a value stands nowhere in what the member wrote (the AI put it there). */
  cardFrom: (from: CarriedFrom, when: string, absent: (value: string) => boolean = () => false) => ('calc' in from
    ? `${from.reads ? `会社の記録を読んで ${when} に計算。` : ''}計算「${from.calc}」の${from.answer === null ? '答え' : `「${from.answer}」`}（入れた値：${from.given.map(g => `${g.label} ${g.value}${absent(g.value) ? '（相談に書いていない値）' : ''}`).join('、') || 'なし'}）`
    : `${from.site} で ${when} に読んだ値${from.line === '' ? '' : `（元の文：「${from.line}」）`}${from.byAi ? `。AI の読みなので、合っているか見てください${from.byAi === 'part' ? '（画面では、前後に別の字もあります）' : ''}` : ''}`),
  /** In place of a line, for a number the site answered to a write: its answer is no line of a page anyone saw. */
  answered: '送った時に、サイトが答えた番号',
  /** Added to a line of the page it ended on: the value stood on a page before the send too. */
  stoodBefore: '（送る前から画面にあった番号です）',
  answeredAsSent: '送った時に、サイトが答えた番号（送った値と同じ番号です）',
} as const

/** When each computed value was answered, a line each, for the card's ［くわしく］ (one read on a site, or worked out from the company's records, says its time where it stands); '' for none. */
export const computedTimes = (values: readonly WorkValue[], readAt: (iso: string) => string): string =>
  values.flatMap(v => (v.from && 'calc' in v.from && !v.from.reads ? [`${v.label}：${readAt(v.from.at)}`] : [])).join('\n')

/** What the consultation AI is told of the values just read, and of the asked headings (`missing`) no value was read for; '' for neither. */
export function carriedWordsForAi(values: readonly CarriedValue[], missing: readonly string[] = []): string {
  const said = (v: CarriedValue) => `・${refOf(v)}「${v.label}」：${v.kind === 'code' || v.kind === 'text' ? CARRIED_WORDS[v.kind] : v.text}${v.byAi ? CARRIED_WORDS.byAi[v.byAi] : ''}`
  const free = values.filter(v => !v.own)
  const own = values.filter(v => v.own)
  return [
    ...(free.length > 0 ? [CARRIED_WORDS.intro, ...free.map(said)] : []),
    ...(own.length > 0 ? [CARRIED_WORDS.ownIntro, `id: ${own[0].own!.record}、version: ${own[0].own!.version}`, ...own.map(v => `${said(v)}（${CARRIED_WORDS.ownLine(v.own!.field)}）`)] : []),
    ...(missing.length > 0 ? [CARRIED_WORDS.missing(missing)] : []),
  ].join('\n')
}

/** The values a 業務の関数 was given, in the words a person knows them by; null: more than the card shows whole. Their spaces and
 * line breaks stay as they are (the card keeps them): the function may tell them apart. */
function givenOf(c: Pick<AiCompute, 'inputs'>, input: Readonly<Record<string, unknown>>): CalcFrom['given'] | null {
  const given = c.inputs.map(i => {
    const v = input[i.name]
    return { label: i.label ?? CARRIED_WORDS.calcNoLabel, value: v === true ? 'はい' : v === false ? 'いいえ' : String(v) }
  })
  return given.reduce((n, g) => n + g.label.length + g.value.length + 2, 0) <= GIVEN_MAX ? given : null
}

/** A value of an answer that may be carried. */
export type CalcAnswer = Pick<CarriedValue, 'label' | 'kind' | 'text' | 'record'> & { from: Omit<CalcFrom, 'at'> }

/**
 * What of a 業務の関数's answer may be carried, with what it was given. Nothing of one on an empty value (it is not the company's
 * answer). A number, a date or a text by its declared kind; a text only when the server says no record was read (else it may
 * be outside text); a list, yes / no and an empty value are not carried. The AI chose what it was asked on and which value
 * goes, so the person is shown all of it: nothing is carried that the card could not show whole and as it is, and of an answer
 * of several values only those with a heading of their own (`unnamed`: the others, for the AI to say why).
 */
export function answersToCarry(
  served: unknown, c: Pick<AiCompute, 'label' | 'inputs' | 'outputs' | 'readsRecords'>, input: Readonly<Record<string, unknown>>,
  /** Whose function it is, where the server puts its answer into a record itself; null: it does not. */
  asked: { plugin: string; name: string } | null = null,
): { answers: CalcAnswer[]; unnamed: string[] } {
  const none = { answers: [], unnamed: [] }
  const answer = (served as { answer?: Record<string, unknown> } | null)?.answer
  if (typeof answer !== 'object' || answer === null || emptyComputeInputs(c.inputs, input).length > 0) return none
  const given = givenOf(c, input)
  if (given === null || c.label === '' || c.label.length > 200 || ![c.label, ...given.flatMap(g => [g.label, g.value])].every(pressValueShowable)) return none
  const found = c.outputs.flatMap(({ name, kind }): Array<Omit<CalcAnswer, 'from'>> => {
    const v = Object.prototype.hasOwnProperty.call(answer, name) ? answer[name] : undefined
    if (kind === 'number') return typeof v === 'number' && Number.isFinite(v) && !/e/.test(String(v)) ? [{ label: name, kind, text: String(v) }] : []
    if (kind !== 'date' && !(kind === 'text' && c.readsRecords === false)) return []
    return typeof v === 'string' && v.trim() !== '' && pressValueShowable(v) ? [{ label: name, kind, text: v }] : []
  })
  const headings = c.outputs.map(o => o.label)
  const headingOf = (name: string): string | undefined => {
    const h = c.outputs.find(o => o.name === name)?.label
    return h !== undefined && h.length <= 200 && pressValueShowable(h) && headings.filter(x => x === h).length === 1 ? h : undefined
  }
  const one = c.outputs.length === 1
  const call = asked && { ...asked, input: { ...input }, answer }
  const from = (heading: string | null) => ({ calc: c.label, answer: heading, given, reads: c.readsRecords !== false })
  return {
    answers: found.flatMap((a): CalcAnswer[] => { const h = headingOf(a.label); return h !== undefined || one ? [{ ...a, from: from(h ?? null), ...(call ? { record: { call, output: a.label } } : {}) }] : [] }),
    unnamed: one ? [] : found.map(a => a.label).filter(name => headingOf(name) === undefined),
  }
}

/** Keeps the values of an answer for a consultation, each with its number. */
export type KeepAnswers = (answers: readonly CalcAnswer[]) => Array<CarriedValue<CalcFrom>>

/** What the consultation AI is told beside an answer: the number of each value of it that may be carried, and why another has none; undefined: nothing to say. */
export function calcWordsForAi(values: ReadonlyArray<CarriedValue<CalcFrom>>, unnamed: readonly string[], to: { sites: boolean; records: boolean }): { carryNote: string; carry?: Record<string, string> } | undefined {
  const notes = [
    ...(values.length > 0 && to.sites ? [CARRIED_WORDS.calcIntro] : []), ...(values.length > 0 && to.records ? [CARRIED_WORDS.calcRecordIntro] : []),
    ...(unnamed.length > 0 && to.sites ? [CARRIED_WORDS.calcUnnamed(unnamed)] : []),
  ]
  if (notes.length === 0) return undefined
  return { carryNote: notes.join('\n'), ...(values.length > 0 ? { carry: Object.fromEntries(values.map(v => [v.label, refOf(v)])) } : {}) }
}

const fromOf = (v: CarriedValue): CarriedFrom => ('calc' in v.from || !v.byAi ? { ...v.from } : { ...v.from, byAi: v.byAi })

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
      const read = same(v.value)
      // The AI is shown a text's brackets and widths in one form: the site gets the letters that were read.
      values.push(read ? { ...v, ...(read.kind === 'text' ? { value: read.text } : {}), from: fromOf(read) } : v)
      continue
    }
    const m = REF_RE.exec(v.value.trim())
    if (!m) return { refused: CARRIED_WORDS.misplaced }
    const carried = named(m, find)
    if (!carried) return { refused: (m[1] === HEADS.calc ? CARRIED_WORDS.calcGone : CARRIED_WORDS.gone)(Number(m[2])) }
    if (carried.kind === 'choice') return { refused: CARRIED_WORDS.choiceToSite }
    values.push({ label: v.label, value: carried.text, from: fromOf(carried) })
  }
  return { values }
}

/** A value the app put into a record, or the server for it: the field's own label, and what was read or answered. */
export interface RecordedCarried { label: string; value: CarriedValue; /** By which field of the record it was looked up, by that field's name. */ asked?: { label: string; value: string }; /** A choice by the field's own name of it. */ shown?: string; /** Of a computed one: the field the server was asked to put it into. */ field?: string }
interface NotedCarried { label: string; value: { from: Pick<SiteFrom, 'site' | 'at'>; byAi?: ByAi } }

/**
 * Where a recorded value came from, in the entry's note: the one form the app writes and 経緯 reads (`splitCarriedNote`), a
 * line each after the AI's own words. The site and the time only: the value is the entry's change, and the page's line is
 * outside text. Older apps show the note as it is.
 */
const NOTE_HEAD = 'アプリが入れた値'
const NOTE_LINE_RE = /^【アプリが入れた値】(.+)：(\S+) で (\d{4}-\d\d-\d\d \d\d:\d\d) に読みました(（AI の読み(。前後に別の字あり)?）)?$/
const noteLine = ({ label, value: { from, byAi } }: NotedCarried): string => `【${NOTE_HEAD}】${label.replace(/\s+/g, ' ')}：${from.site} で ${localMinute(from.at)} に読みました${byAi ? CARRIED_WORDS.recordedByAi(byAi) : ''}`
/** The note of an entry that holds nothing but values the app read (features/browser/seen.ts). */
export const carriedNote = (carried: readonly NotedCarried[]): string => carried.map(noteLine).join('\n')
/** The app's words, however spaced, marked or wide they are written. */
const claimsNote = (text: string) => text.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '').includes(NOTE_HEAD)

/** An AI entry's note as its own words and the app's lines of where a value came from. Only for an entry of an AI: a person's note is theirs whole. */
export function splitCarriedNote(note: string): { own: string; carried: Array<{ label: string; site: string; at: string; byAi?: ByAi }> } {
  const carried: Array<{ label: string; site: string; at: string; byAi?: ByAi }> = []
  const own = note.split('\n').filter(line => {
    const m = NOTE_LINE_RE.exec(line)
    if (m) carried.push({ label: m[1], site: m[2], at: m[3].replace(' ', 'T'), ...(m[4] ? { byAi: m[5] ? 'part' as const : 'whole' as const } : {}) })
    return !m
  })
  return { own: own.join('\n'), carried }
}

/** Why a tool that keeps or sends something is not run: its input names a read value where none is put in, or says in the app's words where one came from. */
export const carriedMisuse = (input: unknown): string | null =>
  anyText(input, looksLikeRef) ? CARRIED_WORDS.recordMisplaced : anyText(input, claimsNote) ? CARRIED_WORDS.recordClaimed : null

/** Where a record tool's input may name a value. */
export interface CarriedPlaces {
  /** The input's keys that take a value read off a site (the record type's own text arguments), with their labels. */
  site: Readonly<Record<string, string>>
  /** The field an input's key fills, where the input names a record and its version: what a value read for that record (`own`) may go into. */
  /** A field of that record by its own name. */
  named?: (field: string) => string
  own?: (key: string) => { field: string; label: string; kind: string; options: readonly string[]; optionLabels?: Readonly<Record<string, string>> } | null
  /** The fields a computed answer may go into (`number`: it holds a number): the input's own (an action's arguments) or those under `in` (a create's `fields`). */
  computed?: { in?: string; field: (key: string) => { field: string; label: string; number: boolean } | null }
}
/** The kind of field each kind of value read for a record goes into: as it is, never turned into another. */
const OWN_KINDS: Readonly<Record<CarriedValue['kind'], string>> = { number: 'number', date: 'date', choice: 'choice', code: 'text', text: 'text' }
/** What a write asks the server to put in itself: the computation again, and which value of it goes into which field. */
export type ComputedWrite = ComputedCall & { fields: Record<string, string> }

/**
 * A record tool's input with each reference taken out of its place: a value read off a site is put there and its source
 * written into the note; a computed one is left out and said in `computed`, for the server to put in. Or why nothing is
 * recorded: a reference anywhere else is refused, so none is ever kept as if it were a value.
 */
export function recordInputWithCarried(
  input: Record<string, unknown>, places: CarriedPlaces, find: (n: number) => CarriedValue | null,
): { input: Record<string, unknown>; carried: RecordedCarried[]; computed?: ComputedWrite } | { refused: string } {
  const out = { ...input }
  const carried: RecordedCarried[] = []
  const sited: Array<{ label: string; value: CarriedValue<SiteFrom>; shown?: string; asked?: { label: string; value: string } }> = []
  for (const [key, v] of places.own ? Object.entries(input) : []) {
    const m = typeof v === 'string' ? REF_RE.exec(v.trim()) : null
    const at = m && m[1] === HEADS.site ? places.own!(key) : null
    const value = m && at ? named(m, find) : null
    if (m && at && !value) return { refused: CARRIED_WORDS.recordGone(Number(m[2])) }
    if (!value?.own || 'calc' in value.from) continue
    const { own } = value
    if (input.id !== own.record || input.expectedVersion !== own.version || at!.field !== own.field) return { refused: CARRIED_WORDS.ownOther(own) }
    if (at!.kind !== OWN_KINDS[value.kind] || (value.kind === 'choice' && !at!.options.includes(value.text))) return { refused: CARRIED_WORDS.ownKind(at!.label) }
    out[key] = value.kind === 'number' ? Number(value.text) : value.text
    sited.push({ label: at!.label, value: { ...value, from: value.from }, ...(value.asked ? { asked: { label: places.named?.(value.asked.field) ?? value.asked.field, value: value.asked.value } } : {}), ...(value.kind === 'choice' ? { shown: at!.optionLabels?.[value.text] ?? value.shown ?? value.text } : {}) })
  }
  for (const [f, label] of Object.entries(places.site)) {
    const v = out[f]
    const m = typeof v === 'string' ? REF_RE.exec(v.trim()) : null
    if (!m || m[1] === HEADS.calc) continue
    const value = named(m, find)
    if (!value || 'calc' in value.from) return { refused: CARRIED_WORDS.recordGone(Number(m[2])) }
    // Put in above, or not of this place.
    if (value.own) return { refused: CARRIED_WORDS.ownOther(value.own) }
    out[f] = value.text
    sited.push({ label, value: { ...value, from: value.from } })
  }
  carried.push(...sited)
  let computed: ComputedWrite | undefined
  const nest = places.computed?.in
  const under = nest === undefined ? out : out[nest]
  if (places.computed && typeof under === 'object' && under !== null) {
    const left: Record<string, unknown> = { ...under }
    for (const [key, v] of Object.entries(under)) {
      const m = typeof v === 'string' ? REF_RE.exec(v.trim()) : null
      const at = m && m[1] === HEADS.calc ? places.computed.field(key) : null
      if (!m || !at) continue
      const value = named(m, find)
      if (!value) return { refused: CARRIED_WORDS.calcRecordGone(Number(m[2])) }
      if (!value.record) return { refused: CARRIED_WORDS.calcInRecord }
      if ((value.kind === 'number') !== at.number) return { refused: CARRIED_WORDS.calcRecordKind(at.label) }
      const { call, output } = value.record
      if (computed && JSON.stringify([computed.plugin, computed.name, computed.input, computed.answer]) !== JSON.stringify([call.plugin, call.name, call.input, call.answer])) return { refused: CARRIED_WORDS.calcRecordTwo }
      computed = { ...call, fields: { ...computed?.fields, [at.field]: output } }
      delete left[key]
      carried.push({ label: at.label, value, field: at.field })
    }
    if (nest === undefined) for (const key of Object.keys(out)) { if (!(key in left)) delete out[key] }
    else out[nest] = left
  }
  const misuse = carriedMisuse(out)
  if (misuse) return { refused: misuse }
  if (sited.length > 0) {
    out.note = [...(typeof input.note === 'string' && input.note !== '' ? [input.note] : []), carriedNote(sited)].join('\n')
    if ((out.note as string).length > NOTE_MAX) return { refused: CARRIED_WORDS.noteTooLong }
  }
  return { input: out, carried, ...(computed ? { computed } : {}) }
}

/** By what the values were looked up on the site, a line for each such field: seen by the person, who alone can tell that it is the wrong one. */
export const askedLines = (of: ReadonlyArray<{ asked?: { label: string; value: string } }>): string[] =>
  [...new Set(of.flatMap(({ asked }) => (asked ? [CARRIED_WORDS.lookedUp(asked.label, asked.value)] : [])))]

/** The values a write names by their numbers, for a person asked before it runs: which field, the value, where from; '' for none. */
export const carriedToRecord = (carried: readonly RecordedCarried[]): string =>
  [...carried.map(({ label, value, shown }) => CARRIED_WORDS.willRecord(label, shown ?? value.text, CARRIED_WORDS.cardFrom(value.from, carriedTime(value.from.at))) + (value.byAi ? CARRIED_WORDS.recordedByAi(value.byAi) : '')), ...askedLines(carried)].join('\n')

/** A run that would send a carried value with no card for the person to see first (a pre-approved Skill none of whose writes waits for a press). */
export const carriedUnseen = (values: readonly WorkValue[] | undefined, run: { needsApproval: boolean; trial?: boolean; frames: ReadonlyArray<{ confirm?: 'person' }> }): boolean =>
  !run.needsApproval && run.trial !== true && (values ?? []).some(v => v.from !== undefined) && !run.frames.every(f => f.confirm === 'person')
