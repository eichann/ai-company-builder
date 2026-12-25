/**
 * The same input many times (owner decision 2026-12-24, 案2): a table whose every row goes into a site once. What the
 * member's card says about the table and its rows — which rows look unlike the others and why, which go, what they add up
 * to, and where each row stands. Pure: rules and words. The app reads the table itself (the AI only says which column goes
 * into which field), and the server alone decides what one press may send (services/browser-requests.ts `listApproval`).
 *
 * Nothing here knows a subject: every rule looks at the values of a column among themselves. Removing the feature: this
 * file, the list card and what runs it.
 */
import { BROWSER_REQUEST_PRESSES } from '../../shared/core/browser-request'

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

/**
 * A row's state with its reason; `byPerson`: nobody saw its result, and the member said it was in after looking at the site;
 * `unseen`: a `done` row the site took, and nothing read afterwards showed it there (said so, never 「入りました」);
 * `before`: a `todo` row an earlier list sent already.
 */
export interface ListRowNow { state: ListRowState; why?: string; byPerson?: true; unseen?: true; before?: true }
export type ListRowStates = Readonly<Record<number, ListRowNow>>

/** Why a row looks unlike the others; `column` is the cell to look at. */
export interface ListOdd { kind: 'empty' | 'formula' | 'same' | 'digits'; column: number; why: string }

/** What the member decided on the card: cells put right in place, and rows they chose to send or leave out. */
export interface ListEdits {
  cells: Readonly<Record<number, Readonly<Record<number, string>>>>
  go: Readonly<Record<number, boolean>>
}
/**
 * A list whose write is the person's own to send (`confirm: person`), marked by the company for a list: one press stands
 * for a row only when nothing about it is out of the ordinary. The others leave the press and go on their own cards after it.
 */
