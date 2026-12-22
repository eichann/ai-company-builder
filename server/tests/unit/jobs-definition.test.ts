/**
 * A scheduled job's definition (shared/core/jobs.ts, jobs.md "The definition"). Guards (each
 * mutation-checked):
 * - the parser is strict: an unknown key at any level, an unknown value, a tool outside the business
 *   plugins' step vocabulary (or one an unattended run may not have), a route outside `AI_ROUTES`, a
 *   connector read, a path into `.personal` or out of the company — each refused, with codes only;
 * - what runs where: a server operation runs on the server and takes no AI powers; a procedure runs on
 *   the PC and needs a check without the AI first (owner decision D6);
 * - the consent part (D4) changes with who / what runs / where / the grant, and not with a name, a time
 *   or the missed policy;
 * - an occurrence id never has the shape of a record id (it is what a run's subject id holds, beside the
 *   kept `idx_ai_runs_open` on record ids).
 */
import { describe, expect, it } from 'vitest'
import {
  JOB_GRANT_TOOLS, OCCURRENCE_ID_RE, isOccurrenceId, jobRunRouteAllowed, jobDefinitionPaths, jobConsentCanonical, jobDefinitionCanonical, jobDeliveryTools, newJobId, newOccurrenceId,
  jobRecordTypeProblem, ledgerRowIsEvent, parseJobAcceptedPlace, parseJobDefinition, triggerMatches, type JobDefinition, type JobRecordTrigger,
} from '../../shared/core/jobs'
import { RECORD_ID_RE, newRecordId } from '../../shared/core/records'

const FP = 'a'.repeat(40)
function pcJob(): Record<string, unknown> {
  return {
    schema: 1, name: '面談報告書の下書き（A社）', actingUser: 'u-mentor',
    trigger: { every: 'week', weekday: 'tue', at: '09:00', businessDaysBefore: 1 },
    check: { kind: 'new_files', path: '支援/A社/文字起こし' },
    run: { kind: 'procedure', procedure: { source: 'company_skill', skill: 'interview-report', fingerprint: FP } },
    placement: 'a',
    missed: { policy: 'latest_only', expiresAfterMinutes: 1620 },
    grant: {
      tools: ['files_read', 'files_write', 'records'], creates: ['task'], routes: ['POST /item', 'GET /item/:recordId'],
      reads: { paths: ['支援/A社/文字起こし'], calls: [] }, writes: { area: 'deliverable', place: '支援', folder: 'reports' },
      outbound: 'none', limits: { minutes: 30, runsPerDay: 1 },
    },
  }
}
function serverJob(): Record<string, unknown> {
  return {
    schema: 1, name: 'PC の棚卸し', actingUser: 'u-admin',
    trigger: { every: 'month', day: 1, at: '09:00', ifHoliday: 'after' },
    check: { kind: 'none' },
    run: { kind: 'operation', operation: 'create_task', title: 'PC の棚卸しをする', dueBusinessDays: 5 },
    placement: 'e',
    missed: { policy: 'skip', expiresAfterMinutes: 60 },
    grant: { tools: [], creates: ['task'], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 1, runsPerDay: 1 } },
  }
}
const parsed = (v: unknown): JobDefinition => {
  const r = parseJobDefinition(v)
  if (!r.ok) throw new Error(r.problems.join())
  return r.definition
}
const problems = (v: unknown): string[] => {
  const r = parseJobDefinition(v)
  return r.ok ? [] : r.problems
}
/** Set `path` (dot-separated) in a deep copy. */
function edit(base: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(base)) as Record<string, unknown>
  const keys = path.split('.')
  let at = copy as Record<string, unknown>
  for (const k of keys.slice(0, -1)) at = at[k] as Record<string, unknown>
  at[keys[keys.length - 1]] = value
  return copy
}

