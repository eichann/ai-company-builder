// 任せた催促 on this PC, the pure half: from what the AI read (or the site's own list of approvers) to the plan the server is
// asked about, and from the server's answers to what the screens draw. No decision of whether anything leaves is made here,
// and every limit is the server's one list (`REMINDER_LIMITS`). No service and no business is named.
import { addBusinessDays, isBusinessDay } from '../../../../shared/core/business-days'
import { REMINDER_LIMITS as L, remindedIn, remindedOf, renderedReminders, reminderHoldWords, reminderNoticeText, type ReminderEndReason, type ReminderTime, SEARCHED_READING } from '../../../../shared/core/entrusted-reminders'
import type { SeenRouteStep } from '../../../shared/browser-seen-route'
import { mayStillGo, type ReminderChange, type ReminderNeed, type ReminderOffer, type ReminderOnRecord, type ReminderRow, type ReminderSendState, type ReminderStepShown } from '../../../shared/reminder-views'

/** The plan as the server takes it (`POST …/entrusted-reminders-preview`). */
export interface PlanStep { number: number | null; name: string; asks: 'all' | 'one' | 'nobody'; chosen: string | null; people: Array<{ member: string | null; seenAs: string }> }
export interface ReminderPlan {
  title: string; recordId: string; subject: string | null; subjectIn: string | null; watched: string[]; onlyOne: boolean
  /** SEARCHED_READING where the app finds the thing by searching; left out where the record's type says how to read it. */
  reading?: string
  /** With `reading`: the site's host. With `subject` it says which application it is. */
  site?: string
  steps: PlanStep[]; times: ReminderTime[]; texts: string[]; waitHours: number
}
/** What the server answers with: the plan with the names of now. */
export interface ShownContent extends ReminderPlan { people: Array<{ member: string; name: string | null }>; timeZone: string }
export interface Preview { hash: string; content: ShownContent; rendered: Array<{ step: number; member: string; texts: string[] }> }
export interface ReminderView {
  id: string; recordId: string; subject: string | null; content: ShownContent | null
  rounds: Array<{ round: number; from: string; until: string; state: 'waiting' | 'over'; reason: string | null; sends: Array<{ step: number; to: string; nth: number; state: ReminderSendState; reason: string | null }> }>
  /** `from`: of one read by searching, no earlier than when the first may leave to them. */
  people: Array<{ step: number; member: string; turnSince: string | null; quiet: { at: string; why: string } | null; from?: string | null }>
  lastLookAt: string | null; endedAt: string | null; endReason: string | null; endSaid: string | null
}

/** One step as it was read: its people by the names the site writes. `member`: the colleague's name in ACB, where the AI was told it differs. */
export interface ReadStep { number: number | null; name: string; asks: PlanStep['asks']; people: Array<{ seenAs: string; member?: string }> }
/** What the AI hands over with the request (`remind`): never an address, a time or a member's id. */
export interface ReminderAskInput { record: string; title: string; steps: ReadStep[]; texts: string[] | null; writtenFrom: string[] }

export const DEFAULT_TEXTS: readonly string[] = [
  '{相手}さん、お疲れさまです。{段}をお願いしている件があります。お手すきのときにご確認いただけますか。行き違いでしたらすみません。',
  '{相手}さん、先日お願いした{段}の件、まだお手元にあるようでしたら、ご確認をお願いします。行き違いでしたらすみません。',
]
export const DEFAULT_WAIT_HOURS = 12
/** A wide time of day: the PC that looks may be shut in part of it. */
const OF_DAY = { from: '10:00', until: '17:00' } as const

const written = (s: string) => s.normalize('NFKC').replace(/\s+/g, '')

/** One time on each business day, from the next one on, enough for every step to be reminded twice (none can be added later). */
export function firstTimes(steps: readonly PlanStep[], today: string, holidays: readonly string[], days?: number): ReminderTime[] {
  const many = Math.min(L.times, days ?? 2 * steps.filter(s => remindedIn(s).length > 0).length + 1)
  const out: ReminderTime[] = []
  let day = today
  while (out.length < many) {
    day = addBusinessDays(day, 1, holidays)
    if (!isBusinessDay(day, holidays)) break
    out.push({ from: `${day}T${OF_DAY.from}`, until: `${day}T${OF_DAY.until}` })
  }
  return out
}

