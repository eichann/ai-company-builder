/**
 * 気づき, the watch (orchestrator design 2026-11-28 §3-4 – §3-8, §4, §5; stage 0 PR 0-2: server only, no
 * screen yet; `.claude/rules/notifications.md` "気づき"). On every `GET /me/insights` the member's
 * insights are built again from the records they read now (`findInsights`, the rules of
 * `shared/core/insights.ts`), with the words built at the same time (`insight-words.ts`); nothing about an
 * insight is stored but the member's own marks (後回し・要らない・押した・種類を止めた) and the time of their
 * last review (見直し), behind the company handle (`insights`). `GET` writes nothing at all; the review and its
 * counts are their own `POST` (`review`).
 *
 * Invariants (design §5-1) and what keeps each:
 * - **Read only toward everything else**: this service writes only `insights` (marks, reviews). It reads
 *   records, their ledger, links and the member's notices through the handle; it never writes a record, a
 *   notice, a mail or an approval (`insights-service.test.ts` 「read only」: every other table unchanged).
 * - **Only what the member reads now**: every record — and every draft it links — goes through the
 *   member's own `recordReader` (owner-only, members-only, private folders, read-restricted places) before
 *   anything about it is looked at; a key written to is accepted only for a record the member reads now
 *   (else the one 404 of a missing record). Names come from `namesOf` (members of this company only).
 * - **The member's own**: every repository call names `member.userId`; the company is `member.companyId`.
 * - **Off is nothing**: the member's switch 「気づき」 (`MEMBER_ONLY_POLICY`, off until they turn it on) off →
 *   nothing read, nothing written, `available: false`.
 * - **No text stored or logged**: keys are ids and digits (`parseInsightKey`), codes are closed lists.
 * - **The admin sees per-kind day totals only** (design §8, D9; stage 0 PR 0-3): `counts` — owners and admins,
 *   their own company — reads `insight_daily_counts` (no user column) and answers each figure (a day, kind and
 *   event) only when at least `SMALL_GROUP_FLOOR` (5, `shared/core/small-group-floor.ts`) different members count in it (else null, alike for
 *   none), a day and kind without any such figure not at all, and only days that are over (today's figures, watched
 *   as they move, would tell who pressed), so nobody's own presses can be read from a small team. The figures are
 *   counted in the same transactions as the review and the presses, once per answer (`ports/insights.ts`).
 */
