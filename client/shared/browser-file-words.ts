/**
 * What is said of a file a site handed out to a reading run (electron/features/browser/file-reading.ts): to the operator and
 * the consultation AI in fixed words with no value and nothing of the file, to the member's card where the app read. Pure.
 */
import type { BrowserDownloadWord } from './browser-receive'
import type { TableCount, TableProof } from './browser-table-count'

/** Told to the operator beside its action: words that explain themselves. */
export type BrowserFileWord =
  | Exclude<BrowserDownloadWord, 'file-received'>
  | 'file-read-and-counted-by-the-app' | 'file-read-but-it-has-other-dates-too' | 'file-read-but-the-condition-is-not-checked'
  | 'file-is-not-what-was-asked' | 'file-could-not-be-counted-for-certain'
  | 'site-still-at-work-with-the-press-before-if-it-makes-a-file-do-not-press-it-again'

export function fileWordOf(count: TableCount): BrowserFileWord {
  if (!count.ok) return count.why === 'another-table' ? 'file-is-not-what-was-asked' : 'file-could-not-be-counted-for-certain'
  return count.of === 'asked' ? 'file-read-and-counted-by-the-app'
    : count.of === 'whole-file-not-the-period' ? 'file-read-but-it-has-other-dates-too' : 'file-read-but-the-condition-is-not-checked'
}

/** What the operator is told with each step of a run that can receive one. */
export const FILE_NOTE = 'サイトの書き出し・ダウンロードのボタンを押すと、アプリが CSV を受け取り、件数や合計を自分で数えます（Excel・PDF は読めません。3つまで）。頼まれた期間や条件に、サイトの側で絞ってから出してください。結果は history の file に出ます。中身はあなたには見えません。file-read-and-counted-by-the-app なら、数は分かっているので done で終えてください。'

/** A number of the whole file is never under the heading that was asked for: a later task would take it for the month's. */
export const fileHeading = (label: string, count: TableCount): string => (count.ok && count.of !== 'asked' ? `${label}（ファイル全体）` : label)

/** Where the app counted, by line and column numbers alone. */
export function proofLine(p: TableProof, value: 'count' | 'sum'): string {
  const out = p.leftOut.length === 0 ? '' : `、除いた行は${p.leftOut.length}行（${p.leftOut.slice(0, 5).join('・')}${p.leftOut.length > 5 ? ' ほか' : ''}行目）`
  const empty = value === 'sum' && p.emptyCells > 0 ? `、空のマス${p.emptyCells}` : ''
  const period = p.period ? `、${p.period.column}列目の日付は全部 ${p.period.from}〜${p.period.to}` : ''
  return `サイトが出した CSV の${value === 'sum' ? `${p.column}列目、` : ''}${p.first}〜${p.last}行目をアプリが${value === 'sum' ? '合計' : '数えました'}${out}${empty}${period}`
}

const EXCEL = 'サイトが出したのは Excel のファイルでした。今読めるのは CSV だけです。サイトで CSV を選べるか、ユーザーに確かめてください。'
const NOT_RECEIVED = 'サイトのファイルを受け取れませんでした。件数や合計を推測して書かず、ユーザーに、サイトで直接ダウンロードして確かめるよう伝えてください。'
/** The consultation AI's sentence of what came of the run's files; empty: they answered what was asked. */
export function fileWordsForAi(last: BrowserFileWord): string {
  switch (last) {
    case 'file-read-and-counted-by-the-app': return ''
    case 'file-read-but-it-has-other-dates-too': return '数はファイル全体の件数・合計です。頼まれた期間だけには絞れていません。そのとおりにユーザーへ伝えてください。'
    case 'file-read-but-the-condition-is-not-checked': return '数はファイル全体の件数・合計です。頼まれた条件に絞れているかは確かめられていません。そのとおりにユーザーへ伝えてください。'
    case 'file-is-not-what-was-asked': return 'サイトが出したファイルは、頼まれた物の表ではなさそうでした。数は出していません。どのファイルがよいか、ユーザーに確かめてください。'
    case 'file-could-not-be-counted-for-certain': return 'サイトのファイルは受け取りましたが、数を確かに言い切れなかったので、出していません。推測して書かず、ユーザーに、サイトで直接ダウンロードして確かめるよう伝えてください。'
    case 'site-still-at-work-with-the-press-before-if-it-makes-a-file-do-not-press-it-again': return 'サイトの用意に時間がかかり、ファイルを受け取れませんでした。ユーザーに、サイトで直接ダウンロードするよう伝えてください。'
    case 'excel-not-readable': return EXCEL
    case 'larger-than-100mb': return 'サイトが出したファイルは 100MB を超えていて、受け取れませんでした。期間などを絞って、もう一度頼むようユーザーに伝えてください。'
    default: return NOT_RECEIVED
  }
}
