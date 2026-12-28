/**
 * The same input many times (owner decision 2026-12-24, 案2): a table whose every row goes into a site once. What the
 * member's card says about the table and its rows — which rows look unlike the others and why, which go, what they add up
 * to, and where each row stands. Pure: rules and words. The app reads the table itself (the AI only says which column goes
 * into which field), and the server alone decides what one press may send (services/browser-requests.ts `listApproval`).
 *
 * Nothing here knows a subject: every rule looks at the values of a column among themselves. Removing the feature: this
 * file, the list card and what runs it.
 */
import { sameSpelling } from './written-values'
import type { OnPage } from './browser-seen-after'
import { BROWSER_WAIT_LABELS, countBrowserRows, type BrowserResultCounts, type BrowserRowCounted, type BrowserWait } from '../../shared/core/browser-result'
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
 * `before`: a `todo` row an earlier list sent already; `there`: one seen at the site before anything was sent, with the site's
 * own line (`fixed`: the member changed its values since); `read`: what was read back is another value than was sent; `earlier`: the
 * list that sent a `before` row knew it to be in (absent: it did not, or was kept before this); `other`: the member gave a
 * `before` row other values than went; `wait`: why it needs a person.
 * `alike`: `unseen` because something alike stood at the site before it went.
 * Written by the app alone: no edit of the card's takes it off.
 */
export interface ListRowNow { state: ListRowState; why?: string; byPerson?: true; unseen?: true; before?: true; other?: true; there?: { line: string; fixed?: true }; read?: 'differs'; earlier?: 'in'; wait?: BrowserWait; /** Goes on a card of its own after the press: what the site offers for it is to be seen on its own page. */ own?: true; page?: OnPage; alike?: true }
export type ListRowStates = Readonly<Record<number, ListRowNow>>

/** Why a row looks unlike the others; `column` is the cell to look at. */
export interface ListOdd { kind: 'empty' | 'formula' | 'same' | 'digits' | 'amount'; column: number; why: string }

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
  /** Of those, the one cell that differs from the table the member gave. */
  changed?: Readonly<Record<number, { column: string; from: string; to: string }>>
  /** The rows pressed one by one first: a row that fills other columns than either is of another shape. */
  firsts: readonly number[]
  /** The member gave this table, and the app has its copy: a foreign row is one that changed since. */
  copied?: true
  /** …and an AI made it, in another consultation. */
  byAi?: true
  /** Why the app has no copy, where it can tell. */
  noCopy?: 'by-ai' | 'saved-since' | 'not-put-in'
  /** The columns the Skill names as amounts. */
  money: readonly number[]
  /** The Skill's own word for the press (its `button`): the card says every row's coming and going in it. */
  verb?: string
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

/**
 * A column the Skill names as amounts, cell by cell: what the most of them are written in is what it is counted in; a cell
 * that is no amount, or in another unit, is `odd` (its row leaves the press) and never stops the others from being compared.
 */
function namedAmounts(cells: readonly string[]): { n: Array<number | null>; odd: Array<'unread' | 'unit' | null> } {
  // 「8,000円」 and 「8,000」 are two ways of writing it, but which is meant is not for the app to say.
  const read = cells.map(c => (flat(c) === '' ? null : amount(c)))
  const kinds = new Map<string, number>()
  for (const a of read) if (a) kinds.set(a.around, (kinds.get(a.around) ?? 0) + 1)
  const usual = [...kinds].sort((a, b) => b[1] - a[1])[0]?.[0]
  return {
    n: read.map(a => (a && a.around === usual ? a.n : null)),
    odd: read.map((a, i) => (flat(cells[i]) === '' || a?.around === usual ? null : a ? 'unit' : 'unread')),
  }
}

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

