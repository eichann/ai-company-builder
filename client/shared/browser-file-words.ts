/**
 * What is said of a file a site handed out to a reading run (electron/features/browser/file-reading.ts): to the operator and
 * the consultation AI in fixed words with no value and nothing of the file, to the member's card where the app read. Pure.
 */
import type { BrowserDownloadWord } from './browser-receive'
import { cleanLabel } from './browser-page'
import type { TableCount, TableProof } from './browser-table-count'
import type { TableReading } from './browser-table-reading'
import { saysAnyScale } from './browser-table-cells'

/** Told to the operator beside its action: words that explain themselves. */
export type BrowserFileWord =
  | Exclude<BrowserDownloadWord, 'file-received'>
  | 'file-read-and-counted-by-the-app' | 'file-read-by-an-ai-and-added-up-by-the-app' | 'file-read-but-it-has-other-dates-too' | 'file-read-but-the-condition-is-not-checked'
  | 'file-is-not-what-was-asked' | 'file-could-not-be-counted-for-certain'
  | 'site-still-at-work-with-the-press-before-if-it-makes-a-file-do-not-press-it-again'
  | 'file-kept' | 'file-could-not-be-kept'
  | 'row-picture-kept' | 'row-does-not-say-that' | 'row-could-not-be-pictured'

export function fileWordOf(count: TableCount): BrowserFileWord {
  if (!count.ok) return count.why === 'another-table' ? 'file-is-not-what-was-asked' : 'file-could-not-be-counted-for-certain'
  return count.of === 'asked' ? 'file-read-and-counted-by-the-app'
    : count.of === 'whole-file-not-the-period' ? 'file-read-but-it-has-other-dates-too' : 'file-read-but-the-condition-is-not-checked'
}

/** What is counted when only the file was asked for. */
export const ROWS_LABEL = '件数'

/** What the operator is told with each step of a run that can receive one. */
export const FILE_NOTE = 'サイトの書き出し・ダウンロードのボタンを押すと、アプリが CSV を受け取り、件数や合計を自分で数えます（Excel は読めません。3つまで）。PDF は読まずに、アプリがそのまま取っておきます（file-kept）。頼まれた時は、一覧の1行の画像も取っておけます：{"do":"keep_row","ref":<その行の中の要素の番号。番号が無ければ代わりに "words":"その行だけにある文字">,"date":"YYYY-MM-DD","amount":<数>}（日付と金額は行に書いてあるとおりで、返金などは符号をつける。無い行は書かない。どちらも無い行は words で指す）。行の文字に無ければ row-does-not-say-that になります。頼まれた期間や条件に、サイトの側で絞ってから出してください。結果は history の file に出ます。中身はあなたには見えません。file-read-and-counted-by-the-app か file-read-by-an-ai-and-added-up-by-the-app なら、数は分かっているので done で終えてください。file-kept も、受け取れたので、ほかに頼まれていなければ done で終えてください。'

/** A number of the whole file is never under the heading that was asked for: a later task would take it for the month's. */
export const fileHeading = (label: string, count: TableCount): string => (count.ok && count.of !== 'asked' ? `${label}（ファイル全体）` : label)

const SCALED = /^[十百千万億兆]+[円個件名人点枚台本冊部回箱]$/
/** A sum's heading wherever it goes from here, with the scale its number is in (千円): the number alone would be taken for 円. Null: a scale that is in no fixed word, and the sum stays here. */
export const sumHeading = (label: string, unit: string | null): string | null => (unit === null || !saysAnyScale(unit) ? label : SCALED.test(unit) ? `${label}（単位：${unit}）` : null)

