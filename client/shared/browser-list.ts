/**
 * The same input many times (owner decision 2026-12-24, 案2): a table whose every row goes into a site once. What the
 * member's card says about the table and its rows — which rows look unlike the others and why, which go, what they add up
 * to, and where each row stands. Pure: rules and words. The app reads the table itself (the AI only says which column goes
 * into which field), and the server alone decides what one press may send (services/browser-requests.ts `listApproval`).
 *
 * Nothing here knows a subject: every rule looks at the values of a column among themselves. Removing the feature: this
 * file, the list card and what runs it.
 */
import { BROWSER_REQUEST_LIST, BROWSER_REQUEST_PRESSES } from '../../shared/core/browser-request'

/** A table as its reader hands it over (a file of a site, one a member attached): the words as they stand, row by row. */
export interface ListTable {
  columns: readonly string[]
  /** Each as long as `columns`; an empty cell is ''. */
  rows: ReadonlyArray<readonly string[]>
}

/**
 * Where a row stands. `todo` nothing sent; `sending` on its way; `done`; `refused` the site said no and it was seen not to
 * be in; `not-sent` ended without being sent; `unknown` nobody can say (the rest waits for the person's answer).
 */
export type ListRowState = 'todo' | 'sending' | 'done' | 'refused' | 'not-sent' | 'unknown'

/** A row's state with its reason; `byPerson`: nobody saw its result, and the member said it was in after looking at the site. */
export interface ListRowNow { state: ListRowState; why?: string; byPerson?: true }
export type ListRowStates = Readonly<Record<number, ListRowNow>>

/** Why a row looks unlike the others; `column` is the cell to look at. */
export interface ListOdd { kind: 'empty' | 'formula' | 'large' | 'small' | 'same' | 'rare'; column: number; why: string }

/** What the member decided on the card: cells put right in place, and rows they chose to send or leave out. */
export interface ListEdits {
  cells: Readonly<Record<number, Readonly<Record<number, string>>>>
  go: Readonly<Record<number, boolean>>
}
export const NO_LIST_EDITS: ListEdits = Object.freeze({ cells: {}, go: {} })

const flat = (v: string) => v.normalize('NFKC').replace(/\s+/g, ' ').trim()

/** An amount: its number and what stands around it (「¥1,200」「3 個」). A word before it (「机 1」), a leading zero or a long run of digits is a number's name, not an amount. */
function amount(value: string): { n: number; around: string } | null {
  const m = /^(\p{Sc}?)\s*(-?)(\d{1,3}(?:,\d{3})+|\d{1,15})(\.\d+)?\s*([^\d\s]{0,3})$/u.exec(flat(value))
  if (!m || (/^0\d/.test(m[3]))) return null
  return { n: Number(`${m[2]}${m[3].replace(/,/g, '')}${m[4] ?? ''}`), around: `${m[1]}|${m[5]}` }
}

/** Nearly every value once: the column names its rows. */
const mostlyOnce = (cells: readonly string[]) => new Set(cells.map(flat)).size * 5 >= cells.length * 4

/** The amounts of a column, by row (null: an empty cell), or null when the column does not hold amounts. */
function amountsOf(cells: readonly string[]): Array<number | null> | null {
  const read = cells.map(c => (flat(c) === '' ? null : amount(c)))
  const said = read.filter(a => a !== null)
  if (said.length < 2 || read.some((a, i) => a === null && flat(cells[i]) !== '') || said.some(a => a.around !== said[0].around)) return null
  // Digits alone, all of one length and hardly any twice: numbers that name things (a staff number, a session's), not amounts.
  const bare = said[0].around === '|' && !cells.some(c => /[,.]/.test(c))
  if (bare && new Set(cells.map(c => flat(c).length)).size === 1 && mostlyOnce(cells)) return null
  return read.map(a => a?.n ?? null)
}

/** Few words used again and again (a kind, a term), so that a word used once stands out. */
const RARE_CHOICE = { rowsPerWord: 5, rows: 10 }
/** Times larger or smaller than the ordinary amount of its column. */
const FAR = 10

