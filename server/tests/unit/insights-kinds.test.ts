/**
 * The four kinds added on 2026-12-15 (owner): a 承認のお願い waiting on the member, a message they have not answered, a
 * やること from a meeting left untouched, a 案件・プロジェクト of theirs with no entry. Each is off until the member turns it
 * on (their tuning), found only past its threshold, and — like every kind — reads only what the member reads: a record
 * they do not read (owner-only, members-only without them, a private folder) gives no item and no count, nor does a
 * meeting they do not read make a task "from a meeting".
 *
 * The inventory: every kind names where its permission test is (`PERMISSION_TESTS`, typed over every kind), so a kind
 * added without one fails to compile, and one whose test (its `it(` call) went away fails here.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { insightsWorld, jst, type InsightsWorld } from '../helpers/insights-world'
import { findInsights, INSIGHT_KIND_TABLE, INSIGHT_KINDS, readInsightTuning, type InsightKind, type InsightTuning } from '../../../shared/core/insights'

const TS = '2026-11-01T00:00:00.000Z'

/** Each kind's permission test: the file under tests/unit and the test's own words. */
const PERMISSION_TESTS: Readonly<Record<InsightKind, { file: string; title: string }>> = {
  nudge_draft_waiting: { file: 'insights-service.test.ts', title: 'a reply the clock gave back to the member: 「まだ返事が来ていません」' },
  reply_overdue: { file: 'insights-service.test.ts', title: 'a reply the clock gave back to the member: 「まだ返事が来ていません」' },
  asked_overdue: { file: 'insights-service.test.ts', title: 'someone else’s owner-only record, a members-only one without them, a private folder they are not in: never there' },
  asked_not_accepted: { file: 'insights-service.test.ts', title: 'someone else’s owner-only record, a members-only one without them, a private folder they are not in: never there' },
  approval_waiting: { file: 'insights-kinds.test.ts', title: 'approval_waiting: only what the member reads' },
  message_unanswered: { file: 'insights-kinds.test.ts', title: 'message_unanswered: only what the member reads' },
  meeting_task_untouched: { file: 'insights-kinds.test.ts', title: 'meeting_task_untouched: only what the member reads' },
  bundle_stalled: { file: 'insights-kinds.test.ts', title: 'bundle_stalled: only what the member reads' },
}

describe('the inventory', () => {
  it('every kind has a permission test that is there', () => {
    for (const kind of INSIGHT_KINDS) {
      const { file, title } = PERMISSION_TESTS[kind]
      // A test of that name (its `it(` call), not the name alone — this file names them above too.
      expect(readFileSync(resolve(__dirname, file), 'utf8'), `${kind}: ${title}`).toContain(`it('${title}'`)
    }
  })

  it('the four new kinds are off until the member turns them on', () => {
    for (const kind of ['approval_waiting', 'message_unanswered', 'meeting_task_untouched', 'bundle_stalled'] as const) {
      expect(INSIGHT_KIND_TABLE[kind].on).toBe(false)
    }
  })
})

interface Put {
  type: string
  state: string
  fields: Record<string, unknown>
  /** [action, from, to, company local time] oldest first. */
  ledger: Array<[string, string | null, string, string]>
  links?: Array<[string, string]>
  owner?: string | null
  folder?: string | null
}

