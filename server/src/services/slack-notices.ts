/**
 * Important notices as a Slack DM (stage 3 A3, E-26; `.claude/rules/slack-connector.md`
 * "Notice DMs"): the notices service's `outside` hook (notifications.md) hands
 * in the notices it just wrote and this sends
 * a DM by the company's bot for those whose record **now waits for the
 * member** (「あなたの番」: a request type, not final, not the AI's turn, its
 * `next_actor` — else `assignee` — is the member, or the absentee a delegate's
 * copy is for). Everything else (results, overdue to the requester…) stays in
 * the app's bell only.
 *
 * The DM says only that it is the member's turn and the record's title —
 * never a field, note, body or anything else of the record — and is sent only
 * through `sendNoticeDm` (active grant, 知らせの DM not turned off, the
 * company's Slack on). A passed wait (`state_waiting`, shared/core/type-waits.ts) is not the member's turn and is said in
 * its own words: the title, the state's label and what the type says it waits for — one message a member for all the waits
 * of a batch. They are outside the batch's cap (they often pass together, as a business day begins, and nothing would
 * send a dropped one later). Like the Mac notification (E-27), it follows
 * 「あなたの番」, not the bell's kind switches (being handed a task is the
 * bell's `others`, off by default); the member's own switch is the Slack
 * permission's `notices` feature. A notice about no record is sent only when
 * its owner gives its fixed words (`recordlessText`: 「ブラウザ操作」 waiting for
 * a sign-in, services/browser-runs.ts `loginWaits`). Nothing is stored; nothing of the text is
 * logged.
 *
 * Members are told one after another, with a pause between. Whose turn it is, what still waits and whether they read the
 * record (`ToldOutside.readsNow`) are asked member by member, right before theirs is sent (others' messages came in
 * between); a record they no longer read is in neither the count nor the titles, nor one a later message told them of
 * already (it came to them again meanwhile).
 *
 * One run that brought in many records hands its notices in as one (`oneRun`): from `TURNS_TOLD_AS_ONE` records on, a
 * member gets one message with how many and the first titles, not one each. None is dropped to the batch's cap.
 */
import { implementsInterface, noTurnStates } from '../../shared/core/record-types'
import { dayOfWaitsKey, isWaitsBeforeKey, waitOfNotice, waitsBeforeText, waitsOfDayText, waitStateLabel, waitText } from '../../shared/core/type-waits'
import type { CompanyDataSource } from '../ports/company-data'
import type { NotificationRow, ToldOutside } from '../ports/notifications'
import { currentTypes } from './record-index'
import type { SlackResult } from './slack-client'
import { logCode, logId, safeLog, type SafeLog } from '../lib/error-log'

/** At most this many DMs per batch of notices (one engine write or one clock run of a company); passed waits are not counted. */
export const NOTICE_DMS_PER_BATCH = 20
/** From this many records of one run on, a member is told of them in one message. */
export const TURNS_TOLD_AS_ONE = 4
const TURNS_NAMED = 3
/** Between two members' DMs: a DM opens its conversation first, which Slack allows about 50 times a minute. */
const MEMBER_PAUSE_MS = 1_200
/** The last turns told, kept to tell none twice: far more than are told while one run's notices go out. */
const TOLD_KEPT = 5_000
const TITLE_MAX = 120

export interface SlackNoticesDeps {
  companyData: CompanyDataSource
  sendNoticeDm(companyId: string, userId: string, text: string): Promise<SlackResult>
  /** The whole DM for a notice about no record, or null (no DM). Absent: none is sent. */
  recordlessText?: (companyId: string, row: NotificationRow) => string | null
  /** Tests only: waits `ms`. */
  pause?: (ms: number) => Promise<void>
  log?: Pick<SafeLog, 'warn'>
}

/** `delegate`: theirs in an absent member's place. */
interface Turn { title: string; delegate: boolean; recordId: string; version: number }
interface Dm { userId: string; text: string; /** The records whose turn it says. */ turns?: Turn[]; /** Passed waits: outside the batch's cap. */ waits?: true }

