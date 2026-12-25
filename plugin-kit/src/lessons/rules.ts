/**
 * What people's corrections taught (`look-rules.json` beside the version folders, in the plugin's own repository): short
 * rules the AI that makes its screens reads, and how often each was said again all the same. One file per plugin, so what one
 * company asked for never reaches another; the kit's own standard (the Skill) changes only by a pull request to the core.
 *
 * It holds the rule's words, which a person saw whole before pressing, and counts. Never what the person said, a name, or
 * what a screen showed: the reader takes only the keys below, and a proposal with a contact or a word of the sample's
 * records is refused. A real name nobody listed cannot be told from a word; that is what the person's look is for.
 *
 * The judge that looks at pictures (src/look) never reads this: its eye is only as good as the standard it passed its exam on.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { strayContacts } from '../demo/guard'
import { KINDS, isKind, type Kind } from '../look/standard'
import type { SampleData } from '../sample-data'

export const MOST_RULES = 10
export const MOST_AT_ONCE = 2
export const MOST_LETTERS = 120
/** Said again this often: its words are to be put right, or it goes. */
export const NOT_WORKING = 3

export interface Rule {
  id: string
  text: string
  kind: Kind
  since: string
  /** How often a person said the same again after it was set. */
  again: number
  /** The screens decided since without it being said (a screen's file, once each). A number to look at, no proof that it works. */
  kept: string[]
}
/** `mark`: the screens' files as they were when it was decided, so that one decision is counted once. `asked`: a person answered for it. */
export interface Decided { mark: string; asked: boolean }
/** `stopped`: the ids alone of rules stopped or replaced, so that the same words are not proposed again; the words are gone. */
export interface Rules { form: 1; rules: Rule[]; stopped: string[]; screens: Record<string, Decided> }
export interface Proposal { text: string; kind: Kind; replaces?: string }

export const rulesFile = (versionDir: string): string => join(dirname(resolve(versionDir)), 'look-rules.json')
export const idOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 6)

const only = (v: unknown, keys: string[], optional: string[] = []): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && keys.every(k => k in v) && Object.keys(v).every(k => keys.includes(k) || optional.includes(k))
const day = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const textOk = (v: unknown): v is string => typeof v === 'string' && v.trim() === v && v.length > 0 && v.length <= MOST_LETTERS && !/[\r\n]/.test(v)
const SCREEN = /^ui\/[^\r\n]+\.html$/

/** Throws on a file it cannot read whole: it is never written over, nor half of it used. */
export function readRules(file: string): Rules {
  if (!existsSync(file)) return { form: 1, rules: [], stopped: [], screens: {} }
  const bad = () => new Error(`${file} が読めません。git で前の形に戻してください。覚えた決まりが要らなければ、acb-kit rules <版のフォルダ> --forget で消してください`)
  let v: unknown
  try { v = JSON.parse(readFileSync(file, 'utf8')) } catch { throw bad() }
  if (!only(v, ['form', 'rules', 'stopped', 'screens']) || v.form !== 1 || !Array.isArray(v.rules) || !Array.isArray(v.stopped) || typeof v.screens !== 'object' || v.screens === null) throw bad()
  const ok = v.rules.every((r: unknown) => only(r, ['id', 'text', 'kind', 'since', 'again', 'kept']) && textOk(r.text) && r.id === idOf(r.text) && isKind(r.kind) && day(r.since)
      && Number.isInteger(r.again) && (r.again as number) >= 0 && Array.isArray(r.kept) && r.kept.every(s => typeof s === 'string' && SCREEN.test(s)))
    && v.stopped.every((id: unknown) => typeof id === 'string' && /^[0-9a-f]{6}$/.test(id))
    && Object.entries(v.screens).every(([s, d]) => SCREEN.test(s) && only(d, ['mark', 'asked']) && /^[0-9a-f]{16}$/.test(String(d.mark)) && typeof d.asked === 'boolean')
  const rules = v as unknown as Rules
  if (!ok || new Set([...rules.rules.map(r => r.id), ...rules.stopped]).size !== rules.rules.length + rules.stopped.length || rules.rules.length > MOST_RULES) throw bad()
  return rules
}
export function writeRules(file: string, rules: Rules): void {
  const next = `${file}.${process.pid}`
  writeFileSync(next, `${JSON.stringify(rules, null, 1)}\n`)
  renameSync(next, file)
}
export const forget = (file: string): void => rmSync(file, { force: true })

/** One decision of a screen, counted: `again` = the rules a person had to say again before it. Null when it was counted already. */
export function counted(rules: Rules, screen: string, mark: string, again: readonly string[]): Rules | null {
  if (rules.screens[screen]?.mark === mark) return null
  return {
    ...rules,
    rules: rules.rules.map(r => (again.includes(r.id) ? { ...r, again: r.again + 1, kept: [] } : { ...r, kept: [...new Set([...r.kept, screen])].sort() })),
    screens: { ...rules.screens, [screen]: { mark, asked: false } },
  }
}