/**
 * The names the site writes, as colleagues. Only one who is certainly meant: the same name, of one member alone; else nobody
 * (`member: null`), which the card says and the member puts right. Oneself is never reminded.
 */
export function planSteps(read: readonly ReadStep[], members: ReadonlyArray<{ id: string; name: string }>, me: string): PlanStep[] {
  const memberOf = (name: string) => {
    const same = members.filter(m => written(m.name) === written(name))
    return same.length === 1 && same[0].id !== me ? same[0].id : null
  }
  return read.map(s => {
    const people = s.people.map(p => ({ member: memberOf(p.member ?? p.seenAs), seenAs: p.seenAs }))
    const found = people.flatMap(p => p.member ?? [])
    // One of several settles it: the first is proposed, and the card shows whom and lets the member choose another.
    return { number: s.number, name: s.name, asks: s.asks, chosen: s.asks === 'one' && found.length > 1 ? found[0] : null, people }
  })
}

/**
 * The site's own table as the steps, with what it does not say in words (how a step is settled, a colleague's other name)
 * taken from what the AI read of the same step. Said by neither, one of several is proposed: fewer are reminded, and the card shows whom.
 */
export function stepsOnPage(page: readonly SeenRouteStep[], ai: readonly ReadStep[]): ReadStep[] {
  return page.map(s => {
    const same = ai.filter(a => written(a.name) === written(s.step))
    const said = same.length === 1 ? same[0] : null
    const member = (name: string) => said?.people.find(p => written(p.seenAs) === written(name))?.member
    return {
      number: s.number, name: s.step, people: s.people.map(seenAs => ({ seenAs, ...(member(seenAs) ? { member: member(seenAs) } : {}) })),
      asks: s.acts === 'look' ? 'nobody' : s.together === 'any' ? 'one' : s.together === 'all' ? 'all' : said?.asks ?? (s.people.length > 1 ? 'one' : 'all'),
    }
  })
}

/** The steps the card lists, by their place in the plan: those somebody stands in who may be reminded at all. */
const listed = (steps: readonly PlanStep[]): number[] => steps.flatMap((s, i) => (s.asks !== 'nobody' && s.people.length > 0 ? [i] : []))

function shownSteps(c: ShownContent): ReminderStepShown[] {
  const name = (member: string | null) => (member === null ? null : c.people.find(p => p.member === member)?.name ?? null)
  return listed(c.steps).map(i => {
    const s = c.steps[i]
    // Of several where one settles it, only the chosen one is sent to; the others are still drawn by their site names.
    const several = s.people.filter(p => p.member !== null).length > 1
    return {
      name: s.name,
      people: s.people.map(p => ({ name: name(p.member), seenAs: p.seenAs })),
      ...(several ? { unnamed: { to: s.asks === 'one' ? s.people.findIndex(p => p.member === s.chosen) : null } } : {}),
    }
  })
}

const lettersOf = (c: ShownContent, rendered: Preview['rendered']): ReminderOffer['letters'] => {
  const at = listed(c.steps)
  return rendered.map(r => ({ step: at.indexOf(r.step), name: c.people.find(p => p.member === r.member)?.name ?? '', texts: r.texts }))
}

export function offerOf(p: Preview, o: { via: string; on: boolean; members: ReadonlyArray<{ id: string; name: string }>; ownTexts: boolean; namesNoOne: boolean }): ReminderOffer {
  const c = p.content
  const reminded = c.steps.filter(s => remindedIn(s).length > 0).length
  return {
    hash: p.hash, via: o.via, steps: shownSteps(c), times: c.times.map(t => ({ ...t })), texts: [...c.texts], letters: lettersOf(c, p.rendered), waitHours: c.waitHours, on: o.on,
    // Texts that name nothing of the record cannot come to say something that is no longer so.
    watchesSource: o.ownTexts || c.watched.length > 0,
    stepNamesOnly: o.namesNoOne,
    skipped: c.steps.flatMap((s): ReminderOffer['skipped'] => (s.asks === 'nobody' ? [{ name: s.name, why: 'only_look' as const }] : s.people.length === 0 ? [{ name: s.name, why: 'nobody' as const }] : [])),
    members: o.members.map(m => ({ ...m })),
    warnings: reminded > 1 && c.times.length < reminded * 2 ? ['回が少ないので、あとの段の人には届かないかもしれません。'] : [],
  }
}

