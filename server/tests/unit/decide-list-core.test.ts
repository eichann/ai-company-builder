/**
 * 「決めること」's one rule (shared/core/decide-list.ts; design 「新しい受け箱 A と B」 第2版 A-2, B-1, B-2):
 *
 * - each phase-1 kind from the core types' own states and turn, first match wins;
 * - 「確かめてください」 is ③ even for the requester who reviews, never ⑦;
 * - waiting for their reply is never a decision;
 * - ⑦ from the same record only: the AI handing over (draft_ready), a person giving it back (from_person), the AI's
 *   run stopped for a person (stopped); gone once the member writes anything after it (in person, through their AI
 *   at their request, or by their delegate), not when someone else does; a stop stays until the run or the record
 *   leaves it; a return older than the rows read is not shown;
 * - the return key is the entry's version or the run's generation, so a newer return is a new key.
 *
 * Each guard mutation-checked (remove it → a test here fails).
 */
import { describe, expect, it } from 'vitest'
import { coreTypeDefinitions } from '../../../shared/core/core-types'
import { madeBySelf } from '../../../shared/core/record-origin'
import { comeBackOf, decisionKindOf, needsOlderRows, type DecideFacts, type TurnEntry } from '../../../shared/core/decide-list'
import { parseTypeFile, type TypeDefinition } from '../../../shared/core/record-types'

/** A business plugin's work type (not a core type): a person's turns, the AI's preparation, a proposal state and done. */
const DEAL_TASK = `---
label: 商談のやること
version: 1
storage: server
implements: [request]
fields:
  requested_by: { label: 始めた人, kind: person, source: server }
  assignee:     { label: 担当, kind: person, source: server }
  next_actor:   { label: 次に動く人, kind: person, source: server }
  waiting_on:   { label: 待っているもの, kind: text, source: server }
  due:          { label: 期限, kind: date, source: server }
states: [idea, preparing, open, waiting, done]
initial: open
final: [done]
proposal_states: [idea]
actions:
  draft: { label: 用意する, from: [preparing], to: open, who: [ai] }
  wait:  { label: 待つ, from: [open], to: waiting, who: [assignee] }
  close: { label: 終える, from: [open, waiting], to: done, who: [assignee] }
---
`
const dealTask = (() => {
  const r = parseTypeFile('deal_task', DEAL_TASK)
  if (!r.ok) throw new Error(r.errors.join())
  return r.definition
})()
const DEFS = new Map<string, TypeDefinition>([...coreTypeDefinitions().map(d => [d.name, d] as const), ['deal_task', dealTask]])
const def = (type: string) => DEFS.get(type)!
const ME = 'u-me'
const BOB = 'u-bob'
const AT = '2026-12-01T00:00:00.000Z'

function facts(type: string, state: string | null, fields: DecideFacts['fields'], more: Partial<DecideFacts> = {}): DecideFacts {
  return { me: ME, type, def: def(type), state, fields, updatedAt: AT, ...more }
}

let n = 0
function entry(version: number, over: Partial<TurnEntry> & Pick<TurnEntry, 'turnChanges'>): TurnEntry {
  n++
  return {
    version, action: 'x', fromState: null, toState: null, actorId: BOB, actorKind: 'human', askedBy: null, onBehalfOf: null,
    at: `2026-12-01T00:00:${String(n % 60).padStart(2, '0')}.000Z`, ...over,
  }
}

/** A task the AI prepared and handed to ME at version 3. */
function preparedTask(more: TurnEntry[] = []): DecideFacts {
  return facts('task', 'todo', { assignee: ME, requested_by: BOB }, {
    recentEntries: [
      entry(1, { action: 'create', toState: 'preparing', turnChanges: [{ field: 'state', before: null, after: 'preparing' }, { field: 'assignee', before: null, after: ME }] }),
      entry(2, { action: 'set_tags', actorKind: 'ai', actorId: ME, turnChanges: [] }),
      entry(3, { action: 'finish_prep', fromState: 'preparing', toState: 'todo', actorKind: 'ai', actorId: ME, turnChanges: [{ field: 'state', before: 'preparing', after: 'todo' }] }),
      ...more,
    ],
  })
}