const shortTitle = (title: string) => (title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX)}…` : title)

/** The DM's sentence: the turn and the title only. */
export function noticeDmText(title: string, delegate: boolean): string {
  const t = shortTitle(title)
  return `ACB：あなたの番です。「${t}」${delegate ? '（不在の人の代わりとして）' : ''}\nACB のアプリで開いてください。`
}

/** One message for many turns of one run: how many, which of them in an absent member's place, the first titles (short) and how many more. */
export function turnsTogetherText(turns: Turn[]): string {
  const forOthers = turns.filter(t => t.delegate).length
  const why = forOthers === 0 ? '' : forOthers === turns.length ? '（不在の人の代わりとして）' : `（うち ${forOthers} 件は、不在の人の代わりとして）`
  const named = turns.slice(0, TURNS_NAMED).map(t => `「${shortTitle(t.title)}」`).join('')
  const more = turns.length - TURNS_NAMED
  return `ACB：新しくあなたの番になったものが ${turns.length} 件あります${why}。${named}${more > 0 ? `ほか ${more} 件` : ''}\nACB のアプリで開いてください。`
}

interface PassedOne { recordId: string; title: string; label: string | null; text: string }
const TITLES_NAMED = 2

/** One passed wait in its own words; more: how many stand in each state, and the first titles. */
function waitsTogether(one: PassedOne[]): string[] {
  if (one.length <= 1) return one.map(o => o.text)
  const counts = new Map<string, number>()
  for (const o of one) { const k = o.label ? `「${o.label}」` : '同じところ'; counts.set(k, (counts.get(k) ?? 0) + 1) }
  const titles = one.slice(0, TITLES_NAMED).map(o => `「${o.title}」`).join('')
  return [`${[...counts].map(([k, n]) => `${k}のままの記録が${n}件`).join('、')}あります。${titles}${one.length > TITLES_NAMED ? 'ほか' : ''}`]
}

/** Reasons that are the normal "this member gets no DM" (no warning). */
const QUIET = new Set(['no-grant', 'feature-off', 'not-member', 'not-configured', 'off', 'operator-stopped', 'vault-off', 'no-bot'])

export function createSlackNotices(deps: SlackNoticesDeps) {
  const log = deps.log ?? safeLog
  const pause = deps.pause ?? ((ms: number) => new Promise<void>(done => { setTimeout(done, ms) }))

  /** The record's version each turn was last told of outside, by company, member and record. In memory: a restart ends what was going out too. */
  const told = new Map<string, number>()
  const toldKey = (companyId: string, userId: string, recordId: string) => `${companyId}\n${userId}\n${recordId}`
  function markTold(companyId: string, dm: Dm): void {
    for (const t of dm.turns ?? []) {
      const key = toldKey(companyId, dm.userId, t.recordId)
      told.delete(key)
      told.set(key, t.version)
      if (told.size > TOLD_KEPT) told.delete(told.keys().next().value as string)
    }
  }

  /** The notices (of one company) whose record now waits for their member: one per member and record. At most `cap`, passed waits not counted. */
  function turnNotices(companyId: string, rows: NotificationRow[], cap: number): Dm[] {
    if (rows.length === 0) return []
    const records = deps.companyData.forCompany(companyId).records
    const types = currentTypes(records)
    const ids = [...new Set(rows.map(r => r.recordId))]
    const recs = new Map(records.byIds(ids).map(r => [r.id, r]))
    const states = new Map(records.states(ids).map(s => [s.recordId, s]))
    const out: Dm[] = []
    const seen = new Set<string>()
    const waits = new Map<string, { one: PassedOne[]; before: string[] }>()
    for (const row of rows) {
      if (row.recordId === '') {
        const text = deps.recordlessText?.(companyId, row) ?? null
        if (text !== null) out.push({ userId: row.userId, text })
        continue
      }
      const rec = recs.get(row.recordId)
      const def = rec ? types.get(rec.type)?.definition : undefined
      const state = states.get(row.recordId)
      if (row.kind === 'state_waiting') {
        // Written a moment ago for whoever reads the record: said only while it is still in that state.
        const entry = rec && rec.removedAt === null ? records.arrivals([rec.id])[0] : undefined
        const ofDay = dayOfWaitsKey(row.dedupeKey) !== null && Number(row.action) > 1
        // A day's count stands though the one record it names moved on a moment ago.
        if (!rec || !state || (!ofDay && entry?.version !== row.recordVersion)) continue
        let values: Record<string, unknown> = {}
        try { values = JSON.parse(state.fields) as Record<string, unknown> } catch { /* said without its day */ }
        const wait = waitOfNotice(row.dedupeKey, def, state.state, values)
        if (wait?.moved && !ofDay) continue
        const of = waits.get(row.userId) ?? { one: [], before: [] }
        waits.set(row.userId, of)
        const title = shortTitle(rec.title)
        if (ofDay) of.before.push(waitsOfDayText(title, Number(row.action)))
        else if (isWaitsBeforeKey(row.dedupeKey) && Number(row.action) > 1) of.before.push(waitsBeforeText(title, def?.label, Number(row.action)))
        else if (!of.one.some(o => o.recordId === rec.id)) {
          of.one.push({ recordId: rec.id, title, label: waitStateLabel(def, state.state), text: waitText(title, def, wait?.wait ?? null, { state: state.state, standing: true, due: wait?.due ?? null }) })
        }
        continue
      }
      if (!rec || rec.removedAt !== null || !def || !implementsInterface(def, 'work') || !state || state.state === null) continue
      if (noTurnStates(def).has(state.state)) continue
      let fields: Record<string, unknown> = {}
      try { fields = JSON.parse(state.fields) as Record<string, unknown> } catch { continue }
      const who = typeof fields.next_actor === 'string' ? fields.next_actor : fields.assignee
      if (typeof who !== 'string' || (who !== row.userId && who !== row.forUserId)) continue
      const key = `${row.userId}\n${row.recordId}`
      if (seen.has(key) || (told.get(toldKey(companyId, row.userId, row.recordId)) ?? 0) > row.recordVersion) continue
      seen.add(key)
      out.push({ userId: row.userId, text: noticeDmText(rec.title, who !== row.userId), turns: [{ title: rec.title, delegate: who !== row.userId, recordId: rec.id, version: state.version }] })
    }
    return [...out.slice(0, cap), ...[...waits].map(([userId, w]): Dm =>
      ({ userId, text: `ACB：${[...waitsTogether(w.one), ...w.before].join('\n')}\nACB のアプリで開いてください。`, waits: true }))]
  }

  /** One member's messages, as things stand now. */
  function memberTurns(companyId: string, rows: NotificationRow[], how: ToldOutside | undefined, cap: number): Dm[] {
    const reads = how?.readsNow()
    const dms = turnNotices(companyId, reads ? rows.filter(r => r.recordId === '' || reads(r)) : rows, cap)
    if (!how?.oneRun) return dms
    const turns = dms.flatMap(d => d.turns ?? [])
    if (turns.length < TURNS_TOLD_AS_ONE) return dms
    return [{ userId: rows[0].userId, text: turnsTogetherText(turns), turns }, ...dms.filter(d => d.turns === undefined)]
  }

  /** Sends the DMs of these notices; the number sent. Never throws. */
  async function deliver(companyId: string, rows: NotificationRow[], how?: ToldOutside): Promise<number> {
    const byMember = new Map<string, NotificationRow[]>()
    for (const row of rows) byMember.set(row.userId, [...(byMember.get(row.userId) ?? []), row])
    let sent = 0
    let asked = 0
    let left = how?.oneRun ? Infinity : NOTICE_DMS_PER_BATCH
    for (const mine of byMember.values()) {
      if (asked > 0) await pause(MEMBER_PAUSE_MS * asked)
      const done = await send(companyId, () => {
        const dms = memberTurns(companyId, mine, how, left)
        left -= dms.filter(d => !d.waits).length
        return dms
      })
      asked = done.asked
      sent += done.sent
    }
    return sent
  }

  /** `asked`: the messages Slack was asked for, taken or not. */
  async function send(companyId: string, prepare: () => Dm[]): Promise<{ sent: number; asked: number }> {
    const done = { sent: 0, asked: 0 }
    let todo: Dm[]
    try {
      todo = prepare()
    } catch {
      log.warn('slack', 'notice DMs could not be prepared', { company: logId(companyId) })
      return done
    }
    for (const n of todo) {
      try {
        const r = await deps.sendNoticeDm(companyId, n.userId, n.text)
        if (r.ok || !QUIET.has(r.reason)) done.asked++
        if (r.ok) { done.sent++; markTold(companyId, n) }
        else if (!QUIET.has(r.reason)) log.warn('slack', 'notice DM not sent', { company: logId(companyId), reason: logCode(r.reason), slack: r.slackError ? logCode(r.slackError) : null })
      } catch {
        done.asked++
        log.warn('slack', 'notice DM failed', { company: logId(companyId) })
      }
    }
    return done
  }

  return {
    deliver,
    /** The notices service's `outside` hook: fire and forget (the engine's write never waits for Slack). */
    outside(companyId: string, rows: NotificationRow[], how?: ToldOutside): void {
      void deliver(companyId, rows, how)
    },
  }
}

export type SlackNotices = ReturnType<typeof createSlackNotices>
