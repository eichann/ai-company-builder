// 任せた催促 on this PC: what a member is shown before they entrust it, their one press, and what became of it on the record.
// The server alone decides whether anything may be entrusted or leave, and sends it; nothing is sent from here.
//
// What always holds:
// - only a person's press entrusts, and only what stood on their screen: a press names the hash of an offer kept here, and the
//   server refuses one that is not what it fixed. The AI hands over a plan (`prepare`) and gets words back, never a hash;
// - 任せる comes before 申請する, and it lies still until the record holds the thing's number. A press with no answer is sent
//   again under the same id, so it is entrusted once;
// - the number comes from the record's own field and nowhere else (`list` hands it over when it is there), so an app closed
//   right after the press loses nothing. A record that has a number already is not offered: it is of something else;
// - a request that surely did not go takes its 催促 back; one whose fate is not known keeps it (it stays still without a number);
// - a request pressed without one waits until what an earlier try left is surely gone: only this app run remembers it (`leftOver`);
// - one that could not be taken back after a request that did not go is given no number, and goes the next time the server answers (this app run);
// - an older server, a company that takes no messages in, no service connected: nothing to entrust, the card says so in one line,
//   and the request goes as it always did.
// To throw it away: this folder, its lines in main.ts, and `remind` of the request's tool.
import { randomUUID } from 'node:crypto'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../../shared/core/calendar'
import type { SeenOnSite, SeenRouteTable } from '../../../../shared/core/seen-on-site'
import { companyToday } from '../../../../shared/core/company-day'
import type { BrowserPageWords } from '../../../shared/browser-browse'
import { pointPage } from '../../../shared/browser-point'
import { readSeenRoute } from '../../../shared/browser-seen-route'
import { waitingOnSite } from '../../../shared/seen-on-site'
import type { ReminderCard, ReminderChange, ReminderChoice, ReminderNeed, ReminderItem, ReminderOnRecord } from '../../../shared/reminder-views'
import type { Answered, RemindersHttp } from './api'
import { DEFAULT_TEXTS, DEFAULT_WAIT_HOURS, changedPlan, firstTimes, needOf, offerOf, onRecordOf, planAgain, rowOf, shownOf, planSteps, stepsOnPage, type Preview, type ReadStep, type ReminderAskInput, type ReminderPlan, type ReminderView } from './plan'

export const REMINDER_DESK_WORDS = {
  stillWaiting: '前に任せた催促を取り消せたか確かめられないため、まだ送っていません。少し待ってから、もう一度押してください。',
  // To the AI, before anything is opened.
  noRecord: '催促のもとになる記録が見つかりません。record には、番号を残す記録の id を入れてください。サイトには何もしていません。',
  noNumberField: 'この記録の種類では、サイトの様子を見て催促することができません。remind を外して、もう一度頼んでください。サイトには何もしていません。',
  hasNumber: 'この記録には、もう別の番号が入っています。remind を外すか、新しい記録を作ってから頼んでください。サイトには何もしていません。',
  nobody: '催促する相手が、会社のメンバーに1人も見つかりません。ACB での名前をユーザーに聞いて、people の member に入れてください。サイトには何もしていません。',
  refused: (say: string) => `催促の案を直してください：${say} サイトには何もしていません。`,
  // To the member.
  changed: '内容が変わりました。もう一度確かめて、押してください。まだ送っていません。',
  unsure: '催促を任せられたかを確かめられませんでした。もう一度押してください。催促なしで進めるときは、チェックを外してください。まだ送っていません。',
  /** On the offer, when whom it goes through is not the site's own table: the page has none, or it could not be read. */
  noTable: '相手は、AI が用意したものです。送る画面に、だれを通るかの表は見つかりませんでした。',
  notSeen: 'だれを通るかを、サイトの画面で確かめられませんでした。催促するときは、チェックを入れて、相手が合っているか確かめてください。',
  gone: 'この内容は、もう新しいものに替わっています。もう一度確かめてください。',
  failed: 'うまくいきませんでした。少し待ってから、もう一度押してください。',
} as const