describe('decisionKindOf: the phase-1 kinds', () => {
  it('④ an approval: pending for its approver; sent back for its requester', () => {
    expect(decisionKindOf(facts('approval', 'pending', { assignee: ME, next_actor: ME }))).toMatchObject({ kind: 'approval' })
    expect(decisionKindOf(facts('approval', 'pending', { assignee: ME, next_actor: ME }))?.detail).toBeUndefined()
    expect(decisionKindOf(facts('approval', 'sent_back', { assignee: BOB, next_actor: ME }))).toMatchObject({ kind: 'approval', detail: 'sent_back' })
    expect(decisionKindOf(facts('approval', 'pending', { assignee: BOB, next_actor: BOB }))).toBeNull()
    expect(decisionKindOf(facts('approval', 'approved', { assignee: ME, next_actor: ME }))).toBeNull()
  })

  it('② an interaction: unsure for its assignee; unclaimed for the department only when the server says so', () => {
    expect(decisionKindOf(facts('interaction', 'unsure', { assignee: ME }))).toMatchObject({ kind: 'unsorted' })
    expect(decisionKindOf(facts('interaction', 'unsure', { assignee: BOB }))).toBeNull()
    expect(decisionKindOf(facts('interaction', 'unclaimed', {}, { department: true }))).toMatchObject({ kind: 'unsorted', detail: 'department' })
    expect(decisionKindOf(facts('interaction', 'unclaimed', {}))).toBeNull()
    // Received is the AI's turn: nobody's decision.
    expect(decisionKindOf(facts('interaction', 'received', { assignee: ME }))).toBeNull()
  })

  it('① a reply request in the member\'s turn; not while waiting for their reply, not in the AI\'s turn', () => {
    expect(decisionKindOf(facts('reply_request', 'open', { assignee: ME }))).toMatchObject({ kind: 'reply_needed' })
    expect(decisionKindOf(facts('reply_request', 'waiting_reply', { assignee: ME }))).toBeNull()
    expect(decisionKindOf(facts('reply_request', 'preparing', { assignee: ME }))).toBeNull()
    expect(decisionKindOf(facts('reply_request', 'open', { assignee: BOB }))).toBeNull()
  })

  it('③ waiting for the member to accept; a task to review — also when the requester is the reviewer', () => {
    expect(decisionKindOf(facts('task', 'awaiting_acceptance', { assignee: ME, requested_by: BOB }))).toMatchObject({ kind: 'asked' })
    const review = facts('task', 'review', { assignee: BOB, requested_by: ME, reviewer: ME, next_actor: ME }, {
      recentEntries: [entry(4, { action: 'request_review', fromState: 'in_progress', toState: 'review', turnChanges: [{ field: 'state', before: 'in_progress', after: 'review' }, { field: 'next_actor', before: null, after: ME }] })],
    })
    // Without the review rule this would be 「人から戻ってきた」 (from BOB to ME, not written by ME).
    expect(decisionKindOf(review)).toMatchObject({ kind: 'asked', detail: 'review' })
    expect(comeBackOf(review)).toMatchObject({ back: 'from_person' })
  })

  it('a task waiting for their reply is never a decision (it is 「待っている」)', () => {
    expect(decisionKindOf(facts('task', 'waiting', { assignee: ME }))).toBeNull()
    // …nor a minutes review with proposals, nor a return from before the wait (Codex review of slice 2).
    expect(decisionKindOf(facts('task', 'waiting', { assignee: ME, task_kind: 'minutes_review' }, { openProposals: 3 }))).toBeNull()
    const waited = preparedTask([entry(4, { action: 'wait', fromState: 'todo', toState: 'waiting', actorKind: 'ai', actorId: ME, turnChanges: [{ field: 'state', before: 'todo', after: 'waiting' }] })])
    expect(decisionKindOf({ ...waited, state: 'waiting' })).toBeNull()
    expect(decisionKindOf(facts('reply_request', 'waiting_reply', { assignee: ME }))).toBeNull()
  })

  it('⑤ the minutes review task only with open proposals; none → an ordinary to-do', () => {
    const fields = { assignee: ME, task_kind: 'minutes_review' }
    expect(decisionKindOf(facts('task', 'todo', fields, { openProposals: 2 }))).toMatchObject({ kind: 'minutes_proposals' })
    expect(decisionKindOf(facts('task', 'todo', fields, { openProposals: 0 }))).toBeNull()
    expect(decisionKindOf(facts('task', 'todo', { assignee: ME }, { openProposals: 2 }))).toBeNull()
  })

  it('an ordinary to-do of the member is no decision; final states and proposals are nothing', () => {
    expect(decisionKindOf(facts('task', 'todo', { assignee: ME }))).toBeNull()
    expect(decisionKindOf(facts('task', 'done', { assignee: ME }))).toBeNull()
    expect(decisionKindOf(facts('task', 'proposed', { assignee: ME }, { openProposals: 1 }))).toBeNull()
  })

  it('頼まれごと (`handed`) comes last: every other kind wins, and waiting for a reply or another\'s turn is still nothing', () => {
    expect(decisionKindOf(facts('task', 'todo', { assignee: ME }, { handed: true }))).toMatchObject({ kind: 'asked', detail: 'handed' })
    expect(decisionKindOf(facts('task', 'todo', { assignee: ME }, { handed: false }))).toBeNull()
    expect(decisionKindOf({ ...preparedTask(), handed: true })).toMatchObject({ kind: 'came_back', back: 'draft_ready' })
    expect(decisionKindOf(facts('task', 'awaiting_acceptance', { assignee: ME }, { handed: true }))?.detail).toBeUndefined()
    expect(decisionKindOf(facts('task', 'waiting', { assignee: ME }, { handed: true }))).toBeNull()
    expect(decisionKindOf(facts('task', 'todo', { assignee: BOB }, { handed: true }))).toBeNull()
  })

  it('who made a task: a record without an origin entry goes by who asked', () => {
    expect(madeBySelf(null, ME, [ME])).toBe(true)
    expect(madeBySelf(null, BOB, [ME])).toBe(false)
    expect(madeBySelf(null, null, [ME])).toBe(false)
  })

  it('the time is when the turn came to the member, else the record\'s last change', () => {
    const f = preparedTask()
    expect(decisionKindOf(facts('task', 'awaiting_acceptance', { assignee: ME }))?.at).toBe(AT)
    const v = decisionKindOf(f)!
    expect(v.at).toBe(f.recentEntries!.find(e => e.version === 3)!.at)
  })
})

