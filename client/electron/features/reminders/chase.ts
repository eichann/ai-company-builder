// An application already filed, whose approval is chased from here on (shared/core/watch-reading.ts): the app reads the page
// by the member's own `watch.yaml`, shows what it read and what would be sent, and on their one press entrusts a reminder.
// The looks at the reminder's times read the same way. The server alone sends. Where 「which application」 is kept is
// chased-store.ts's alone: here it is a number and a reading's fingerprint, handed in by the reminder itself.
// A window of the site the AI opened and is done with is put away when the member asks (features/browser/look.ts `asked`).
//
// What always holds:
// - no やること is made for a press the server would refuse;
// - nothing is kept or entrusted before the person's press, and the press names the hash of what stood on the screen; where the
//   server would send anything else than was shown, nothing is entrusted and the new content is shown instead;
// - the AI hands over a number and the reading's name, never a word of what was read, and gets one line back;
// - one person has one reminder of one application (site and number), which the server decides;
// - the reminder is pinned to the reading's fingerprint: a `watch.yaml` changed since is not what the server takes a look of;
// - no certain state, or nobody's name where it waits: no offer, and at a look, 「unsure」, which sends nothing;
// - offers are in memory alone, one person's.
// To throw it away: this file, shared/chase-card.ts, its card, the `chase_offer` tool and their lines in main.ts.
import { createHash, randomUUID } from 'node:crypto'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../../shared/core/calendar'
import { companyToday } from '../../../../shared/core/company-day'
import { isReminderSubject, remindedOf, renderedReminders, REMINDER_REFUSALS } from '../../../../shared/core/entrusted-reminders'
import { isValidSkillName } from '../../../../shared/core/names'
import { parseWatchReading, watchReadingCanonical, type WatchReading } from '../../../../shared/core/watch-reading'
import { sameDomainPath } from '../../../shared/browser-browse'
import { readSeenAndTurn, type Turn } from '../../../shared/browser-seen-turn'
import { seenItem, type Seen } from '../../../shared/browser-seen-state'
import type { ChaseCardState } from '../../../shared/chase-card'
import type { ReminderChange, ReminderNeed, ReminderOffer } from '../../../shared/reminder-views'
import type { SeenOutcome } from '../../../shared/seen-on-site'
import { logCode, logWarn } from '../../app-log'
import type { PageLook, PageLooked } from '../browser/seen'
import type { RemindersHttp } from './api'
import type { ChasedStore } from './chased-store'
import type { ReminderDeskDeps } from './desk'
import { DEFAULT_TEXTS, DEFAULT_WAIT_HOURS, changedPlan, firstTimes, needOf, offerOf, planSteps, type Preview, type ReadStep, type ReminderPlan } from './plan'

export const CHASE_DESK_WORDS = {
  noReading: '画面の読み方が見つからないか、書き方が違うため、確かめられませんでした。',
  notSite: '読み方に、状況を見るページのアドレス（screen）がないため、確かめられません。',
  badNumber: '申請の番号を確かめられなかったため、追いかけられません。',
  already: REMINDER_REFUSALS.same_thing,
  notAllowed: 'このパソコンでブラウザ操作が使えるようになっていないか、このサイトが許可されていません。設定の「ブラウザ操作」で確かめてから、もう一度頼んでください。何も任せていません。',
  needLogin: 'このサイトにまだログインしていません。設定の「ブラウザ操作」で［開いてログインする］を押してログインし、窓を閉じてから、もう一度頼んでください。何も任せていません。',
  windowOpen: 'このサイトの窓が開いています。閉じてから、もう一度頼んでください。何も任せていません。',
  notRead: 'サイトの画面から、この申請の様子を読み取れませんでした。何も任せていません。',
  done: 'この申請は、もう承認されています。催促は要りません。',
  cannotGoOn: 'この申請は、戻されています。内容を直してください。催促は任せていません。',
  noName: 'だれが承認するかが画面に出ないため、催促は任せられません。',
  gone: 'この内容は、もう新しいものに替わっています。もう一度頼んでください。',
  changed: '内容が変わりました。もう一度確かめて、押してください。まだ任せていません。',
  failed: 'うまくいきませんでした。少し待ってから、もう一度押してください。',
  shown: '読んだ内容と送る文を、カードで画面に出しました。まだ何も任せていません。メンバーがカードのボタンを押すと、任せられます。「任せました」とは言わない。',
} as const
const W = CHASE_DESK_WORDS