/** A host as it is said: its end, which says whose it is, when it is long. */
export const shownHost = (host: string): string => `「${host.length > 100 ? `…${host.slice(-80)}` : host}」`
/** Under a number of a file another host handed out. */
const fromLine = (from: string | null) => (from ? [`${shownHost(from)}が出したファイルを数えました`] : [])
/** On the card: whose a file is that the operated site (`page`) did not hand out. */
export const fileSourceNote = (from: string, page: string): string => `受け取ったファイルには、${shownHost(from)}が出したものがあります（${shownHost(page)}の画面でボタンを押して、アプリが受け取りました）。心当たりのないアドレスなら、使わないでください`
/** The same to the consultation AI. */
export const fileSourceForAi = (from: string, page: string): string => `受け取ったファイルには、操作したサイト${shownHost(page)}ではなく${shownHost(from)}が出したものがあります（${shownHost(page)}はボタンを押した画面です）。そのファイルと、そこから数えた数字は、${shownHost(page)}のものとして伝えず、出どころを添えてユーザーに伝え、心当たりがあるか確かめてもらってください。`

/** Where the app counted, by line and column numbers alone. */
export function proofLine(p: TableProof, value: 'count' | 'sum', from: string | null = null): string {
  const out = p.leftOut.length === 0 ? '' : `、除いた行は${p.leftOut.length}行（${p.leftOut.slice(0, 5).join('・')}${p.leftOut.length > 5 ? ' ほか' : ''}行目）`
  const empty = value === 'sum' && p.emptyCells > 0 ? `、空のマス${p.emptyCells}` : ''
  const period = p.days ? `、${p.days.column}列目の日付は ${p.days.from}〜${p.days.to}` : ''
  return `${from ? shownHost(from) : 'サイト'}が出した CSV の${value === 'sum' ? `${p.column}列目、` : ''}${p.first}〜${p.last}行目をアプリが${value === 'sum' ? '合計' : '数えました'}${out}${empty}${period}`
}

const EXCEL = 'サイトが出したのは Excel のファイルでした。今読めるのは CSV だけです。サイトで CSV を選べるか、ユーザーに確かめてください。'
const NOT_RECEIVED = 'サイトのファイルを受け取れませんでした。件数や合計を推測して書かず、ユーザーに、サイトで直接ダウンロードして確かめるよう伝えてください。'
/** Files are not added up: told on the card and to the consultation AI alike. */
export const LAST_FILE_ONLY = '最後に受け取ったファイルだけの数です'
/** The consultation AI's sentence of what came of the run's files; empty: they answered what was asked. */
export function fileWordsForAi(last: BrowserFileWord): string {
  switch (last) {
    case 'file-read-and-counted-by-the-app': return ''
    case 'file-read-by-an-ai-and-added-up-by-the-app': return 'この数は、どの行を数え、どの行を引くかを係の AI が決め、アプリが足したものです。どう扱ったかと、別の読み方がある時のその数は、ユーザーのカードに出ています。見出しに（AI の読み）とある数は、掛けた倍率も AI の読みで、アプリは確かめていません。数を伝える時は、カードで扱い方を確かめるように添えてください。'
    case 'file-read-but-it-has-other-dates-too': return '数はファイル全体の件数・合計です。頼まれた期間だけには絞れていません。そのとおりにユーザーへ伝えてください。'
    case 'file-read-but-the-condition-is-not-checked': return '数はファイル全体の件数・合計です。頼まれた条件に絞れているかは確かめられていません。そのとおりにユーザーへ伝えてください。'
    case 'file-is-not-what-was-asked': return 'サイトが出したファイルは、頼まれた物の表ではなさそうでした。数は出していません。どのファイルがよいか、ユーザーに確かめてください。'
    case 'file-could-not-be-counted-for-certain': return 'サイトのファイルは受け取りましたが、数を確かに言い切れなかったので、出していません。推測して書かず、ユーザーに、サイトで直接ダウンロードして確かめるよう伝えてください。'
    case 'site-still-at-work-with-the-press-before-if-it-makes-a-file-do-not-press-it-again': return 'サイトの用意に時間がかかり、ファイルを受け取れませんでした。ユーザーに、サイトで直接ダウンロードするよう伝えてください。'
    case 'excel-not-readable': return EXCEL
    // Where it lies is told beside it (`keptWordsForAi`).
    case 'file-kept': return ''
    // Of a row, never the last word of a file.
    case 'row-picture-kept': case 'row-does-not-say-that': case 'row-could-not-be-pictured': return ''
    case 'file-could-not-be-kept': return 'サイトのファイルは届きましたが、置けませんでした。ユーザーに、サイトで直接ダウンロードするよう伝えてください。'
    case 'larger-than-100mb': return 'サイトが出したファイルは 100MB を超えていて、受け取れませんでした。期間などを絞って、もう一度頼むようユーザーに伝えてください。'
    default: return NOT_RECEIVED
  }
}