describe('⑦ came back (comeBackOf), from the same record only', () => {
  it('draft_ready: the AI handed it over out of its turn', () => {
    expect(decisionKindOf(preparedTask())).toMatchObject({ kind: 'came_back', back: 'draft_ready', returnKey: 'v:3' })
  })

  it('from_person: someone gave it back (受けられない to the requester)', () => {
    const f = facts('task', 'declined', { assignee: BOB, requested_by: ME, next_actor: ME }, {
      recentEntries: [entry(5, { action: 'decline', fromState: 'todo', toState: 'declined', turnChanges: [{ field: 'state', before: 'todo', after: 'declined' }, { field: 'next_actor', before: null, after: ME }] })],
    })
    expect(decisionKindOf(f)).toMatchObject({ kind: 'came_back', back: 'from_person', returnKey: 'v:5' })
  })

  it('a fresh task someone made for the member is not 「戻ってきた」 (nobody held it before)', () => {
    const f = facts('task', 'todo', { assignee: ME }, {
      recentEntries: [entry(1, { action: 'create', toState: 'todo', turnChanges: [{ field: 'state', before: null, after: 'todo' }, { field: 'assignee', before: null, after: ME }] })],
    })
    expect(comeBackOf(f)).toBeNull()
  })

  it('the requester taking it over from the AI is no 「案ができた」 (only the AI hands a draft over)', () => {
    const f = facts('task', 'todo', { assignee: ME, requested_by: BOB }, {
      recentEntries: [entry(2, { action: 'take_over', fromState: 'preparing', toState: 'todo', actorId: BOB, turnChanges: [{ field: 'state', before: 'preparing', after: 'todo' }] })],
    })
    expect(comeBackOf(f)).toBeNull()
  })

  it('the member giving it to themselves is no 「人から戻ってきた」', () => {
    const f = facts('task', 'todo', { assignee: ME, requested_by: ME }, {
      recentEntries: [entry(4, { action: 'assign', actorId: ME, turnChanges: [{ field: 'assignee', before: BOB, after: ME }] })],
    })
    expect(comeBackOf(f)).toBeNull()
    expect(comeBackOf({ ...f, recentEntries: [{ ...f.recentEntries![0], actorId: BOB }] })).toMatchObject({ back: 'from_person' })
  })

  it('the member taking it themselves is no return', () => {
    const f = facts('task', 'todo', { assignee: ME }, {
      recentEntries: [entry(2, { action: 'take_over', fromState: 'preparing', toState: 'todo', actorId: ME, turnChanges: [{ field: 'state', before: 'preparing', after: 'todo' }] })],
    })
    expect(comeBackOf(f)).toBeNull()
  })

  it('her own press afterwards (any action, a tag too) takes it out', () => {
    expect(comeBackOf(preparedTask([entry(4, { action: 'set_tags', actorId: ME, turnChanges: [] })]))).toBeNull()
  })

  it('her AI asked by her, and her delegate on her behalf, count as hers', () => {
    expect(comeBackOf(preparedTask([entry(4, { action: 'set_tags', actorKind: 'ai', actorId: ME, askedBy: ME, turnChanges: [] })]))).toBeNull()
    expect(comeBackOf(preparedTask([entry(4, { action: 'set_tags', actorId: 'u-delegate', onBehalfOf: ME, turnChanges: [] })]))).toBeNull()
  })

  it('someone else\'s write, or her AI on its own, does not take it out', () => {
    expect(comeBackOf(preparedTask([entry(4, { action: 'set_tags', actorId: BOB, turnChanges: [] })]))).toMatchObject({ back: 'draft_ready', returnKey: 'v:3' })
    expect(comeBackOf(preparedTask([entry(4, { action: 'set_tags', actorKind: 'ai', actorId: ME, turnChanges: [] })]))).toMatchObject({ back: 'draft_ready' })
  })

  it('the turn leaving her takes it out', () => {
    const f = preparedTask([entry(4, { action: 'assign', actorId: BOB, turnChanges: [{ field: 'assignee', before: ME, after: BOB }] })])
    expect(comeBackOf({ ...f, fields: { assignee: BOB, requested_by: BOB } })).toBeNull()
  })

  it('a newer hand-over is a new return key', () => {
    const f = preparedTask([
      entry(4, { action: 'set_tags', actorId: ME, turnChanges: [] }),
      entry(5, { action: 'assign', actorId: BOB, turnChanges: [{ field: 'assignee', before: ME, after: BOB }] }),
      entry(6, { action: 'assign', actorId: BOB, turnChanges: [{ field: 'assignee', before: BOB, after: ME }] }),
    ])
    expect(comeBackOf(f)).toMatchObject({ back: 'from_person', returnKey: 'v:6' })
  })

  it('a return older than the rows read is not shown', () => {
    const f = facts('task', 'todo', { assignee: ME }, { recentEntries: [entry(60, { action: 'set_tags', actorId: BOB, turnChanges: [] })] })
    expect(comeBackOf(f)).toBeNull()
  })

  it('entries in any order are read newest first', () => {
    const f = preparedTask()
    expect(comeBackOf({ ...f, recentEntries: [...f.recentEntries!].reverse() })).toMatchObject({ returnKey: 'v:3' })
  })
})