export interface ChaseAsk { title: string; number: string; reading: string }
export interface ChaseDeskDeps {
  http: Pick<RemindersHttp, 'preview' | 'entrust' | 'members' | 'holidays'>
  store: ChasedStore
  /** The texts of the member's own `watch.yaml` files, by name (reading-files.ts). */
  readingTexts(companyId: string): Promise<Array<{ name: string; text: string }>>
  /** The look every other look is made by (features/browser/look.ts): read only, one hidden window. */
  look(ask: PageLook): Promise<PageLooked<string>>
  userId(): string | null
  /** The service it goes through: its display name, and the page where the member allows it (desk.ts's own). */
  service: Pick<ReminderDeskDeps['service'], 'name' | 'allow'>
  changed(companyId: string): void
  now?: () => number
}

interface Held { userId: string; companyId: string; ask: ChaseAsk; number: string; stateLabel: string; pictures: string[]; plan: ReminderPlan; preview: Preview; members: Array<{ id: string; name: string }>; pressId: string; recordId: string | null; needs: ReminderNeed | null }

const digest = (s: string) => `sha256:${createHash('sha256').update(s).digest('hex')}`
type Read = { seen: Extract<Seen, { kind: 'seen' }>; turn: Turn | null; pictures: string[] | null }

/** The plan as the server would show it, built here: the row it is of exists only after the press. */
function localPreview(plan: ReminderPlan, everybody: ReadonlyArray<{ id: string; name: string }>): Preview {
  const ids = [...new Set(remindedOf(plan.steps).map(p => p.member))]
  const content = { ...plan, timeZone: DEFAULT_COMPANY_TIME_ZONE, people: ids.map(member => ({ member, name: everybody.find(m => m.id === member)?.name ?? null, destination: '' })) }
  return { hash: digest(JSON.stringify(content)), content, rendered: renderedReminders({ ...content, watched: {} }) }
}
/** What a person was shown of it: who gets which words and when. The row's id is not part of it. */
const shownAs = (p: Preview) => JSON.stringify([
  p.content.title, p.content.subject,
  p.content.steps.map(s => [s.name, s.asks, s.chosen, s.people.map(x => [x.member, x.seenAs])]),
  p.content.times.map(t => [t.from, t.until]), p.content.waitHours, p.rendered.map(r => [r.step, r.member, r.texts]),
])