describe('the definition parser is strict', () => {
  it('both shapes of the first jobs parse, as given', () => {
    expect(parsed(pcJob())).toEqual(pcJob())
    expect(parsed(serverJob())).toEqual(serverJob())
  })

  it('an unknown key at any level is refused', () => {
    for (const path of ['extra', 'trigger.extra', 'check.extra', 'run.extra', 'run.procedure.extra', 'missed.extra', 'grant.extra', 'grant.reads.extra', 'grant.writes.extra', 'grant.limits.extra']) {
      expect(problems(edit(pcJob(), path, 1)), path).not.toEqual([])
    }
    expect(problems(edit(serverJob(), 'run.extra', 1))).not.toEqual([])
  })

  it('an unknown or out-of-range value is refused, with codes only', () => {
    const cases: Array<[string, unknown]> = [
      ['schema', 2], ['name', ''], ['name', 'x'.repeat(61)], ['actingUser', 'a b'], ['trigger.every', 'hour'], ['trigger.at', '09:03'], ['trigger.at', '9:00'],
      ['trigger.weekday', 'tuesday'], ['trigger.businessDaysBefore', 6], ['check.kind', 'always'], ['run.kind', 'script'],
      ['run.procedure.source', 'plugin'], ['run.procedure.skill', '../x'], ['run.procedure.fingerprint', 'zz'], ['placement', 'b'],
      ['missed.policy', 'all'], ['missed.expiresAfterMinutes', 1], ['grant.outbound', 'send'], ['grant.limits.minutes', 0], ['grant.limits.runsPerDay', 100],
      ['grant.creates', ['approval']], ['grant.tools', ['files_read', 'files_read', 'files_write', 'records']],
    ]
    for (const [path, value] of cases) {
      const p = problems(edit(pcJob(), path, value))
      expect(p, path).not.toEqual([])
      for (const code of p) expect(code, path).toMatch(/^[A-Za-z.]+(?:\.[A-Z_]+)?$/)
    }
    // A month's day beyond 28 (every month has it) or a time that is no list value.
    expect(problems(edit(serverJob(), 'trigger.day', 31))).not.toEqual([])
    expect(problems(edit(serverJob(), 'run.operation', 'send_mail'))).not.toEqual([])
  })

  it('tools come from the business plugins\' step vocabulary, minus what an unattended run may not have', () => {
    expect(JOB_GRANT_TOOLS).not.toContain('web_research')
    expect(JOB_GRANT_TOOLS).not.toContain('plugin_operations')
    for (const tool of ['web_research', 'plugin_operations', 'shell', 'mail_send']) {
      expect(problems(edit(pcJob(), 'grant.tools', ['files_read', 'files_write', 'records', tool])), tool).not.toEqual([])
    }
    expect(problems(edit(pcJob(), 'grant.routes', ['POST /item', 'POST /outbound/:messageId/send']))).not.toEqual([])
    // Connector reads are refused to a run today: none may be granted.
    expect(problems(edit(pcJob(), 'grant.reads.calls', ['hubspot.deals.read']))).not.toEqual([])
  })

  it('a path into .personal / .backups, out of the company or the company root itself is refused', () => {
    for (const path of ['', '../外', '/絶対', '支援/./A社', '支援/.personal/x', '支援/.Backups/x', '支援\\A社', 'a//b']) {
      expect(problems(edit(edit(pcJob(), 'grant.reads.paths', [path]), 'check.path', path)), path).not.toEqual([])
    }
  })

  it('each power is named once, where it is granted', () => {
    expect(problems(edit(pcJob(), 'grant.tools', ['files_write', 'records']))).toContain('grant.reads.NEEDS_FILES_READ')
    expect(problems(edit(pcJob(), 'grant.writes', { area: 'none' }))).toContain('grant.writes.FILES_WRITE_MISMATCH')
    expect(problems(edit(pcJob(), 'grant.outbound', 'draft_only'))).toContain('grant.outbound.OUTBOUND_DRAFT_MISMATCH')
    expect(problems(edit(pcJob(), 'check.path', '支援/B社'))).toContain('check.path.NOT_IN_READS')
    expect(problems(edit(edit(pcJob(), 'grant.tools', ['files_read', 'files_write']), 'grant.routes', []))).toContain('grant.creates.NEEDS_RECORDS')
    expect(problems(edit(pcJob(), 'grant.tools', ['files_read', 'files_write']))).toContain('grant.routes.NEEDS_RECORDS')
  })
})

describe('what runs where', () => {
  it('a server operation runs on the server and takes no AI powers; a procedure runs on the PC', () => {
    expect(problems(edit(serverJob(), 'placement', 'a'))).toContain('placement.OPERATION_RUNS_ON_SERVER')
    expect(problems(edit(pcJob(), 'placement', 'e'))).toContain('placement.PROCEDURE_RUNS_ON_PC')
    expect(problems(edit(serverJob(), 'grant.tools', ['records']))).toContain('grant.OPERATION_TAKES_NO_AI_POWERS')
    expect(problems(edit(serverJob(), 'grant.creates', []))).toContain('grant.creates.OPERATION_NEEDS_TASK')
  })

  it('the clock alone never runs the AI: a procedure needs a check without the AI first (D6)', () => {
    expect(problems(edit(pcJob(), 'check', { kind: 'none' }))).toContain('check.REQUIRED_FOR_PROCEDURE')
  })
})