const middle = (ns: number[]) => { const s = [...ns].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)] }
const times = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString('ja-JP')

export const listColumn = (table: ListTable, column: number): string[] => table.rows.map(r => r[column] ?? '')

/** The words a column chooses from, when it is one of a few used again and again; else null. */
export function listChoices(cells: readonly string[]): string[] | null {
  const said = cells.map(flat).filter(c => c !== '')
  const words = [...new Set(said)]
  if (said.length < RARE_CHOICE.rows || words.length * RARE_CHOICE.rowsPerWord > said.length || amountsOf(cells)) return null
  return words
}

/** Why this table cannot go into a site row by row, in the member's words, or null. A heading names the value on every card, so each needs its own. */
export function listTableProblem(table: ListTable): string | null {
  const labels = table.columns.map(flat)
  if (table.rows.length === 0) return '表に行がありません'
  const empty = labels.indexOf('')
  if (empty >= 0) return `${empty + 1}列目の見出しが空です。見出しを書いてから、もう一度渡してください`
  const twice = labels.find((l, i) => labels.indexOf(l) !== i)
  return twice === undefined ? null : `見出しの「${twice}」が2つあります。違う名前にしてから、もう一度渡してください`
}

/** The rows that look unlike the others, each with its reasons in the member's words. Found by the app's rules, never by the AI. */
export function listOdds(table: ListTable): Map<number, ListOdd[]> {
  const found = new Map<number, ListOdd[]>()
  const add = (row: number, odd: ListOdd) => found.set(row, [...(found.get(row) ?? []), odd])
  let named = false
  table.columns.forEach((label, column) => {
    const cells = listColumn(table, column)
    const filled = cells.filter(c => flat(c) !== '').length
    // A column most rows leave empty is one that may be empty.
    if (filled * 2 > cells.length) cells.forEach((c, row) => { if (flat(c) === '') add(row, { kind: 'empty', column, why: `${label}が空です` }) })

    cells.forEach((c, row) => { if (flat(c).startsWith('=')) add(row, { kind: 'formula', column, why: `${label}が、計算した値でなく式のままです（${flat(c)}）` }) })

    const amounts = amountsOf(cells)
    if (amounts) {
      const said = amounts.filter(n => n !== null)
      const usual = middle(said)
      if (usual > 0 && said.length >= 3) amounts.forEach((n, row) => {
        if (n === null) return
        if (n >= usual * FAR) add(row, { kind: 'large', column, why: `${label}が、ふつうの行（${flat(cells[amounts.indexOf(usual)])} ほど）の約 ${times(n / usual)} 倍です` })
        else if (n * FAR <= usual) add(row, { kind: 'small', column, why: n > 0 ? `${label}が、ふつうの行の約 ${times(usual / n)} 分の1です` : `${label}が ${flat(cells[row])} です` })
      })
      return
    }

    const choices = listChoices(cells)
    if (choices) {
      const count = new Map(choices.map(w => [w, cells.filter(c => flat(c) === w).length]))
      cells.forEach((c, row) => { if (count.get(flat(c)) === 1) add(row, { kind: 'rare', column, why: `${label}が「${flat(c)}」なのは、この行だけです` }) })
      return
    }

    // The first column that names its row (nearly every value once): the same name twice.
    if (named || !mostlyOnce(cells)) return
    named = true
    const seen = new Map<string, number>()
    cells.forEach((c, row) => {
      const word = flat(c)
      if (word === '') return
      const before = seen.get(word)
      if (before === undefined) seen.set(word, row)
      else add(row, { kind: 'same', column, why: `${before + 1}行目と、${label}が同じです（${word}）` })
    })
  })
  return found
}

/**
 * The second row to look at: the one whose choices differ most from the first's, so that one look finds more mix-ups. An
 * odd row is not a good example of the others.
 */