export interface ReminderDeskDeps {
  http: RemindersHttp
  userId: () => string | null
  /** The service it goes through: its display name, whether the member may allow it at all, and the page where they do. */
  service: { name: string; offered(companyId: string): Promise<boolean>; allow(companyId: string, needs: ReminderNeed): Promise<string | null> }
  /** One was entrusted, got its number or was stopped: whoever looks at the sites reads the list again. */
  changed(companyId: string): void
  now?: () => number
}

/** A request's 催促, held by the run that sends it (features/browser/work.ts). */
export interface RunReminder {
  card(): ReminderCard | undefined
  /** The page the request is sent from, right before its card is up: its own table of steps stands in the place of what the AI read. `acted`: how many actions the AI has made in the site by now. */
  page(words: BrowserPageWords | null, acted: number): Promise<void>
  /** With the request's press, before it goes (`undefined`: the card had nothing to choose). Null: go on; else why the press does not count yet. */
  press(choice: ReminderChoice | undefined): Promise<string | null>
  /** The request surely did not go. */
  notSent(): Promise<void>
  revise(hash: string, change: ReminderChange): Promise<string | null>
  permit(needs: ReminderNeed): Promise<string | null>
  entrust(hash: string): Promise<string | null>
  stop(id: string): Promise<string | null>
}

/** What stands on a screen to be entrusted. `pressId`: of this very content; sent again, it is the same press. */
interface Offered { plan: ReminderPlan; preview: Preview; pressId: string }

/** How long a permit row waits before it asks the server again whether the member allowed it. */
const PERMIT_AGAIN_MS = 3_000
/** How long a record's ［続ける］ keeps what the member changed of it; its times would pass otherwise. */
const AGAIN_MS = 10 * 60_000
/** Ends after which there is something to go on with; the others say it is settled or not theirs. */
const GOES_ON: ReadonlySet<string> = new Set(['person', 'not_found', 'unsure_sent', 'cannot_hear', 'not_allowed', 'restored', 'rounds_over'])

/** The field that says the record's thing still waits. Of two, which may answer differently, neither (as the look itself decides). */
const waitsOn = (fields: Readonly<Record<string, { seenOnSite?: SeenOnSite }>>): SeenOnSite | null => {
  const all = waitingOnSite(fields)
  return all.length === 1 ? all[0] : null
}