describe('the new kinds', () => {
  let w: InsightsWorld
  let n = 0
  const on = (...kinds: InsightKind[]): InsightTuning =>
    readInsightTuning({ kinds: Object.fromEntries(kinds.map(k => [k, { on: true }])) })!
  const found = (userId: string, tuning: InsightTuning) => w.insights.list(w.m(userId), tuning)
  const put = (p: Put): string => {
    const id = `${p.type}-k${String(++n).padStart(6, '0')}`
    const first = new Date(jst(p.ledger[0][3])).toISOString()
    const last = new Date(jst(p.ledger[p.ledger.length - 1][3])).toISOString()
    w.conn.prepare("INSERT INTO records (company_id, id, type, scope_id, path, folder, personal_owner, title, created_at, updated_at) VALUES ('a', ?, ?, NULL, NULL, ?, ?, ?, ?, ?)")
      .run(id, p.type, p.folder ?? null, p.owner ?? null, `件名${n}`, first, last)
    w.conn.prepare("INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES ('a', ?, ?, ?, ?, ?)")
      .run(id, p.state, JSON.stringify(p.fields), p.ledger.length, last)
    p.ledger.forEach(([action, from, to, at], i) => {
      w.conn.prepare("INSERT INTO record_ledger (company_id, record_id, version, action, from_state, to_state, actor_id, actor_kind, at) VALUES ('a', ?, ?, ?, ?, ?, 'u-carol', 'human', ?)")
        .run(id, i + 1, action, from, to, new Date(jst(at)).toISOString())
    })
    for (const [name, target] of p.links ?? []) {
      w.conn.prepare("INSERT INTO record_links (company_id, source_id, name, position, target_id) VALUES ('a', ?, ?, 0, ?)").run(id, name, target)
    }
    return id
  }
  /** A private folder only bob reads. */
  const privateFolder = () => {
    w.conn.prepare("INSERT INTO scope_repos (id, company_id, scope_id, created_at) VALUES ('r-hr', 'a', 'hr', ?)").run(TS)
    w.conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('hr', 'a', '人事/秘密', 'folder', 'r-hr', ?)").run(TS)
    w.conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a', 'hr-all', 'hr', 'everyone', NULL, 0, 0, ?)").run(TS)
    w.conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a', 'hr-bob', 'hr', 'user', 'u-bob', 1, 1, ?)").run(TS)
    return '人事/秘密'
  }
  /** A members-only record (「この人たちだけ」) of bob and carol. */
  const membersOnly = (id: string) => {
    w.conn.prepare("UPDATE records SET personal_owner = '@members' WHERE company_id = 'a' AND id = ?").run(id)
    for (const u of ['u-bob', 'u-carol']) w.conn.prepare("INSERT INTO record_viewers (company_id, record_id, user_id, added_at, added_by) VALUES ('a', ?, ?, ?, 'u-bob')").run(id, u, TS)
  }
  const hidden = (answer: ReturnType<typeof found>, ids: string[]) => {
    expect(answer.items.filter(i => ids.includes(i.recordId))).toEqual([])
    expect(JSON.stringify(answer)).not.toMatch(/件名|人事/)
  }

  beforeEach(async () => {
    w = insightsWorld({ 'u-owner': 'owner', 'u-alice': 'member', 'u-bob': 'member', 'u-carol': 'member' }, '2026-11-09T10:00')
    await w.turnOn('u-alice')
    n = 0
  })

  // ── approval_waiting ────────────────────────────────────────────────────────────────────────────────────────
  const approval = (extra: Partial<Put> = {}) => put({
    type: 'approval', state: 'pending', fields: { requested_by: 'u-carol', assignee: 'u-alice', next_actor: 'u-alice' },
    ledger: [['create', null, 'pending', '2026-11-09T09:30']], ...extra,
  })

  it('approval_waiting: off by default; found after 4 working hours of waiting on the member, never for the requester', async () => {
    const id = approval()
    w.setNow('2026-11-09T13:00')
    expect(found('u-alice', on('approval_waiting')).pending).toBe(0)
    w.setNow('2026-11-09T13:31')
    expect(found('u-alice', on()).pending).toBe(0)
    expect(found('u-alice', on('approval_waiting')).pending).toBe(1)
    const items = w.insights.review(w.m('u-alice'), on('approval_waiting')).items
    expect(items.map(i => [i.kind, i.recordId])).toEqual([['approval_waiting', id]])
    expect(items[0].words.line).toContain('承認のお願い')
    // Carol asked: nothing waits on her.
    expect(found('u-carol', on('approval_waiting')).pending).toBe(0)
    // No next actor named: the person asked (`assignee`) — the rule's own order, read the same way.
    approval({ fields: { requested_by: 'u-carol', assignee: 'u-bob' } })
    await w.turnOn('u-bob')
    expect(found('u-bob', on('approval_waiting')).pending).toBe(1)
  })

  it('approval_waiting: only what the member reads', async () => {
    const own = approval({ owner: 'u-bob' })
    const listed = approval(); membersOnly(listed)
    const secret = approval({ folder: privateFolder() })
    w.setNow('2026-11-10T10:00')
    hidden(found('u-alice', on('approval_waiting')), [own, listed, secret])
    expect(found('u-alice', on('approval_waiting')).pending).toBe(0)
  })

  // ── message_unanswered ──────────────────────────────────────────────────────────────────────────────────────
  const message = (extra: { interaction?: Partial<Put>; request?: Partial<Put> } = {}) => {
    const inbound = put({ type: 'interaction', state: 'handled', fields: { assignee: 'u-alice' }, ledger: [['create', null, 'handled', '2026-11-09T09:00']], ...extra.interaction })
    return put({
      type: 'reply_request', state: 'open', fields: { assignee: 'u-alice', next_actor: 'u-alice' },
      ledger: [['create', null, 'open', '2026-11-09T09:05']], links: [['interaction', inbound]], ...extra.request,
    })
  }

  it('message_unanswered: off by default; after 2 business days; not without a message it came from, nor once it waited on them', () => {
    const id = message()
    const plain = put({ type: 'reply_request', state: 'open', fields: { assignee: 'u-alice' }, ledger: [['create', null, 'open', '2026-11-09T09:05']] })
    const waited = message({ request: { ledger: [['create', null, 'open', '2026-11-09T09:05'], ['await_reply', 'open', 'waiting_reply', '2026-11-09T10:00'], ['resume', 'waiting_reply', 'open', '2026-11-09T11:00']] } })
    // Someone replied in the thread (the inbox's member_replied), then the AI handed it back: replied, not unanswered.
    const repliedThere = message({ request: { ledger: [['create', null, 'open', '2026-11-09T09:05'], ['member_replied', 'open', 'checking', '2026-11-09T10:00'], ['hand_over', 'checking', 'open', '2026-11-09T10:30']] } })
    w.setNow('2026-11-11T09:00')
    expect(found('u-alice', on('message_unanswered')).pending).toBe(0)
    w.setNow('2026-11-11T09:10')
    expect(found('u-alice', on()).pending).toBe(0)
    const items = w.insights.review(w.m('u-alice'), on('message_unanswered')).items
    expect(items.map(i => [i.kind, i.recordId])).toEqual([['message_unanswered', id]])
    expect(items.map(i => i.recordId)).not.toContain(plain)
    expect(items.map(i => i.recordId)).not.toContain(waited)
    expect(items.map(i => i.recordId)).not.toContain(repliedThere)
  })

  it('message_unanswered: only what the member reads', () => {
    const own = message({ request: { owner: 'u-bob' }, interaction: { owner: 'u-bob' } })
    const ownMessage = message({ interaction: { owner: 'u-bob' } })
    const secret = message({ request: { folder: privateFolder() }, interaction: { folder: '人事/秘密' } })
    w.setNow('2026-11-12T10:00')
    const answer = found('u-alice', on('message_unanswered'))
    hidden(answer, [own, ownMessage, secret])
    expect(answer.pending).toBe(0)
  })

  // ── meeting_task_untouched ──────────────────────────────────────────────────────────────────────────────────
  const meetingTask = (extra: { meeting?: Partial<Put>; task?: Partial<Put> } = {}) => {
    const meeting = put({ type: 'meeting', state: 'read', fields: { assignee: 'u-carol' }, ledger: [['create', null, 'read', '2026-11-09T09:00']], ...extra.meeting })
    return put({
      type: 'task', state: 'todo', fields: { assignee: 'u-alice', requested_by: 'u-carol' },
      ledger: [['create', null, 'todo', '2026-11-09T10:00']], links: [['meeting', meeting]], ...extra.task,
    })
  }

  it('meeting_task_untouched: off by default; after 3 business days with no entry; not a task from nowhere, nor one started', () => {
    const id = meetingTask()
    const plain = w.ask('会議と関係ない', 'u-carol', 'u-alice')
    const started = meetingTask({ task: { state: 'in_progress', ledger: [['create', null, 'todo', '2026-11-09T10:00'], ['start', 'todo', 'in_progress', '2026-11-09T10:05']] } })
    // Started, waited, and given back by the clock: touched once, never 手つかず.
    const back = meetingTask({ task: { ledger: [['create', null, 'todo', '2026-11-09T09:00'], ['start', 'todo', 'in_progress', '2026-11-09T09:05'], ['wait', 'in_progress', 'waiting', '2026-11-09T09:06'], ['wait_over', 'waiting', 'todo', '2026-11-09T09:07']] } })
    w.setNow('2026-11-12T09:59')
    expect(found('u-alice', on('meeting_task_untouched')).items.filter(i => i.kind === 'meeting_task_untouched')).toEqual([])
    expect(found('u-alice', on('meeting_task_untouched')).pending).toBe(0)
    w.setNow('2026-11-12T10:01')
    const items = w.insights.review(w.m('u-alice'), on('meeting_task_untouched')).items.filter(i => i.kind === 'meeting_task_untouched')
    expect(items.map(i => i.recordId)).toEqual([id])
    expect(items.map(i => i.recordId)).not.toContain(plain)
    expect(items.map(i => i.recordId)).not.toContain(started)
    expect(items.map(i => i.recordId)).not.toContain(back)
  })

  it('meeting_task_untouched: only what the member reads', () => {
    const own = meetingTask({ task: { owner: 'u-bob' } })
    const secret = meetingTask({ task: { folder: privateFolder() } })
    // A meeting she does not read: the task is hers, but it is never said to come from a meeting.
    const unreadMeeting = meetingTask({ meeting: { owner: 'u-bob' } })
    w.setNow('2026-11-13T10:00')
    const answer = found('u-alice', on('meeting_task_untouched'))
    expect(answer.pending).toBe(0)
    hidden(answer, [own, secret, unreadMeeting])
  })

  // ── bundle_stalled ──────────────────────────────────────────────────────────────────────────────────────────
  const project = (extra: Partial<Put> = {}) => put({
    type: 'project', state: 'active', fields: { owner: 'u-alice' }, ledger: [['create', null, 'active', '2026-11-09T10:00']], ...extra,
  })

  it('bundle_stalled: off by default; after 14 days with no entry, only for its 責任者 and never once done', () => {
    const id = project()
    project({ fields: { owner: 'u-bob' } })
    // A record of a connection that was replaced (plugins.md "Old connection"): no 案件 of today's.
    const old = project()
    w.conn.prepare("INSERT INTO plugin_external_links (company_id, plugin_id, connection_id, account_id, object, external_id, record_id, seen_at) VALUES ('a', 'crm', 'conn-old', 'acc', 'deal', '1', ?, ?)").run(old, TS)
    project({ state: 'done', ledger: [['create', null, 'active', '2026-11-09T10:00'], ['finish', 'active', 'done', '2026-11-09T11:00']] })
    w.setNow('2026-11-23T09:59')
    expect(found('u-alice', on('bundle_stalled')).pending).toBe(0)
    w.setNow('2026-11-24T10:00')
    expect(found('u-alice', on()).pending).toBe(0)
    const items = w.insights.review(w.m('u-alice'), on('bundle_stalled')).items
    expect(items.map(i => [i.kind, i.recordId])).toEqual([['bundle_stalled', id]])
    expect(items[0].words.evidence).toContain('15日')
  })

  it('bundle_stalled: only what the member reads', () => {
    const own = project({ owner: 'u-bob' })
    const listed = project(); membersOnly(listed)
    const secret = project({ folder: privateFolder() })
    w.setNow('2026-11-30T10:00')
    const answer = found('u-alice', on('bundle_stalled'))
    expect(answer.pending).toBe(0)
    hidden(answer, [own, listed, secret])
  })

  it('a key of a record the member does not read is a missing one for every new kind', () => {
    const own = project({ owner: 'u-bob' })
    for (const kind of ['approval_waiting', 'message_unanswered', 'meeting_task_untouched', 'bundle_stalled'] as const) {
      expect(w.insights.checked(w.m('u-alice'), `${kind}:${own}:v1`, {})).toMatchObject({ ok: false, body: { code: 'INSIGHT_NOT_FOUND' } })
    }
  })
})