export interface ListPerson {
  /** Rows whose values do not all stand in one place of the member's own request. */
  foreign: readonly number[]
  /** The rows pressed one by one first: a row that fills other columns than either is of another shape. */
  firsts: readonly number[]
  /** The columns the Skill names as amounts. */
  money: readonly number[]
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

/** The amounts of a column, by row (null: an empty cell), or null when the column does not hold amounts (`named`: the Skill says it does). */
function amountsOf(cells: readonly string[], named = false): Array<number | null> | null {
  const read = cells.map(c => (flat(c) === '' ? null : amount(c)))
  const said = read.filter(a => a !== null)
  if (said.length < (named ? 1 : 2) || read.some((a, i) => a === null && flat(cells[i]) !== '') || said.some(a => a.around !== said[0].around)) return null
  // Digits alone, all of one length and hardly any twice: numbers that name things (a staff number, a session's), not amounts.
  const bare = !named && said[0].around === '|' && !cells.some(c => /[,.]/.test(c))
  if (bare && new Set(cells.map(c => flat(c).length)).size === 1 && mostlyOnce(cells)) return null
  return read.map(a => a?.n ?? null)
}

/** An amount this many digits longer or shorter than the column's usual one looks like a slip of the hand. */
const DIGITS_APART = 2
const digitsOf = (n: number) => String(Math.trunc(Math.abs(n))).length

/** Few words used again and again (a kind, a term). */
const CHOICE = { rowsPerWord: 5, rows: 10 }

export const listColumn = (table: ListTable, column: number): string[] => table.rows.map(r => r[column] ?? '')

/** The words a column chooses from, when it is one of a few used again and again; else null. */
export function listChoices(cells: readonly string[]): string[] | null {
  const said = cells.map(flat).filter(c => c !== '')
  const words = [...new Set(said)]
  if (said.length < CHOICE.rows || words.length * CHOICE.rowsPerWord > said.length || amountsOf(cells)) return null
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
    const digits = (amounts ?? []).flatMap(n => (n === null ? [] : [digitsOf(n)])).sort((a, b) => a - b)
    if (digits.length > 2) {
      const usual = digits[Math.floor((digits.length - 1) / 2)]
      amounts?.forEach((n, row) => { if (n !== null && Math.abs(digitsOf(n) - usual) >= DIGITS_APART) add(row, { kind: 'digits', column, why: `${label}の桁が、ほかの行と大きく違います（${flat(cells[row])}）` }) })
    }

    // The first column that names its row (nearly every value once): the same name twice.
    if (named || !mostlyOnce(cells) || amounts) return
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

/** Why a row of a person's own list goes on its own card, by row; `table` as the member put it right. */
export function listAlone(table: ListTable, person: ListPerson, odds: ReadonlyMap<number, readonly ListOdd[]> = listOdds(table)): Map<number, string[]> {
  const shape = (row: number) => table.rows[row]?.map(c => (flat(c) === '' ? '-' : 'x')).join('') ?? ''
  const shapes = person.firsts.map(shape)
  const found = new Map<number, string[]>()
  table.rows.forEach((_, row) => {
    const why = [
      ...(person.foreign.includes(row) ? [LIST_WORDS.foreign] : []), ...(odds.get(row) ?? []).map(o => o.why),
      ...(shapes.length > 0 && !shapes.includes(shape(row)) ? [LIST_WORDS.otherShape] : []),
    ]
    if (why.length > 0) found.set(row, why)
  })
  return found
}

export interface ListCell { text: string; odd: boolean; /** Another value than the table gave: the member put it right here. */ edited: boolean }
export interface ListRowView { row: number; cells: ListCell[]; state: ListRowState; unseen: boolean; before: boolean; why: string | null; odds: ListOdd[]; goes: boolean; /** Goes on its own card, after the press, and why. */ alone: string[] | null }
export interface ListTableView {
  columns: Array<{ label: string; amount: boolean; choices: string[] | null }>
  rows: ListRowView[]
  /** The column that names a row for the member (「17行目 つばさ物流」). */
  nameColumn: number
  /** Rows a press sends now. */
  going: number
  /** Rows that go on their own cards after it. */
  each: number
  /** Rows not sent and not chosen. */
  left: number
  sums: Array<{ label: string; text: string }>
  /** Amounts are sent, and no column of them can be added up for sure: said, never guessed. */
  noSum: boolean
}

/** The table with what the member put right. */
export const listEdited = (table: ListTable, edits: ListEdits): ListTable => ({
  columns: table.columns, rows: table.rows.map((r, i) => r.map((c, k) => edits.cells[i]?.[k] ?? c)),
})

/** What the card shows of the table: `states` is each row's own (absent: nothing sent), with the site's or the app's reason. */
export function listTableView(table: ListTable, edits: ListEdits, states: ListRowStates, person?: ListPerson): ListTableView {
  const now = listEdited(table, edits)
  const odds = listOdds(now)
  const alone = person ? listAlone(now, person, odds) : null
  const columns = now.columns.map((label, c) => ({ label, cells: listColumn(now, c) }))
    .map(({ label, cells }, i) => ({ label, amounts: amountsOf(cells, person?.money.includes(i)), choices: listChoices(cells) }))
  const rows = now.rows.map((cells, row): ListRowView => {
    const mine = odds.get(row) ?? []
    const state = states[row]?.state ?? 'todo'
    // An odd row waits for the member's word (its own card, in a list of the person's own); one put right in place is odd no more, and goes by itself.
    const goes = state === 'todo' && (edits.go[row] ?? (alone !== null || mine.length === 0))
    return { row, state, alone: alone?.get(row) ?? null, before: state === 'todo' && states[row]?.before === true, unseen: state === 'done' && states[row]?.unseen === true, why: states[row]?.why ?? null, odds: mine, goes, cells: cells.map((text, c) => ({ text, odd: mine.some(o => o.column === c), edited: text !== table.rows[row][c] })) }
  })
  const going = rows.filter(r => r.goes && r.alone === null)
  // Of the person's own list only what the Skill names an amount is added up, and only when every value is one.
  const adds = (c: (typeof columns)[number], i: number) => c.amounts !== null && (!person || (person.money.includes(i) && going.every(r => c.amounts?.[r.row] != null)))
  return {
    columns: columns.map(c => ({ label: c.label, amount: c.amounts !== null, choices: c.choices })),
    nameColumn: Math.max(0, columns.findIndex(c => !c.amounts && !c.choices)),
    rows, going: going.length, each: rows.filter(r => r.goes && r.alone !== null).length, left: rows.filter(r => r.state === 'todo' && !r.goes).length,
    noSum: person !== undefined && going.length > 0 && (person.money.length > 0 ? !person.money.every(i => i >= 0 && adds(columns[i], i)) : columns.some(c => c.amounts !== null)),
    sums: columns.flatMap((c, i) => {
      if (!adds(c, i) || going.length === 0) return []
      const total = going.reduce((a, r) => a + (c.amounts?.[r.row] ?? 0), 0)
      const [before, after] = (amount(now.rows[going[0].row][i]) ?? amount(now.rows.find(r => amount(r[i]))?.[i] ?? '') ?? { around: '|' }).around.split('|')
      return [{ label: c.label, text: `${before}${total.toLocaleString('ja-JP')}${after}` }]
    }),
  }
}

/** Why it stands still. Three wait for a word of the member's own; for anything else the reason says it. */
export type ListStop =
  | { kind: 'person' } | { kind: 'login'; row: number } | { kind: 'unknown'; row: number }
  /** `firsts`: another approval of the Skill, so its first rows are looked at anew. */
  | { kind: 'could-not'; why: string; firsts?: true }
  /** One press is not enough for these rows, now or later: nothing on this card changes that. */
  | { kind: 'each'; why: string }

/** Each row's state in words (never by colour alone). */
export const LIST_STATE_WORDS: Readonly<Record<ListRowState, string>> = Object.freeze({
  todo: 'まだ', sending: '入れています', done: '入りました', refused: '断られました（入っていません）', 'not-sent': '入っていません', unknown: '入ったか分かりません',
})

const LIST_UNSEEN = '送りました（入ったかは未確認）'
export const listStateWords = (row: Pick<ListRowView, 'state' | 'unseen'>): string => (row.unseen ? LIST_UNSEEN : LIST_STATE_WORDS[row.state])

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
  unseenRest: 'まだ送っていません。表の続きを出しました。終わりと右端まで見てから、もう一度押してください。',
  file: '元の表：',
  fileByAi: '（AI がこの相談で作りました）',
  sentBefore: '前の一覧で送った行と同じです。入れると二重になるかもしれません',
  before: (n: number) => `前の一覧で送った行が ${n} 件あります。二重にならないように、入れません。`,
  takeBefore: '前に送った行も入れる',
  moved: 'この一覧は終わりです。同じ行を含む新しい一覧に引き継ぎました',
  foreign: 'あなたの頼みの中に、この行の値がそろって見つかりません',
  otherShape: '最初の2件と、値のある欄が違います',
  alone: (n: number) => `次の ${n} 件は、あとで1件ずつ確かめます`,
  aloneNote: 'まとめては送りません。1件ずつカードを出すので、中身を見て押してください。',
  eachPress: (n: number) => `${n}件を1件ずつ確かめる`,
  eachOne: (n: number, of: number) => `1件ずつ確かめる行です（${n}／${of} 件）`,
  skip: 'この行は入れない',
  noSum: '合計は出せません（金額の列だと言い切れません）',
  leaveOut: '入れない',
  putIn: '入れる',
  leftOutByYou: '入れないことにした行です',
  wasIn: (name: string) => `${name}は、サイトに入った記録が残っていたので、入った行にしました。もう送りません。`,
  wasNotIn: (name: string) => `${name}は、送られていない記録が残っていたので、入っていない行にしました。`,
  tooEarly: 'まだ送っていません。表を見てから、もう一度押してください。',
  running: (done: number, all: number) => `入れています（${done}／${all} 件）`,
  runningNote: 'ほかの仕事をしていて大丈夫です。PC は開いたままにしてください。',
  pause: 'ここで止める',
  finished: (all: number, done: number, unseen: number) =>
    `${all} 行のうち ${[...(done > 0 || unseen === 0 ? [`${done} 件が入りました`] : []), ...(unseen > 0 ? [`${unseen} 件は${LIST_UNSEEN}`] : [])].join('・')}`,
  notIn: (n: number) => `入っていない行が ${n} 件あります`,
  notInNote: '値を表の中で直して、入っていない行だけをもう一度任せられます。入った行は、もう送りません。',
  seenByYou: (names: readonly string[]) => `${names.join('と')}は、結果が画面から分からず、あなたがサイトで見て「入っていた」と答えた行です。`,
  refusedBefore: '前にサイトに断られました。値を直すか、選ぶと入れます',
  missed: (n: number, why?: string) => `${n} 件続けて入りませんでした${why ? `（${why}）` : ''}`,
  reopened: 'アプリが閉じました',
  retry: '入っていない行をもう一度確かめる',
  notChosen: 'いつもと違う行なので、選ばれるまで入れていません',
  counts: (rows: readonly ListRowView[]) => (Object.keys(LIST_STATE_WORDS) as ListRowState[])
    .flatMap(s => (s === 'done' ? [false, true] : [false]).map(unseen => [listStateWords({ state: s, unseen }), rows.filter(r => r.state === s && r.unseen === unseen).length] as const)).filter(([, n]) => n > 0).map(([w, n]) => `${w} ${n} 件`).join('・'),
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
  respelled: (columns: ReadonlyArray<{ column: string; from: string; to: string }>) => `${columns.map(c => `${c.column}（${c.from} → ${c.to}）`).join('・')}は、サイトの書き方で入れます。`,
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
    case 'could-not': return { headline: '続けられないので、残りを止めています', note: `${stop.why}。入った行はそのままです。残りをもう一度確かめると、続きから始めます。` }
    case 'each': return { headline: 'この一覧は、まとめて任せられません', note: `${stop.why}残りは入れていません。相談で、1件ずつ頼んでください。` }
    case 'person': return { headline: 'あなたが止めました', note: '止める前に送った行の結果は、下の表で見られます。残りは入れていません。' }
  }
}