/** The plan with one thing changed, as the member changed it on the card. Null: not a change of this plan. */
export function changedPlan(plan: ReminderPlan, change: ReminderChange): ReminderPlan | null {
  if ('texts' in change) return { ...plan, texts: [...change.texts] }
  if ('times' in change) return { ...plan, times: [...change.times].sort((a, b) => a.from.localeCompare(b.from)) }
  if ('waitHours' in change) return { ...plan, waitHours: change.waitHours }
  const at = listed(plan.steps)[change.step]
  const step = at === undefined ? undefined : plan.steps[at]
  if (!step) return null
  let next: PlanStep
  if ('person' in change) {
    if (!step.people[change.person]) return null
    const people = step.people.map((p, i) => (i === change.person ? { ...p, member: change.member } : p))
    const found = people.flatMap(p => p.member ?? [])
    next = { ...step, people, chosen: step.asks !== 'one' || found.length < 2 ? null : found.includes(step.chosen ?? '') ? step.chosen : found[0] }
  } else {
    const to = change.to === null ? null : step.people[change.to]?.member ?? null
    if (change.to !== null && to === null) return null
    next = { ...step, asks: to === null ? 'all' : 'one', chosen: to }
  }
  return { ...plan, steps: plan.steps.map((s, i) => (i === at ? next : s)) }
}

/** What is left of one that stopped, to be entrusted again: the same people and texts, at times still to come. */
export function planAgain(c: ShownContent, subject: string | null, today: string, holidays: readonly string[]): ReminderPlan {
  const { title, recordId, subjectIn, watched, onlyOne, steps, texts, waitHours, reading, site } = c
  return { ...(reading === undefined ? {} : { reading }), ...(site === undefined ? {} : { site }), title, recordId, subject, subjectIn, watched, onlyOne, steps, texts, waitHours, times: firstTimes(steps, today, holidays) }
}

/** An instant as the company's local `YYYY-MM-DDTHH:MM`. */
export function localOf(iso: string, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(iso)).map(x => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

/** Of one record's: what goes on, else the last that ended. */
export function shownOf(all: readonly ReminderView[]): ReminderView[] {
  const going = all.filter(v => v.endedAt === null)
  return going.length > 0 ? going : [...all].sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? '')).slice(0, 1)
}

/** Every text went to this person in this step, or may have. */
const hadAll = (v: ReminderView, p: { step: number; member: string }, texts: number): boolean =>
  v.rounds.flatMap(r => r.sends).filter(s => s.step === p.step && s.to === p.member && s.state !== 'not_sent').length >= texts

/**
 * The next time one may go, as the server would judge it (`judgePerson`): not a round that is held for good, nor one over before
 * anybody whose turn it is has had it long enough. The first step waits for nothing: its times were chosen for it.
 */
function nextOf(v: ReminderView, c: ShownContent, now: number): ReminderTime | null {
  const left = v.people.filter(p => p.turnSince !== null && p.quiet === null && !hadAll(v, p, c.texts.length))
  // Of one that searches, the server says from when one may leave to each (`from`): everybody waits, whatever the step.
  const searched = c.reading === SEARCHED_READING
  const froms = left.flatMap(p => (p.from ? [Date.parse(p.from)] : []))
  const earliest = froms.length > 0 ? Math.min(...froms) : null
  if (searched && left.length > 0 && earliest === null) return null
  const after = searched && earliest !== null ? Math.max(now, earliest) : now
  const next = v.rounds.find(r => r.state === 'waiting' && r.sends.length === 0 && mayStillGo(r.reason) && Date.parse(r.until) > after
    && (searched || left.length === 0 || left.some(p => p.step === 0 || Date.parse(p.turnSince!) + c.waitHours * 3_600_000 < Date.parse(r.until))))
  if (!next) return null
  const from = searched && earliest !== null && earliest > Date.parse(next.from) ? new Date(earliest).toISOString() : next.from
  return { from: localOf(from, c.timeZone), until: localOf(next.until, c.timeZone) }
}