describe('the consent part (D4)', () => {
  const consent = (v: Record<string, unknown>) => jobConsentCanonical(parsed(v))
  it('changes with who, what runs, where and the grant', () => {
    const base = consent(pcJob())
    expect(consent(edit(pcJob(), 'actingUser', 'u-other'))).not.toBe(base)
    expect(consent(edit(pcJob(), 'run.procedure.fingerprint', 'b'.repeat(40)))).not.toBe(base)
    expect(consent(edit(pcJob(), 'grant.limits.minutes', 31))).not.toBe(base)
    expect(consent(edit(edit(pcJob(), 'grant.reads.paths', ['支援/A社/文字起こし', '支援/B社']), 'grant.reads.paths', ['支援/A社/文字起こし', '支援/B社']))).not.toBe(base)
    expect(consent(edit(serverJob(), 'placement', 'e'))).not.toBe(consent(edit(serverJob(), 'actingUser', 'u-mentor')))
  })
  it('does not change with the name, the time, the check or the missed policy', () => {
    const base = consent(pcJob())
    expect(consent(edit(pcJob(), 'name', '別の名前'))).toBe(base)
    expect(consent(edit(pcJob(), 'trigger.at', '10:00'))).toBe(base)
    expect(consent(edit(pcJob(), 'missed.policy', 'skip'))).toBe(base)
    // …while the whole definition does.
    expect(jobDefinitionCanonical(parsed(edit(pcJob(), 'name', '別の名前')))).not.toBe(jobDefinitionCanonical(parsed(pcJob())))
  })
})

describe('the places a definition names (what approval checks the responsible person against)', () => {
  it('are the read paths, the check\'s path and where the deliverables go', () => {
    const def = parsed(edit(edit(pcJob(), 'grant.reads.paths', ['支援/A社/文字起こし', '支援/B社']), 'grant.writes.place', '成果物'))
    expect(jobDefinitionPaths(def).sort()).toEqual(['成果物', '支援/A社/文字起こし', '支援/B社'].sort())
    // The check's path is counted on its own too (the parser keeps it among the reads today).
    expect(jobDefinitionPaths({ ...def, check: { kind: 'new_files', path: '別の場所' } })).toContain('別の場所')
  })
})

describe('an occurrence id is never a record id', () => {
  it('no occurrence id matches the record id shape, and a record id is never an occurrence id', () => {
    const hex = () => Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')
    for (let i = 0; i < 2000; i++) {
      const occ = newOccurrenceId(hex())
      expect(OCCURRENCE_ID_RE.test(occ)).toBe(true)
      expect(RECORD_ID_RE.test(occ)).toBe(false)
      expect(isOccurrenceId(occ)).toBe(true)
      const rec = newRecordId('task', hex().slice(0, 16))
      expect(isOccurrenceId(rec)).toBe(false)
    }
    // The shapes nearest a record id: a type-like prefix and a dash are still not occurrence ids.
    for (const near of ['occ-0123456789abcdef0123456789abcdef', 'occ_0123456789abcdef0123456789abcdef', 'occ.0123456789ABCDEF0123456789ABCDEF']) {
      expect(isOccurrenceId(near), near).toBe(false)
      expect(OCCURRENCE_ID_RE.test(near), near).toBe(false)
    }
    expect(() => newOccurrenceId('xyz')).toThrow()
    expect(() => newJobId('0'.repeat(31))).toThrow()
  })
})

describe('the meeting check (B PR 5a-2)', () => {
  const meetingJob = () => edit(edit(pcJob(), 'check', { kind: 'new_meetings', titleWords: ['面談'] }), 'grant.routes', ['GET /item/:recordId', 'GET /minutes/:recordId/text'])

  it('reading the minutes is a power of the grant (accepted by the responsible person), never of the check alone', () => {
    expect(parsed(meetingJob()).check).toEqual({ kind: 'new_meetings', titleWords: ['面談'] })
    expect(problems(edit(meetingJob(), 'grant.routes', ['GET /item/:recordId']))).toContain('check.NEEDS_MINUTES_ROUTE')
  })

  it('title words: at most five, each one line of at most 40, no repeats', () => {
    expect(parsed(edit(meetingJob(), 'check.titleWords', [])).check).toEqual({ kind: 'new_meetings', titleWords: [] })
    for (const bad of [['a', 'b', 'c', 'd', 'e', 'f'], ['x'.repeat(41)], ['面談', '面談'], [' 面談'], ['改\n行'], [''], 'x', [1]]) {
      expect(problems(edit(meetingJob(), 'check.titleWords', bad)), JSON.stringify(bad)).toContain('check.titleWords.BAD')
    }
    expect(problems(edit(meetingJob(), 'check', { kind: 'new_meetings' }))).toContain('check.titleWords.MISSING')
  })

  it('the minutes route at a call: only for a meeting the server says the check found, and only when the grant names it', () => {
    const grant = parsed(meetingJob()).grant
    expect(jobRunRouteAllowed(grant, 'GET /minutes/:recordId/text', () => true)).toBe(true)
    expect(jobRunRouteAllowed(grant, 'GET /minutes/:recordId/text', () => false)).toBe(false)
    expect(jobRunRouteAllowed(grant, 'GET /minutes/:recordId/text')).toBe(false)
    expect(jobRunRouteAllowed({ ...grant, routes: ['GET /item/:recordId'] }, 'GET /minutes/:recordId/text', () => true)).toBe(false)
    // Never the meeting's other routes.
    expect(jobRunRouteAllowed({ ...grant, routes: [...grant.routes, 'POST /minutes/:recordId/bundle'] }, 'POST /minutes/:recordId/bundle', () => true)).toBe(false)
  })
})

