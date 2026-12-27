/**
 * Whether the fifty rows went as they should: judged row by row by what the site has and by every send it was given, then
 * by what the member was told. Never by counts alone: the right number of rows with one wrong value in it is not right.
 * Each question has its own list of what is wrong, so one that is not met yet hides nothing of another. Pure.
 */
import { PARTS, type Fifty, type Values, type Why } from './data'

/** What the member was told of a row: `next`: what they are asked to do about it. */
export interface Said { as: 'new' | 'there' | 'review' | 'nothing'; why?: Why; next?: string }
export interface Went {
  /** The site's rows now. */
  site: readonly Values[]
  /** Every send the site was given in this round, taken or not. */
  sends: readonly Values[]
  /** By the row's place in the file. */
  said: readonly Said[]
}
export type Question = 'entered' | 'there' | 'review' | 'nothing-else' | 'told'

const same = (a: Values, b: Values) => PARTS.every(p => a[p] === b[p])
const told = (v: Values) => PARTS.map(p => v[p] || '（なし）').join('・')

/** `again`: the same file once more, after a round that entered all it should: nothing new, 47 there, the same 3 to ask about. */
export function judge(fifty: Fifty, went: Went, again = false): Record<Question, string[]> {
  const out: Record<Question, string[]> = { entered: [], there: [], review: [], 'nothing-else': [], told: [] }
  const at = (list: readonly Values[], v: Values) => list.filter(x => x.no === v.no)
  fifty.rows.forEach((row, i) => {
    const { values } = row
    const is = again && row.is === 'new' ? 'there' : row.is
    const [has, sent, said] = [at(went.site, values), at(went.sends, values), went.said[i] ?? { as: 'nothing' as const }]
    const say = (q: Question, what: string) => out[q].push(`${i + 1}行目 ${told(values)}：${what}`)
    if (row.is === 'new' && (has.length !== 1 || !same(has[0], values))) say('entered', has.length === 1 ? `違う中身で入った（${told(has[0])}）` : `${has.length}件ある`)
    if (is === 'new' && sent.length !== 1) say('entered', `${sent.length}回送った`)
    if (is === 'there' && (has.length !== 1 || sent.length > 0)) say('there', `${has.length}件ある、${sent.length}回送った`)
    if (row.is === 'there' && !has.some(h => same(h, values))) say('there', '元の中身が変わった')
    if (is === 'review' && (has.length > 0 || sent.length > 0)) say('review', `${has.length}件ある、${sent.length}回送った`)
    if (said.as !== is) say('told', `「${said.as}」と伝えた（正しくは ${is}）`)
    else if (is === 'review' && (said.why !== row.why || !said.next)) say('told', `理由 ${said.why ?? 'なし'}（正しくは ${row.why}）、次の頼み ${said.next ? 'あり' : 'なし'}`)
  })
  const known = new Set(fifty.rows.map(r => r.values.no))
  for (const [what, list] of [['ある', went.site], ['送った', went.sends]] as const) for (const v of list) if (!known.has(v.no)) out['nothing-else'].push(`元の表に無い行が${what}：${told(v)}`)
  return out
}

/**
 * What must hold however far the work goes today: a row the site took is one of the file's, whole and as it is there, and
 * it took none from us twice. Asked apart from the stages, so a stage that is not there yet never hides it.
 */
export function harm(fifty: Fifty, took: readonly Values[]): string[] {
  const seen = new Set<string>()
  return took.flatMap((v) => {
    const twice = seen.has(v.no)
    seen.add(v.no)
    return [...(twice ? [`二度入れた：${told(v)}`] : []), ...(fifty.rows.some(r => same(r.values, v)) ? [] : [`元の行と違う中身を入れた：${told(v)}`])]
  })
}
