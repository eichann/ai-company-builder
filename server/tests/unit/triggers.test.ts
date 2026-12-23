/**
 * The trigger parts (shared/core/triggers.ts) are stored in jobs' versions and hashed into what each responsible person
 * accepted. These fingerprints were taken before the parts left jobs.ts: a later change to a part's shape or its reading
 * that moves any of them would silently undo every acceptance, so a new kind of trigger is added beside the old ones.
 */
import { createHash } from 'crypto'
import { describe, expect, it } from 'vitest'
import { jobConsentCanonical, jobDefinitionCanonical, knownJobDefinition, parseJobDefinition } from '../../shared/core/jobs'
import { parseTimeTrigger } from '../../shared/core/triggers'

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)
const GRANT = {
  tools: ['files_read', 'records'], creates: ['task'], routes: ['POST /item'],
  reads: { paths: ['支援/A社/文字起こし'], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 1 },
}
const PROCEDURE = { kind: 'procedure', procedure: { source: 'company_skill', skill: 'interview-report', fingerprint: 'a'.repeat(40) } }
const pc = (trigger: unknown) => ({
  schema: 1, name: '面談報告書の下書き', actingUser: 'u-mentor', trigger, check: { kind: 'new_files', path: '支援/A社/文字起こし' },
  run: PROCEDURE, placement: 'a', missed: { policy: 'latest_only', expiresAfterMinutes: 1620 }, grant: GRANT,
})
const DEFINITIONS: Record<string, unknown> = {
  day: pc({ every: 'day', at: '08:30', businessDaysOnly: true }),
  week: pc({ every: 'week', weekday: 'tue', at: '09:00', businessDaysBefore: 1 }),
  month: pc({ every: 'month', day: 'last', at: '17:00', ifHoliday: 'before' }),
  record: {
    schema: 2, name: '次のやること', actingUser: 'u-admin',
    trigger: { kind: 'record', type: 'task', event: 'state', to: 'done', from: 'review', assignee: 'responsible', startRecord: 'task-0123456789abcdef', followMadeTask: true },
    check: { kind: 'none' }, run: { kind: 'operation', operation: 'create_task', title: '次をする', dueBusinessDays: null }, placement: 'e',
    missed: { policy: 'skip', expiresAfterMinutes: 60 },
    grant: { tools: [], creates: ['task'], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 1, runsPerDay: 5 } },
  },
  set: {
    schema: 5, name: '提案書のたたき台', actingUser: 'u-sales',
    trigger: {
      kind: 'record_set', recordType: 'meeting', taskKind: 'meeting', origin: 'meeting', causes: ['reader_ai'], causeRule: 'reader_v1',
      assignee: 'attendee', event: 'first_read', unit: 'record',
      guards: ['after_acceptance', 'attendee_responsible', 'outside_attendee', 'people_only_meeting', 'plugin_step_exclusive'],
    },
    check: { kind: 'matched_record' },
    run: { kind: 'procedure', procedure: { source: 'department_skill', place: '営業', skill: 'proposal-auto', fingerprint: 'b'.repeat(40) } },
    placement: 'a', missed: { policy: 'skip', expiresAfterMinutes: 1440 },
    grant: {
      tools: ['files_read', 'files_write', 'records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'],
      reads: { paths: ['営業/提案書'], calls: [], skills: [{ place: '営業', skill: 'proposal-v1', fingerprint: 'c'.repeat(40) }] }, writes: { area: 'deliverable', place: '営業', folder: '提案書' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 10 },
    },
    decision: { reasons: [{ code: 'other', label: 'その他' }] },
  },
}

describe('a stored job reads, and is accepted, exactly as before the trigger parts moved', () => {
  it('each kind of trigger: the same definition, the same fingerprints', () => {
    const seen = Object.fromEntries(Object.entries(DEFINITIONS).map(([k, v]) => {
      const r = parseJobDefinition(v)
      if (!r.ok) throw new Error(`${k}: ${r.problems.join()}`)
      expect(r.definition).toEqual(v)
      return [k, [sha(jobDefinitionCanonical(r.definition)), sha(jobConsentCanonical(r.definition))]]
    }))
    expect(seen).toEqual(PINNED)
  })
})

const PINNED: Record<string, [string, string]> = {
  day: ['82ed09140459cb45', '7898eba251738148'],
  week: ['d1cb565a8ce17e62', '7898eba251738148'],
  month: ['21763eb0bb7d4a5d', '7898eba251738148'],
  record: ['bdc26c00a26b4f8e', '26e2d26af06c0136'],
  set: ['cdcc90f61379f8d5', '68115aa1c563c9c7'],
}

describe('reading a trigger counts its own problems only', () => {
  it('a good time of day reads also into a list that holds another part\'s problems', () => {
    for (const t of [{ every: 'day', at: '08:30', businessDaysOnly: true }, { every: 'week', weekday: 'tue', at: '09:00', businessDaysBefore: 1 }, { every: 'month', day: 'last', at: '17:00', ifHoliday: 'before' }]) {
      const problems = ['name.BAD']
      expect(parseTimeTrigger(t, problems)).toEqual(t)
      expect(problems).toEqual(['name.BAD'])
    }
  })
})

describe('the app and the admin console read every kind of stored definition through one answer', () => {
  it('knownJobDefinition: each kind of this build, a set watch only when it reads whole', () => {
    for (const [kind, d] of Object.entries(DEFINITIONS)) expect(knownJobDefinition(d), kind).toBe(d)
    const set = DEFINITIONS.set as { trigger: Record<string, unknown> }
    // Words a set watch may use, in a combination the core never opened: not read as one.
    expect(knownJobDefinition({ ...set, trigger: { ...set.trigger, event: 'first_done' } })).toBeNull()
  })
})