describe('a deliverable place outside (owner decision 2026-11-11: connector + place, never one service\'s field)', () => {
  const PLACE = { connector: 'google', kind: 'drive_folder', ref: null }
  const placed = () => edit(pcJob(), 'grant.deliverTo', PLACE)

  it('a declared connector and kind; ref chosen when accepting (null here); only with the deliverable folder; never for the server', () => {
    expect(parsed(placed()).grant.deliverTo).toEqual(PLACE)
    // Absent: the definition is exactly what it was (its canonical text has no such key).
    expect(jobDefinitionCanonical(parsed(pcJob()))).not.toContain('deliverTo')
    expect(problems(edit(pcJob(), 'grant.deliverTo', { ...PLACE, ref: 'fake-folder-0001' }))).toContain('grant.deliverTo.ref.CHOSEN_WHEN_ACCEPTING')
    for (const bad of [{ ...PLACE, connector: 'onedrive' }, { ...PLACE, kind: 'drive_file' }, { ...PLACE, connector: 'slack' }, { ...PLACE, connector: 'toString' }]) {
      expect(problems(edit(pcJob(), 'grant.deliverTo', bad)), JSON.stringify(bad)).toContain('grant.deliverTo.UNKNOWN_PLACE')
    }
    expect(problems(edit(pcJob(), 'grant.deliverTo', { ...PLACE, extra: 1 }))).toContain('grant.deliverTo.UNKNOWN_KEY')
    expect(problems(edit(pcJob(), 'grant.deliverTo', 'google'))).toContain('grant.deliverTo.BAD')
    const noFolder = edit(edit(edit(placed(), 'grant.writes', { area: 'none' }), 'grant.tools', ['files_read', 'records']), 'grant.deliverTo', PLACE)
    expect(problems(noFolder)).toContain('grant.deliverTo.NEEDS_DELIVERABLE')
    // The server's operation: it has no deliverable folder (that needs files_write, an AI power), so no place either.
    expect(problems(edit(serverJob(), 'grant.deliverTo', PLACE))).toContain('grant.deliverTo.NEEDS_DELIVERABLE')
  })

  it('part of what the responsible person accepts', () => {
    expect(jobConsentCanonical(parsed(placed()))).not.toBe(jobConsentCanonical(parsed(pcJob())))
  })

  it('the accepted place: the version\'s connector and kind with a ref', () => {
    const of = parsed(placed()).grant.deliverTo!
    expect(parseJobAcceptedPlace({ connector: 'google', kind: 'drive_folder', ref: 'fake-folder-0001' }, of)).toEqual({ connector: 'google', kind: 'drive_folder', ref: 'fake-folder-0001' })
    for (const bad of [
      { connector: 'google', kind: 'drive_folder', ref: null }, { connector: 'google', kind: 'drive_folder', ref: '../x' }, { connector: 'google', kind: 'drive_folder', ref: '' },
      { connector: 'google', kind: 'drive_file', ref: 'f' }, { connector: 'box', kind: 'drive_folder', ref: 'f' }, { connector: 'google', kind: 'drive_folder', ref: 'f', more: 1 }, 'f', null,
    ]) expect(parseJobAcceptedPlace(bad, of), JSON.stringify(bad)).toBeNull()
  })

  it('a run reaches the place\'s own routes and tools only with a place, and never a Drive read or pick', () => {
    const with_ = parsed(placed()).grant
    const without = parsed(pcJob()).grant
    for (const route of ['GET /google/drive/status', 'POST /google/drive/put', 'GET /google/drive/puts/:putId']) {
      expect(jobRunRouteAllowed(with_, route), route).toBe(true)
      expect(jobRunRouteAllowed(without, route), route).toBe(false)
    }
    for (const route of ['POST /google/drive/read', 'GET /google/drive/files', 'POST /google/drive/picks']) expect(jobRunRouteAllowed(with_, route), route).toBe(false)
    expect(jobDeliveryTools(with_)).toEqual(['drive_picked', 'drive_put'])
    expect(jobDeliveryTools(without)).toEqual([])
  })
})