export function createChaseDesk(deps: ChaseDeskDeps) {
  const now = deps.now ?? Date.now
  const held = new Map<string, Held>()

  async function readings(companyId: string): Promise<Array<{ name: string; reading: WatchReading; hash: string }>> {
    return (await deps.readingTexts(companyId)).flatMap(({ name, text }) => {
      const parsed = isValidSkillName(name) ? parseWatchReading(text) : null
      return parsed?.ok ? [{ name, reading: parsed.reading, hash: digest(watchReadingCanonical(parsed.reading)) }] : []
    })
  }

  /** The state and whose turn it is, off one copy of the page. */
  async function read(companyId: string, reading: WatchReading, number: string, asked: boolean, signal?: AbortSignal): Promise<Read | { not: PageLooked<string> }> {
    const at = reading.screen ?? ''
    const host = URL.canParse(at) ? new URL(at).hostname : ''
    const path = sameDomainPath(at, host)
    if (path === null) return { not: { kind: 'not-read', why: 'failed' } }
    const declared = { words: reading.words, stateHeading: reading.stateHeading, keyHeading: reading.keyHeading }
    const whose = { ...reading.turn, keyHeading: reading.keyHeading, while: Object.keys(reading.means).filter(o => reading.means[o] === 'waiting') }
    let turn: Turn | null = null
    const looked = await deps.look({
      companyId, host, path, target: number, item: seenItem({ label: '状況' }, declared), pictures: asked, asked, ...(signal ? { signal } : {}),
      read: (answer, words) => {
        const both = readSeenAndTurn(answer, declared, whose, words, number)
        turn = both.turn
        const lines = turn && (turn as Turn).kind === 'turn' ? (turn as Extract<Turn, { kind: 'turn' }>).at.map(i => words.lines[i].at) : []
        return both.state && { seen: both.state, lines: both.state.kind === 'seen' ? [...new Set([both.state.at, ...lines])] : [] }
      },
    })
    // Only which way it failed: never a word of the page.
    if (looked.kind !== 'read' || looked.seen.kind !== 'seen') logWarn('chase', 'a look did not read the thing', { why: logCode(looked.kind === 'not-read' ? looked.why : looked.seen.kind === 'unsure' ? looked.seen.why : null) })
    else if (asked && !looked.pictures) logWarn('chase', 'a look came without its picture')
    return looked.kind === 'read' && looked.seen.kind === 'seen' ? { seen: looked.seen, turn, pictures: looked.pictures } : { not: looked }
  }

  return {
    has: (id: string) => held.has(id),
    clear: () => held.clear(),

    /** Whether the member has any way of reading a site here; without one there is nothing to offer. */
    ready: async (companyId: string) => (await readings(companyId)).some(r => r.reading.screen),

    /** For the AI's tool. `id`: a card to put up; else why there is none. */
    async offer(companyId: string, ask: ChaseAsk): Promise<{ id: string; say: string } | { say: string }> {
      const me = deps.userId()
      if (!me) return { say: W.failed }
      const own = (await readings(companyId)).find(r => r.name === ask.reading)
      if (!own) return { say: W.noReading }
      if (!own.reading.screen) return { say: W.notSite }
      if (!isReminderSubject(ask.number) || ask.number !== ask.number.trim()) return { say: W.badNumber }
      const got = await read(companyId, own.reading, ask.number, true)
      if ('not' in got || !got.pictures) {
        const why = 'not' in got && got.not.kind === 'not-read' ? got.not.why : null
        return { say: why === 'not-allowed' ? W.notAllowed : why === 'need-login' ? W.needLogin : why === 'window-open' ? W.windowOpen : W.notRead }
      }
      const means = own.reading.means[got.seen.value]
      if (means !== 'waiting') return { say: means === 'done' ? W.done : W.cannotGoOn }
      const turn = got.turn
      if (turn?.kind !== 'turn' || turn.now.some(t => t.people === null)) return { say: W.noName }
      const [everybody, holidays] = await Promise.all([deps.http.members(companyId), deps.http.holidays(companyId)])
      if (!everybody || deps.userId() !== me) return { say: W.failed }
      const waiting = turn.now.map((t): ReadStep => ({
        number: t.number, name: t.step ?? '承認', asks: t.people!.length > 1 ? 'one' : 'all', people: t.people!.map(seenAs => ({ seenAs })),
      }))
      // Where the page shows every step, each is kept: the server names nobody off a table other than the one shown
      // (`turnsNow`). Only those waited for now have people, so no other step is ever reminded.
      const steps = planSteps(turn.route?.map(r => waiting.find(w => w.number === r.number) ?? { number: r.number, name: r.step, asks: 'all' as const, people: [] }) ?? waiting, everybody, me)
      const plan: ReminderPlan = {
        title: ask.title, recordId: '', subject: got.seen.number, subjectIn: null, reading: own.hash, site: new URL(own.reading.screen).hostname, watched: [], onlyOne: false,
        steps, times: firstTimes(steps, companyToday(now(), DEFAULT_COMPANY_TIME_ZONE), holidays), texts: [...DEFAULT_TEXTS], waitHours: DEFAULT_WAIT_HOURS,
      }
      const id = `chase-${randomUUID()}`
      held.set(id, {
        userId: me, companyId, ask, number: got.seen.number, stateLabel: own.reading.words[got.seen.value]?.[0] ?? '', pictures: got.pictures,
        plan, preview: localPreview(plan, everybody), members: everybody.filter(m => m.id !== me), pressId: randomUUID(), recordId: null, needs: null,
      })
      return { id, say: W.shown }
    },

    card(companyId: string, id: string): ChaseCardState | null {
      const h = held.get(id)
      if (!h || h.companyId !== companyId || h.userId !== deps.userId()) return null
      if (h.recordId) return { is: 'done', recordId: h.recordId }
      const offer: ReminderOffer = offerOf(h.preview, { via: deps.service.name, on: true, members: h.members, ownTexts: true, namesNoOne: false })
      // A step with nobody here is one not waited for now (above), not one the site names nobody for.
      const skipped = offer.skipped.map(s => ({ ...s, why: 'later' as const }))
      return { is: 'offer', title: h.ask.title, number: h.number, stateLabel: h.stateLabel, pictures: h.pictures, offer: { ...offer, skipped }, ...(h.needs ? { needs: h.needs } : {}) }
    },

    revise(companyId: string, id: string, hash: string, change: ReminderChange): string | null {
      const h = held.get(id)
      if (!h || h.companyId !== companyId || h.userId !== deps.userId() || h.recordId || h.preview.hash !== hash) return W.gone
      const next = changedPlan(h.plan, change)
      if (!next) return W.failed
      h.plan = next
      h.preview = localPreview(next, [...h.members])
      return null
    },

    /** Opens the page where the member allows what a press was refused for. */
    async permit(companyId: string, id: string, needs: ReminderNeed): Promise<string | null> {
      const h = held.get(id)
      return h && h.companyId === companyId && h.userId === deps.userId() ? deps.service.allow(companyId, needs) : W.gone
    },

    /** The member's one press: the row is kept, and what stood on the screen is entrusted. Safe to press again. */
    async entrust(companyId: string, id: string, hash: string): Promise<string | null> {
      const h = held.get(id)
      const mine = () => !!h && h.userId === deps.userId()
      if (!h || !mine() || h.companyId !== companyId || h.preview.hash !== hash) return W.gone
      if (h.recordId) return null
      /** What the server would send now, only while it is what stood on the screen; else why the press does not count. */
      const asShown = async (plan: ReminderPlan): Promise<Preview | string> => {
        const a = await deps.http.preview(companyId, plan)
        h.needs = a.ok ? null : needOf(a.code)
        if (!a.ok && a.code === 'REMINDER_NO_RECORD') deps.store.forget(companyId, { number: h.number, site: plan.site! })
        if (!a.ok) return a.say ?? W.failed
        if (!mine() || h.preview.hash !== hash) return W.gone
        if (shownAs(a.value) === shownAs(h.preview)) return a.value
        h.preview = a.value
        return W.changed
      }
      // Asked before the やること is made: one refused leaves nothing behind.
      const before = await asShown(h.plan)
      if (typeof before === 'string') return before
      const row = await deps.store.keep(companyId, { title: h.ask.title, number: h.number, site: h.plan.site! })
      if (!row.ok) return row.say ?? W.failed
      if ('already' in row.value) return W.already
      const plan = { ...h.plan, recordId: row.value.recordId }
      const a = await asShown(plan)
      if (typeof a === 'string') return a
      const press = { plan, shownHash: a.hash, pressId: h.pressId }
      const first = await deps.http.entrust(companyId, press)
      const got = !first.ok && first.code === null ? await deps.http.entrust(companyId, press) : first
      h.needs = got.ok ? null : needOf(got.code)
      if (!got.ok) return got.say ?? W.failed
      h.recordId = plan.recordId
      deps.changed(companyId)
      return null
    },

    /** How a look is made for a reminder pinned to a reading (`number` and the fingerprint are what it holds). */
    async lookOf(companyId: string, { subject: number, reading: pinned }: { subject: string; reading: string }): Promise<{ reading: string | undefined; look(signal: AbortSignal): Promise<SeenOutcome> }> {
      // Changed or gone since: none matches, the server takes no look, and nothing goes.
      const own = (await readings(companyId)).find(r => r.hash === pinned)
      return {
        reading: own?.hash,
        async look(signal) {
          if (!own) return { kind: 'unsure', why: 'not-confirmed', line: null }
          const got = await read(companyId, own.reading, number, false, signal)
          if ('not' in got) {
            return got.not.kind === 'not-read' ? { kind: 'not-looked', why: got.not.why as Extract<SeenOutcome, { kind: 'not-looked' }>['why'] } : { kind: 'unsure', why: 'not-there', line: null }
          }
          const { seen, turn } = got
          return {
            kind: 'kept', value: seen.value, valueLabel: own.reading.words[seen.value]?.[0] ?? seen.value, number: seen.number, site: new URL(own.reading.screen!).hostname, at: new Date(now()).toISOString(),
            how: { where: seen.read.where, headings: seen.read.headings, address: '' }, means: own.reading.means[seen.value] ?? null,
            turn: turn?.kind === 'turn' ? { is: 'read', now: turn.now, route: turn.route } : { is: 'unread' },
          }
        },
      }
    },
  }
}
export type ChaseDesk = ReturnType<typeof createChaseDesk>
