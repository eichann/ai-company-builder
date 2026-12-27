/**
 * From the rows a site's file gave (held by the app under a name, features/browser/held-rows.ts) to a list that goes into
 * another site row by row (browser-list-run.ts). Two AIs without tools point; neither writes a value:
 *
 * - one says, by its number, which column goes under which heading of the Skill (`BROWSER_ROW_COLUMNS_PROMPT`);
 * - one says of every row whether what was asked for takes it in (`BROWSER_ROW_CHOICE_PROMPT`), and by which dates and words
 *   that can be told. What a request means is its judgment; the app only goes over the dates and the words again, and what
 *   does not hold keeps a row back. Nothing here ever puts a row in that the AI left out.
 *
 * What always holds: a list begins only with an answer for every row and a column for every heading; every row is told of,
 * going in or left aside with its reason. The consultation AI hears counts and the Skill's own headings, no word of the table.
 * Pure. Removing the feature: this file, electron/features/browser/rows-to-list.ts, `rows` of the work tool's `list`, and
 * `aside` / `received` of browser-list*.ts.
 */
import { outsideValue, type OutsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE } from './browser-browse'
import type { ListTable } from './browser-list'
import { cleanLabel } from './browser-page'
import { said, wholeDay } from './browser-point'
import { cellDay } from './browser-table-cells'
import type { TakenRows } from './browser-table-count'
import { sameSpelling } from './written-values'

/** `rows`: as many as one reading was seen to get right (tried); `chars` of the table; what the AI is shown of a column. */
export const ROWS_TO_LIST_LIMITS = Object.freeze({ rows: 200, chars: 60_000, shown: 5, reason: 80, checks: 5, words: 10, columnsMs: 60_000, rowsMs: 180_000 })
const L = ROWS_TO_LIST_LIMITS

/** The rows with where they come from: `at` when they were received, `asked` what for; `period`: the dates that was, where it was for any. */
export interface ReceivedRows extends TakenRows { from: RowsFrom }
export interface RowsFrom { site: string; at: string; asked: string; period: { column: number; from: string; to: string } | null }