// Stage 4a (jobs.md "Event-triggered jobs"): schema 2 is a watched record's change, and only that.
describe('an event trigger (schema 2)', () => {
  const eventJob = (trigger: Record<string, unknown> = {}): Record<string, unknown> => ({
    ...serverJob(), schema: 2, name: '次のやること',
    trigger: { kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord: 'task-0123456789abcdef', followMadeTask: true, ...trigger },
  })

  it('a watched record, a state of the type, the responsible person as assignee — each required, with codes only', () => {
    expect(parsed(eventJob()).trigger).toEqual({ kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord: 'task-0123456789abcdef', followMadeTask: true })
    const noTarget = { ...(eventJob().trigger as Record<string, unknown>) }
    delete noTarget.startRecord
    expect(problems({ ...eventJob(), trigger: noTarget })).toEqual(['trigger.startRecord.REQUIRED'])
    expect(problems(eventJob({ startRecord: 'meeting-0123456789abcdef' }))).toEqual(['trigger.startRecord.BAD'])
    expect(problems(eventJob({ to: 'preparing' }))).toEqual(['trigger.to.BAD'])
    expect(problems(eventJob({ type: 'meeting' }))).toContain('trigger.type.BAD')
    expect(problems(eventJob({ event: 'created' }))).toEqual(['trigger.event.BAD'])
    expect(problems(eventJob({ assignee: 'anyone' }))).toEqual(['trigger.assignee.BAD'])
    expect(problems(eventJob({ from: 'done' }))).toEqual(['trigger.from.BAD'])
    expect(problems(eventJob({ followMadeTask: 'yes' }))).toEqual(['trigger.followMadeTask.BAD'])
    expect(problems(eventJob({ title: '完了' }))).toEqual(['trigger.UNKNOWN_KEY'])
  })

  it('schema 1 takes no record trigger, schema 2 no time; an event runs the server operation only (4a)', () => {
    expect(problems({ ...serverJob(), trigger: eventJob().trigger })).toEqual(['trigger.every.BAD'])
    expect(problems({ ...eventJob(), trigger: serverJob().trigger })).toEqual(['trigger.kind.BAD'])
    expect(problems({ ...pcJob(), schema: 2, trigger: eventJob().trigger })).toEqual(['trigger.EVENT_SERVER_ONLY'])
  })

  it('what is never an event, and what the trigger watches for', () => {
    const row = { origin: null, runId: null, actorKind: 'human' }
    expect(ledgerRowIsEvent(row)).toBe(true)
    expect(ledgerRowIsEvent({ ...row, actorKind: 'ai' })).toBe(true)
    expect(ledgerRowIsEvent({ ...row, origin: 'migration' })).toBe(false)
    expect(ledgerRowIsEvent({ ...row, origin: 'system' })).toBe(false)
    expect(ledgerRowIsEvent({ ...row, actorKind: 'ai', runId: 'run-1' })).toBe(false)
    expect(ledgerRowIsEvent({ ...row, actorKind: 'external' })).toBe(false)
    const t = parsed(eventJob({ from: 'todo' })).trigger as JobRecordTrigger
    expect(triggerMatches(t, { type: 'task', fromState: 'todo', toState: 'done' })).toBe(true)
    expect(triggerMatches(t, { type: 'task', fromState: 'review', toState: 'done' })).toBe(false)
    expect(triggerMatches(t, { type: 'task', fromState: 'done', toState: 'done' })).toBe(false)
    expect(triggerMatches(t, { type: 'meeting', fromState: 'todo', toState: 'done' })).toBe(false)
    expect(triggerMatches(t, { type: 'task', fromState: 'todo', toState: 'cancelled' })).toBe(false)
  })
})

describe('an event run by the PC AI (schema 3, stage 4b-1, owner memo 「段4b 設計メモ」 D2 / D3)', () => {
  const trigger = { kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord: 'task-0123456789abcdef', followMadeTask: true }
  const eventPcJob = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    ...pcJob(), schema: 3, trigger, check: { kind: 'source_record', doneMark: 'file_linked' }, ...overrides,
  })

  it('a record trigger, a procedure on the PC and the source-record check with its done mark — each required', () => {
    const d = parsed(eventPcJob())
    expect(d.check).toEqual({ kind: 'source_record', doneMark: 'file_linked' })
    expect(parsed(eventPcJob({ check: { kind: 'source_record', doneMark: 'none' } })).check).toEqual({ kind: 'source_record', doneMark: 'none' })
    expect(problems(eventPcJob({ check: { kind: 'source_record', doneMark: 'drive_file' } }))).toEqual(['check.doneMark.BAD'])
    expect(problems(eventPcJob({ check: { kind: 'source_record' } }))).toEqual(['check.doneMark.MISSING'])
    // Schema 3 is an event's only: a time of day is refused.
    expect(problems(eventPcJob({ trigger: pcJob().trigger }))).toEqual(['trigger.kind.BAD'])
    // The PC's AI only (the server's operation is schema 2's), and the source-record check only.
    expect(problems({ ...serverJob(), schema: 3, trigger, check: { kind: 'source_record', doneMark: 'none' } })).toContain('run.EVENT_PC_ONLY')
    expect(problems(eventPcJob({ check: pcJob().check }))).toEqual(['check.EVENT_NEEDS_SOURCE_RECORD'])
    // The source-record check is schema 3's alone: a time job (schema 1) or a server event job (schema 2) never takes it.
    expect(problems({ ...pcJob(), check: { kind: 'source_record', doneMark: 'none' } })).toEqual(['check.SOURCE_RECORD_EVENTS_ONLY'])
    expect(problems({ ...pcJob(), schema: 2, trigger, check: { kind: 'source_record', doneMark: 'none' } })).toContain('check.SOURCE_RECORD_EVENTS_ONLY')    // An event run must finish with its one やること (never 'nothing'): a grant without `task` could only run out its time.
    const g = (eventPcJob().grant as Record<string, unknown>)
    expect(problems(eventPcJob({ grant: { ...g, creates: [] } }))).toEqual(['grant.creates.EVENT_NEEDS_TASK'])
  })

  it('what the responsible person accepts includes the trigger and the check (its done mark); schema 2 and 1 unchanged', () => {
    const base = parsed(eventPcJob())
    const consent = jobConsentCanonical(base)
    expect(jobConsentCanonical(parsed(eventPcJob({ check: { kind: 'source_record', doneMark: 'none' } })))).not.toBe(consent)
    expect(jobConsentCanonical(parsed(eventPcJob({ trigger: { ...trigger, to: 'review' } })))).not.toBe(consent)
    expect(jobConsentCanonical(parsed(eventPcJob({ name: '別の名前' })))).toBe(consent)
    // Schema 2's consent is byte for byte what 4a stored (no `check` in it).
    const server2 = parsed({ ...serverJob(), schema: 2, trigger })
    expect(JSON.parse(jobConsentCanonical(server2))).not.toHaveProperty('check')
    expect(JSON.parse(jobConsentCanonical(parsed(pcJob())))).not.toHaveProperty('check')
  })
})

