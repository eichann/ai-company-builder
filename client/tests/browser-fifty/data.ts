/**
 * Fifty rows to enter into a site, made up from a fixed seed: 45 new ones, 2 the site has already, and 3 nobody can enter
 * without asking: a value missing, a name two people have with nothing to tell which, a thing the site does not offer.
 * What the work is about is a declaration (`FIFTY`): two subjects that have nothing in common. Every name is made up. Pure.
 */

export type Why = 'missing' | 'which-person' | 'not-offered'
export type Part = 'no' | 'who' | 'whoId' | 'what' | 'day'
export const PARTS: readonly Part[] = ['no', 'who', 'whoId', 'what', 'day']
/** A row's values by the part they play. */
export type Values = Record<Part, string>

export interface FiftyShape {
  /** Each part's column in the file, heading at the site, and name in what the site is sent. */
  parts: Readonly<Record<Part, { column: string; label: string; field: string }>>
  /** How the row's own number begins. */
  no: string
  offered: readonly string[]
  notOffered: string
  seed: number
}

export const FIFTY: Readonly<Record<'training' | 'lending', FiftyShape>> = {
  training: {
    parts: {
      no: { column: '申込番号', label: '申込ID', field: 'apply' }, who: { column: '受講者', label: '受講者名', field: 'person' },
      whoId: { column: '社員番号', label: '社員番号', field: 'staff' }, what: { column: '研修名', label: 'コース', field: 'course' }, day: { column: '受講日', label: '登録日', field: 'day' },
    },
    no: 'A', offered: ['新任研修', '安全の基本', '表計算の初歩', '文書の書き方'], notOffered: '海外視察', seed: 1227,
  },
  lending: {
    parts: {
      no: { column: '受付', label: '貸出番号', field: 'ticket' }, who: { column: '借りる人', label: '利用者', field: 'user' },
      whoId: { column: '会員', label: '会員番号', field: 'member' }, what: { column: '品', label: '備品', field: 'tool' }, day: { column: '貸出日', label: 'いつから', field: 'from' },
    },
    no: 'K', offered: ['投影機', '三脚', '延長コード'], notOffered: '社用車', seed: 88,
  },
}

export interface FiftyRow { values: Values; is: 'new' | 'there' | 'review'; why?: Why }
export interface Fifty {
  rows: FiftyRow[]
  csv: string
  /** What the site has before anything is entered. */
  there: Values[]
  /** The people the site knows; the namesakes are two of them. */
  people: Array<{ who: string; whoId: string }>
}

/** The same numbers for the same seed (mulberry32). */
function numbers(seed: number): (below: number) => number {
  let a = seed >>> 0
  return (below) => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4_294_967_296) * below)
  }
}

const SURNAMES = ['見本', '架空', '例田', '仮屋', '試野', '型山', '写川', '控木']
const GIVEN = ['一郎', '花子', '次郎', '三郎', '春子', '夏子', '秋人', '冬美']

export function makeFifty(shape: FiftyShape): Fifty {
  const pick = numbers(shape.seed)
  const people = Array.from({ length: 50 }, (_, i) => ({ who: `${SURNAMES[i % 8]} ${GIVEN[Math.floor(i / 8)]}`, whoId: String(3001 + i * 7) }))
  // The second of the namesakes: the first one's row says which of them it is, the row to ask about does not.
  people.push({ who: people[10].who, whoId: '9001' })
  const day = () => `2027-0${1 + pick(9)}-${String(1 + pick(28)).padStart(2, '0')}`
  const of = (i: number, person = people[i]): Values => ({ no: `${shape.no}-${1001 + i}`, who: person.who, whoId: person.whoId, what: shape.offered[pick(shape.offered.length)], day: day() })
  const rows: FiftyRow[] = Array.from({ length: 45 }, (_, i) => ({ values: of(i), is: 'new' }))
  rows.push({ values: of(45), is: 'there' }, { values: of(46), is: 'there' })
  rows.push({ values: { ...of(47), day: '' }, is: 'review', why: 'missing' })
  rows.push({ values: { ...of(48, people[10]), whoId: '' }, is: 'review', why: 'which-person' })
  rows.push({ values: { ...of(49), what: shape.notOffered }, is: 'review', why: 'not-offered' })
  for (let i = rows.length - 1; i > 0; i--) { const j = pick(i + 1); [rows[i], rows[j]] = [rows[j], rows[i]] }
  const line = (cells: string[]) => `${cells.join(',')}\r\n`
  return {
    rows, people, there: rows.filter(r => r.is === 'there').map(r => ({ ...r.values })),
    csv: line(PARTS.map(p => shape.parts[p].column)) + rows.map(r => line(PARTS.map(p => r.values[p]))).join(''),
  }
}