export function listSecondRow(table: ListTable, first: number, open: (row: number) => boolean = () => true): number | null {
  const odd = listOdds(table)
  const choosing = table.columns.map((_, c) => c).filter(c => listChoices(listColumn(table, c)))
  let best: number | null = null
  let most = -1
  table.rows.forEach((row, i) => {
    if (i === first || odd.has(i) || !open(i)) return
    const differs = choosing.filter(c => flat(row[c]) !== flat(table.rows[first][c])).length
    if (differs > most) { most = differs; best = i }
  })
  return best
}

export interface ListCell { text: string; odd: boolean; /** Another value than the table gave: the member put it right here. */ edited: boolean }
export interface ListRowView { row: number; cells: ListCell[]; state: ListRowState; why: string | null; odds: ListOdd[]; goes: boolean }
export interface ListTableView {
  columns: Array<{ label: string; amount: boolean; choices: string[] | null }>
  rows: ListRowView[]
  /** The column that names a row for the member (「17行目 つばさ物流」). */
  nameColumn: number
  /** Rows a press sends now. */
  going: number
  /** Rows not sent and not chosen. */
  left: number
  sums: Array<{ label: string; text: string }>
}

/** The table with what the member put right. */
export const listEdited = (table: ListTable, edits: ListEdits): ListTable => ({
  columns: table.columns, rows: table.rows.map((r, i) => r.map((c, k) => edits.cells[i]?.[k] ?? c)),
})

/** What the card shows of the table: `states` is each row's own (absent: nothing sent), with the site's or the app's reason. */
export function listTableView(table: ListTable, edits: ListEdits, states: ListRowStates): ListTableView {
  const now = listEdited(table, edits)
  const odds = listOdds(now)
  const columns = now.columns.map((label, c) => ({ label, cells: listColumn(now, c) }))
    .map(({ label, cells }) => ({ label, amounts: amountsOf(cells), choices: listChoices(cells) }))
  const rows = now.rows.map((cells, row): ListRowView => {
    const mine = odds.get(row) ?? []
    const state = states[row]?.state ?? 'todo'
    // An odd row waits for the member's word; one put right in place is odd no more, and goes by itself.
    const goes = state === 'todo' && (edits.go[row] ?? mine.length === 0)
    return { row, state, why: states[row]?.why ?? null, odds: mine, goes, cells: cells.map((text, c) => ({ text, odd: mine.some(o => o.column === c), edited: text !== table.rows[row][c] })) }
  })
  const going = rows.filter(r => r.goes)
  return {
    columns: columns.map(c => ({ label: c.label, amount: c.amounts !== null, choices: c.choices })),
    nameColumn: Math.max(0, columns.findIndex(c => !c.amounts && !c.choices)),
    rows, going: going.length, left: rows.filter(r => r.state === 'todo' && !r.goes).length,
    sums: columns.flatMap((c, i) => {
      if (!c.amounts || going.length === 0) return []
      const total = going.reduce((a, r) => a + (c.amounts?.[r.row] ?? 0), 0)
      const [before, after] = (amount(now.rows[going[0].row][i]) ?? amount(now.rows.find(r => amount(r[i]))?.[i] ?? '') ?? { around: '|' }).around.split('|')
      return [{ label: c.label, text: `${before}${total.toLocaleString('ja-JP')}${after}` }]
    }),
  }
}

/** Rows in a row that ended before being sent (the page changed, a value could not be entered): the rest would end the same way. */
export const LIST_NOT_SENT_IN_ROW = 2

/** What the card asks of the member now. */
export type ListStop =
  | { kind: 'person' } | { kind: 'refusals' } | { kind: 'late' } | { kind: 'changed' } | { kind: 'reopened' }
  | { kind: 'not-sent'; why?: string }
  /** It could not go on for a reason that is not the row's (no window, no answer from the server). */
  | { kind: 'could-not'; why: string }
  /** Someone with the say stopped the AI. */
  | { kind: 'halted' }
  /** This PC could not keep how far it went. */
  | { kind: 'not-kept' }
  /** One press is not enough for these rows. */
  | { kind: 'each'; why: string }
  /** The site took the row, and shows something else than was sent. */
  | { kind: 'differs'; row: number }
  | { kind: 'login'; row: number } | { kind: 'unknown'; row: number }