describe('the rules alone (shared/core), whatever a reader hands them', () => {
  const tuning = readInsightTuning({ kinds: { approval_waiting: { on: true }, bundle_stalled: { on: true } } })!
  const at = (local: string) => new Date(jst(local)).toISOString()
  const run = (records: unknown[]) => findInsights({ memberId: 'u-alice', nowMs: jst('2026-11-30T10:00'), timeZone: 'Asia/Tokyo', records, tuning }).items

  it('a request the member asked of themselves is not one waiting on them', () => {
    const rec = (requestedBy: string) => ({
      id: `approval-${requestedBy.slice(2)}00001`, type: 'approval', state: 'pending', final: false,
      fields: { requested_by: requestedBy, assignee: 'u-alice', next_actor: 'u-alice' },
      ledger: [{ version: 1, action: 'create', actorId: requestedBy, at: at('2026-11-09T09:30'), fromState: null, toState: 'pending' }],
    })
    expect(run([rec('u-carol')]).map(i => i.kind)).toEqual(['approval_waiting'])
    expect(run([rec('u-alice')])).toEqual([])
  })

  it('a まとまり in a final state is never stalled', () => {
    const rec = (final: boolean) => ({
      id: `project-${final ? 'f' : 'o'}00001`, type: 'project', state: final ? 'done' : 'active', final, bundle: true, fields: { owner: 'u-alice' },
      ledger: [{ version: 1, action: 'create', actorId: 'u-alice', at: at('2026-11-09T10:00'), fromState: null, toState: 'active' }],
    })
    expect(run([rec(false)]).map(i => i.kind)).toEqual(['bundle_stalled'])
    expect(run([rec(true)])).toEqual([])
  })
})