/** A column nobody named, nearly all of it amounts of one kind: read as a named one, so that one odd cell does not hide the others. */
function mostlyAmounts(cells: readonly string[]): ReturnType<typeof namedAmounts> | null {
  const read = namedAmounts(cells)
  const usual = cells.filter((_, i) => read.n[i] !== null)
  const filled = cells.filter(c => flat(c) !== '').length
  return usual.length * 5 >= filled * 4 && amountsOf(usual) !== null ? read : null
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
export function listOdds(table: ListTable, money: readonly number[] = []): Map<number, ListOdd[]> {
  const found = new Map<number, ListOdd[]>()
  const add = (row: number, odd: ListOdd) => found.set(row, [...(found.get(row) ?? []), odd])
  let named = false
  table.columns.forEach((label, column) => {
    const cells = listColumn(table, column)
    const filled = cells.filter(c => flat(c) !== '').length
    // A column most rows leave empty is one that may be empty.
    if (filled * 2 > cells.length) cells.forEach((c, row) => { if (flat(c) === '') add(row, { kind: 'empty', column, why: `${label}が空です` }) })

    cells.forEach((c, row) => { if (flat(c).startsWith('=')) add(row, { kind: 'formula', column, why: `${label}が、計算した値でなく式のままです（${flat(c)}）` }) })

    const said = money.includes(column) ? namedAmounts(cells) : mostlyAmounts(cells)
    said?.odd.forEach((odd, row) => { if (odd) add(row, { kind: 'amount', column, why: `${label}${odd === 'unit' ? 'の単位が、ほかの行と違います' : 'が、金額として読めません'}（${flat(cells[row])}）` }) })
    const amounts = said?.n ?? amountsOf(cells)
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

/**
 * One sentence for all the rows that are not the member's own, when a note on each would say little: not one can be shown to
 * be theirs, or more than half of what is left changed since they gave the table. Null: each row says it itself.
 */
export function listForeignAtOnce(person: ListPerson | undefined, left: readonly number[]): string | null {
  const foreign = left.filter(r => person?.foreign.includes(r)).length
  if (!person || foreign === 0) return null
  return person.copied ? (foreign * 2 > left.length ? LIST_WORDS.changedSince : null) : foreign === left.length ? LIST_WORDS.unproven[person.noCopy ?? 'unknown'] : null
}

/** Why a row of a person's own list goes on its own card, by row; `table` as the member put it right. */
export function listAlone(table: ListTable, person: ListPerson, odds: ReadonlyMap<number, readonly ListOdd[]> = listOdds(table, person.money)): Map<number, string[]> {
  const shape = (row: number) => table.rows[row]?.map(c => (flat(c) === '' ? '-' : 'x')).join('') ?? ''
  const shapes = person.firsts.map(shape)
  const found = new Map<number, string[]>()
  const whole = new Map<string, number>()
  table.rows.forEach((cells, row) => {
    const key = JSON.stringify(cells.map(sameSpelling))
    const twin = whole.get(key)
    if (twin === undefined) whole.set(key, row)
    const was = person.changed?.[row]
    // As it stands now; put back to what they gave, the row is theirs again.
    const to = was && cells[table.columns.indexOf(was.column)]
    const other = was && { ...was, to: to ?? was.to }
    const back = other !== undefined && sameSpelling(other.to) === sameSpelling(other.from)
    const why = [
      ...(person.foreign.includes(row) && !back ? [other ? LIST_WORDS.changed(other) : LIST_WORDS.foreign] : []), ...(twin === undefined ? [] : [LIST_WORDS.twin(twin)]), ...(odds.get(row) ?? []).map(o => o.why),
      ...(shapes.length > 0 && !shapes.includes(shape(row)) ? [LIST_WORDS.otherShape] : []),
    ]
    if (why.length > 0) found.set(row, why)
  })
  return found
}

export interface ListCell { text: string; odd: boolean; /** Another value than the table gave: the member put it right here. */ edited: boolean }
export interface ListRowView { row: number; cells: ListCell[]; state: ListRowState; unseen: boolean; /** Seen on the site's own list after it went. */ page: OnPage | null; /** Not told apart from something alike that stood there before. */ alike: boolean; before: boolean; /** Seen at the site: its line there. */ there: string | null; why: string | null; odds: ListOdd[]; goes: boolean; /** Goes on its own card, after the press, and why. */ alone: string[] | null; /** What it is counted as, everywhere it is counted. */ is: BrowserRowCounted; wait?: BrowserWait }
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

/**
 * May the row still be sent: nothing of it left yet, and it is not left out. The one place that says so, for every way a row
 * goes (the first ones, the one press, on a card of its own). One seen at the site stays out until the member chose that row or
 * put it right.
 */
export const rowOpen = (states: ListRowStates, edits: ListEdits, row: number): boolean => {
  const now = states[row]
  return (now?.state ?? 'todo') === 'todo' && edits.go[row] !== false && (!now?.there || now.there.fixed === true || edits.go[row] === true)
}

/**
 * What a row is counted as, once for the card's numbers, its words and the list's result (`listResult`). `goes`: a press would
 * send it. Whatever is not known to be in is never counted so, and one left out is not in.
 */
export function listRowCounted(now: ListRowNow | undefined, goes: boolean): { is: BrowserRowCounted; wait?: BrowserWait } {
  switch (now?.state) {
    case 'done': return now.byPerson ? { is: 'already' } : now.read === 'differs' ? { is: 'person', wait: 'unknown_write' } : now.unseen ? { is: 'unknown' } : { is: 'done' }
    case 'refused': return { is: 'refused' }
    case 'not-sent': return now.wait ? { is: 'person', wait: now.wait } : { is: 'failed' }
    case 'unknown': return { is: 'unknown' }
    case 'sending': return { is: 'not_yet' }
    case 'todo':
    case undefined: return goes ? { is: 'not_yet' } : now?.there?.fixed || now?.other ? { is: 'left_out' } : now?.there || now?.earlier === 'in' ? { is: 'already' } : now?.before ? { is: 'unknown' } : { is: 'left_out' }
  }
}

export const listCounts = (rows: readonly Pick<ListRowView, 'is'>[]): BrowserResultCounts => countBrowserRows(rows.map(r => r.is))

/** What the card shows of the table: `states` is each row's own (absent: nothing sent), with the site's or the app's reason. */
export function listTableView(table: ListTable, edits: ListEdits, states: ListRowStates, person?: ListPerson): ListTableView {
  const now = listEdited(table, edits)
  const odds = listOdds(now, person?.money)
  const alone = person ? listAlone(now, person, odds) : null
  const columns = now.columns.map((label, c) => ({ label, cells: listColumn(now, c) }))
    .map(({ label, cells }, i) => ({ label, amounts: person?.money.includes(i) ? namedAmounts(cells).n : amountsOf(cells), choices: listChoices(cells) }))
  const rows = now.rows.map((cells, row): ListRowView => {
    const mine = odds.get(row) ?? []
    const state = states[row]?.state ?? 'todo'
    // An odd row waits for the member's word (its own card, in a list of the person's own); one put right in place is odd no more, and goes by itself.
    const goes = rowOpen(states, edits, row) && (edits.go[row] === true || alone !== null || states[row]?.there !== undefined || mine.length === 0)
    // One seen at the site is never one of many: the member looks at it on a card of its own.
    const there = state === 'todo' ? states[row]?.there : undefined
    const own = [...(there ? [there.fixed ? LIST_WORDS.thereFixed : LIST_WORDS.thereChosen] : []), ...(alone?.get(row) ?? [])]
    return { row, state, ...listRowCounted(states[row], goes), alone: own.length > 0 ? own : state === 'todo' && states[row]?.own ? [] : null, there: there?.line ?? null, before: state === 'todo' && states[row]?.before === true, unseen: state === 'done' && states[row]?.unseen === true, page: states[row]?.page ?? null, alike: states[row]?.alike === true, why: states[row]?.why ?? null, odds: mine, goes, cells: cells.map((text, c) => ({ text, odd: mine.some(o => o.column === c), edited: text !== table.rows[row][c] })) }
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
  /** A login's `row`: the one it stopped before, not sent. Absent: the last row to go has its own answer. */
  | { kind: 'person' } | { kind: 'login'; row?: number } | { kind: 'unknown'; row: number }
  /** `firsts`: another approval of the Skill, so its first rows are looked at anew. */
  /** `account`: the site has another account than the list's; the member signs in there again. */
  /** `openSite`: its reason sends the member to look at the site. Only the button for it: how the list goes on is as for any other. */
  /** `wait`: what it needs of a person, where the app can tell. */
  | { kind: 'could-not'; why: string; firsts?: true; account?: true; openSite?: true; wait?: BrowserWait }
  /** One press is not enough for these rows, now or later: nothing on this card changes that. */
  | { kind: 'each'; why: string }

/** Each row's state in words (never by colour alone). */
export const LIST_STATE_WORDS: Readonly<Record<ListRowState, string>> = Object.freeze({
  todo: 'まだ', sending: '入れています', done: '入りました', refused: '断られました（入っていません）', 'not-sent': '入っていません', unknown: '入ったか分かりません',
})

const LIST_UNSEEN = '送りました（入ったかは未確認）'
const LIST_DIFFERS = '送りました（値が違って見えます）'

/** What the press does to a row, in each form the card needs. */
export interface ListVerb { go: string; /** 「…て」, before what came after it. */ and: string; goes: string; not: string; never: string; going: string; went: string; wentOf: (n: number) => string }

/** The forms of the press's own word: of a 「…する」 made from it, of any other the card's plain 「入れる」. */
export function listVerb(verb = ''): ListVerb {
  const stem = /^(.+)する$/u.exec(verb.trim())?.[1]
  return stem === undefined
    ? { go: verb.trim() || '入れる', and: '入れて', goes: '入れます', not: '入れない', never: '入れません', going: '入れています', went: '入りました', wentOf: n => `${n}件が入りました` }
    : { go: `${stem}する`, and: `${stem}して`, goes: `${stem}します`, not: `${stem}しない`, never: `${stem}しません`, going: `${stem}しています`, went: `${stem}しました`, wentOf: n => `${n}件を${stem}しました` }
}

/** A row's words, from what it is counted as; the state only says why where one count has two. */
export function listStateWords(row: Pick<ListRowView, 'state' | 'is' | 'wait'> & Partial<Pick<ListRowView, 'there'>>, verb: ListVerb = listVerb()): string {
  switch (row.is) {
    case 'done': return verb.went
    case 'already': return row.state === 'done' ? '入っていました' : row.there ? 'もうあります' : '前の一覧で入りました'
    case 'person': return row.wait === 'unknown_write' ? LIST_DIFFERS : LIST_STATE_WORDS['not-sent']
    case 'unknown': return row.state === 'unknown' ? LIST_STATE_WORDS.unknown : row.state === 'done' ? LIST_UNSEEN : '前に送りました（入ったかは未確認）'
    case 'left_out': return verb.never
    case 'not_yet': return row.state === 'sending' ? verb.going : LIST_STATE_WORDS.todo
    case 'refused': return LIST_STATE_WORDS.refused
    case 'absent':
    case 'failed': return LIST_STATE_WORDS['not-sent']
  }
}

/** How many of each, in the rows' own words: the numbers come to all the rows. */
export function listCountsWords(rows: readonly ListRowView[], verb?: ListVerb): string {
  const order: readonly BrowserRowCounted[] = ['done', 'already', 'unknown', 'person', 'refused', 'failed', 'absent', 'left_out', 'not_yet']
  const counted = new Map<string, number>()
  for (const is of order) for (const r of rows) if (r.is === is) counted.set(listStateWords(r, verb), (counted.get(listStateWords(r, verb)) ?? 0) + 1)
  return [...counted].map(([words, n]) => `${words} ${n} 件`).join('・')
}

/** How far a list that stands still came: only rows known to be in are said to be, those nobody can say are told beside, but the one it stopped at, which is named after. */
export function listProgressWords(rows: readonly ListRowView[], verb: ListVerb, stop: ListStop): string {
  const { unknown, person, total } = listCounts(rows)
  // What this list put in, one the member saw in too.
  const done = rows.filter(r => r.state === 'done' && (r.is === 'done' || r.is === 'already')).length
  const end = stop.kind === 'person' ? '止めました' : '止まりました'
  const others = unknown - (stop.kind === 'unknown' ? 1 : 0)
  return done === 0 && unknown === 0 && person === 0 ? `まだ1件も${verb.and}いません。ここで${end}`
    : `${total}件中${done}件${verb.and}、${end}${others > 0 ? `（ほか${others}件は、入ったか未確認）` : ''}`
}

export const LIST_WORDS = Object.freeze({
  sameLogin: '前と同じアカウントでログインして、［同じアカウントで続ける］を押してください。違うアカウントだと、残りはそちらに入ります。',
  sameGoOn: '同じアカウントで続ける',
  /** What the press does with every row still to go: the numbers add up to them all. */
  rest: ({ going, each, left }: { going: number; each: number; left: number }, v: ListVerb) => {
    const others = [...(going > 0 && each > 0 ? [`${each}件は、あとで1件ずつ`] : []), ...(left > 0 ? [`${left}件は${v.never}`] : [])]
    const all = going > 0 ? `${going}件をまとめて${v.goes}` : each > 0 ? `${each}件を、1件ずつ確かめます` : `${v.go}行がありません`
    return `${all}${others.length > 0 ? `（${others.join('・')}）` : ''}`
  },
  oddMore: (n: number) => `ほか ${n} 件も見る`,
  oddHeadline: (n: number) => `いつもと違う行が ${n} つあります`,
  oddNote: (v: ListVerb) => `選ばなければ${v.never}。`,
  rowName: (row: number, name = '') => `${row + 1}行目${name ? `\u3000${name}` : ''}`,
  take: (v: ListVerb) => `この行も${v.go}`,
  taken: (v: ListVerb) => `${v.goes}（選びました）`,
  choose: (label: string) => `${label}を選ぶ`,
  empty: '（空）',
  goesAlone: 'あとで1件ずつ',
  count: (v: ListVerb) => `${v.go}件数`,
  countOf: (n: number) => `${n}件`,
  sum: '合計',
  sumOf: (label: string) => `${label}の合計`,
  edited: '直しました',
  editNote: '値は、表の中で押して直せます。元のファイルは変わりません。',
  /** Beside the press: what it adds up to (large above too, but not always in sight) and how long it takes. */
  pressNote: (total: { label: string; text: string } | undefined, minutes: number) => `${total ? `${total.label}の合計 ${total.text}。` : ''}${minutes} 分ほどかかる見込みです。`,
  sameOnly: '1件ずつ、この表と同じ値の時だけ送ります。',
  press: (n: number, verb: string) => `${n}件を${verb}`,
  tooMany: `一度に任せられるのは ${BROWSER_REQUEST_PRESSES.list.max} 件までです。入れない行を選ぶと進めます。`,
  cancel: 'やめる',
  unseenRest: 'まだ送っていません。表を下まで（横に続く時は右端まで）動かして見てから、もう一度押してください。',
  file: '元の表：',
  fileByAi: '（AI がこの相談で作りました）',
  /** Which of a row's values were seen there: the names every one of these rows has in common. */
  onPage: (n: number, saw: readonly string[]) => `${n}件は、サイトの画面で確かめました${saw.length > 0 ? `（${saw.join('・')}）` : ''}。`,
  /** Taken by the site, and something alike was there already: what the member can look for. */
  alike: (names: readonly string[]) => `${names.slice(0, 3).join('と')}${names.length > 3 ? `など ${names.length} 件` : ''}は、同じ中身の行が前からサイトにもあり、見分けられませんでした。サイトで1つ増えていれば、入っています。`,
  checking: '送った行が入ったかを、サイトの画面で確かめています。',
  earlierUnknown: '前に送った分が、入ったか分かりません',
  sentBefore: '前の一覧で送った行と同じです。入れると二重になるかもしれません',
  /** On the card of its own of a row seen at the site, once the member put it right or chose it. */
  thereFixed: 'サイトにもうある行と見えました。値を直した後は、見られていません',
  thereChosen: 'サイトにもうある行と見えましたが、あなたが入れると選びました',
  before: (n: number) => `前の一覧で送った行が ${n} 件あります。二重にならないように、入れません。`,
  takeBefore: (v: ListVerb) => `前に送った行も${v.go}`,
  moved: 'この一覧からは、もう送りません。新しい一覧に無い行は、相談で頼み直してください。',
  notInMore: (n: number) => `ほか ${n} 件`,
  foreign: 'あなたの頼みの中に、この行の値がそろって見つかりません',
  changedMark: 'あなたが渡した表と違います',
  changed: ({ column, from, to }: { column: string; from: string; to: string }) => `${column}が、あなたが渡した表と違います（${from || '（空）'} → ${to || '（空）'}）`,
  twin: (row: number) => `${row + 1}行目と、全部の値が同じです`,
  /** Not one row can be shown to be theirs: said once, with what helps, not row by row. */
  unproven: {
    'by-ai': 'AI が作った表なので、1件ずつになります。表を開いて中身を確かめてから、新しい相談で付けると、まとめて押せます。',
    'saved-since': '相談を始めた後に保存された表なので、1件ずつになります。表を開いて中身を確かめてから、新しい相談で付けると、まとめて押せます。',
    'not-put-in': 'この表をここに付けて、もう一度頼むと、まとめて押せます。このままだと、1件ずつになります。',
    unknown: 'あなたが渡したままの表か確かめられないので、1件ずつになります。表を開いて中身を確かめてから、新しい相談で付けると、まとめて押せます。',
  },
  /** Beside the table the member gave: who made it nobody here knows, or an AI did. */
  lookFirst: 'この表の値で送ります。中身を確かめてから押してください。',
  madeByAi: 'AI が作った表です。中身を確かめてから押してください。',
  /** Most of what is left differs from what they gave: said once as well. */
  changedSince: '表が、相談を始めた後に変わっています。表を開いて中身を確かめてから、新しい相談で付けると、まとめて押せます。',
  otherShape: '最初の2件と、値のある欄が違います',
  alone: (n: number) => `次の ${n} 件は、あとで1件ずつ確かめます`,
  oddAndAlone: (v: ListVerb) => `選ばなければ${v.never}。「あとで1件ずつ」の行は、まとめては送らず、1件ずつカードを出します。`,
  aloneNote: 'まとめては送りません。1件ずつカードを出すので、中身を見て押してください。',
  eachPress: (n: number) => `${n}件を1件ずつ確かめる`,
  eachOne: (n: number, of: number) => `1件ずつ確かめる行です（${n}／${of} 件）`,
  allOut: (v: ListVerb) => `いつもと違う行は、どれも${v.never}`,
  skip: (v: ListVerb) => `この行は${v.not}`,
  noSum: '合計は出せません（金額の列だと言い切れません）',
  leftOutByYou: (v: ListVerb) => `${v.not}ことにした行です`,
  wasIn: (name: string) => `${name}は、サイトに入った記録が残っていたので、入った行にしました。もう送りません。`,
  /** The member's own earlier answer is on the record, and another one was pressed after another look. */
  saidIn: (name: string) => `${name}は、前に「入っていた」と答えた記録が残っていたので、入った行にしました。もう送りません。`,
  saidNotIn: (name: string) => `${name}は、今の答えのとおり、入った行にしました。もう送りません。前に「入っていなかった」と答えた記録は、そのまま残っています。`,
  wasTaken: (name: string) => `${name}は、サイトが受け取った記録が残っていたので、もう送りません。入ったかは確かめられていません。`,
  wasNotIn: (name: string) => `${name}は、送られていない記録が残っていたので、入っていない行にしました。`,
  tooEarly: 'まだ送っていません。表を見てから、もう一度押してください。',
  running: (done: number, all: number, v: ListVerb) => `${v.going}（${done}／${all} 件）`,
  runningNote: 'ほかの仕事をしていて大丈夫です。PC は開いたままにしてください。',
  pause: 'ここで止める',
  finishedOf: (all: number) => `${all}件のうち`,
  finishedUnseen: (n: number) => `${n} 件は${LIST_UNSEEN}`,
  finishedDiffers: (names: readonly string[]) => `${names.join('と')}は、送った値と違って見えます。サイトで見てください。`,
  whole: (all: number) => `${all}件の表を見る`,
  fold: '表をたたむ',
  notIn: (n: number) => `入っていない行が ${n} 件あります`,
  notInNote: '値を表の中で直して、入っていない行だけをもう一度任せられます。入った行は、もう送りません。',
  seenByYou: (names: readonly string[]) => `${names.join('と')}は、結果が画面から分からず、あなたがサイトで見て「入っていた」と答えた行です。`,
  refusedBefore: '前にサイトに断られました。値を直すか、選ぶと入れます',
  missed: (n: number, why?: string) => `${n} 件続けて入りませんでした${why ? `（${why}）` : ''}`,
  reopened: 'アプリが閉じました',
  reopenedLogin: 'アプリが閉じました。続ける前に、サイトに前と同じアカウントでログインしているか確かめてください',
  retry: '入っていない行をもう一度確かめる',
  notChosen: 'いつもと違う行なので、選ばれるまで入れていません',
  was: '入っていた',
  wasNot: '入っていなかった',
  openSite: 'サイトを開く',
  login: '開いてログインする',
  goOn: '続ける',
  notKept: 'まとめて任せるには、どこまで入れたかをこの PC に残す必要がありますが、この PC では安全に残せません。',
  openPlace: (name: string) => `サイトに入る「${name}」の値が、表のどの列から来るか分かりません。`,
  heldOther: (name: string) => `「${name}」に、表と違う値が入っていました`,
  /** A cell that is no choice of the site's field, with what can be chosen there. */
  noChoice: ({ name, cell, why, offers }: { name: string; cell: string; why: 'none' | 'twice'; offers: readonly string[] }) =>
    (why === 'twice' ? `サイトの「${name}」では、「${cell}」がどの候補のことか1つに決まりません。` : `サイトの「${name}」に、「${cell || '（空）'}」はありません。選べるのは、${offers.slice(0, 8).map(o => `「${o}」`).join('')}${offers.length > 8 ? `など ${offers.length} 個` : ''}です。`),
  /** A row whose cell the pages seen so far did not offer: another page, or a later one, may. */
  ownPage: ({ name, cell, offers }: { name: string; cell: string; offers: readonly string[] }) =>
    `最初に見た画面の「${name}」に、「${cell || '（空）'}」はありませんでした（あったのは、${offers.slice(0, 8).map(o => `「${o}」`).join('')}${offers.length > 8 ? `など ${offers.length} 個` : ''}）。1件ずつ、その時の画面で確かめます。`,
  /** The first rows were not offered the same: what the others will be offered is not known. */
  ownOffers: (name: string) => `サイトの「${name}」は、選べる物が行によって変わります。1件ずつ、その時の画面で確かめます。`,
  choiceTwice: (name: string) => `サイトの「${name}」は、同じ言葉か同じ値の候補が2つあり、どれを入れるか1つに決まりません。`,
  badValue: '送る前に見せられない文字か、長すぎる値があります',
  first: (n: number, all: number, v: ListVerb) => `${n}件目を${v.goes}（${all} 件のうち）`,
  firstWorking: 'AI がサイトに入れています。送る前に止めて、ここでお見せします。',
  firstNote: '最初の 2 件は、1件ずつ確かめます。そのあと、残りを1枚の表でまとめて任せられます。',
  firstColumn: (column: string) => `元の列：${column}`,
  firstNoColumn: '表にない値',
  firstPress: (verb: string) => `この1件を${verb}`,
  beside: (places: ReadonlyArray<{ name: string } & ({ column: string } | { value: string })>, past: boolean) => `どの行にも、次も${past ? '入れました' : '入ります'}：${places.map(p => ('column' in p ? `${p.name}（「${p.column}」と同じ値）` : `${p.name}「${p.value || '（空）'}」`)).join('・')}`,
  /** Always in sight, never behind [くわしく]: another word than the table's. */
  chosen: '表の言葉を、サイトの候補に合わせました。',
  chosenPair: (p: { column: string; from: string; to: string }) => `${p.column}：${p.from} → ${p.to}`,
  chosenUnseen: 'まだ送っていません。サイトの候補に合わせた言葉を、最後まで見てから、もう一度押してください。',
  respelled: (columns: ReadonlyArray<{ column: string; from: string; to: string }>) => `${columns.map(c => `${c.column}（${c.from} → ${c.to}）`).join('・')}は、サイトの書き方で入れます。`,
  leftOut: (columns: readonly string[]) => `ファイルの${columns.map(c => `「${c}」`).join('・')}の列は、サイトに入れません。`,
  again: '残りをもう一度確かめる',
  fix: (row: number, label: string) => `${row + 1}行目の${label}を直す`,
  tableName: '入れる行の一覧',
  stateColumn: '様子',
  rowColumn: '行',
})

/** Why it stands still, and what the member can do: how far it came (`progress`) with what it needs, then a sentence. */
export function listStopWords(stop: ListStop, name: (row: number) => string, progress: string, accountUnchecked = false): { headline: string; note: string } {
  const headline = (needs?: string) => `${progress}${needs ? `。${needs}` : ''}`
  switch (stop.kind) {
    case 'unknown': return { headline: headline(`${name(stop.row)}が入ったか分かりません`), note: '二重に入れないように、残りも止めています。サイトで見て、どちらかを選んでください。どちらを選んでも、次の行から続けます。入っていなかった行は、最後にもう一度確かめて入れ直せます。' }
    case 'login': return { headline: headline(BROWSER_WAIT_LABELS.sign_in), note: `${stop.row === undefined ? '残りの行' : name(stop.row)}は、まだ送っていません。${accountUnchecked ? LIST_WORDS.sameLogin : stop.row === undefined ? 'ログインすると、残りから続けます。' : 'ログインすると、この行から続けます。'}` }
    case 'could-not': return { headline: headline(stop.wait === 'unknown_write' ? LIST_WORDS.earlierUnknown : stop.wait && BROWSER_WAIT_LABELS[stop.wait]), note: `${stop.why}。入った行はそのままです。残りをもう一度確かめると、続きから始めます。` }
    case 'each': return { headline: headline('この一覧は、まとめて任せられません'), note: `${stop.why}残りは入れていません。相談で、1件ずつ頼んでください。` }
    case 'person': return { headline: progress, note: '止める前に送った行の結果は、下の表で見られます。残りは入れていません。' }
  }
}