/** Each row's state in words (never by colour alone). */
export const LIST_STATE_WORDS: Readonly<Record<ListRowState, string>> = Object.freeze({
  todo: 'まだ', sending: '入れています', done: '入りました', refused: '断られました（入っていません）', 'not-sent': '入っていません', unknown: '入ったか分かりません',
})

export const LIST_WORDS = Object.freeze({
  rest: (n: number) => `残り ${n} 件を、まとめて任せます`,
  oddHeadline: (n: number) => `いつもと違う行が ${n} つあります`,
  oddNote: '選ばなければ入れません。あとで入れることもできます。',
  rowName: (row: number, name = '') => `${row + 1}行目${name ? `\u3000${name}` : ''}`,
  take: 'この行も入れる',
  taken: '入れます（選びました）',
  choose: (label: string) => `${label}を選ぶ`,
  empty: '（空）',
  goes: '入れます',
  stays: '入れません',
  edited: '直しました',
  editNote: '値は、表の中で押して直せます。元のファイルは変わりません。',
  total: (n: number, sums: ReadonlyArray<{ label: string; text: string }>) => [`入れるのは ${n} 件`, ...sums.map(s => `${s.label}の合計 ${s.text}`)].join('・'),
  leftNote: (n: number, minutes: number) => `${n > 0 ? `入れない行は ${n} 件です。` : ''}1件ずつ、この表と同じ値の時だけ送ります。${minutes} 分ほどかかる見込みです。`,
  press: (n: number, verb: string) => `${n}件を${verb}`,
  tooMany: `一度に任せられるのは ${BROWSER_REQUEST_PRESSES.list.max} 件までです。入れない行を選ぶと進めます。`,
  cancel: 'やめる',
  tooEarly: 'まだ送っていません。表を見てから、もう一度押してください。',
  running: (done: number, all: number) => `入れています（${done}／${all} 件）`,
  runningNote: 'ほかの仕事をしていて大丈夫です。PC は開いたままにしてください。',
  pause: 'ここで止める',
  finished: (all: number, done: number) => `${all} 行のうち ${done} 件が入りました`,
  notIn: (n: number) => `入っていない行が ${n} 件あります`,
  notInNote: '値を表の中で直して、入っていない行だけをもう一度任せられます。入った行は、もう送りません。',
  seenByYou: (names: readonly string[]) => `${names.join('と')}は、結果が画面から分からず、あなたがサイトで見て「入っていた」と答えた行です。`,
  refusedBefore: '前にサイトに断られました。値を直すか、選ぶと入れます',
  retry: '入っていない行をもう一度確かめる',
  notChosen: 'いつもと違う行なので、選ばれるまで入れていません',
  counts: (rows: readonly ListRowView[]) => (Object.keys(LIST_STATE_WORDS) as ListRowState[])
    .map(s => [LIST_STATE_WORDS[s], rows.filter(r => r.state === s).length] as const).filter(([, n]) => n > 0).map(([w, n]) => `${w} ${n} 件`).join('・'),
  was: '入っていた',
  wasNot: '入っていなかった',
  openSite: 'サイトを開く',
  login: '開いてログインする',
  goOn: '続ける',
  notKept: 'まとめて任せるには、どこまで入れたかをこの PC に残す必要がありますが、この PC では安全に残せません。',
  openPlace: (name: string) => `サイトに入る「${name}」の値が、表のどの列から来るか分かりません。`,
  heldOther: (name: string) => `「${name}」に、表と違う値が入っていました`,
  badValue: '送る前に見せられない文字か、長すぎる値があります',
  first: (n: number, all: number) => `${n}件目を入れます（${all} 件のうち）`,
  firstWorking: 'AI がサイトに入れています。送る前に止めて、ここでお見せします。',
  firstNote: '最初の 2 件は、1件ずつ確かめます。そのあと、残りを1枚の表でまとめて任せられます。',
  firstColumns: ['表の列', 'サイトの欄', '入れる値'],
  firstNoColumn: '（表にない値）',
  firstPress: (verb: string) => `この1件を${verb}`,
  beside: (places: ReadonlyArray<{ name: string } & ({ column: string } | { value: string })>) => `どの行にも、次も入ります：${places.map(p => ('column' in p ? `${p.name}（「${p.column}」と同じ値）` : `${p.name}「${p.value || '（空）'}」`)).join('・')}`,
  respelled: (columns: ReadonlyArray<{ column: string; from: string; to: string }>) => `${columns.map(c => `${c.column}（${c.from} → ${c.to}）`).join('・')}を、サイトの書き方にそろえました。値は同じです。`,
  leftOut: (columns: readonly string[]) => `ファイルの${columns.map(c => `「${c}」`).join('・')}の列は、サイトに入れません。`,
  again: '残りをもう一度確かめる',
  fix: (row: number, label: string) => `${row + 1}行目の${label}を直す`,
  tableName: '入れる行の一覧',
  stateColumn: '様子',
  rowColumn: '行',
})