describe('the delegate (代わりの人)', () => {
  const ABSENT = 'u-absent'
  /** A task handed back to ABSENT by BOB; ME covers ABSENT today. */
  const covered = (more: TurnEntry[] = []) => facts('task', 'declined', { assignee: BOB, requested_by: ABSENT, next_actor: ABSENT }, {
    actingFor: ABSENT,
    recentEntries: [entry(5, { action: 'decline', fromState: 'todo', toState: 'declined', turnChanges: [{ field: 'state', before: 'todo', after: 'declined' }, { field: 'next_actor', before: null, after: ABSENT }] }), ...more],
  })

  it('the absent member\'s turn is the delegate\'s item while they cover; not without actingFor', () => {
    expect(decisionKindOf(covered())).toMatchObject({ kind: 'came_back', back: 'from_person', returnKey: 'v:5' })
    expect(decisionKindOf({ ...covered(), actingFor: null })).toBeNull()
    expect(decisionKindOf(facts('task', 'awaiting_acceptance', { assignee: ABSENT }, { actingFor: ABSENT }))).toMatchObject({ kind: 'asked' })
  })

  it('a write by the delegate (in person) or by the absent member deals with it; someone else\'s does not', () => {
    expect(comeBackOf(covered([entry(6, { action: 'set_tags', actorId: ME, turnChanges: [] })]))).toBeNull()
    expect(comeBackOf(covered([entry(6, { action: 'set_tags', actorId: ABSENT, turnChanges: [] })]))).toBeNull()
    expect(comeBackOf(covered([entry(6, { action: 'set_tags', actorId: 'u-other', onBehalfOf: ABSENT, turnChanges: [] })]))).toBeNull()
    expect(comeBackOf(covered([entry(6, { action: 'set_tags', actorId: BOB, turnChanges: [] })]))).toMatchObject({ back: 'from_person' })
  })
})

