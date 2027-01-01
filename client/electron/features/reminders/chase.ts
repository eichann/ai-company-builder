// An application already filed, chased from here on, from one request in a consultation: the app finds it on the site
// (features/browser/search-thing.ts), and where it waits for a colleague, entrusts a reminder that names nobody
// (SEARCHED_READING, shared/core/entrusted-reminders.ts) and answers its first look with what was just read. There is no
// press on the names (owner decision 01-01): the server tells the member of each one before anything leaves to them, and
// 「催促を止める」 stands on the card. The looks at the reminder's times search the same way. The server alone sends.
//
// What always holds:
// - nothing is entrusted unless the search read it waiting for a colleague who is certainly one member, and filed by the
//   member themselves where the page says who;
// - no やること is made for a reminder the server would refuse;
// - the words that leave are fixed here, with the number the page was checked for: none of them is the AI's;
// - one person has one reminder of one application (site and number), which the server decides;
// - the AI gets one line back, made here.
// To throw it away: this file, search-thing.ts, the `chase_entrust` tool and their lines in main.ts.
import { randomUUID } from 'node:crypto'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../../shared/core/calendar'
import { companyToday } from '../../../../shared/core/company-day'
import { isReminderSubject, namedIn, REMINDER_REFUSALS, SEARCHED_READING } from '../../../../shared/core/entrusted-reminders'
import { isChaseNumber } from '../../../shared/browser-chase-search'
import { reminderDay, REMINDER_WORDS } from '../../../shared/reminder-views'
import type { ReminderLooksDeps } from '../browser/reminder-looks'
import type { ThingSearch } from '../browser/search-thing'
import type { RemindersHttp } from './api'
import type { ChasedStore } from './chased-store'
import type { ReminderDeskDeps } from './desk'
import { DEFAULT_WAIT_HOURS, firstTimes, localOf, needOf, type ReminderPlan, type ReminderView } from './plan'

export const CHASE_DESK_WORDS = {
  badNumber: '番号を確かめられなかったため、追いかけられません。何も任せていません。',
  already: REMINDER_REFUSALS.same_thing,
  notAllowed: 'このパソコンでブラウザ操作が使えるようになっていないか、このサイトが許可されていません。設定の「ブラウザ操作」で確かめてから、もう一度頼んでください。何も任せていません。',
  needLogin: 'このサイトにまだログインしていません。設定の「ブラウザ操作」で［開いてログインする］を押してログインしてから、もう一度頼んでください。何も任せていません。',
  busy: 'このサイトで、AI の別の作業が動いています。終わってから、もう一度頼んでください。何も任せていません。',
  notRead: 'サイトの画面から、この件の様子を読み取れませんでした。何も任せていません。',
  done: 'この件は、もう済んでいます。催促は要りません。',
  cannotGoOn: 'この件は、戻されています。内容を直してください。催促は任せていません。',
  notYours: '画面で出した人の名前が、あなたではありません。自分の出した件だけ任せられます。何も任せていません。',
  noName: '画面から、だれの対応を待っているかを、会社のメンバー1人に決められませんでした。何も任せていません。',
  failed: 'うまくいきませんでした。少し待ってから、もう一度頼んでください。',
  /** Entrusted, and who is waited for not answered yet: the next look says it. */
  laterWho: '催促を任されました。だれに送るかは、次に見に行った時に確かめて、送る前にお知らせします。',
} as const
const W = CHASE_DESK_WORDS

/** What leaves, as each colleague reads it; `{相手}` is put in by the server. */
export const chaseTexts = (number: string): string[] => [
  `{相手}さん、お疲れさまです。番号「${number}」の件で、ご確認をお願いしています。お手すきのときに見ていただけますか。行き違いでしたらすみません。`,
  `{相手}さん、番号「${number}」の件が、まだお手元にあるようでしたら、ご確認をお願いします。行き違いでしたらすみません。`,
]
/** Business days it is looked at: who is waited for may change on the way, and no time can be added later. */
const DAYS = 6

export interface ChaseAsk { title: string; number: string; site: string }
export interface ChaseDeskDeps {
  http: Pick<RemindersHttp, 'preview' | 'entrust' | 'list' | 'members' | 'holidays'>
  looks: Pick<ReminderLooksDeps['api'], 'begin' | 'answer'>
  store: ChasedStore
  search: Pick<ThingSearch, 'search' | 'able'>
  userId(): string | null
  /** The service it goes through: its display name, and the page where the member allows it (desk.ts's own). */
  service: Pick<ReminderDeskDeps['service'], 'name' | 'allow'>
  changed(companyId: string): void
  now?: () => number
}

/** 「佐倉 花さんへは、1月5日以降に送ります」 of those one may leave to. */
function whenWords(view: ReminderView | undefined): string | null {
  const c = view?.content
  if (!c) return null
  const due = view.people.flatMap(p => (p.from ? [{ name: c.people.find(x => x.member === p.member)?.name ?? '相手', from: localOf(p.from, c.timeZone) }] : []))
  if (due.length === 0) return null
  return due.map(d => `${reminderDay(d.from.slice(0, 10))} ${Number(d.from.slice(11, 13))}時以降に、${d.name}さんへ送ります。`).join('')
}

