/**
 * 気づき tuned per member in their own app (owner decision 2026-12-15; notifications.md "The member's tuning"):
 * `shared/core/insights.ts` `readInsightTuning` (the one rule of the bounds), `INSIGHT_KIND_TABLE`, the tuning in
 * `findInsights` / `reviewDecision`, and the server taking it from a read (`services/insights.ts` `tuningOf`).
 *
 * Guards (each fails when its check is removed or inverted — mutation-checked):
 * - every kind has its row: a default within its bounds, a unit with words, a name, a reader;
 * - a threshold or a day limit outside its bounds, a fraction, a string, an unknown key, a kind name that is not
 *   code-shaped, bad JSON or a too long query → refused (the server answers 400 `BAD_INSIGHT_TUNING`), never
 *   clamped; left out → today's defaults; a code-shaped kind this build does not know is dropped;
 * - a kind turned off is never found (and a weaker kind of the same record may then show); a threshold moves when
 *   it is found; the day limits bound the review;
 * - the tuning sent is the member's for that read only: nothing of it is stored on the server.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { BAD_INSIGHT_TUNING, type InsightService } from '../../src/services/insights'
import { insightsWorld, type InsightsWorld } from '../helpers/insights-world'
import {
  defaultInsightTuning, findInsights, INSIGHT_KIND_TABLE, INSIGHT_KINDS, INSIGHT_READS, INSIGHT_TUNING_LIMITS, INSIGHT_TUNING_MAX_LENGTH,
  insightTuningInput, readInsightTuning, reviewDecision, type Insight, type InsightTuning,
} from '../../../shared/core/insights'
import { INSIGHT_KIND_NAMES, INSIGHT_UNIT_WORDS } from '../../../shared/core/insight-words'

const iso = (local: string) => new Date(`${local}:00+09:00`).toISOString()
const ms = (local: string) => Date.parse(`${local}:00+09:00`)
const ME = 'u-me'
const OTHER = 'u-other'
const tuned = (change: (t: InsightTuning) => void): InsightTuning => { const t = defaultInsightTuning(); change(t); return t }

describe('the kinds\' table (inventory: every kind is one row with all it needs)', () => {
  it('every kind has a reader, a unit with words, a name, a default within its bounds and whole-number bounds', () => {
    for (const kind of INSIGHT_KINDS) {
      const row = INSIGHT_KIND_TABLE[kind]
      expect(INSIGHT_READS).toContain(row.reads)
      expect(INSIGHT_UNIT_WORDS[row.unit]).toBeTruthy()
      expect(INSIGHT_KIND_NAMES[kind]).toBeTruthy()
      expect(Number.isInteger(row.min) && Number.isInteger(row.max) && row.min >= 1 && row.min <= row.max).toBe(true)
      expect(row.threshold >= row.min && row.threshold <= row.max).toBe(true)
      expect(readInsightTuning({ kinds: { [kind]: { threshold: row.min } } })?.kinds[kind].threshold).toBe(row.min)
      expect(readInsightTuning({ kinds: { [kind]: { threshold: row.max } } })?.kinds[kind].threshold).toBe(row.max)
      expect(readInsightTuning({ kinds: { [kind]: { threshold: row.min - 1 } } })).toBeNull()
      expect(readInsightTuning({ kinds: { [kind]: { threshold: row.max + 1 } } })).toBeNull()
    }
    expect(Object.keys(INSIGHT_KIND_TABLE).sort()).toEqual([...INSIGHT_KINDS].sort())
  })

  it('the four kinds of stage 1 stay on with today\'s thresholds when nothing was chosen', () => {
    const t = defaultInsightTuning()
    expect(t.kinds).toEqual({
      nudge_draft_waiting: { on: true, threshold: 4 }, reply_overdue: { on: true, threshold: 1 },
      asked_overdue: { on: true, threshold: 1 }, asked_not_accepted: { on: true, threshold: 3 },
      // The kinds of 2026-12-15: off until the member turns them on.
      approval_waiting: { on: false, threshold: 4 }, message_unanswered: { on: false, threshold: 2 },
      meeting_task_untouched: { on: false, threshold: 3 }, bundle_stalled: { on: false, threshold: 14 },
    })
    expect([t.freshPerDay, t.desktopPerDay]).toEqual([9, 2])
  })
})

describe('readInsightTuning: the one rule the app and the server ask', () => {
  it('left out → the defaults; a key left out → its default', () => {
    expect(readInsightTuning(undefined)).toEqual(defaultInsightTuning())
    expect(readInsightTuning(null)).toEqual(defaultInsightTuning())
    expect(readInsightTuning({})).toEqual(defaultInsightTuning())
    expect(readInsightTuning({ kinds: { reply_overdue: { on: false } } })?.kinds.reply_overdue).toEqual({ on: false, threshold: 1 })
  })

  it('refuses anything not exactly the form, never clamps', () => {
    const { freshPerDay: f, desktopPerDay: d } = INSIGHT_TUNING_LIMITS
    for (const bad of [
      'x', 3, [], { extra: 1 }, { kinds: [] }, { kinds: { reply_overdue: { threshold: 1.5 } } },
      { kinds: { reply_overdue: { threshold: '2' } } }, { kinds: { reply_overdue: { on: 'yes' } } },
      { kinds: { reply_overdue: { on: true, note: 'x' } } }, { kinds: { reply_overdue: null } },
      { kinds: { 'Reply Overdue': { on: false } } }, { kinds: { '佐藤さんの件': { on: false } } },
      { freshPerDay: f.min - 1 }, { freshPerDay: f.max + 1 }, { desktopPerDay: d.min - 1 }, { desktopPerDay: d.max + 1 },
      { freshPerDay: 2.5 }, { desktopPerDay: '1' },
    ]) {
      expect(readInsightTuning(bad), JSON.stringify(bad)).toBeNull()
    }
    expect(readInsightTuning({ freshPerDay: f.max, desktopPerDay: d.min })).toMatchObject({ freshPerDay: f.max, desktopPerDay: d.min })
  })

  it('a code-shaped kind a newer app knows is dropped (no error), its siblings kept', () => {
    const t = readInsightTuning({ kinds: { some_later_kind: { on: true, threshold: 99 }, reply_overdue: { threshold: 2 } } })
    expect(t?.kinds.reply_overdue.threshold).toBe(2)
    expect(Object.keys(t!.kinds)).toEqual([...INSIGHT_KINDS])
  })

  it('what is kept and sent is only what differs from the defaults (nothing when nothing does)', () => {
    expect(insightTuningInput(defaultInsightTuning())).toBeNull()
    const t = tuned(x => { x.kinds.asked_overdue.on = false; x.desktopPerDay = 0 })
    expect(insightTuningInput(t)).toEqual({ kinds: { asked_overdue: { on: false } }, desktopPerDay: 0 })
    expect(readInsightTuning(insightTuningInput(t))).toEqual(t)
  })
})

describe('findInsights and reviewDecision with a tuning', () => {
  type Entry = { version: number; action: string; actorId: string; at: string; fromState: string | null; toState: string | null }
  const entry = (version: number, action: string, actorId: string, local: string, fromState: string | null, toState: string | null): Entry =>
    ({ version, action, actorId, at: iso(local), fromState, toState })
  const asked = (at = '2026-11-20T10:00') => ({
    id: 'task-bbbbbb01', type: 'task', state: 'awaiting_acceptance', final: false,
    fields: { assignee: OTHER, requested_by: ME }, ledger: [entry(1, 'create', ME, at, null, 'awaiting_acceptance')],
  })
  const withDraft = () => ({
    id: 'reply_request-aaaaaa01', type: 'reply_request', state: 'open', final: false,
    fields: { assignee: ME, requested_by: ME, wait_until: '2026-11-25' },
    ledger: [
      entry(1, 'create', ME, '2026-11-20T10:00', null, 'waiting_reply'),
      entry(2, 'wait_over', 'acb:clock', '2026-11-26T10:00', 'waiting_reply', 'preparing'),
      entry(3, 'finish_prep', 'ai-me', '2026-11-26T16:00', 'preparing', 'open'),
    ],
    prepared: [{ id: 'outbound_message-dddddd01', type: 'outbound_message', state: 'draft', createdAt: iso('2026-11-26T16:00') }],
  })
  const kinds = (now: string, records: unknown[], tuning?: InsightTuning) =>
    findInsights({ memberId: ME, nowMs: ms(now), timeZone: 'Asia/Tokyo', records, tuning }).items.map(i => i.kind)

  it('a kind turned off is never found', () => {
    expect(kinds('2026-11-27T10:00', [asked()])).toEqual(['asked_not_accepted'])
    expect(kinds('2026-11-27T10:00', [asked()], tuned(t => { t.kinds.asked_not_accepted.on = false }))).toEqual([])
  })

  it('the stronger kind off: the record is judged without it (the draft\'s record shows as reply_overdue)', () => {
    expect(kinds('2026-11-30T10:00', [withDraft()])).toEqual(['nudge_draft_waiting'])
    expect(kinds('2026-11-30T10:00', [withDraft()], tuned(t => { t.kinds.nudge_draft_waiting.on = false }))).toEqual(['reply_overdue'])
  })

  it('a threshold moves when it is found, in its unit (business days skip the weekend)', () => {
    // Asked Friday 11-20 10:00; 3 business days (11-23 is a holiday) → Thursday 11-26 10:00.
    expect(kinds('2026-11-26T09:59', [asked()])).toEqual([])
    expect(kinds('2026-11-26T10:00', [asked()])).toEqual(['asked_not_accepted'])
    const five = tuned(t => { t.kinds.asked_not_accepted.threshold = 5 })
    expect(kinds('2026-11-27T10:00', [asked()], five)).toEqual([])
    expect(kinds('2026-11-30T09:59', [asked()], five)).toEqual([])
    expect(kinds('2026-11-30T10:00', [asked()], five)).toEqual(['asked_not_accepted'])
    const one = tuned(t => { t.kinds.asked_not_accepted.threshold = 1 })
    expect(kinds('2026-11-24T10:00', [asked()], one)).toEqual(['asked_not_accepted'])
    // Working hours: the draft made Thursday 16:00, 1 hour → 17:00 the same day.
    const hour = tuned(t => { t.kinds.nudge_draft_waiting.threshold = 1 })
    expect(kinds('2026-11-26T16:59', [withDraft()], hour)).toEqual([])
    expect(kinds('2026-11-26T17:00', [withDraft()], hour)).toEqual(['nudge_draft_waiting'])
  })

  it('the day limits bound the review: new ones a day and Mac notifications a day', () => {
    const ins = (n: number): Insight => ({ key: `asked_not_accepted:task-r0000${n}00:v1`, kind: 'asked_not_accepted', recordId: `task-r0000${n}00`, recordType: 'task', since: '2026-11-20T10:00', evidence: {} })
    const decide = (perDay?: { fresh: number; desktop: number }) =>
      reviewDecision({ nowMs: ms('2026-11-27T10:00'), timeZone: 'Asia/Tokyo', insights: [ins(1), ins(2), ins(3)], marks: [], perDay })
    expect(decide().fresh).toHaveLength(3)
    expect(decide().desktop).toBe(true)
    expect(decide({ fresh: 1, desktop: 2 }).fresh).toHaveLength(1)
    expect(decide({ fresh: 9, desktop: 0 }).desktop).toBe(false)
  })
})

describe('the server takes the tuning from the read (never stored)', () => {
  let world: InsightsWorld
  let insights: InsightService
  let conn: InsightsWorld['conn']
  const m = (userId: string) => world.m(userId)

  beforeEach(async () => {
    world = insightsWorld({ 'u-owner': 'owner', 'u-alice': 'member', 'u-bob': 'member' })
    ;({ insights, conn } = world)
    await world.turnOn('u-alice')
    for (const title of ['見積もりの確認', '契約書の確認']) world.ask(title, 'u-alice', 'u-bob')
    world.setNow('2026-11-09T10:00')
  })

  const tuningOf = (raw: { query?: string; body?: unknown }) => {
    const r = insights.tuningOf(raw)
    return r.ok ? r.value : (r as { body: { code?: string } }).body.code
  }

  it('left out → the defaults; a query or a body within the bounds → that tuning', () => {
    expect(tuningOf({})).toEqual(defaultInsightTuning())
    expect(tuningOf({ body: null })).toEqual(defaultInsightTuning())
    expect(tuningOf({ body: {} })).toEqual(defaultInsightTuning())
    const off = { kinds: { asked_not_accepted: { on: false } } }
    expect((tuningOf({ query: JSON.stringify(off) }) as InsightTuning).kinds.asked_not_accepted.on).toBe(false)
    expect((tuningOf({ body: { tuning: off } }) as InsightTuning).kinds.asked_not_accepted.on).toBe(false)
  })

  it('out of bounds, not JSON, too long, another key → 400 BAD_INSIGHT_TUNING', () => {
    const bad = BAD_INSIGHT_TUNING.code
    expect(tuningOf({ query: '{"kinds":{"asked_not_accepted":{"threshold":11}}}' })).toBe(bad)
    expect(tuningOf({ query: '{"freshPerDay":0}' })).toBe(bad)
    expect(tuningOf({ query: 'not json' })).toBe(bad)
    expect(tuningOf({ query: JSON.stringify({ kinds: {} }).padEnd(INSIGHT_TUNING_MAX_LENGTH + 1, ' ') })).toBe(bad)
    expect(tuningOf({ body: { tuning: {}, other: 1 } })).toBe(bad)
    expect(tuningOf({ body: [] })).toBe(bad)
  })

  it('a kind off reads none of it; a day limit of 1 puts one new at the head; nothing of the tuning is stored', () => {
    const before = JSON.stringify(conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all())
    expect(insights.list(m('u-alice')).pending).toBe(2)
    expect(insights.list(m('u-alice'), tuned(t => { t.kinds.asked_not_accepted.on = false })).pending).toBe(0)
    // The answer says which kinds this read looked for (the panel's 「見張っているもの」).
    expect(insights.list(m('u-alice'), tuned(t => { t.kinds.asked_not_accepted.on = false })).watching).not.toContain('asked_not_accepted')
    expect(insights.list(m('u-alice')).watching).toEqual(['nudge_draft_waiting', 'reply_overdue', 'asked_overdue', 'asked_not_accepted'])
    expect(insights.list(m('u-alice'), tuned(t => { t.kinds.asked_not_accepted.threshold = 10 })).pending).toBe(0)
    const reviewed = insights.review(m('u-alice'), tuned(t => { t.freshPerDay = 1; t.desktopPerDay = 0 }))
    expect(reviewed.review.fresh).toHaveLength(1)
    expect(reviewed.review.desktop).toBe(false)
    // The next read without a tuning is the defaults again: nothing was kept.
    expect(insights.list(m('u-alice')).items).toHaveLength(1)
    expect(JSON.stringify(conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all())).toBe(before)
    const stored = JSON.stringify(conn.prepare('SELECT * FROM insight_marks').all()) + JSON.stringify(conn.prepare('SELECT * FROM insight_surfaces').all())
    expect(stored).not.toContain('freshPerDay')
    expect(stored).not.toContain('threshold')
  })
})