describe('⑦ stopped', () => {
  const run = (state: string, generation = 1) => ({ id: 'run-1', state, generation, updatedAt: '2026-12-01T05:00:00.000Z' })

  it('the member\'s open run waits for a person while the record is in the AI\'s turn', () => {
    const f = facts('task', 'preparing', { assignee: ME }, { runs: [run('waiting_person', 2)] })
    expect(decisionKindOf(f)).toMatchObject({ kind: 'came_back', back: 'stopped', returnKey: 'run:run-1:2', at: '2026-12-01T05:00:00.000Z' })
    expect(comeBackOf(facts('task', 'preparing', { assignee: ME }, { runs: [run('waiting_setup')] }))).toMatchObject({ back: 'stopped' })
    expect(comeBackOf(facts('task', 'preparing', { assignee: ME }, { runs: [run('waiting_reconcile')] }))).toMatchObject({ back: 'stopped' })
  })

  it('pressing something on the record leaves it stopped (a tag is no retry)', () => {
    const f = facts('task', 'preparing', { assignee: ME }, {
      runs: [run('waiting_person')], recentEntries: [entry(4, { action: 'set_tags', actorId: ME, turnChanges: [] })],
    })
    expect(comeBackOf(f)).toMatchObject({ back: 'stopped' })
  })

  it('a retry (the run open again), or the record leaving the AI\'s turn, clears it', () => {
    expect(comeBackOf(facts('task', 'preparing', { assignee: ME }, { runs: [run('open')] }))).toBeNull()
    expect(comeBackOf(facts('task', 'todo', { assignee: ME }, { runs: [run('waiting_person')] }))).toBeNull()
    expect(comeBackOf(facts('task', 'cancelled', { assignee: ME }, { runs: [run('waiting_person')] }))).toBeNull()
  })

  it('stopped again after もう一度 is a new key (the generation)', () => {
    expect(comeBackOf(facts('task', 'preparing', { assignee: ME }, { runs: [run('waiting_person', 3)] }))?.returnKey).toBe('run:run-1:3')
  })

  it('several open runs: the latest stopped one, the same on every read; a running one is not a stop', () => {
    const a = { id: 'run-a', state: 'waiting_person', generation: 1, updatedAt: '2026-12-01T05:00:00.000Z' }
    const b = { id: 'run-b', state: 'waiting_setup', generation: 4, updatedAt: '2026-12-01T06:00:00.000Z' }
    const c = { id: 'run-c', state: 'running', generation: 9, updatedAt: '2026-12-01T07:00:00.000Z' }
    expect(comeBackOf(facts('task', 'preparing', { assignee: ME }, { runs: [a, b, c] }))?.returnKey).toBe('run:run-b:4')
    expect(comeBackOf(facts('task', 'preparing', { assignee: ME }, { runs: [c, b, a] }))?.returnKey).toBe('run:run-b:4')
    const tie = { ...a, id: 'run-0', updatedAt: b.updatedAt }
    expect(comeBackOf(facts('task', 'preparing', { assignee: ME }, { runs: [b, tie] }))?.returnKey).toBe('run:run-0:1')
  })

  it('only types implementing request: a meeting\'s stop is the meeting row\'s, not this list\'s', () => {
    expect(comeBackOf(facts('meeting', 'reading', { assignee: ME }, { runs: [run('waiting_person')] }))).toBeNull()
  })
})