export function createChaseDesk(deps: ChaseDeskDeps) {
  const now = deps.now ?? Date.now

  return {
    /** Whether a chase can be read here at all; else nobody is led to a tool that can only say no. */
    ready: (): boolean => deps.search.able(),

    /** For the AI's tool. `recordId`: it is entrusted, and hangs on this record. */
    async entrust(companyId: string, ask: ChaseAsk, signal: AbortSignal): Promise<{ recordId: string; say: string } | { say: string }> {
      const me = deps.userId()
      if (!me) return { say: W.failed }
      const { number, site, title } = ask
      if (!isReminderSubject(number) || !isChaseNumber(number)) return { say: W.badNumber }
      const mine = () => deps.userId() === me && !signal.aborted
      const [everybody, holidays] = await Promise.all([deps.http.members(companyId), deps.http.holidays(companyId)])
      if (!everybody || !mine()) return { say: W.failed }
      const plan: ReminderPlan = {
        title, recordId: '', subject: number, subjectIn: null, reading: SEARCHED_READING, site, watched: [], onlyOne: false, steps: [],
        times: firstTimes([], companyToday(now(), DEFAULT_COMPANY_TIME_ZONE), holidays, DAYS), texts: chaseTexts(number), waitHours: DEFAULT_WAIT_HOURS,
      }
      /** The server's no, in the member's words; the page where they allow what it was refused for is opened. */
      const refused = async (a: { code: string | null; say: string | null }): Promise<{ say: string }> => {
        const needs = needOf(a.code)
        if (!needs) return { say: a.say ?? W.failed }
        const why = await deps.service.allow(companyId, needs)
        return { say: why ?? `${REMINDER_WORDS.permit(deps.service.name, needs)} ${REMINDER_WORDS.permitOpened(deps.service.name)}` }
      }
      // Asked before the site is gone to: what would be refused anyway costs no search.
      const may = await deps.http.preview(companyId, plan)
      if (!may.ok) return refused(may)

      const read = await deps.search.search({ companyId, host: site, number, asked: true, signal })
      if (!mine()) return { say: W.failed }
      if (read.kind === 'not-looked') return { say: read.why === 'not-allowed' ? W.notAllowed : read.why === 'need-login' ? W.needLogin : read.why === 'busy' ? W.busy : W.notRead }
      if (read.kind === 'unsure') return { say: W.notRead }
      const { standing, askedBy } = read
      const roster = { self: me, members: everybody.map(m => ({ userId: m.id, name: m.name })) }
      // The server's own rule, asked first so that no やること is left behind for a reminder that could reach nobody.
      if (askedBy !== null && namedIn({ is: 'read', now: [{ number: null, step: null, people: [askedBy] }], route: null }, roster).turns !== 'own_turn') return { say: W.notYours }
      if (standing.is !== 'waiting') return { say: standing.is === 'done' ? W.done : W.cannotGoOn }
      if (typeof namedIn(standing.turn, roster).turns === 'string') return { say: W.noName }

      const row = await deps.store.keep(companyId, { title, number, site })
      if (!row.ok) return { say: row.say ?? W.failed }
      if ('already' in row.value) return { say: W.already }
      const kept = { ...plan, recordId: row.value.recordId }
      const shown = await deps.http.preview(companyId, kept)
      if (!shown.ok) {
        if (shown.code === 'REMINDER_NO_RECORD') deps.store.forget(companyId, { number, site })
        return refused(shown)
      }
      if (!mine()) return { say: W.failed }
      const press = { plan: kept, shownHash: shown.value.hash, pressId: randomUUID() }
      const first = await deps.http.entrust(companyId, press)
      const got = !first.ok && first.code === null ? await deps.http.entrust(companyId, press) : first
      if (!got.ok) return refused(got)
      const { id } = got.value
      // What was just read is the first look's answer: the server tells the member of each one it takes.
      const lookId = await deps.looks.begin(companyId, id, SEARCHED_READING)
      if (lookId && mine()) await deps.looks.answer(companyId, id, lookId, { subject: number, standing, askedBy, reading: SEARCHED_READING })
      deps.changed(companyId)
      const all = await deps.http.list(companyId)
      const when = whenWords(all.ok ? all.value.find(v => v.id === id) : undefined)
      return { recordId: kept.recordId, say: when ? `催促を任されました。「${number}」はいま「${read.state}」です。${when}` : W.laterWho }
    },

    /** How a look is made for a reminder that searches; null: one read a way that is no more. */
    lookOf(companyId: string, { subject: number, reading, site }: { subject: string; reading: string; site: string | null }): ReturnType<NonNullable<ReminderLooksDeps['own']>> {
      if (reading !== SEARCHED_READING || !site) return Promise.resolve(null)
      return Promise.resolve({
        reading,
        async look(signal: AbortSignal) {
          const got = await deps.search.search({ companyId, host: site, number, asked: false, signal })
          if (got.kind === 'not-looked') return got
          return got.kind === 'read' ? { kind: 'searched' as const, standing: got.standing, askedBy: got.askedBy } : { kind: 'searched' as const, standing: { is: 'unsure' as const }, askedBy: null }
        },
      })
    },
  }
}
export type ChaseDesk = ReturnType<typeof createChaseDesk>