/** One entrusted reminder as its record shows it; null: its content is not this member's to read any more. */
export function onRecordOf(v: ReminderView, o: { via: string; now: number; again: ReminderOffer | null }): ReminderOnRecord | null {
  const c = v.content
  if (!c) return null
  const name = (member: string) => c.people.find(p => p.member === member)?.name ?? '相手の1人'
  const at = listed(c.steps)
  const now = v.people.filter(p => p.turnSince !== null)
  const turnAt = now.length > 0 ? Math.min(...now.map(p => p.step)) : null
  const sends = v.rounds.flatMap(r => r.sends)
  const never = [...new Set(remindedOf(c.steps).map(p => p.member))].filter(m => !sends.some(s => s.to === m && s.state !== 'not_sent'))
  const notes = v.endedAt === null
    ? [
      ...(v.subject === null ? ['この記録に番号が入ると、催促が始まります。まだ送りません。'] : []),
      ...now.filter(p => p.quiet === null && hadAll(v, p, c.texts.length)).map(p => `${name(p.member)}さんへの催促は、決めた数を送り終えました。これ以上は送りません。`),
      ...v.people.filter(p => p.quiet?.why === 'unsure_sent').map(p => `${name(p.member)}さんに届いたか分からないので、続きを止めました。やりとりを確かめてください。`),
    ]
    : v.endReason === 'rounds_over' && never.length > 0 ? [`${never.map(m => `${name(m)}さん`).join('・')}には、1通も送っていません。`] : []
  return {
    id: v.id, about: c.title, via: o.via, steps: shownSteps(c),
    turn: turnAt === null || at.indexOf(turnAt) < 0 ? null : { step: at.indexOf(turnAt), people: now.filter(p => p.step === turnAt).map(p => name(p.member)) },
    rounds: v.rounds.map(r => ({
      from: localOf(r.from, c.timeZone), until: localOf(r.until, c.timeZone), over: r.state === 'over', why: r.reason === null ? null : reminderHoldWords(r.reason),
      sends: r.sends.map(s => ({ to: name(s.to), state: s.state, why: s.state === 'not_sent' ? '送れなかったため' : null })),
    })),
    next: v.endedAt === null ? nextOf(v, c, o.now) : null,
    letters: lettersOf(c, renderedReminders({ ...c, people: c.people.map(p => ({ ...p, destination: '' })), watched: {} })),
    answered: [...new Set(v.people.filter(p => p.quiet?.why === 'replied').map(p => name(p.member)))],
    looked: v.lastLookAt === null ? null : localOf(v.lastLookAt, c.timeZone), notes,
    ended: v.endedAt === null ? null : reminderNoticeText({ of: 'end', why: (v.endReason ?? 'person') as ReminderEndReason, ...(v.endSaid === null ? {} : { said: v.endSaid }) }, null),
    again: o.again,
  }
}

/** On the record's row of the task list. Null: the member stopped it themselves, or its content is gone. */
export function rowOf(v: ReminderView, now: number): ReminderRow | null {
  const c = v.content, r = onRecordOf(v, { via: '', now, again: null })
  if (!c || !r || (v.endedAt !== null && (v.endReason ?? 'person') === 'person')) return null
  if (r.ended !== null) return { is: 'ended', why: r.ended }
  if (v.subject === null) return { is: 'before_number' }
  const asked = v.people.filter(p => p.turnSince !== null)
  return {
    is: 'going', steps: r.steps, turn: r.turn, next: r.next,
    enough: asked.length > 0 && asked.every(p => p.quiet !== null || hadAll(v, p, c.texts.length)),
  }
}

/** A refusal of the server's that the member lifts by allowing something (`ReminderPermit`); null: nothing to allow. */
export const needOf = (code: string | null): ReminderNeed | null => (code === 'REMINDER_NOT_ALLOWED' ? 'send' : code === 'REMINDER_CANNOT_HEAR' ? 'hear' : null)