describe('another type\'s work that first comes to the member (`workArrivals`, design 型の型の入れ替え §9-4)', () => {
  const made = (over: Partial<TurnEntry> = {}, assignee: string = ME) => entry(1, {
    action: 'create', toState: 'open', ...over,
    turnChanges: [{ field: 'state', before: null, after: 'open' }, { field: 'assignee', before: null, after: assignee }],
  })
  const deal = (entries: TurnEntry[], fields: DecideFacts['fields'] = { assignee: ME }, more: Partial<DecideFacts> = {}) =>
    facts('deal_task', 'open', fields, { recentEntries: entries, workArrivals: true, ...more })

  it('made for her by someone else: 頼まれています (`asked` / `handed`, the wording an app without acceptance reads), at the arrival', () => {
    const f = deal([made()])
    expect(decisionKindOf(f)).toEqual({ kind: 'asked', detail: 'handed', at: f.recentEntries![0].at })
    // Another person's AI at their request asks too.
    expect(decisionKindOf(deal([made({ actorKind: 'ai', actorId: BOB, askedBy: BOB })]))).toMatchObject({ kind: 'asked', detail: 'handed' })
  })

  it('only for an app that reads the wording: without `workArrivals` the answer is what it was', () => {
    expect(decisionKindOf({ ...deal([made()]), workArrivals: false })).toBeNull()
    expect(decisionKindOf({ ...deal([made()]), workArrivals: undefined })).toBeNull()
  })

  it('a core type keeps its own rules (a task is 頼まれごと only through `handed`)', () => {
    const task = facts('task', 'todo', { assignee: ME }, { recentEntries: [made()], workArrivals: true })
    expect(decisionKindOf(task)).toBeNull()
  })

  it('assigned later from nobody\'s turn (an idea taken up, an empty assignee filled) is a first arrival too', () => {
    const adopted = deal([
      entry(1, { action: 'create', toState: 'idea', actorId: ME, turnChanges: [{ field: 'state', before: null, after: 'idea' }, { field: 'assignee', before: null, after: ME }] }),
      entry(2, { action: 'adopt', fromState: 'idea', toState: 'open', turnChanges: [{ field: 'state', before: 'idea', after: 'open' }] }),
    ])
    expect(decisionKindOf(adopted)).toMatchObject({ kind: 'asked', detail: 'handed', at: adopted.recentEntries![1].at })
    const filled = deal([
      entry(1, { action: 'create', toState: 'open', turnChanges: [{ field: 'state', before: null, after: 'open' }] }),
      entry(2, { action: 'assign', turnChanges: [{ field: 'assignee', before: null, after: ME }] }),
    ])
    expect(decisionKindOf(filled)).toMatchObject({ kind: 'asked', detail: 'handed' })
  })

  it('self-assignment is not asked: in person, her AI at her request, or someone on her behalf', () => {
    expect(decisionKindOf(deal([made({ actorId: ME })]))).toBeNull()
    expect(decisionKindOf(deal([made({ actorKind: 'ai', actorId: ME, askedBy: ME })]))).toBeNull()
    expect(decisionKindOf(deal([made({ actorId: 'u-helper', onBehalfOf: ME })]))).toBeNull()
  })

  it('nobody asked: an outside system\'s import or sync, an AI working on its own (a job, a run)', () => {
    expect(decisionKindOf(deal([made({ actorKind: 'external', actorId: 'acb:plugin' })]))).toBeNull()
    expect(decisionKindOf(deal([made({ actorKind: 'ai', actorId: ME, askedBy: null })]))).toBeNull()
  })

  it('after she has dealt with it (any write of hers, also through her AI at her request) it is gone; someone else\'s write does not', () => {
    expect(decisionKindOf(deal([made(), entry(2, { action: 'set_tags', actorId: ME, turnChanges: [] })]))).toBeNull()
    expect(decisionKindOf(deal([made(), entry(2, { action: 'set_tags', actorKind: 'ai', actorId: ME, askedBy: ME, turnChanges: [] })]))).toBeNull()
    expect(decisionKindOf(deal([made(), entry(2, { action: 'set_tags', actorId: BOB, turnChanges: [] })]))).toMatchObject({ kind: 'asked', detail: 'handed' })
  })

  it('waiting (the Work promise\'s `waiting_on` set, or a state of nobody\'s turn) is never a decision', () => {
    expect(decisionKindOf(deal([made()], { assignee: ME, waiting_on: '先方の見積もり' }))).toBeNull()
    expect(decisionKindOf(deal([made()], { assignee: ME, waiting_on: '' }))).toMatchObject({ kind: 'asked' })
    // Made straight into `waiting` with nothing named: the app's やること shows it under 返事待ち (Codex review 1).
    expect(decisionKindOf({ ...deal([made()]), state: 'waiting' })).toBeNull()
    expect(decisionKindOf({ ...deal([made()]), state: 'done' })).toBeNull()
    expect(decisionKindOf({ ...deal([made()]), state: 'idea' })).toBeNull()
    // The AI's turn without a stopped run is nothing; with the member's stopped run it is ⑦ (as for any work).
    expect(decisionKindOf({ ...deal([made()]), state: 'preparing' })).toBeNull()
    expect(decisionKindOf({ ...deal([made()]), state: 'preparing', runs: [{ id: 'run-1', state: 'waiting_person', generation: 1, updatedAt: AT }] }))
      .toMatchObject({ kind: 'came_back', back: 'stopped' })
  })

  it('handed over by a person or by the AI out of its turn is ⑦ 「戻ってきた」, never 頼まれた (the order stays)', () => {
    const fromBob = deal([made({}, BOB), entry(2, { action: 'assign', turnChanges: [{ field: 'assignee', before: BOB, after: ME }] })])
    expect(decisionKindOf(fromBob)).toMatchObject({ kind: 'came_back', back: 'from_person' })
    const drafted = facts('deal_task', 'open', { assignee: ME }, {
      workArrivals: true,
      recentEntries: [
        entry(1, { action: 'create', toState: 'preparing', turnChanges: [{ field: 'state', before: null, after: 'preparing' }, { field: 'assignee', before: null, after: ME }] }),
        entry(2, { action: 'draft', fromState: 'preparing', toState: 'open', actorKind: 'ai', actorId: ME, turnChanges: [{ field: 'state', before: 'preparing', after: 'open' }] }),
      ],
    })
    expect(decisionKindOf(drafted)).toMatchObject({ kind: 'came_back', back: 'draft_ready' })
  })

  it('not her turn: another\'s, or gone to someone else after it came', () => {
    expect(decisionKindOf(deal([made({}, BOB)], { assignee: BOB }))).toBeNull()
    expect(decisionKindOf(deal([made(), entry(2, { action: 'hand', turnChanges: [{ field: 'next_actor', before: null, after: BOB }] })], { assignee: ME, next_actor: BOB }))).toBeNull()
  })

  it('the delegate sees what was asked of the absent member; a write by either of the two deals with it', () => {
    const ABSENT = 'u-absent'
    const f = deal([made({}, ABSENT)], { assignee: ABSENT }, { actingFor: ABSENT })
    expect(decisionKindOf(f)).toMatchObject({ kind: 'asked', detail: 'handed' })
    expect(decisionKindOf({ ...f, actingFor: null })).toBeNull()
    expect(decisionKindOf(deal([made({ actorId: ABSENT }, ABSENT)], { assignee: ABSENT }, { actingFor: ABSENT }))).toBeNull()
    expect(decisionKindOf(deal([made({}, ABSENT), entry(2, { action: 'set_tags', actorId: ME, turnChanges: [] })], { assignee: ABSENT }, { actingFor: ABSENT }))).toBeNull()
  })

  it('an arrival older than the rows read is not shown (the read-history cap, as ⑦)', () => {
    expect(decisionKindOf(deal([entry(60, { action: 'set_tags', actorId: BOB, turnChanges: [] })]))).toBeNull()
  })
})

