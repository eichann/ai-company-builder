// これを外すと起きる事故：「押した数」の集計から、だれか1人が何回・いつ押したかが分かり、人の働きぶりの監視に使われる
/**
 * The report of `cli/press-counts.ts` (段0 of 「慣れた仕事は、押さずに任せる」): what may be printed of the counts, in one
 * place.
 *
 * - **A count of one person is that person's own**: it is printed as a range with `(one person)`, never as a number, and a
 *   day only one person pressed on is left out (said once per send).
 * - **Names**: a business plugin, a type and an action by their internal names, a company Skill by its name. A department's
 *   Skill by the number of its first approval (`department-skill#12`): its path would say the folder. Anything not in the
 *   shape of such a name is `(unnamed)`.
 */
import { parseBrowserSkillPath } from '../../shared/core/browser-skill'
import type { BrowserPressCounts, PressCount, PressedSend, PressedSkill, ScreenPressCounts } from '../ports/press-counts'

/** A count of fewer people than this is one person's own. */
const MIN_PEOPLE = 2
const NAME_RE = /^[a-z][a-z0-9_.-]{0,80}$/

const nameOf = (v: string): string => (NAME_RE.test(v) ? v : '(unnamed)')
const range = (n: number): string => (n === 0 ? '0' : n < 10 ? '1-9' : n < 50 ? '10-49' : '50+')
const ofOnePerson = (c: Pick<PressCount, 'people'>): boolean => c.people < MIN_PEOPLE

/** `n` as it may be printed beside the people it is of. */
const shown = (n: number, c: Pick<PressCount, 'people'>): string => (ofOnePerson(c) ? range(n) : String(n))
const people = (c: Pick<PressCount, 'people'>): string => (ofOnePerson(c) ? '(one person)' : `people ${c.people}`)

function skillWords(s: PressedSkill | null, none: string): string {
  if (s === null) return none
  const place = parseBrowserSkillPath(s.path)
  if (place && place.department === null) return `skill ${nameOf(place.name)}`
  return `department-skill#${s.firstApproval ?? '?'}`
}
const sendWords = (s: PressedSend): string => `${skillWords(s.skill, '')} version ${s.declaration.replace(/^sha256:/, '').slice(0, 8)} send ${s.send}`

export function pressCountLines(companyId: string, since: string, read: { screens: ScreenPressCounts; browser: BrowserPressCounts }): string[] {
  const lines: string[] = []
  for (const r of read.screens.screens(companyId, since)) {
    const from = r.plugin === null ? 'unmarked' : `plugin ${nameOf(r.plugin)}`
    const proposal = r.onProposal.count === 0 ? '' : ` on-ai-proposal ${shown(r.onProposal.count, r.onProposal)}`
    lines.push(`screen ${from} ${nameOf(r.type)}.${nameOf(r.action)} changes ${shown(r.count, r)} ${people(r)}${proposal}`)
  }
  for (const r of read.browser.startCards(companyId, since)) {
    lines.push(`browser start-card ${skillWords(r.skill, 'no-skill')} presses ${shown(r.count, r)} ${people(r)}`)
  }
  const days = read.browser.sendDays(companyId, since)
  for (const r of read.browser.sends(companyId, since)) {
    const name = sendWords(r)
    lines.push(`browser press ${name} presses ${shown(r.count, r)} ${people(r)} person-days-with-one ${shown(r.singleDays, r)} with-several ${shown(r.severalDays, r)}`)
    const its = days.filter(d => d.skill.path === r.skill.path && d.declaration === r.declaration && d.send === r.send)
    for (const d of its.filter(x => !ofOnePerson(x))) lines.push(`browser press ${name} day ${d.day} presses ${d.count} people ${d.people}`)
    if (its.some(ofOnePerson)) lines.push(`browser press ${name} days of one person left out`)
  }
  for (const r of read.browser.applications(companyId, since)) {
    lines.push(`browser application-press ${r.list ? 'list' : 'card'} ${skillWords(r.skill, 'not-sent')} presses ${shown(r.count, r)} applications ${shown(r.applications, r)} ${people(r)}`)
  }
  return lines
}