export const BROWSER_ROW_COLUMNS_PROMPT = [
  'あなたは会社が登録したサイトから届いた表の列を、別のサイトに入れる欄に合わせる係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"columns":[<列の番号か null>, …]}',
  'columns は、fields の1つずつについて、その欄に入れる値が入っている列の番号。fields と同じ順に、同じ数だけ返す。',
  '列の値は、書いてあるまま欄に入る。計算・単位の換算・2つの列をつなぐことはしない。',
  '見出しの名前だけでなく、values の中身、above（表より上の文）、request（本人の頼み）も見て決める。',
  '次の時は、その欄を null にする。合う列が無い。そのまま入れると単位や意味が違う。合いそうな列が2つ以上あり、request や見出しで1つに決まらない。見出しと中身が食い違う。欄が「だれの名前か」「何の番号か」「いつの日か」まで言っているのに、見出し・above・request・ほかの列からそれが言い切れない（たぶんそうだ、で選ばない）。',
  '言い方が違うだけで同じ物を指すと分かる列（氏名とお名前、品番と商品コード）や、request の言葉や見出しの違いで1つに決まる列は、そのまま番号を返す。',
  '近いだけの列を選ばない。違う値が入るより、null のほうがよい。null にすると、本人に聞く。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

export const BROWSER_ROW_CHOICE_PROMPT = [
  'あなたは、サイトから届いた表のうち、どの行を別のサイトに入れてよいかを見分ける係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"rows":[{"row":<table の行の番号>,"go":<true か false>,"why":"<false の時の理由。短く。true の時は書かない>"}, …],"checks":[…]}',
  'rows には、table の行を全部、1つずつ入れる。',
  'go は、request の条件に合うと、その行に書いてある事だけで言い切れる時だけ true。使わない列も見る（取消・変更・返金などは、別の列や備考に書いてある事がある）。',
  '条件に合わない行、1件の中身でない行（小計・合計・注意書き）、書いてある事が食い違う行、決め手の値が空・読めない・どちらとも取れる行は false。',
  '入れてはいけない行を入れるより、残して本人に見せるほうがよい。why は本人がそのまま読む。',
  'checks は、request の条件のうち、アプリがもう一度確かめられる物だけ。期間は {"column":<日付の列の番号>,"from":"YYYY-MM-DD","to":"YYYY-MM-DD"}（今日は today）、決まった言葉は {"column":<列の番号>,"words":["<入れてよい行のマスに書いてある言葉のまま>", …]}。request が言っていない条件は書かない。無ければ空の一覧。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

// Each cell in its own quotes: one with a separator in it is never two.
const line = (cells: readonly string[]) => JSON.stringify(cells.map(c => c.replace(/\s+/g, ' ')))

/** All that the first is given: the Skill's headings, what was asked, and of each column a few cells from the first row to the last. */
export function rowColumnsMaterial(rows: TakenRows, labels: readonly string[], request: string): { fields: readonly string[]; request: string; above: OutsideValue[]; columns: Array<{ column: number; heading: OutsideValue; values: OutsideValue[] }> } {
  const n = Math.min(L.shown, rows.rows.length)
  const at = [...new Set(Array.from({ length: n }, (_, i) => (n === 1 ? 0 : Math.round((i * (rows.rows.length - 1)) / (n - 1)))))]
  return {
    fields: labels, request, above: rows.above.map(cells => outsideValue(line(cells))),
    columns: rows.columns.map((heading, c) => ({ column: c + 1, heading: outsideValue(heading), values: at.map(r => outsideValue((rows.rows[r][c] ?? '').slice(0, 200))) })),
  }
}

const parsed = (text: string): Record<string, unknown> | null => {
  try { const v: unknown = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); return v && typeof v === 'object' ? v as Record<string, unknown> : null } catch { return null }
}

/** For each heading its column (from 0), or null where it was left open; two headings of one column are both open. Null: not in its form. */
export function readRowColumns(text: string, labels: number, columns: number): Array<number | null> | null {
  const v = parsed(text)?.columns
  if (!Array.isArray(v) || v.length !== labels || !v.every(c => c === null || (Number.isSafeInteger(c) && c >= 1 && c <= columns))) return null
  return (v as Array<number | null>).map(c => (c === null || v.indexOf(c) !== v.lastIndexOf(c) ? null : c - 1))
}

/** What the app itself can go over: a day within, or one of the words. */
export type RowCheck = { column: number; from: string; to: string } | { column: number; words: readonly string[] }
export interface RowChoice { aside: Readonly<Record<number, string>>; checks: readonly RowCheck[] }

/** All that the second is given. `today`: YYYY-MM-DD. Null: more than it can go over in one reading. */
export function rowChoiceMaterial(rows: TakenRows, request: string, today: string): { today: string; request: string; above: OutsideValue[]; table: OutsideValue } | null {
  const table = [`列の番号: ${JSON.stringify(rows.columns.map((c, i) => `${i + 1}=${c.replace(/\s+/g, ' ')}`))}`, ...rows.rows.map((r, i) => `${i + 1}: ${line(r)}`)].join('\n')
  return rows.rows.length > L.rows || table.length > L.chars ? null : { today, request, above: [...rows.above, ...rows.leftOut].map(cells => outsideValue(line(cells))), table: outsideValue(table) }
}

const UNSAID = '頼まれた条件に合うと言い切れません'
const day = (v: unknown): v is string => typeof v === 'string' && wholeDay(v) === v

function checkOf(v: unknown, columns: number): RowCheck | null {
  const c = v as { column?: unknown; from?: unknown; to?: unknown; words?: unknown } | null
  if (!c || !Number.isSafeInteger(c.column) || (c.column as number) < 1 || (c.column as number) > columns) return null
  const column = (c.column as number) - 1
  if (c.words !== undefined) return Array.isArray(c.words) && c.words.length > 0 && c.words.length <= L.words && c.words.every(w => typeof w === 'string' && said(w) !== '') ? { column, words: c.words as string[] } : null
  return day(c.from) && day(c.to) && c.from <= c.to ? { column, from: c.from, to: c.to } : null
}

/** Every row once, going or left aside with a reason, and the checks; anything else is no answer at all. */
export function readRowChoice(text: string, rows: number, columns: number): RowChoice | null {
  const v = parsed(text)
  if (!v || !Array.isArray(v.rows) || v.rows.length !== rows || !Array.isArray(v.checks) || v.checks.length > L.checks) return null
  const aside: Record<number, string> = {}
  const seen = new Set<number>()
  for (const r of v.rows as Array<{ row?: unknown; go?: unknown; why?: unknown } | null>) {
    if (!r || !Number.isSafeInteger(r.row) || (r.row as number) < 1 || (r.row as number) > rows || seen.has(r.row as number) || typeof r.go !== 'boolean') return null
    seen.add(r.row as number)
    if (!r.go) aside[(r.row as number) - 1] = (typeof r.why === 'string' && cleanLabel(r.why, L.reason)) || UNSAID
  }
  const checks = v.checks.map(c => checkOf(c, columns))
  return checks.includes(null) ? null : { aside, checks: checks as RowCheck[] }
}

/**
 * Gone over again by the app: a row that does not hold is left aside too. One left aside stays so, whatever its dates say. A
 * day written in a way the app cannot read says nothing against the AI's reading of it: `unread` of the rows that go, for the card.
 */
export function checkedAside(rows: TakenRows, choice: RowChoice, period: RowsFrom['period']): { aside: Record<number, string>; unread: number } {
  const checks: readonly RowCheck[] = [...choice.checks, ...(period ? [period] : [])]
  const aside: Record<number, string> = { ...choice.aside }
  const unread = new Set<number>()
  rows.rows.forEach((cells, row) => {
    for (const c of checks) {
      if (row in aside) return
      const cell = cells[c.column] ?? ''
      const name = cleanLabel(rows.columns[c.column] ?? '', 40) || `${c.column + 1}列目`
      if ('words' in c) {
        if (!c.words.some(w => sameSpelling(w) === sameSpelling(cell))) aside[row] = `${name}が${c.words.map(w => `「${cleanLabel(w, 20)}」`).join('か')}ではありません`
      } else {
        const is = cellDay(cell)
        if (is === null) unread.add(row)
        else if (is < c.from || is > c.to) aside[row] = `${name}が、頼まれた期間（${c.from}〜${c.to}）の外です`
      }
    }
  })
  return { aside, unread: [...unread].filter(row => !(row in aside)).length }
}

/** Only the columns that go somewhere, by their numbers and in the file's order: a heading that is empty or stands twice says which one it is. */
export function narrowedTo(rows: TakenRows, columns: readonly number[], labels: readonly string[]): { table: ListTable; columns: Array<{ column: string; label: string }>; unused: string[] } {
  const names = rows.columns.map((h, i) => {
    const name = said(h)
    return name === '' ? `${i + 1}列目` : rows.columns.some((o, k) => k !== i && said(o) === name) ? `${name}（${i + 1}列目）` : name
  })
  const used = columns.map((at, i) => ({ at, label: labels[i] })).sort((a, b) => a.at - b.at)
  return {
    table: { columns: used.map(u => names[u.at]), rows: rows.rows.map(r => used.map(u => r[u.at] ?? '')) },
    columns: used.map(u => ({ column: names[u.at], label: u.label })),
    unused: names.filter((_, i) => !columns.includes(i)),
  }
}

/** The card's account of rows that came from a site: whole numbers and the app's own times, and the file's lines that are no rows. */
export interface ListReceived { site: string; at: string; rows: number; period: { from: string; to: string } | null; /** The app went over dates or words again; `unread`: of the rows that go, those whose day it could not read. */ checked: boolean; unread: number; /** Lines of the file beside the rows, as they stand. */ beside: string[] }
export const receivedOf = (rows: ReceivedRows, choice: RowChoice, unread: number): ListReceived => ({
  site: rows.from.site, at: rows.from.at, rows: rows.rows.length, period: rows.from.period && { from: rows.from.period.from, to: rows.from.period.to },
  checked: choice.checks.length > 0 || rows.from.period !== null, unread, beside: [...rows.above, ...rows.leftOut].map(cells => cleanLabel(cells.filter(c => c.trim() !== '').join(' '), 200)).slice(0, 20),
})

export const ROWS_TO_LIST_WORDS = Object.freeze({
  // To the consultation AI: no word of the table.
  held: (rows: string, count: number) => `受け取った表の ${count} 行は、アプリが「${rows}」として預かっています（2時間まで）。この行を別のサイトに入れる時は、browser_work の list に、rows（この名前）と labels（Skill の bind の見出し）を書いてください。ファイルを落とし直してもらったり、値を書き写したりしないでください。`,
  notHeld: 'この表は大きすぎて、別のサイトに入れる分は預かれませんでした。入れる時は、期間などを分けて受け取り直してください。',
  gone: 'その rows の行は、もうありません（預かるのは2時間まで。アプリを閉じると消えます）。サイトには何も書いていません。元のサイトから、もう一度受け取ってください。',
  badLabels: 'list の labels が正しくありません。Skill の browser.yaml の bind に書いてある見出しを、重ねずに 16 個まで、そのまま書いてください。サイトには何も書いていません。',
  tooMany: (rows: number) => `受け取った表は ${rows} 行あり、一度に見分けられる量を超えています。サイトには何も書いていません。期間などを分けて、受け取り直してください。`,
  tooManyGo: (rows: number, max: number) => `入れる行が ${rows} 件あります。一度に頼めるのは ${max} 件までです。サイトには何も書いていません。期間などを分けて、受け取り直してください。`,
  columnsOpen: (labels: readonly string[]) => `この見出しに入れる列を、受け取った表から1つに決められませんでした：${labels.join('、')}。サイトには何も書いていません。どの列の値を入れるかをユーザーに聞き、答えを task に書いて、同じ rows でもう一度頼んでください。`,
  notRead: '受け取った表を確かめられませんでした。サイトには何も書いていません。行はまだ預かっているので、同じ rows でもう一度頼めます。',
  noneGo: (rows: number) => `受け取った ${rows} 行に、頼まれた条件に合うと言い切れる行がありませんでした。サイトには何も書いていません。残した行と理由は、カードに出ています。ユーザーに見てもらってください。`,
  aside: (n: number) => `ほかの ${n} 行は、頼まれた条件に合うと言い切れないので残しました。理由はカードに出ています。`,
  // On the member's card.
  from: ({ site, rows, period }: ListReceived, at: string) => `${site} から ${at} に受け取った ${rows} 行（期間：${period ? `${period.from}〜${period.to}` : '分かりません'}）`,
  chosenBy: ({ checked, unread }: Pick<ListReceived, 'checked' | 'unread'>) => `入れる行は AI が見分けました。${!checked ? 'アプリでは確かめ直していません。' : `日付や決まった言葉は、アプリも確かめました${unread > 0 ? `（${unread} 行は、日付の書き方がアプリでは読めず、AI だけの見分けです）` : ''}。`}`,
  asideTitle: (n: number) => `残した行が ${n} 件あります`,
  asideToo: (why: string) => `残した理由：${why}`,
  asideNote: '頼まれた条件に合うと言い切れないので、入れません。入れる物があれば、その行だけ選べます。',
  beside: (lines: readonly string[]) => `ファイルにあった、行ではない文：${lines.join('／')}`,
})