export function createReminderDesk(deps: ReminderDeskDeps) {
  const now = deps.now ?? Date.now
  const today = () => companyToday(now(), DEFAULT_COMPANY_TIME_ZONE)
  /** Whom the box was turned off by last, this app run. */
  const turnedOff = new Set<string>()
  /** ［続ける］ offers on records: by person, company and record. */
  const again = new Map<string, Offered & { of: string; at: number }>()
  /** Records whose 催促 without a number is still to be taken back: by person, company and record. Another person's stays theirs. */
  const leftOver = new Set<string>()
  const recordKey = (companyId: string, recordId: string) => `${deps.userId()}/${companyId}/${recordId}`

  /** Whom a name may be put right to. Whose a name is, is asked of everybody: a colleague may be called as the member is. */
  const othersOf = (everybody: ReadonlyArray<{ id: string; name: string }>, me: string) => everybody.filter(m => m.id !== me)
  const offered = (plan: ReminderPlan, preview: Preview): Offered => ({ plan, preview, pressId: randomUUID() })

  async function send(companyId: string, o: Offered): Promise<Answered<ReminderView>> {
    // One of the record's still to be taken back goes first: the server keeps one per record, and it must not take the new one with it.
    if (leftOver.has(recordKey(companyId, o.plan.recordId)) && !await clearRecord(companyId, o.plan.recordId)) return { ok: false, code: null, say: null }
    const press = { plan: o.plan, shownHash: o.preview.hash, pressId: o.pressId }
    const a = await deps.http.entrust(companyId, press)
    // No answer: asked once more under the same id, which can only be the same reminder.
    let got = !a.ok && a.code === null ? await deps.http.entrust(companyId, press) : a
    // One of an earlier try at the same thing still waits for a number (how that ended is not known): this press takes its place.
    if (!got.ok && got.code === 'REMINDER_IN_FORCE' && await clearRecord(companyId, o.plan.recordId)) got = await deps.http.entrust(companyId, press)
    if (got.ok) deps.changed(companyId)
    return got
  }
  async function stop(companyId: string, id: string): Promise<string | null> {
    const a = await deps.http.stop(companyId, id)
    if (a.ok) { deps.changed(companyId); return null }
    return a.say ?? REMINDER_DESK_WORDS.failed
  }

  /** Whether nothing of the member's waits for a number on this record any more: found by the record, as one whose answer never came is. */
  async function clearRecord(companyId: string, recordId: string): Promise<boolean> {
    const key = recordKey(companyId, recordId), a = await deps.http.list(companyId)
    if (!a.ok) return false
    for (const v of a.value) {
      if (v.recordId !== recordId || v.subject !== null || v.endedAt !== null) continue
      if (!(await deps.http.stop(companyId, v.id)).ok) return false
      deps.changed(companyId)
    }
    leftOver.delete(key)
    return true
  }

  /**
   * A request goes with no 催促 entrusted by its press: one of an earlier try at the same record (how that ended was not known, so
   * it was left waiting) must not get this one's number. Null: none is left. Else the request waits: an app started again, or
   * another PC, would give that one the number.
   */
  async function clearWaiting(companyId: string, recordId: string): Promise<string | null> {
    const key = recordKey(companyId, recordId)
    if (await clearRecord(companyId, recordId)) return null
    leftOver.add(key)
    return REMINDER_DESK_WORDS.stillWaiting
  }

  /**
   * The member's own reminders, one whose record got its number meanwhile given it: from then on it is looked at. The one
   * place a number is handed over.
   */
  async function list(companyId: string): Promise<ReminderView[] | null> {
    const me = deps.userId()
    const a = await deps.http.list(companyId)
    if (!a.ok || !me || deps.userId() !== me) return null
    return Promise.all(a.value.map(async v => {
      const field = v.content?.subjectIn
      if (v.endedAt !== null || v.subject !== null || !field) return v
      if (leftOver.has(recordKey(companyId, v.recordId))) {
        const gone = await deps.http.stop(companyId, v.id)
        if (gone.ok) leftOver.delete(recordKey(companyId, v.recordId))
        return gone.ok ? gone.value : v
      }
      const number = (await deps.http.record(companyId, v.recordId))?.fields[field]
      if (typeof number !== 'string' || number.trim() === '' || deps.userId() !== me) return v
      const bound = await deps.http.subject(companyId, v.id, number)
      return bound.ok ? bound.value : v
    }))
  }

  /** Whether the site names the people whose turn it is, for one entrusted before; not known: no. */
  async function turnRead(companyId: string, recordId: string): Promise<boolean> {
    const [record, types] = await Promise.all([deps.http.record(companyId, recordId), deps.http.types(companyId)])
    const turn = waitsOn(types?.find(t => t.definition.name === record?.type)?.definition.fields ?? {})?.turn
    return !!turn && 'who' in turn && !!turn.who
  }

  /** Read from the site, by whoever reads its approvers, or from the AI's words: the same thing from here on. */
  async function planFor(companyId: string, me: string, ask: ReminderAskInput): Promise<{ plan: ReminderPlan; everybody: Array<{ id: string; name: string }>; route: SeenRouteTable | null; namesNoOne: boolean; holidays: readonly string[] } | { refused: string } | null> {
    const [record, types, everybody, holidays] = await Promise.all([deps.http.record(companyId, ask.record), deps.http.types(companyId), deps.http.members(companyId), deps.http.holidays(companyId)])
    if (!types || !everybody) return null
    if (!record) return { refused: REMINDER_DESK_WORDS.noRecord }
    const fields = types.find(t => t.definition.name === record.type)?.definition.fields ?? {}
    const seen = waitsOn(fields)
    const turn = seen?.turn
    // A type that does not say how to read whose turn it is could be entrusted, and nothing would ever leave.
    if (!seen || !turn || 'onlyOne' in turn) return { refused: REMINDER_DESK_WORDS.noNumberField }
    const kept = record.fields[seen.key]
    if (typeof kept === 'string' && kept.trim() !== '') return { refused: REMINDER_DESK_WORDS.hasNumber }
    const steps = planSteps(ask.steps, everybody, me)
    if (!steps.some(s => s.asks !== 'nobody' && s.people.some(p => p.member !== null))) return { refused: REMINDER_DESK_WORDS.nobody }
    return {
      everybody, route: seen.route ?? null, namesNoOne: !turn.who, holidays,
      plan: {
        title: ask.title, recordId: ask.record, subject: null, subjectIn: seen.key, watched: ask.texts ? ask.writtenFrom : [], onlyOne: false,
        steps, times: firstTimes(steps, today(), holidays), texts: [...(ask.texts ?? DEFAULT_TEXTS)], waitHours: DEFAULT_WAIT_HOURS,
      },
    }
  }

  return {
    list,
    clearWaiting,

    /**
     * The AI's plan for the request it is about to have sent. `null`: nothing can be offered now, and the request goes without
     * any (its card says so); `refused`: the AI puts it right before anything is opened.
     */
    async prepare(companyId: string, ask: ReminderAskInput): Promise<RunReminder | { refused: string } | null> {
      const me = deps.userId()
      if (!me || !await deps.service.offered(companyId)) return null
      const got = await planFor(companyId, me, ask)
      if (!got || 'refused' in got) return got
      const { everybody, route, namesNoOne, holidays } = got
      const members = othersOf(everybody, me)
      const box = `${me}/${companyId}`
      let plan = got.plan
      let here: Offered | null = null
      let needs: ReminderNeed | null = null
      let on: ReminderView | null = null
      /** Turned off with the request's press: it is not brought up again. */
      let declined = false
      /** The site itself names nobody of the company: nothing is offered for this request. */
      let nobody = false
      /**
       * Whom the plan is of, once the page the request is sent from was asked: what the site's own table says (null: also when it
       * was not asked), or still what the AI gave — the page has no such table (`none`), or it could not be read (`unread`).
       */
      let ofAi: 'none' | 'unread' | null = null
      /** The plan's people are the site's own, as it showed them at that many actions: never said to be the AI's from then on. */
      let ofSite: number | null = null
      /** A press went whose answer never came. */
      let unsure = false
      let askedAt = 0
      let asking: Promise<unknown> | null = null
      const mine = () => deps.userId() === me

      async function show(next: ReminderPlan): Promise<string | null> {
        const a = await deps.http.preview(companyId, next)
        askedAt = now()
        if (!mine()) return REMINDER_DESK_WORDS.failed
        if (a.ok) { plan = next; here = offered(next, a.value); needs = null; return null }
        needs = needOf(a.code)
        // What stood there still stands when only a change of it was refused.
        if (needs) here = null
        return a.say ?? REMINDER_DESK_WORDS.failed
      }
      const first = await deps.http.preview(companyId, plan)
      askedAt = now()
      if (!mine()) return null
      if (first.ok) here = offered(plan, first.value)
      else {
        needs = needOf(first.code)
        if (!needs) return first.code === 'REMINDER_BAD_PLAN' || first.code === 'REMINDER_NO_SUCH_FIELD' ? { refused: REMINDER_DESK_WORDS.refused(first.say ?? '') } : null
      }

      async function entrust(hash: string): Promise<string | null> {
        if (!mine() || !here || here.preview.hash !== hash) return REMINDER_DESK_WORDS.gone
        const a = await send(companyId, here)
        if (a.ok) { on = a.value; unsure = false; turnedOff.delete(box); return null }
        if (a.code === null) { unsure = true; return REMINDER_DESK_WORDS.unsure }
        // Of what is shown now, or it could be pressed for ever without going through.
        if (a.code === 'REMINDER_CHANGED' || needOf(a.code)) await show(plan)
        return a.code === 'REMINDER_CHANGED' ? REMINDER_DESK_WORDS.changed : a.say ?? REMINDER_DESK_WORDS.failed
      }
      /** Nothing entrusted stays of it: also one whose answer never came, found by its record. */
      async function takeBack(): Promise<string | null> {
        if (!mine()) return null
        if (on) { const why = await stop(companyId, on.id); if (why === null) on = null; return why }
        if (!unsure) return null
        if (!await clearRecord(companyId, plan.recordId)) return REMINDER_DESK_WORDS.unsure
        unsure = false
        return null
      }

      return {
        card() {
          if (!mine() || declined) return undefined
          if (on) { const reminder = onRecordOf(on, { via: deps.service.name, now: now(), again: null }); return reminder ? { is: 'on', reminder } : undefined }
          if (here) {
            const offer = offerOf(here.preview, { via: deps.service.name, on: ofAi !== 'unread' && !turnedOff.has(box), members, ownTexts: ask.texts === null, namesNoOne })
            if (ofAi === 'unread') return { is: 'offer', offer: { ...offer, notSeen: REMINDER_DESK_WORDS.notSeen } }
            return { is: 'offer', offer: ofAi === null ? offer : { ...offer, warnings: [REMINDER_DESK_WORDS.noTable, ...offer.warnings] } }
          }
          if (!needs) return { is: 'none' }
          // The member may have allowed it in the browser meanwhile: the card is read again and again while it is up.
          if (!asking && now() - askedAt >= PERMIT_AGAIN_MS) asking = show(plan).catch(() => null).finally(() => { asking = null })
          return { is: 'permit', via: deps.service.name, needs }
        },
        async page(words, acted) {
          if (!mine() || on || unsure || declined || nobody || !route) return
          // A frame's words are not in it: its table may be another's.
          const read = words && !words.frames ? readSeenRoute(route, pointPage(words)) : { is: 'unread' as const }
          // Not read is not "as the AI read it": the member is told, and nothing is entrusted unless they tick it.
          if (read.is !== 'read') {
            // As the site showed them, and the AI did nothing since that could have changed whom it goes through.
            if (ofSite !== acted) ofAi = ofSite === null ? read.is : 'unread'
            return
          }
          ofAi = null
          ofSite = acted
          const steps = planSteps(stepsOnPage(read.steps, ask.steps), everybody, me)
          // The site itself says so: what the AI read of others is not offered.
          if (!steps.some(s => s.asks !== 'nobody' && s.people.some(p => p.member !== null))) { here = null; needs = null; nobody = true; return }
          await asking
          // From here on it is the plan, whether it can be drawn now or not: what the AI read may say something else.
          plan = { ...plan, steps, times: firstTimes(steps, today(), holidays) }
          here = null
          await show(plan)
        },
        async press(choice) {
          if (on) return null
          if (choice) return entrust(choice.hash)
          if (choice === null) {
            const why = await takeBack()
            if (why !== null) return why
          }
          const waits = mine() ? await clearWaiting(companyId, plan.recordId) : null
          if (waits !== null) return waits
          // Nothing to choose is no 「no」: what must be allowed first may still be, and entrusted after the press.
          if (choice === undefined) return null
          declined = true
          // Off because the site could not be read is not the member's own habit.
          if (ofAi !== 'unread') turnedOff.add(box)
          return null
        },
        async notSent() { if (await takeBack() !== null) leftOver.add(recordKey(companyId, plan.recordId)); declined = true },
        async revise(hash, change) {
          if (!mine() || !here || here.preview.hash !== hash) return REMINDER_DESK_WORDS.gone
          // An entrusting whose answer never came is of what stood there before: taken back before it is changed.
          const why = await takeBack()
          if (why !== null) return why
          const next = changedPlan(here.plan, change)
          return next ? show(next) : REMINDER_DESK_WORDS.failed
        },
        permit: need => deps.service.allow(companyId, need),
        entrust,
        async stop(id) {
          if (!mine() || on?.id !== id) return REMINDER_DESK_WORDS.gone
          const a = await deps.http.stop(companyId, id)
          if (!a.ok) return a.say ?? REMINDER_DESK_WORDS.failed
          on = a.value
          deps.changed(companyId)
          return null
        },
      }
    },

    /** The member's own reminders about a record, as its card shows them: what goes on, else the last that ended. */
    async onRecord(companyId: string, recordId: string): Promise<ReminderOnRecord[]> {
      const me = deps.userId()
      const all = (await list(companyId))?.filter(v => v.recordId === recordId) ?? []
      return (await Promise.all(shownOf(all).map(async v => {
        const key = `${me}/${companyId}/${recordId}`
        let more = null
        if (me && v.endedAt !== null && v.content && v.endReason !== null && GOES_ON.has(v.endReason)) {
          const everybody = await deps.http.members(companyId)
          const kept = again.get(key)
          if (!kept || kept.of !== v.id || now() - kept.at > AGAIN_MS) {
            again.delete(key)
            const plan = planAgain(v.content, v.subject, today(), await deps.http.holidays(companyId))
            const a = await deps.http.preview(companyId, plan)
            if (a.ok && deps.userId() === me) again.set(key, { ...offered(plan, a.value), of: v.id, at: now() })
          }
          const o = again.get(key)
          if (o && everybody) more = offerOf(o.preview, { via: deps.service.name, on: true, members: othersOf(everybody, me), ownTexts: true, namesNoOne: !(await turnRead(companyId, recordId)) })
        }
        return onRecordOf(v, { via: deps.service.name, now: now(), again: more })
      }))).flatMap(v => v ?? [])
    },
    /** The same of every record, one line each, and whose they are; what goes on first. Null: not known now. */
    async items(companyId: string): Promise<{ member: string; items: ReminderItem[] } | null> {
      const member = deps.userId()
      const all = await list(companyId)
      if (!member || !all) return null
      const items = [...new Set(all.map(v => v.recordId))].flatMap(recordId => {
        const v = shownOf(all.filter(x => x.recordId === recordId))[0]
        const row = rowOf(v, now())
        return row && v.content ? [{ recordId, title: v.content.title, row }] : []
      })
      return { member, items: [...items.filter(i => i.row.is !== 'ended'), ...items.filter(i => i.row.is === 'ended')] }
    },
    /** ［続ける］ on a record: what stood there, and nothing else. */
    async entrustAgain(companyId: string, recordId: string, hash: string): Promise<string | null> {
      const o = again.get(`${deps.userId()}/${companyId}/${recordId}`)
      if (!o || o.preview.hash !== hash) return REMINDER_DESK_WORDS.gone
      const a = await send(companyId, o)
      return a.ok ? null : a.code === null ? REMINDER_DESK_WORDS.failed : a.say ?? REMINDER_DESK_WORDS.failed
    },
    async reviseAgain(companyId: string, recordId: string, hash: string, change: ReminderChange): Promise<string | null> {
      const key = `${deps.userId()}/${companyId}/${recordId}`
      const o = again.get(key)
      if (!o || o.preview.hash !== hash) return REMINDER_DESK_WORDS.gone
      const next = changedPlan(o.plan, change)
      if (!next) return REMINDER_DESK_WORDS.failed
      const a = await deps.http.preview(companyId, next)
      if (!a.ok) return a.say ?? REMINDER_DESK_WORDS.failed
      if (again.get(key) !== o) return REMINDER_DESK_WORDS.gone
      again.set(key, { ...offered(next, a.value), of: o.of, at: now() })
      return null
    },
    stop,
    /** Another person from now on: nothing of the one before. */
    clear(): void { again.clear(); turnedOff.clear() },
  }
}
export type ReminderDesk = ReturnType<typeof createReminderDesk>
export type { ReadStep, ReminderAskInput }