/** What was read off a pictured row, each marked where the app cannot say it: an unsure amount is never called yen. */
function rowWords(row: { date: string | null; amount: number | null; dateSure: boolean; amountSure: boolean }): string {
  const read = [
    row.date ? `日付 ${row.date}${row.dateSure ? '' : '（AI の読み。アプリは言い切れません）'}` : '',
    row.amount === null ? '' : row.amountSure ? `金額 ${row.amount}円` : `金額 ${row.amount}（AI の読み。通貨と単位はアプリは言い切れません）`,
  ].filter(Boolean)
  return read.length > 0 ? `（一覧の1行の画像。${read.join('・')} は行の文字にあります）` : '（一覧の1行の画像）'
}

/** The name each kept file goes by, for the consultation AI to attach or have put together later: it opens nothing. */
export const keptWordsForAi = (kept: ReadonlyArray<{ ref: string; tooLargeToAttach: boolean; from?: string; row?: { date: string | null; amount: number | null; dateSure: boolean; amountSure: boolean } }>): string => (kept.length === 0 ? '' : [
  'サイトから受け取ったファイルを、このPCのアプリの中に置きました。あなたは中身を開けません。送る前のカードには、出せる分の中身が出ます。送る作業で添付する時や、プラグインのプログラムに渡す時は、下の名前をそのまま files に指定してください。7日を過ぎると使えなくなり、このPCで守りのないAIを使うと消えます。',
  ...kept.map(k => `- ${k.ref}${k.from ? `（${shownHost(k.from)}が出した物）` : ''}${k.tooLargeToAttach ? '（10MB を超えるので添付はできません）' : ''}${k.row ? rowWords(k.row) : ''}`),
].join('\n'))

/** The count's numbers as the member's card draws them (outside text in `how` and the AI's `others`: never the consultation AI's). */
export interface CountedFile {
  values: Array<{ label: string; text: string }>
  /** Always right under the numbers, never behind ［くわしく］: how the rows were taken, what the file says of its unit, … */
  how: string[]
  /** The other way of reading it, one line each, with its number. */
  others: string[]
  /** Who did what. */
  by: string
  /** Where, by line and column. */
  proof: string[]
}

/** Of amounts with something written beside the number: the person's card alone, it is the file's own words. */
const FORM_DID = { add: '合計に足しました', subtract: '合計から引きました', leave: '合計に入れていません' } as const
const emptyCells = (n: number) => (n > 0 ? [`足す列が空の行が${n}行あります（件数には入り、合計には足していません）`] : [])
const daysOf = (days: TableProof['days']) => (days ? [`数えた行の日付は、${days.from}${days.from === days.to ? '' : `〜${days.to}`}です`] : [])
const UNSURE = '読み取れませんでした'
const shown = (n: number) => n.toLocaleString('ja-JP', { maximumFractionDigits: 20 }).replace('-', '−')