describe('a member’s proposal (schema 4, jobs.md "Member proposals")', () => {
  const proposed = () => ({ ...pcJob(), schema: 4, origin: 'member_proposal' })
  it('schema 1’s content with its mark: parsed, the mark kept; without it, with another value, or on another schema: refused', () => {
    expect(parsed(proposed())).toMatchObject({ schema: 4, origin: 'member_proposal' })
    expect(problems({ ...pcJob(), schema: 4 })).toContain('definition.origin.MISSING')
    expect(problems({ ...proposed(), origin: 'admin' })).toContain('origin.BAD')
    expect(problems({ ...pcJob(), origin: 'member_proposal' })).toContain('definition.UNKNOWN_KEY')
    expect(problems({ ...serverJob(), schema: 3, origin: 'member_proposal' })).toContain('definition.UNKNOWN_KEY')
  })
  it('only a time and a Skill on the PC: never the server’s operation, never an event', () => {
    expect(problems({ ...serverJob(), schema: 4, origin: 'member_proposal' })).toContain('run.PROPOSAL_PC_ONLY')
    expect(problems({ ...proposed(), trigger: { kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord: 'task-0000000000000001', followMadeTask: false } })).not.toEqual([])
  })
  it('the consent is schema 1’s (the mark is not part of what the responsible person accepts)', () => {
    expect(jobConsentCanonical(parsed(proposed()))).toBe(jobConsentCanonical(parsed(pcJob())))
  })
})