/** The words of the sample's records and people (「青山（担当）」 is 青山), but for those the types use themselves. */
function sampleWords(data: SampleData, typesText: string): string[] {
  const pieces = (s: string) => [s, ...s.split(/[\s・、。（）()「」/]+/)]
  const names = data.people.flatMap(p => pieces(p.name.replace(/[（(].*?[）)]/g, ''))).filter(w => w.length >= 2)
  const values = data.records.flatMap(r => [r.title, ...Object.values(r.fields ?? {})])
  const words = values.filter((v): v is string => typeof v === 'string').flatMap(pieces).filter(w => w.length >= (/[^\x20-\x7e]/.test(w) ? 3 : 4) && w.length <= MOST_LETTERS && !typesText.includes(w))
  return [...new Set([...names, ...words])]
}
const digits = (s: string) => s.replace(/[,，]/g, '')

/** What is wrong with the proposals, as sentences for the AI that made them; empty when a person may be shown them. */
export function proposalProblems(v: unknown, rules: Rules, sample: SampleData, typesText: string): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > MOST_AT_ONCE) return [`案は1つか${MOST_AT_ONCE}つです。無ければ --propose を付けません`]
  const out: string[] = []
  const words = sampleWords(sample, typesText)
  const numbers = sample.records.flatMap(r => Object.values(r.fields ?? {})).filter((n): n is number => typeof n === 'number' && Math.abs(n) >= 1000).map(String)
  for (const [i, p] of v.entries()) {
    const at = `案${i + 1}`
    if (!only(p, ['text', 'kind'], ['replaces'])) { out.push(`${at}: { "text": 決まりの文, "kind": 種類, "replaces": 代わりにやめる決まりの番号（要る時だけ） } の形です`); continue }
    if (!textOk(p.text)) { out.push(`${at}: 文は1行、${MOST_LETTERS}字までです`); continue }
    const text = p.text
    if (!isKind(p.kind)) out.push(`${at}: 種類は次のどれかです: ${Object.entries(KINDS).map(([k, w]) => `${k}（${w}）`).join('・')}`)
    for (const c of strayContacts('', [{ where: at, text }])) out.push(`${c.split('（')[0]}。宛先や番号は書けません`)
    const held = words.find(w => text.includes(w)) ?? numbers.find(n => digits(text).match(/\d+/g)?.includes(n))
    if (held) out.push(`${at}: 見本の記録か人の名前にある「${held}」が入っています。どの画面にも当てはまる言い方にしてください`)
  }
  return out.length > 0 ? out : fitProblems(v as Proposal[], rules)
}

/** Whether they still fit beside the rules there are: asked again when the person has pressed. */
export function fitProblems(given: readonly Proposal[], rules: Rules): string[] {
  const using = rules.rules
  const out: string[] = []
  for (const p of given) {
    if (using.some(r => r.id === idOf(p.text)) || rules.stopped.includes(idOf(p.text))) out.push(`「${p.text}」と同じ文の決まりが、もうあるか、前にやめています`)
    if (p.replaces !== undefined && !using.some(r => r.id === p.replaces)) out.push(`代わりにやめる決まり「${p.replaces}」がありません`)
  }
  if (new Set(given.map(p => p.text)).size !== given.length || new Set(given.flatMap(p => p.replaces ?? [])).size !== given.filter(p => p.replaces).length) out.push('同じ案か、同じ決まりの代わりが2つあります')
  if (using.length + given.filter(p => !p.replaces).length > MOST_RULES) out.push(`守る決まりは${MOST_RULES}個までで、いま${using.length}個あります。今ある決まりの代わりにする案（replaces）にしてください。acb-kit rules で、また言われた回数を見られます`)
  return out
}

/** The ones a person pressed ［次からも守る］ for. */
export function added(rules: Rules, screen: string, pressed: readonly Proposal[], today: string): Rules {
  const left = pressed.reduce((r, p) => (p.replaces ? stopped(r, p.replaces) : r), rules)
  return {
    ...left,
    rules: [...left.rules, ...pressed.map(p => ({ id: idOf(p.text), text: p.text, kind: p.kind, since: today, again: 0, kept: [] }))],
    screens: { ...rules.screens, [screen]: { ...rules.screens[screen], asked: true } },
  }
}
/** Its words go with it. */
export const stopped = (rules: Rules, id: string): Rules => ({ ...rules, rules: rules.rules.filter(r => r.id !== id), stopped: [...rules.stopped, id] })

export const numbers = (r: Rule): string => `また言われた ${r.again}回・言われずに決まった画面 ${r.kept.length}`
/** The rules as the AI that makes the screens reads them. */
export const listed = (rules: Rules): string[] => rules.rules.map(r => `  ${r.id} ${r.text}（${numbers(r)}）${r.again >= NOT_WORKING ? ' ← 文を直すか、やめる候補です' : ''}`)