export function countedFile(items: readonly string[], c: TableCount & { ok: true }, from: string | null = null): CountedFile {
  const unit = c.unit?.of === 'column' ? c.unit.text : ''
  return {
    values: c.values.map((v, i) => ({ label: fileHeading(items[i], c), text: v === null ? UNSURE : `${shown(v)}${c.kinds[i] === 'sum' ? unit : ''}` })),
    how: [
      ...fromLine(from),
      ...daysOf(c.proof.days),
      ...(c.of === 'whole-file-not-the-period' ? ['頼まれた期間だけには絞れていません。ファイル全体の数です'] : c.of === 'whole-file-not-checked' ? ['頼まれた条件に絞れているかは確かめられていません。ファイル全体の数です'] : []),
      ...(c.unit?.of === 'table' ? [`ファイルに「単位：${c.unit.text}」とあります`] : []),
      ...(c.values.some((v, i) => v !== null && c.kinds[i] === 'sum') ? c.forms.map(f => `「${cleanLabel(f.shape, 40)}」と書いた${f.count}件は、${FORM_DID[f.did]}（N は数。AI の判断です）`) : []),
      ...(c.values.some((v, i) => v !== null && c.kinds[i] === 'sum') ? emptyCells(c.proof.emptyCells) : []),
      ...(c.values.includes(null) && c.proof.sameNamed.length > 0 ? [`同じ名前の列があります（左から${c.proof.sameNamed.join('・')}番目）`] : []),
    ],
    others: [], by: 'アプリが数えました',
    proof: [...new Set(c.kinds.flatMap((k, i) => (k && c.values[i] !== null ? [proofLine(c.proof, k, from)] : [])))],
  }
}

const scaledWords = (scaled: TableReading['scaled']): string[] => scaled.map(s => `${s.lines.slice(0, 5).join('・')}${s.lines.length > 5 ? ` ほか（全${s.lines.length}行）` : ''}行目は、AI の読みで×${shown(s.by)}にしました`)
/** A sum with a factor in it is the AI's reading, number and unit: its heading says so wherever the number goes. */
export const readHeading = (label: string, r: Pick<TableReading, 'scaled'>, kind: TableReading['kinds'][number] | undefined): string => (kind === 'sum' && r.scaled.length > 0 ? `${label}（AI の読み）` : label)

export function readFile(items: readonly string[], r: TableReading, from: string | null = null): CountedFile {
  const text = (v: number, i: number, unit: string | null = r.unit) => `${shown(v)}${r.kinds[i] === 'sum' ? unit ?? '' : ''}`
  return {
    values: r.values.map((v, i) => ({ label: readHeading(items[i], r, r.kinds[i]), text: v === null ? UNSURE : text(v, i) })),
    how: [...fromLine(from), ...daysOf(r.days), ...scaledWords(r.scaled), r.how, `見出しなども入れた${r.rows.of}行のうち、${r.rows.counted}行を数えました`, ...emptyCells(r.emptyCells)],
    // The numbers first: where the line is cut (`readLine`), the AI's words go and the number stays.
    others: r.others.map(o => {
      const numbers = o.values.flatMap((v, i) => (v === null || (v === r.values[i] && o.unit === r.unit) ? [] : [`${items[i]} ${text(v, i, o.unit)}`])).join('、')
      const scaled = scaledWords(o.scaled).map(w => `（${w}）`).join('')
      return o.by === 'ai' ? `別の読み方では ${numbers}${scaled}：${o.how}` : `${o.how} ${numbers}${scaled}`
    }),
    by: r.scaled.length > 0 ? '数と単位は AI の読みです（行の扱いと倍率は AI が決め、アプリは確かめていません）' : '行の扱いは AI が決め、アプリが数えて足しました', proof: [],
  }
}
/** A carried value's line holds this much (browser-carried.ts `readCarriedFrom`): a longer one, and the card of the send is dropped. */
const LINE_MAX = 400
const MORE = '…（続きは読み取りのカード）'
/** Beside a value of such a reading wherever it is carried (the card before a send too). */
export const readLine = (f: CountedFile): string => {
  const parts = [f.by, ...f.how, ...f.others]
  const whole = parts.join('。')
  if (whole.length <= LINE_MAX) return whole
  // The longest parts are cut, each from its end, so that no part is lost whole.
  const cut = (each: number) => `${parts.map(p => (p.length <= each ? p : `${p.slice(0, each - 1).replace(/[\uD800-\uDBFF]$/, '')}…`)).join('。')}${MORE}`
  let each = LINE_MAX
  while (each > 1 && cut(each).length > LINE_MAX) each--
  return cut(each)
}