describe('needsOlderRows: reading a few rows first gives the same answer', () => {
  /** A seeded life of a task: tags, hand-overs, reassignments, the AI's turn and back, by several people. */
  function lifeOf(seed: number, length: number, open: string): { entries: TurnEntry[]; state: string; fields: Record<string, string | null> } {
    let x = seed
    const rnd = (k: number) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor(x / 65536) % k }
    // The member writes seldom, so returns stay open past the first rows.
    const people = [ME, BOB, 'u-carol', BOB, 'u-carol', BOB, 'u-carol', BOB]
    let state = open
    let assignee: string | null = ME
    let nextActor: string | null = null
    const entries: TurnEntry[] = []
    for (let v = 1; v <= length; v++) {
      const actor = people[rnd(people.length)]
      const kind = rnd(6)
      const base = {
        version: v, fromState: state, toState: state, actorId: actor, actorKind: 'human' as const, askedBy: null, onBehalfOf: null,
        at: `2026-12-01T00:${String(v % 60).padStart(2, '0')}:00.000Z`,
      }
      if (kind === 0 && state === open) {
        entries.push({ ...base, action: 'back_to_ai', toState: 'preparing', turnChanges: [{ field: 'state', before: open, after: 'preparing' }] })
        state = 'preparing'
      } else if (kind === 1 && state === 'preparing') {
        // The AI hands its draft over, or a person takes it over (from nobody's turn: another type's work is then 頼まれた).
        if (rnd(2) === 0) entries.push({ ...base, action: 'finish_prep', toState: open, actorKind: 'ai', actorId: ME, turnChanges: [{ field: 'state', before: 'preparing', after: open }] })
        else entries.push({ ...base, action: 'take_over', toState: open, turnChanges: [{ field: 'state', before: 'preparing', after: open }] })
        state = open
      } else if (kind === 2) {
        const to = people[rnd(3)]
        entries.push({ ...base, action: 'assign', turnChanges: [{ field: 'assignee', before: assignee, after: to }] })
        assignee = to
      } else if (kind === 3) {
        const to = rnd(2) === 0 ? null : people[rnd(3)]
        entries.push({ ...base, action: 'hand', turnChanges: [{ field: 'next_actor', before: nextActor, after: to }] })
        nextActor = to
      } else {
        entries.push({ ...base, action: 'set_tags', turnChanges: [] })
      }
    }
    return { entries, state, fields: { assignee, next_actor: nextActor } }
  }

  it('whenever it says no, the first rows decide exactly as all of them (2000 seeded lives, also when covering someone)', () => {
    // Counted apart: the cases as before (a task and a reply request, no `workArrivals`) and the new ones.
    let decided = 0
    let decidedNew = 0
    let differ = 0
    for (let seed = 1; seed <= 2000; seed++) {
      // A task (⑦ only) and a reply request (① takes its time from the arrival).
      // …and another type's work, whose first arrival is 頼まれた (`workArrivals`).
      for (const [type, open] of [['task', 'todo'], ['reply_request', 'open'], ['deal_task', 'open']] as const) {
      const life = lifeOf(seed, 5 + (seed % 40), open)
      // Both an app that reads 頼まれています and one that does not (Codex review 1: the old answer keeps its coverage).
      for (const [actingFor, workArrivals] of [[null, false], [BOB, false], [null, true], [BOB, true]] as const) {
        const all = facts(type, life.state, life.fields, { recentEntries: life.entries, actingFor, workArrivals })
        const first = { ...all, recentEntries: [...life.entries].sort((a, b) => b.version - a.version).slice(0, 5) }
        const same = JSON.stringify(decisionKindOf(first)) === JSON.stringify(decisionKindOf(all))
        if (!same) differ++
        if (!needsOlderRows(first)) {
          if (type !== 'deal_task' && !workArrivals) decided++
          else decidedNew++
          expect(decisionKindOf(first)).toEqual(decisionKindOf(all))
        }
      }
      }
    }
    // The lives do hold answers the first rows alone get wrong (so the check above means something)…
    expect(differ).toBeGreaterThan(100)
    // …and most are decided by their first rows (the point of reading a few first).
    expect(decided).toBeGreaterThan(2000)
    expect(decidedNew).toBeGreaterThan(2000)
  })
})
