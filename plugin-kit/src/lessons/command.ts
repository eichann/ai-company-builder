/**
 * `acb-kit decided`: the FDE settled a screen. The rules a person had to say again are counted, the others as not said; and
 * when the corrections hold something for the next screen, the FDE is asked once. Without a proposal nothing is shown.
 * `acb-kit rules`: the rules and their counts; one stopped; all of it thrown away.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { PRESS_PAGE_MINUTES, openBrowser, servePressPage } from '../press-page'
import { loadSampleData } from '../sample-data'
import { answerOf, pageHtml } from './page'
import { added, counted, fitProblems, forget, listed, proposalProblems, readRules, rulesFile, stopped, writeRules, type Proposal } from './rules'

const todayInJapan = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)
const filesIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name)).sort() : [])

/** All the screens' files at once: they share their parts. */
function markOf(versionDir: string): string {
  const h = createHash('sha256')
  for (const f of filesIn(join(versionDir, 'ui'))) h.update(relative(versionDir, f)).update('\0').update(readFileSync(f)).update('\0')
  return h.digest('hex').slice(0, 16)
}

export interface DecidedInput { screen?: string; again?: string; propose?: string }
export async function decidedCommand(versionDir: string, data: string | null, input: DecidedInput, open: (url: string) => Promise<boolean> = openBrowser, minutes = PRESS_PAGE_MINUTES): Promise<number> {
  const no = (...why: string[]) => { for (const w of why) console.error(`✗ ${w}`); return 1 }
  if (process.env.CI) return no('画面を決めるのは人です。CI では動きません')
  const screens = filesIn(join(versionDir, 'ui')).map(f => relative(versionDir, f).split(sep).join('/')).filter(f => f.endsWith('.html'))
  const screen = input.screen ?? (screens.length === 1 ? screens[0] : undefined)
  if (!screen || !screens.includes(screen)) return no(`--screen で、決まった画面を1つ選んでください: ${screens.join('、')}`)
  const file = rulesFile(versionDir)
  const rules = readRules(file)
  const again = (input.again ?? '').split(',').map(s => s.trim()).filter(Boolean)
  const unknown = again.filter(id => !rules.rules.some(r => r.id === id))
  if (unknown.length) return no(`いま守っている決まりに「${unknown.join('、')}」がありません`)
  let proposals: Proposal[] = []
  if (input.propose !== undefined) {
    if (!data) return no('見本データがありません')
    let given: unknown
    try { given = JSON.parse(input.propose) } catch { return no('--propose は JSON です（例: \'[{"text":"…","kind":"words"}]\'）') }
    const types = filesIn(join(versionDir, 'types')).map(f => readFileSync(f, 'utf8')).join('\n')
    const problems = proposalProblems(given, rules, loadSampleData(data), types)
    if (problems.length) return no(...problems)
    proposals = given as Proposal[]
  }

  const mark = markOf(versionDir)
  const now = counted(rules, screen, mark, again)
  // Without a rule there is nothing to count, and a plugin that never learnt one gets no file.
  if (now && (proposals.length > 0 || rules.rules.length > 0)) writeRules(file, now)
  if (proposals.length === 0) return 0
  if (!now && rules.screens[screen].asked) { console.log('この画面では、もう答えをもらっています。何も聞きません'); return 0 }

  const page = await servePressPage(nonce => pageHtml(proposals, rules.rules, nonce), body => answerOf(body, proposals.length), minutes)
  if (!(await open(page.url))) { page.close(); return no('ブラウザを開けませんでした。決まりは足していません') }
  console.log(`ブラウザで、次からも守るかを聞いています（${PRESS_PAGE_MINUTES} 分で閉じます）。押すのは人です`)
  const got = await page.opened
  if ('stopped' in got) { console.log(`${got.stopped === 'closed' ? '押さずにページが閉じられたので、終わりました' : '答えがなかったので閉じました'}。決まりは足していません`); return 0 }
  // Read again: another decision may have been written while the page was open. What was shown must still hold.
  const latest = readRules(file)
  const mine = latest.screens[screen]
  if (mine?.mark !== mark || mine.asked) return no('聞いている間に、この画面はほかで答えをもらったか、決め直されています。足していません')
  const pressed = got.answer.keep.map(i => proposals[i])
  const problems = fitProblems(pressed, latest)
  if (problems.length) return no('聞いている間に決まりが変わったので、足していません', ...problems)
  writeRules(file, added(latest, screen, pressed, todayInJapan()))
  console.log(pressed.length ? `次からも守ります: ${pressed.map(p => p.text).join('／')}` : '今回だけにしました。決まりは足していません')
  return 0
}

/** The rules in use, for whoever makes a screen (`acb-kit try` ends with it). Nothing when there are none; a file that cannot be read is said, and is no failure of the screen. */
export function rulesNotes(versionDir: string): string[] {
  let list: string[]
  try { list = listed(readRules(rulesFile(versionDir))) } catch (e) { return [`・ 注意: ${(e as Error).message}`] }
  return list.length ? ['・ このプラグインの画面で守る決まり（人の直しから）。人の今の言葉が先です。ぶつかったら今の言葉どおりに作り、続きそうなら代わりの案（replaces）にします:', ...list] : []
}

export function rulesCommand(versionDir: string, opts: { stop?: string; forget?: boolean }): number {
  const file = rulesFile(versionDir)
  if (opts.forget) { forget(file); console.log('覚えた決まりと数を、全部消しました'); return 0 }
  const rules = readRules(file)
  if (opts.stop !== undefined) {
    const rule = rules.rules.find(r => r.id === opts.stop)
    if (!rule) { console.error(`✗ いま守っている決まりに「${opts.stop}」がありません`); return 1 }
    writeRules(file, stopped(rules, rule.id))
    console.log(`やめて、文も消しました: ${rule.text}`)
    return 0
  }
  for (const l of rules.rules.length ? [...rulesNotes(versionDir), '  数は元の回数です。決まりのおかげで減ったとは言えません'] : ['覚えた決まりはありません']) console.log(l)
  return 0
}