import { insightWords } from '../../shared/core/insight-words'
import { fromEnoughMembers, SMALL_GROUP_FLOOR } from '../../shared/core/small-group-floor'
import {
  defaultInsightTuning, findInsights, INSIGHT_COUNTS_DAYS, INSIGHT_KINDS, INSIGHT_LIMITS, INSIGHT_ORIGINS, INSIGHT_READ_STATES, INSIGHT_TUNING_MAX_LENGTH, insightReadsOn, isInsightActedAction,
  isInsightDismissReason, isInsightKind, isInsightSnooze, parseInsightKey, parseInsightMuteKey, readInsightTuning, reviewDecision, snoozeUntil,
  type Insight, type InsightKind, type InsightReads, type InsightReview, type InsightTuning,
} from '../../shared/core/insights'
import { companyNow } from '../../shared/core/calendar'
import { WAIT_OVER } from '../../shared/core/core-types'
import { implementsInterface } from '../../shared/core/record-types'
import { RECORD_ID_RE } from '../../shared/core/records'
import type { TaskSettings } from '../../shared/core/task-settings'
import type { InsightCountRow, InsightCountsAnswer, InsightItem, InsightMarkAnswer, InsightMuteAnswer, InsightsAnswer } from '../../shared/types/insights'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { InsightMarkChange, InsightMarkRow } from '../ports/insights'
import type { RecordAccessRow } from '../ports/records'
import { requireFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import { recordReader, type ConcernedReading } from './record-access'
import { currentTypes } from './record-index'
import { logId, logWarn } from '../lib/error-log'

export const INSIGHTS_OFF = { error: '気づきはいまオフになっています。設定でオンにすると使えます。', code: 'INSIGHTS_OFF' } as const
export const INSIGHT_NOT_FOUND = { error: 'この気づきは見つかりませんでした。', code: 'INSIGHT_NOT_FOUND' } as const
export const INSIGHT_MARKS_FULL = { error: '気づきの印が多すぎます。しばらくしてからもう一度お試しください。', code: 'INSIGHT_MARKS_FULL' } as const
export const INSIGHT_COUNTS_FORBIDDEN = 'Only owners and admins can see the insight counts'
export const BAD_INSIGHT_TUNING = { error: '気づきの細かい設定が正しくありません。アプリを最新にしてから、設定を確かめてください。', code: 'BAD_INSIGHT_TUNING' } as const
export const BAD_INSIGHT_KEY = { error: '気づきの指定が正しくありません。', code: 'BAD_INSIGHT_KEY' } as const
export const BAD_INSIGHT_BODY = {
  snooze: { error: '後回しの期間は「明日の朝まで」か「来週の月曜まで」から選んでください。', code: 'BAD_INSIGHT_SNOOZE' },
  dismiss: { error: '要らない理由の指定が正しくありません。', code: 'BAD_INSIGHT_REASON' },
  acted: { error: '押したボタンの指定が正しくありません。', code: 'BAD_INSIGHT_ACTION' },
  checked: { error: '「確認した」には何も付けずに送ってください。', code: 'BAD_INSIGHT_CHECKED' },
  mute: { error: '止める気づきの種類の指定が正しくありません。', code: 'BAD_INSIGHT_MUTE' },
} as const

/** Candidate rows read per query before the member's reader filters them (then `recordsPerRead` + 1 are looked at). */
const SCAN_MAX = 5000
/** Marks one member may keep (one per insight they pressed, and the muted kinds). */
export const MARKS_PER_MEMBER = 2000
/** The member's newest notices read for the evidence 「〇〇にお知らせ済み」. */
const NOTICES_READ = 500
/** The types the rules look at: the reply kinds' (`WAIT_OVER`), the asked kinds' and a meeting's tasks (`task`). */
const ASKED_TYPE = 'task'

export interface InsightServiceDeps {
  /** Who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`); without it nobody does here. */
  concerned?: ConcernedReading
  companyData: CompanyDataSource
  clock: Clock
  /** The member's own switch 「気づき」 (services/work-switches.ts `isOn(…, 'insights')`). */
  insightsOn(companyId: string, userId: string): boolean
  /** The company's task settings in force (its own holidays). */
  settingsOf(companyId: string): TaskSettings
  timeZoneOf(companyId: string): string
  /** The member is absent today (records.md "Absence and the delegate"): nothing new is added. */
  absentToday(companyId: string, userId: string): boolean
  /** A type whose feature is off is 「見るだけ」 (records.md "Features on and off"): no insight about it. */
  typeOff(companyId: string, type: string): boolean
  /** Display names of members of the caller's company among `ids` (services/people-names.ts); anyone else none. */
  namesOf(member: Member, ids: string[]): Record<string, string>
}

const parseFields = (json: string | undefined): Record<string, unknown> => {
  if (!json) return {}
  try {
    const v = JSON.parse(json) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch { return {} }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** What one reader gathered: the rows the member reads, and how many the scan looked at (for `record_cap`). */
interface Gathered { rows: RecordAccessRow[]; scanned: number }
const NONE: Gathered = { rows: [], scanned: 0 }

export function createInsightService(deps: InsightServiceDeps) {
  const handleOf = (member: Member) => deps.companyData.forCompany(member.companyId)

  /**
   * The records the rules may look at, gathered by one reader per `InsightReads` the member's kinds that are on need —
   * each through the member's own reader (`visible`) before anything about a record is looked at.
   */
  function recordsFor(member: Member, tuning: InsightTuning): { records: unknown[]; scanCapped: boolean } {
    const handle = handleOf(member)
    const records = handle.records
    const types = currentTypes(records)
    const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
    const visible = (rows: RecordAccessRow[]): Gathered => ({ rows: rows.filter(r => reader.record(r) && !deps.typeOff(member.companyId, r.type)), scanned: rows.length })
    /** The records of one type in the states the rules read, where `field` names the member. */
    const byState = (of: { type: string; states: readonly string[] }, field: string): Gathered => !types.has(of.type) ? NONE
      : visible(records.candidates({ types: [of.type], states: [...of.states], fields: [{ name: field, values: [member.userId] }] }, SCAN_MAX))
    const bundleTypesOf = () => [...types.entries()].filter(([, t]) => implementsInterface(t.definition, 'bundle')).map(([name]) => name)
    const openStates = (type: string) => {
      const def = types.get(type)?.definition
      return def ? def.states.filter(s => !def.final.includes(s)) : []
    }

    /** One reader per thing the kinds read (`INSIGHT_READS`); a new kind reading something new adds one here. */
    const READERS: Record<InsightReads, () => Gathered> = {
      // The clock's given-back turns where the member is the assignee.
      given_back: () => {
        const replyTypes = Object.keys(WAIT_OVER).filter(t => types.has(t))
        const replyStates = [...new Set(replyTypes.flatMap(t => [WAIT_OVER[t].personTurn, WAIT_OVER[t].aiTurn]))]
        return replyTypes.length === 0 ? NONE : visible(records.candidates({
          types: replyTypes, states: replyStates, fields: [{ name: 'assignee', values: [member.userId] }],
        }, SCAN_MAX))
      },
      // The open やること the member asked (someone else: the rules check the assignee).
      asked: () => {
        const states = openStates(ASKED_TYPE)
        return states.length === 0 ? NONE : visible(records.candidates({
          types: [ASKED_TYPE], states, fields: [{ name: 'requested_by', values: [member.userId] }],
        }, SCAN_MAX))
      },
      // The pending 承認のお願い waiting on the member: their `next_actor`, else (none set) their `assignee` — the rule's
      // own order (`approvalWaiting`), so the two never disagree.
      approvals: () => {
        const of = INSIGHT_READ_STATES.approval
        if (!types.has(of.type)) return NONE
        const actor = records.candidates({ types: [of.type], states: [...of.states], fields: [{ name: 'next_actor', values: [member.userId] }] }, SCAN_MAX)
        const assigned = records.candidates({ types: [of.type], states: [...of.states], fields: [{ name: 'assignee', values: [member.userId] }, { name: 'next_actor', values: [null] }] }, SCAN_MAX)
        const got = visible([...actor, ...assigned])
        return { rows: got.rows, scanned: Math.max(actor.length, assigned.length) }
      },
      // The 返事のお願い the member owes (their turn, or their AI preparing the reply).
      unanswered: () => byState(INSIGHT_READ_STATES.replyOwed, 'assignee'),
      // The open やること assigned to the member (the rules keep those with a meeting origin).
      meeting_tasks: () => byState(INSIGHT_READ_STATES.taskUntouched, 'assignee'),
      // The open まとまり (any type implementing `bundle`) the member is 責任者 of.
      bundles: () => {
        const bundleTypes = bundleTypesOf()
        const states = [...new Set(bundleTypes.flatMap(openStates))]
        if (bundleTypes.length === 0 || states.length === 0) return NONE
        // A deal of a connection that was replaced is no 案件 of today's (plugins.md "Old connection"): never stalled.
        const old = new Set(handle.plugins.oldConnectionRecordIds())
        const got = visible(records.candidates({ types: bundleTypes, states, fields: [{ name: 'owner', values: [member.userId] }] }, SCAN_MAX))
        return { rows: got.rows.filter(r => !old.has(r.id)), scanned: got.scanned }
      },
    }
    const gathered = insightReadsOn(tuning).map(r => READERS[r]())
    // A query that filled its scan may have left readable records unread: said as `record_cap`, never how many.
    const scanCapped = gathered.some(g => g.scanned >= SCAN_MAX)
    const seen = new Set<string>()
    // One more than a read looks at, so the rules can say `record_cap`.
    const rows = gathered.flatMap(g => g.rows).filter(r => !seen.has(r.id) && (seen.add(r.id), true)).slice(0, INSIGHT_LIMITS.recordsPerRead + 1)
    if (rows.length === 0) return { records: [], scanCapped }
    const ids = rows.map(r => r.id)
    const states = new Map(records.states(ids).map(s => [s.recordId, s]))

    // The AI's drafts each record links (`prepared`), only those the member reads; the origins the rules ask about, only
    // when the member reads what they point to (a meeting they do not read is never said to be there).
    const outLinks = records.linksFrom(ids)
    const preparedLinks = outLinks.filter(l => l.name === 'prepared' && l.targetId !== null)
    const originLinks = outLinks.filter(l => INSIGHT_ORIGINS.includes(l.name) && l.targetId !== null)
    const originsRead = new Set(records.byIds([...new Set(originLinks.map(l => l.targetId as string))]).filter(r => reader.record(r)).map(r => r.id))
    const targets = new Map(records.byIds([...new Set(preparedLinks.map(l => l.targetId as string))]).filter(r => reader.record(r)).map(r => [r.id, r]))
    const targetStates = new Map(records.states([...targets.keys()]).map(s => [s.recordId, s]))

    return { scanCapped, records: rows.map(r => {
      const state = states.get(r.id)
      const def = types.get(r.type)?.definition
      const prepared = preparedLinks.filter(l => l.sourceId === r.id && targets.has(l.targetId as string)).map(l => {
        const t = targets.get(l.targetId as string)!
        return { id: t.id, type: t.type, state: targetStates.get(t.id)?.state ?? '', createdAt: t.createdAt }
      })
      return {
        id: r.id, type: r.type, state: state?.state ?? '', final: !!def && def.final.includes(state?.state ?? ''),
        fields: parseFields(state?.fields),
        ledger: records.ledger(r.id).map(e => ({ version: e.version, action: e.action, actorId: e.actorId, at: e.at, fromState: e.fromState, toState: e.toState })),
        prepared,
        origins: [...new Set(originLinks.filter(l => l.sourceId === r.id && originsRead.has(l.targetId as string)).map(l => l.name))],
        bundle: !!def && implementsInterface(def, 'bundle'),
      }
    }) }
  }

  function noticesFor(member: Member) {
    return handleOf(member).notifications.list(member.userId, NOTICES_READ)
      .filter(n => n.recordId !== '').map(n => ({ kind: n.kind, recordId: n.recordId, createdAt: n.createdAt }))
  }

  const markForRules = (m: InsightMarkRow) => ({
    key: m.key, state: m.state, surfacedCount: m.surfacedCount, firstSurfacedAt: m.firstSurfacedAt, snoozeUntil: m.snoozeUntil, updatedAt: m.updatedAt,
  })

  /** The words of each shown insight, with the title and the names the member reads. */
  function itemsOf(member: Member, insights: Insight[], visible: InsightReview['visible']): InsightItem[] {
    const byKey = new Map(insights.map(i => [i.key, i]))
    const shown = visible.map(v => ({ v, insight: byKey.get(v.key) })).filter((x): x is { v: typeof x.v; insight: Insight } => !!x.insight)
    const rows = new Map(handleOf(member).records.byIds(shown.map(s => s.insight.recordId)).map(r => [r.id, r]))
    const names = deps.namesOf(member, [...new Set(shown.map(s => s.insight.evidence.assignee).filter((a): a is string => typeof a === 'string'))])
    return shown.flatMap(({ v, insight }) => {
      const row = rows.get(insight.recordId)
      if (!row) return []
      const person = insight.evidence.assignee ? names[insight.evidence.assignee] ?? null : null
      return [{ ...insight, head: v.head, words: insightWords(insight, { title: row.title, person }) }]
    })
  }

  const empty = (): InsightsAnswer => ({ available: false, checkedAt: '', coverage: [], items: [], pending: 0, review: { due: false, fresh: [], desktop: false }, mutedKinds: [] })

  /** A key as the rules make one: a known kind, a record id, its material (ids and digits only). */
  function parsedKey(rawKey: unknown): Outcome<{ key: string; kind: InsightKind }> {
    const parsed = parseInsightKey(rawKey)
    if (!parsed || !RECORD_ID_RE.test(parsed.recordId)) return refuse('bad-request', BAD_INSIGHT_KEY.error, { code: BAD_INSIGHT_KEY.code })
    return ok({ key: rawKey as string, kind: parsed.kind })
  }

  function reads(member: Member, recordId: string): boolean {
    const handle = handleOf(member)
    if (!handle.records.settings().enabled) return false
    const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
    return handle.records.byIds([recordId]).some(r => reader.record(r) && !deps.typeOff(member.companyId, r.type))
  }

  function mutedOf(marks: InsightMarkRow[]): InsightKind[] {
    return marks.map(m => parseInsightMuteKey(m.key)).filter((k): k is InsightKind => k !== null).sort()
  }

  function mark(member: Member, rawKey: unknown, change: (key: string) => Outcome<InsightMarkChange>): Outcome<InsightMarkAnswer> {
    const key = parsedKey(rawKey)
    if (!key.ok) return key
    const c = change(key.value.key)
    if (!c.ok) return c
    if (!deps.insightsOn(member.companyId, member.userId)) return refuse('conflict', INSIGHTS_OFF.error, { code: INSIGHTS_OFF.code })
    // Another company's, someone's owner-only record, a private folder's, a missing one: one answer.
    if (!reads(member, parseInsightKey(key.value.key)!.recordId)) return refuse('not-found', INSIGHT_NOT_FOUND.error, { code: INSIGHT_NOT_FOUND.code })
    const repo = handleOf(member).insights
    // A member's marks are bounded: a new key past the limit is refused (the 90-day forgetting makes room).
    const marks = repo.marks(member.userId)
    if (marks.length >= MARKS_PER_MEMBER && !marks.some(m => m.key === key.value.key)) {
      return refuse('conflict', INSIGHT_MARKS_FULL.error, { code: INSIGHT_MARKS_FULL.code })
    }
    const nowMs = deps.clock.nowMs()
    const day = companyNow(nowMs, deps.timeZoneOf(member.companyId)).slice(0, 10)
    const row = repo.mark(member.userId, key.value.key, key.value.kind, c.value, new Date(nowMs).toISOString(), day)
    return ok({ key: row.key, state: row.state === 'surfaced' ? 'acted' : row.state, snoozeUntil: row.snoozeUntil })
  }

  function build(member: Member, writeReview: boolean, tuning: InsightTuning): InsightsAnswer {
    if (!deps.insightsOn(member.companyId, member.userId)) return empty()
    const handle = handleOf(member)
    if (!handle.records.settings().enabled) return empty()
    const nowMs = deps.clock.nowMs()
    const timeZone = deps.timeZoneOf(member.companyId)
    const companyHolidays = deps.settingsOf(member.companyId).companyHolidays.map(h => h.date)
    const read = recordsFor(member, tuning)
    const found = findInsights({ memberId: member.userId, nowMs, timeZone, companyHolidays, records: read.records, notices: noticesFor(member), tuning })
    if (read.scanCapped && !found.coverage.includes('record_cap')) found.coverage.push('record_cap')
    // Ids only (server.md "Request log"): which company and member, never a title or a record.
    if (found.coverage.includes('partial')) logWarn('insights', 'some records could not be judged; left out and said', { company: logId(member.companyId), user: logId(member.userId) })

    const repo = handle.insights
    const absentToday = deps.absentToday(member.companyId, member.userId)
    const decide = () => {
      const marks = repo.marks(member.userId)
      const surfaces = repo.surfaces(member.userId)
      const mutedKinds = mutedOf(marks)
      const decision = reviewDecision({
        nowMs, timeZone, companyHolidays, absentToday, insights: found.items,
        marks: marks.filter(m => parseInsightMuteKey(m.key) === null).map(markForRules), mutedKinds, surfaces,
        perDay: { fresh: tuning.freshPerDay, desktop: tuning.desktopPerDay },
      })
      return { decision, surfaces, mutedKinds }
    }
    /** The answer without this review's additions: they stay pending. */
    const withoutFresh = (d: InsightReview): InsightReview => {
      const fresh = new Set(d.fresh)
      return { ...d, fresh: [], desktop: false, visible: d.visible.filter(v => !fresh.has(v.key)), pending: d.pending + fresh.size }
    }
    let { decision, surfaces, mutedKinds } = decide()
    let reviewed = false
    if (decision.review && writeReview) {
      const today = companyNow(nowMs, timeZone).slice(0, 10)
      const sameDay = surfaces?.day === today
      const kindOf = new Map(found.items.map(i => [i.key, i.kind]))
      reviewed = repo.review(member.userId, surfaces?.lastReviewAt ?? null, new Date(nowMs).toISOString(), {
        day: today,
        reviewsToday: (sameDay ? surfaces!.reviewsToday : 0) + 1,
        desktopToday: (sameDay ? surfaces!.desktopToday : 0) + (decision.desktop ? 1 : 0),
      }, decision.fresh.map(key => ({ key, kind: kindOf.get(key)! })))
      // Marks past the 90 days already count as none (`reviewDecision`); only a review that happened forgets them,
      // so a press again within the window writes nothing at all.
      if (reviewed) repo.prune(member.userId, new Date(nowMs - INSIGHT_LIMITS.markKeepDays * 86_400_000).toISOString())
      // Another PC made this review first: show what it put at the head, add nothing more.
      else ({ decision, surfaces, mutedKinds } = decide())
    }
    // Still due (a GET, or a review another PC has not made yet): its additions wait for `POST …/insights-review`.
    const dueNow = !reviewed && decision.review
    if (dueNow) decision = withoutFresh(decision)
    return {
      available: true,
      checkedAt: found.checkedAt,
      coverage: found.coverage,
      items: itemsOf(member, found.items, decision.visible),
      pending: decision.pending,
      review: { due: dueNow, fresh: reviewed ? decision.fresh : [], desktop: reviewed && decision.desktop },
      mutedKinds,
      watching: INSIGHT_KINDS.filter(k => tuning.kinds[k].on),
    }
  }

  return {
    /**
     * GET …/me/insights: the member's own, built now. **Writes nothing** (a GET never does: another site could
     * make the browser send one): what a review would add is left in `pending` and said by `review.due`.
     */
    list(member: Member, tuning: InsightTuning = defaultInsightTuning()): InsightsAnswer {
      return build(member, false, tuning)
    },

    /**
     * The member's tuning as the app sent it (owner decision 2026-12-15: kept in their app, never here): a GET's
     * `tuning` query (JSON text) or the review's body `{ tuning }`. Left out → the defaults; anything `readInsightTuning`
     * refuses (out of bounds, an unknown key, not JSON, too long) → 400 `BAD_INSIGHT_TUNING`, nothing read or written.
     */
    tuningOf(raw: { query?: string | undefined; body?: unknown }): Outcome<InsightTuning> {
      const bad = refuse('bad-request', BAD_INSIGHT_TUNING.error, { code: BAD_INSIGHT_TUNING.code })
      let value: unknown
      if (raw.query !== undefined) {
        if (raw.query.length > INSIGHT_TUNING_MAX_LENGTH) return bad
        try { value = JSON.parse(raw.query) as unknown } catch { return bad }
      } else if (raw.body !== undefined) {
        if (!isObject(raw.body) || Object.keys(raw.body).some(k => k !== 'tuning')) return bad
        value = raw.body.tuning
      }
      const tuning = readInsightTuning(value)
      return tuning ? ok(tuning) : bad
    },

    /**
     * POST …/me/insights-review: the review (見直し) — when one is due (working hours, not absent, 30 minutes
     * since the last), the new insights are put at the head and counted, with the day's Mac notification
     * allowance; else nothing is written and the answer is GET's. Compare-and-set on the last review, so two PCs
     * (or the same press twice) within one window count once.
     */
    review(member: Member, tuning: InsightTuning = defaultInsightTuning()): InsightsAnswer {
      return build(member, true, tuning)
    },

    /** POST …/me/insights/:key/snooze { until } — 後回し until tomorrow's 09:00 or next Monday's. */
    snooze(member: Member, key: unknown, body: unknown): Outcome<InsightMarkAnswer> {
      return mark(member, key, () => {
        if (!isObject(body) || !isInsightSnooze(body.until)) return refuse('bad-request', BAD_INSIGHT_BODY.snooze.error, { code: BAD_INSIGHT_BODY.snooze.code })
        const companyHolidays = deps.settingsOf(member.companyId).companyHolidays.map(h => h.date)
        return ok({ state: 'snoozed', snoozeUntil: snoozeUntil(body.until, deps.clock.nowMs(), deps.timeZoneOf(member.companyId), companyHolidays) })
      })
    },

    /** POST …/me/insights/:key/dismiss { reason? } — 要らない until its material changes (a new key). */
    dismiss(member: Member, key: unknown, body: unknown): Outcome<InsightMarkAnswer> {
      return mark(member, key, () => {
        const reason = body === null || body === undefined ? undefined : isObject(body) ? body.reason : null
        if (reason !== undefined && !isInsightDismissReason(reason)) return refuse('bad-request', BAD_INSIGHT_BODY.dismiss.error, { code: BAD_INSIGHT_BODY.dismiss.code })
        return ok({ state: 'dismissed', reason: reason ?? null })
      })
    },

    /**
     * POST …/me/insights/:key/checked (no body, or `{}`) — 確認した (owner decision 2026-12-15): put away as 要らない is,
     * without a reason, counted apart from it (`INSIGHT_CHECKED_REASON`).
     */
    checked(member: Member, key: unknown, body: unknown): Outcome<InsightMarkAnswer> {
      return mark(member, key, () => {
        if (body !== undefined && !(isObject(body) && Object.keys(body).length === 0)) {
          return refuse('bad-request', BAD_INSIGHT_BODY.checked.error, { code: BAD_INSIGHT_BODY.checked.code })
        }
        return ok({ state: 'checked' })
      })
    },

    /** POST …/me/insights/:key/acted { action } — counted only: no record changes. */
    acted(member: Member, key: unknown, body: unknown): Outcome<InsightMarkAnswer> {
      return mark(member, key, () => {
        if (!isObject(body) || !isInsightActedAction(body.action)) return refuse('bad-request', BAD_INSIGHT_BODY.acted.error, { code: BAD_INSIGHT_BODY.acted.code })
        return ok({ state: 'acted', action: body.action })
      })
    },

    /**
     * GET …/insight-counts — owners and admins: the last `INSIGHT_COUNTS_DAYS` company days' figures per kind (days
     * that are over: yesterday back),
     * only the days and kinds with at least `SMALL_GROUP_FLOOR` members in them; never who, never
     * how many members, never a record. A day and kind with no figure from 5 members is not there at all; within
     * one, a figure under 5 members is null, alike for none and for 1–4. Reads only; the members' own switches do not matter here.
     */
    counts(member: Member): Outcome<InsightCountsAnswer> {
      const allowed = requireFullAccess(member, INSIGHT_COUNTS_FORBIDDEN)
      if (!allowed.ok) return allowed
      const nowMs = deps.clock.nowMs()
      const timeZone = deps.timeZoneOf(member.companyId)
      // Days that are over only: today's figures move while people press, and watching them move would tell
      // who pressed what (someone seen at their PC, then a +1).
      const dayBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10)
      const to = dayBefore(companyNow(nowMs, timeZone).slice(0, 10), 1)
      const from = dayBefore(to, INSIGHT_COUNTS_DAYS - 1)
      // Each figure on its own: shown only from 5 members, else null (fewer than 5 — or none: the two read alike).
      const rows = new Map<string, InsightCountRow>()
      for (const r of handleOf(member).insights.dailyCounts(from, to)) {
        if (!fromEnoughMembers(r.members) || !isInsightKind(r.kind)) continue
        const at = `${r.day} ${r.kind}`
        // 確認した (`checked`) is added only when it has a figure: the field is additive (an admin build before it never reads it).
        const row: InsightCountRow = rows.get(at) ?? { day: r.day, kind: r.kind, surfaced: null, acted: null, snoozed: null, dismissed: null }
        row[r.event] = r.count
        rows.set(at, row)
      }
      return ok({ from, to, minMembers: SMALL_GROUP_FLOOR, rows: [...rows.values()] })
    },

    /** POST …/me/insights-mute { kind, on } — 「この種類は出さない」 for the member alone. */
    mute(member: Member, body: unknown): Outcome<InsightMuteAnswer> {
      if (!isObject(body) || !isInsightKind(body.kind) || typeof body.on !== 'boolean') {
        return refuse('bad-request', BAD_INSIGHT_BODY.mute.error, { code: BAD_INSIGHT_BODY.mute.code })
      }
      if (!deps.insightsOn(member.companyId, member.userId)) return refuse('conflict', INSIGHTS_OFF.error, { code: INSIGHTS_OFF.code })
      const repo = handleOf(member).insights
      repo.setMute(member.userId, body.kind, body.on, deps.clock.now())
      return ok({ mutedKinds: mutedOf(repo.marks(member.userId)) })
    },
  }
}

export type InsightService = ReturnType<typeof createInsightService>