/** Why it stands still, and what the member can do: a headline, a sentence. */
export function listStopWords(stop: ListStop, name: (row: number) => string): { headline: string; note: string } {
  switch (stop.kind) {
    case 'unknown': return { headline: `${name(stop.row)}が入ったか分かりません`, note: '二重に入れないように、残りも止めています。サイトで見て、どちらかを選んでください。どちらを選んでも、次の行から続けます。入っていなかった行は、最後にもう一度確かめて入れ直せます。' }
    case 'login': return { headline: 'サイトのログインが切れたので、止まっています', note: `${name(stop.row)}は、まだ送っていません。ログインすると、この行から続けます。` }
    case 'refusals': return { headline: `サイトに ${BROWSER_REQUEST_LIST.refusedInRow} 件続けて断られたので、残りを止めました`, note: '同じ理由で断られ続けるかもしれません。断られた行を直してから、残りを確かめてください。' }
    case 'late': return { headline: '任せてから 2 時間が過ぎたので、残りを止めました', note: '入った行はそのままです。残りをもう一度確かめると、続きから始めます。' }
    case 'changed': return { headline: '作業の手順か承認が変わったので、残りを止めました', note: '入った行はそのままです。最初の 2 件から、もう一度確かめてください。' }
    case 'not-sent': return { headline: `${LIST_NOT_SENT_IN_ROW} 件続けて送る前に止まったので、残りを止めました`, note: `${stop.why ? `${stop.why}。` : ''}止まった行は、入っていません。残りをもう一度確かめると、続きから始めます。` }
    case 'reopened': return { headline: 'アプリが閉じたので、止まっています', note: '入った行は、もう送りません。残りをもう一度確かめると、続きから始めます。' }
    case 'could-not': return { headline: '入れられなかったので、止まっています', note: `${stop.why}。残りは入れていません。` }
    case 'halted': return { headline: 'AI の動きが止められたので、止まっています', note: '入った行はそのままです。残りは入れていません。使えるようになってから、残りをもう一度確かめてください。' }
    case 'not-kept': return { headline: 'どこまで入れたかをこの PC に残せないので、止めました', note: '残せないまま進めると、アプリが閉じた時に同じ行を二重に入れるおそれがあります。残りは入れていません。PC の空きを確かめてから、もう一度確かめてください。' }
    case 'each': return { headline: 'この一覧は、まとめて任せられません', note: `${stop.why}残りは入れていません。相談で、1件ずつ頼んでください。` }
    case 'differs': return { headline: `${name(stop.row)}が、送った値と違って入っているかもしれません`, note: '同じ違いが続かないように、残りを止めています。サイトで見て、合っていれば続けてください。' }
    case 'person': return { headline: 'あなたが止めました', note: '止める前に送った行は入っています。残りは入れていません。' }
  }
}