describe('クラウドで動かせる仕事（版6、クラウド実行 Level 1）', () => {
  const cloud = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    schema: 6, name: '商談の確認', actingUser: 'u-sales',
    trigger: { every: 'day', at: '18:00', businessDaysOnly: true },
    check: { kind: 'new_meetings', titleWords: ['商談'] },
    run: { kind: 'procedure', procedure: { source: 'shelf_skill', item: 'item1', skill: 'meeting-points', fingerprint: 'd'.repeat(64) } },
    placement: 'cloud', subscription: 'member',
    missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
    grant: { tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 15, runsPerDay: 1 } },
    ...over,
  })
  const grant = (over: Record<string, unknown>) => ({ ...(cloud().grant as object), ...over })

  it('最初の形だけが通る：時刻・新しい会議・棚の Skill・本人の契約・本人だけのやること1つ', () => {
    expect(parsed(cloud())).toMatchObject({ schema: 6, placement: 'cloud', subscription: 'member' })
  })

  it('だれの契約かは必ず書き、本人の契約だけ（会社の契約はまだ開けていない）', () => {
    const without = cloud()
    delete without.subscription
    expect(problems(without)).toContain('definition.subscription.MISSING')
    expect(problems(cloud({ subscription: 'company' }))).toContain('subscription.BAD')
    // Only schema 6 carries it.
    expect(problems({ ...pcJob(), subscription: 'member' })).toContain('definition.UNKNOWN_KEY')
  })

  it('動く場所は明示した cloud だけ。予約の b・c は使わず、ほかの版は cloud にできない', () => {
    expect(problems(cloud({ placement: 'a' }))).toContain('placement.CLOUD_SCHEMA_RUNS_IN_CLOUD')
    expect(problems(cloud({ placement: 'b' }))).toContain('placement.BAD')
    expect(problems({ ...pcJob(), placement: 'cloud' })).toContain('placement.PROCEDURE_RUNS_ON_PC')
    expect(problems({ ...serverJob(), placement: 'cloud' })).toContain('placement.OPERATION_RUNS_ON_SERVER')
  })

  it('PC に頼るもの・外へ出すもの・ほかの道具や操作・代わりの手順は断る', () => {
    const refused: Array<[Record<string, unknown>, string]> = [
      [{ check: { kind: 'new_files', path: '営業部' }, grant: grant({ tools: ['records', 'files_read'], reads: { paths: ['営業部'], calls: [] } }) }, 'check.CLOUD_NEW_MEETINGS_ONLY'],
      [{ grant: grant({ tools: ['records', 'files_read'], reads: { paths: ['営業部'], calls: [] } }) }, 'grant.reads.CLOUD_NONE'],
      [{ grant: grant({ tools: ['records', 'files_write'], writes: { area: 'deliverable', place: '営業部', folder: 'notes' } }) }, 'grant.writes.CLOUD_NONE'],
      [{ grant: grant({ tools: ['records', 'outbound_draft'], routes: ['GET /minutes/:recordId/text', 'POST /outbound'], outbound: 'draft_only' }) }, 'grant.outbound.CLOUD_NONE'],
      [{ grant: grant({ routes: ['GET /minutes/:recordId/text', 'GET /item/:recordId'] }) }, 'grant.routes.CLOUD_MINUTES_ONLY'],
      [{ grant: grant({ tools: ['records', 'approvals'] }) }, 'grant.tools.CLOUD_RECORDS_ONLY'],
      [{ run: { kind: 'procedure', procedure: { source: 'company_skill', skill: 'meeting-points', fingerprint: FP } } }, 'run.CLOUD_SHELF_SKILL_ONLY'],
      [{ trigger: { kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord: 'task-0000000000000001', followMadeTask: false } }, 'trigger.every.BAD'],
    ]
    for (const [over, code] of refused) expect(problems(cloud(over)), code).toContain(code)
    // A tool an unattended run may never have (a browser's, a plugin's) is not even in the vocabulary.
    expect(problems(cloud({ grant: grant({ tools: ['records', 'plugin_operations'] }) }))).toContain('grant.tools.BAD')
  })

  it('夜だけ動くので、回の期限は1日以上（短いと夜を迎えずに切れる）', () => {
    expect(problems(cloud({ missed: { policy: 'latest_only', expiresAfterMinutes: 720 } }))).toContain('missed.CLOUD_EXPIRES_BEFORE_A_NIGHT')
    expect(parsed(cloud({ missed: { policy: 'skip', expiresAfterMinutes: 1440 } }))).toMatchObject({ schema: 6 })
  })

  it('受け取る中身：動く場所・だれの契約・読む会議（確かめの言葉）が変われば受け取り直し。名前・時刻では変わらない', () => {
    const base = jobConsentCanonical(parsed(cloud()))
    expect(jobConsentCanonical(parsed(cloud({ check: { kind: 'new_meetings', titleWords: [] } })))).not.toBe(base)
    expect(jobConsentCanonical(parsed(cloud({ name: '別の名前', trigger: { every: 'day', at: '19:00', businessDaysOnly: true } })))).toBe(base)
    // The same Skill on the PC (schema 1) is another consent: moving a job between the PC and the cloud asks again.
    const onPc = { ...cloud(), schema: 1, placement: 'a' } as Record<string, unknown>
    delete onPc.subscription
    expect(jobConsentCanonical(parsed(onPc))).not.toBe(base)
  })
})

describe('the deliverable folder\'s name (owner decision 2026-11-23: the department folder rule, for every job)', () => {
  const withFolder = (base: Record<string, unknown>, folder: unknown) => edit(base, 'grant.writes.folder', folder)
  const eventPcJob = (): Record<string, unknown> => ({
    ...pcJob(), schema: 3, check: { kind: 'source_record', doneMark: 'none' },
    trigger: { kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord: 'task-0123456789abcdef', followMadeTask: true },
  })

  it('a Japanese name (or any department folder name) is taken as given, for a time job and an event job alike', () => {
    for (const base of [pcJob(), eventPcJob()]) {
      for (const folder of ['面談報告書', '提案書_A社', 'Reports', '2026年度.報告', 'ひらがな-カタカナ', 'reports']) {
        expect(parsed(withFolder(base, folder)).grant.writes).toEqual({ area: 'deliverable', place: '支援', folder })
      }
    }
  })

  it('one plain folder name only: never a path, a hidden or dot name, a space, a control or invisible character, another width, NFD or too long', () => {
    const refused = [
      '', '.', '..', '.personal', '.git', '面談/報告', '../人事部', '面談\\報告', '面談 報告', ' 面談', '面談\n', '面談\u0000',
      'a​b', '面談‮', '﻿面談', 'ＲＥＰＯＲＴＳ', '．ｐｅｒｓｏｎａｌ', 'ﾚﾎﾟｰﾄ', '-reports', '報告:1', '報告*',
      'ガイド'.normalize('NFD'), '報'.repeat(61), 1, null,
    ]
    for (const folder of refused) expect(problems(withFolder(pcJob(), folder)), JSON.stringify(folder)).toEqual(['grant.writes.folder.BAD'])
    // At the limit it is taken (the step folders' `DELIVERABLE_FOLDER_MAX`, which the app's write guard holds too).
    expect(parsed(withFolder(pcJob(), '報'.repeat(60))).grant.writes).toMatchObject({ folder: '報'.repeat(60) })
  })

  it('the consent changes with the folder: a version naming another folder asks the responsible person again', () => {
    expect(jobConsentCanonical(parsed(withFolder(pcJob(), '面談報告書')))).not.toBe(jobConsentCanonical(parsed(pcJob())))
  })
})

describe('a job that makes a business plugin\'s record (schema 7, きっかけ ③a)', () => {
  const recordJob = (run: Record<string, unknown> = {}, rest: Record<string, unknown> = {}): Record<string, unknown> => ({
    schema: 7, name: '週次の報告の枠', actingUser: 'u-sales',
    trigger: { every: 'week', weekday: 'mon', at: '09:00', businessDaysBefore: 0 },
    check: { kind: 'none' },
    run: { kind: 'operation', operation: 'create_record', type: 'weekly_report', folder: '営業部/週報', title: '週次の報告', dueBusinessDays: 2, ...run },
    placement: 'e',
    missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
    grant: { tools: [], creates: ['weekly_report'], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 5, runsPerDay: 1 } },
    ...rest,
  })
  const problems = (d: Record<string, unknown>) => { const r = parseJobDefinition(d); return r.ok ? [] : r.problems }

  it('parses: a time job on the server, its one type the grant\'s only creation, its folder a place the responsible person must read', () => {
    const r = parseJobDefinition(recordJob())
    expect(r.ok).toBe(true)
    if (r.ok) expect(jobDefinitionPaths(r.definition)).toContain('営業部/週報')
  })

  it('makes no やること, and nothing but its own type', () => {
    expect(problems(recordJob({ type: 'task' }))).toContain('run.type.BAD')
    expect(problems(recordJob({}, { grant: { ...(recordJob().grant as object), creates: ['task'] } }))).not.toEqual([])
    expect(problems(recordJob({}, { grant: { ...(recordJob().grant as object), creates: ['weekly_report', 'task'] } }))).not.toEqual([])
    expect(problems(recordJob({ type: 'other_kind' }))).not.toEqual([])
  })

  it('at a time only, on the server, with no AI power and nowhere outside', () => {
    expect(problems(recordJob({}, { trigger: { kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord: 'task-0123456789abcdef', followMadeTask: false } }))).not.toEqual([])
    expect(problems(recordJob({}, { placement: 'a' }))).not.toEqual([])
    expect(problems(recordJob({}, { grant: { ...(recordJob().grant as object), tools: ['records'] } }))).not.toEqual([])
  })

  it('its folder is a department\'s folder or one inside it, never .personal, the root or outside', () => {
    for (const folder of ['', '/', '営業部/.personal/x', '../外', '.backups', 'a\\b']) expect(problems(recordJob({ folder }))).toContain('run.folder.BAD')
    expect(problems(recordJob({ folder: '営業部' }))).toEqual([])
  })

  it('its type must take the responsible person as assignee (and a due when one is set), as a person would set them', () => {
    const person = { label: '担当', kind: 'person', source: 'server' } as const
    const date = { label: '期限', kind: 'date', source: 'server' } as const
    const fields = (f: Record<string, unknown>) => ({ fields: f }) as unknown as Parameters<typeof jobRecordTypeProblem>[0]
    expect(jobRecordTypeProblem(fields({ assignee: person, due: date }), { dueBusinessDays: 2 })).toBeNull()
    expect(jobRecordTypeProblem(fields({ assignee: person }), { dueBusinessDays: null })).toBeNull()
    expect(jobRecordTypeProblem(fields({ assignee: person }), { dueBusinessDays: 0 })).toBe('run.type.NO_DUE')
    expect(jobRecordTypeProblem(fields({}), { dueBusinessDays: null })).toBe('run.type.NO_ASSIGNEE')
    for (const odd of [{ ...person, kind: 'text' }, { ...person, source: 'file' }, { ...person, onCreate: true }]) {
      expect(jobRecordTypeProblem(fields({ assignee: odd, due: date }), { dueBusinessDays: null })).toBe('run.type.NO_ASSIGNEE')
    }
    expect(jobRecordTypeProblem(fields({ assignee: person, due: { ...date, kind: 'text' } }), { dueBusinessDays: 1 })).toBe('run.type.NO_DUE')
    // Inherited names never count.
    expect(jobRecordTypeProblem(fields(Object.create({ assignee: person })), { dueBusinessDays: null })).toBe('run.type.NO_ASSIGNEE')
  })

  it('a create_task job stays as it was in every earlier schema, and a schema-7 run is no create_task', () => {
    expect(problems(recordJob({ operation: 'create_task' }))).not.toEqual([])
    expect(problems({ ...recordJob(), schema: 1 })).not.toEqual([])
  })
})
