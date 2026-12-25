// The task card (client/shared/task-card.ts, electron/features/tasks/ipc.ts, tasks-ui.md "The
// card"). Guards: the assignee completes only by saying whose OK it was (and from 未着手 by
// starting first), the requester completes plainly; the AI's own steps and what the member's
// place does not allow are never offered (the requester cannot 「受けられない」); the OK reads
// as "A さんが B さんの了承を得たとして完了" — never as an approval; what the AI prepared is apart
// from the other links; a run with an unknown outside result offers reconciling, not 「もう一度」;
// a run id or operation key that could reshape the URL never reaches the server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import type { LedgerEntry } from '../../shared/core/record-ledger'
import type { AiRunView } from '../../shared/types/ai-runs'
import type { RecordDetail, RecordSummary } from '../../shared/types/records'
import { cannotReadLine, taskCardOf, type TaskCardSources } from '../shared/task-card'
import { createTasksApi } from '../electron/features/tasks/ipc'

const defs = new Map(coreTypeDefinitions().map(d => [d.name, d]))
const ME = 'u-sato'
const BOSS = 'u-abe'
const people = { [ME]: '佐藤', [BOSS]: '阿部', 'u-tanaka': '田中' }

function task(state: string, fields: Record<string, string | null>): RecordSummary {
  return { id: 'task-0000aa', type: 'task', typeVersion: 7, title: '見積書', summary: '', path: null, state, fields, version: 4, updatedAt: '2026-11-05T01:00:00.000Z' }
}
function card(record: RecordSummary, over: Partial<TaskCardSources> = {}) {
  const detail: RecordDetail = { record, links: [] }
  return taskCardOf({ me: ME, detail, def: defs.get('task'), defs, entries: [], people, runs: [], ...over })
}
const offered = (c: ReturnType<typeof card>) => Object.fromEntries(c.actions.map(a => [a.action, { needsOk: a.needsOk, startFirst: a.startFirst }]))

test('the assignee completes from 未着手 (知らせるだけ), or says whose OK it was when it is to be checked first; the requester completes plainly', () => {
  const asAssignee = offered(card(task('todo', { assignee: ME, requested_by: BOSS })))
  assert.deepEqual(asAssignee.complete, { needsOk: false, startFirst: false })
  assert.equal(asAssignee.decline !== undefined, true)
  const checked = offered(card(task('in_progress', { assignee: ME, requested_by: BOSS, when_done: 'check' })))
  assert.deepEqual(checked.complete, { needsOk: true, startFirst: false })
  const asRequester = offered(card(task('in_progress', { assignee: 'u-tanaka', requested_by: ME })))
  assert.deepEqual(asRequester.complete, { needsOk: false, startFirst: false })
  assert.equal(asRequester.decline, undefined)
  assert.equal(asRequester.start, undefined)
})

// Owner 2026-11-02: tags are organising labels, not work — a tag change showed as a 経緯 line.
// Catches the line coming back, and the OK line shifting onto the wrong entry once one is hidden.
test('a tag change is not a line of 経緯 (the ledger keeps it); the other lines keep their words', () => {
  const entries = [
    { version: 5, action: 'complete', actorId: ME, actorKind: 'human', at: '2026-11-05T02:00:00.000Z', note: '', fromState: 'in_progress', toState: 'done',
      changes: [{ field: 'ok_by', before: null, after: BOSS }, { field: 'ok_note', before: null, after: '口頭で' }] },
    { version: 6, action: 'set_tags', actorId: ME, actorKind: 'human', at: '2026-11-05T03:00:00.000Z', note: '', fromState: null, toState: null, changes: [{ field: 'tags', before: null, after: '["営業"]' }] },
    { version: 4, action: 'set_due', actorId: BOSS, actorKind: 'human', at: '2026-11-05T01:00:00.000Z', note: '', fromState: null, toState: null, changes: [] },
  ] as unknown as LedgerEntry[]
  const c = card(task('done', { assignee: ME, requested_by: BOSS, ok_by: BOSS, ok_note: '口頭で' }), { entries })
  assert.deepEqual(c.history.map(h => h.version), [5, 4])
  assert.equal(c.history[0].text, '佐藤さんが阿部さんの了承を得たとして完了にしました（口頭で）')
  assert.equal(c.history[1].text, '阿部：期限を変える')
  assert.ok(!c.history.some(h => h.text.includes('タグ')))
})

test('the AI\'s own steps are never offered; 引き受ける only to the assignee', () => {
  const preparing = offered(card(task('preparing', { assignee: ME, requested_by: BOSS })))
  assert.equal(preparing.finish_prep, undefined)
  assert.equal(preparing.hand_over, undefined)
  assert.ok(preparing.take_over)
  assert.ok(offered(card(task('awaiting_acceptance', { assignee: ME, requested_by: BOSS }))).accept)
  assert.equal(offered(card(task('awaiting_acceptance', { assignee: 'u-tanaka', requested_by: ME }))).accept, undefined)
})

test('an OK reads as 「A さんが B さんの了承を得たとして完了」, in the card and in 経緯', () => {
  const entries = [{ version: 5, action: 'complete', actorId: ME, actorKind: 'human', at: '2026-11-05T02:00:00.000Z', note: '', fromState: 'in_progress', toState: 'done',
    changes: [{ field: 'ok_by', before: null, after: BOSS }, { field: 'ok_note', before: null, after: '口頭で' }] }] as unknown as LedgerEntry[]
  const c = card(task('done', { assignee: ME, requested_by: BOSS, ok_by: BOSS, ok_note: '口頭で' }), { entries })
  assert.equal(c.okLine, '佐藤さんが阿部さんの了承を得たとして完了にしました（口頭で）')
  assert.equal(c.history[0].text, '佐藤さんが阿部さんの了承を得たとして完了にしました（口頭で）')
  assert.ok(!JSON.stringify(c).includes('承認'))
})

test('what the AI prepared is apart from the other links; a run with an unknown result offers reconciling only', () => {
  const draft: RecordSummary = { ...task('draft', {}), id: 'outbound_message-01', type: 'outbound_message', title: 'お礼メール' }
  const bundle: RecordSummary = { ...task('open', {}), id: 'deal-0001ab', type: 'deal', title: 'A社' }
  const detail: RecordDetail = {
    record: task('todo', { assignee: ME, requested_by: BOSS }),
    links: [{ name: 'prepared', direction: 'out', record: draft }, { name: 'bundle', direction: 'out', record: bundle }, { name: 'files', direction: 'out', path: '営業/見積.xlsx', broken: false }],
  }
  const runs = [{ id: 'run-1', recordId: 'task-0000aa', needsPerson: true, label: '外への操作の結果が分かりません', operations: [{ key: 'mail-send-1', kind: 'outbound', state: 'unknown', ref: null, updatedAt: '2026-12-21T01:00:00.000Z' }] }] as unknown as AiRunView[]
  const c = taskCardOf({ me: ME, detail, def: defs.get('task'), defs, entries: [], people, runs })
  assert.deepEqual(c.prepared.map(p => p.id), ['outbound_message-01'])
  assert.deepEqual(c.links.map(l => l.record?.id), [])
  assert.equal(c.bundle?.id, 'deal-0001ab')
  assert.deepEqual(c.files, [{ path: '営業/見積.xlsx', broken: false }])
  assert.deepEqual(c.runs, [{ runId: 'run-1', label: '外への操作の結果が分かりません', canRetry: false, unknown: [{ key: 'mail-send-1', kind: 'outbound', seen: '2026-12-21T01:00:00.000Z' }] }])
})

test('what the member says about an unknown result names the attempt the card showed', async () => {
  const bodies: string[] = []
  const api = createTasksApi({ baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} }, fetch: (async (_u: string, init: RequestInit) => { bodies.push(String(init.body)); return new Response('{}') }) as unknown as typeof fetch })
  assert.equal((await api.reconcile('co1', 'run-1', 'k', false, '2026-12-21T01:00:00.000Z')).success, true)
  assert.deepEqual(bodies, [JSON.stringify({ done: false, seen: '2026-12-21T01:00:00.000Z' })])
})

test('a run id or operation key that could reshape the URL never reaches the server', async () => {
  let calls = 0
  const api = createTasksApi({ baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} }, fetch: (async () => { calls++; return new Response('{}') }) as unknown as typeof fetch })
  assert.equal((await api.retryRun('co1', '../records')).success, false)
  assert.equal((await api.reconcile('co1', 'run-1', '..', true)).success, false)
  assert.equal((await api.reconcile('co1', 'run-1', 'a/b', true)).success, false)
  assert.equal(calls, 0)
})

test('「確かめて送る」: a press reaches the server only as the card drew it — the set\'s hash and each slot\'s, nothing else', async () => {
  const sent: Array<{ url: string; body: unknown }> = []
  const api = createTasksApi({ baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} }, fetch: (async (u: string, init: RequestInit) => {
    sent.push({ url: u, body: init.body ? JSON.parse(String(init.body)) : null })
    return new Response(JSON.stringify({ success: true, data: { press: { outcome: 'done', slots: [] } } }))
  }) as unknown as typeof fetch })
  const H = `sha256:${'a'.repeat(64)}`
  const bad: unknown[] = [
    { hash: 'not-a-hash', slots: [] },
    { hash: H, slots: [{ slot: 'thanks', hash: 'x' }] },
    { hash: H, slots: Array.from({ length: 11 }, (_, i) => ({ slot: `s${i}`, hash: H })) },
    { hash: H, slots: [], attachmentsShown: ['../etc'] },
    { hash: H, slots: [], awaitReply: { until: 'tomorrow' } },
    { hash: H, slots: [], recipientsShown: [] },
    { hash: H, slots: [], correctionShown: false },
    { hash: H, slots: [], adopt: [{ id: '../x', version: 1 }] },
    { hash: H, slots: [], adopt: [{ id: 'task-abcdef12', version: '1' }] },
  ]
  for (const input of bad) assert.equal((await api.pressPreparedSet('co1', 'run-1', input as never)).success, false)
  assert.equal((await api.pressPreparedSet('co1', '../x', { hash: H, slots: [] })).success, false)
  assert.equal(sent.length, 0)
  const r = await api.pressPreparedSet('co1', 'run-1', { hash: H, slots: [{ slot: 'thanks', hash: H }, { slot: 'note', hash: null }], awaitReply: { until: '2099-01-07' }, recipientsShown: ['moriya@div.example'], adopt: [{ id: 'task-abcdef12', version: 3, title: 'x' }], correctionShown: true, extra: 1 } as never)
  assert.equal(r.success, true)
  assert.deepEqual(sent, [{ url: 'https://acb.test/api/companies/co1/ai-runs/run-1/prepared/press', body: { hash: H, slots: [{ slot: 'thanks', hash: H }, { slot: 'note', hash: null }], recipientsShown: ['moriya@div.example'], awaitReply: { until: '2099-01-07' }, correctionShown: true, adopt: [{ id: 'task-abcdef12', version: 3 }] } }])
})

test('one press for all is refused here while an attached document may not go (changed since, or still marked 「要確認」): nothing reaches the server', async () => {
  const H = `sha256:${'a'.repeat(64)}`
  const FILE = 'b'.repeat(64)
  let sent = 0
  const api = createTasksApi({ baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} },
    filesRefused: async (companyId, shown) => (companyId === 'co1' && shown.includes(FILE) ? { code: 'UNFILLED_LEFT', error: '印が残っています。' } : null),
    fetch: (async () => { sent++; return new Response(JSON.stringify({ data: { press: {} } }), { status: 200 }) }) as unknown as typeof fetch })
  const press = (attachmentsShown: string[]) => api.pressPreparedSet('co1', 'run-1', { hash: H, slots: [{ slot: 'thanks', hash: H }], attachmentsShown })
  assert.deepEqual(await press([FILE]), { success: false, offline: false, code: 'UNFILLED_LEFT', error: '印が残っています。' })
  assert.equal(sent, 0)
  assert.equal((await press(['c'.repeat(64)])).success, true)
})

test('「タグの候補」 adds tags only where the member may set them: requester or assignee, not a finished task', () => {
  assert.equal(card(task('todo', { assignee: ME, requested_by: BOSS })).canSetTags, true)
  assert.equal(card(task('in_progress', { assignee: 'u-tanaka', requested_by: ME })).canSetTags, true)
  assert.equal(card(task('todo', { assignee: 'u-tanaka', requested_by: BOSS })).canSetTags, false)
  assert.equal(card(task('done', { assignee: ME, requested_by: BOSS })).canSetTags, false)
})

test('「取り消す」 undoes exactly the version it names: a malformed id or version never reaches the server', async () => {
  const seen: Array<{ url: string; body: string }> = []
  const api = createTasksApi({ baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} },
    fetch: (async (url: string, init: RequestInit) => { seen.push({ url, body: String(init.body) }); return new Response('{}', { status: 200 }) }) as unknown as typeof fetch })
  assert.equal((await api.undo('co1', '../x', 5, 5)).success, false)
  assert.equal((await api.undo('co1', 'task-0000aa', 1, 5)).success, false)
  assert.equal((await api.undo('co1', 'task-0000aa', 5.5, 6)).success, false)
  assert.equal((await api.undo('co1', 'task-0000aa', 6, 5)).success, false)
  assert.equal(seen.length, 0)
  assert.equal((await api.undo('co1', 'task-0000aa', 5, 5)).success, true)
  assert.deepEqual(seen, [{ url: 'https://acb.test/api/companies/co1/records/item/task-0000aa/undo', body: JSON.stringify({ version: 5, expectedVersion: 5 }) }])
})

test('a link can be taken off only where it is not where the task came from; the record holding it is the one changed', () => {
  const other = (id: string, type: string): RecordSummary => ({ ...task('todo', {}), id, type, title: id, version: 7 })
  const detail: RecordDetail = {
    record: task('todo', { assignee: ME, requested_by: BOSS }),
    links: [
      { name: 'related', direction: 'out', record: other('task-0000bb', 'task') },
      { name: 'meeting', direction: 'out', fixed: true, record: other('meeting-0000cc', 'meeting') },
      { name: 'related', direction: 'in', record: other('task-0000dd', 'task') },
    ],
  }
  const c = taskCardOf({ me: ME, detail, def: defs.get('task'), defs, entries: [], people, runs: [] })
  assert.deepEqual(c.links.map(l => l.removable ?? null), [
    { source: 'task-0000aa', sourceVersion: 4, link: 'related', target: 'task-0000bb' },
    null,
    { source: 'task-0000dd', sourceVersion: 7, link: 'related', target: 'task-0000aa' },
  ])
  assert.equal(c.canSetBundle, true)
  assert.equal(card(task('done', { assignee: ME, requested_by: BOSS })).canSetBundle, false)
})

test('a record link\'s name and ids are checked before anything reaches the server', async () => {
  let calls = 0
  const api = createTasksApi({ baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} }, fetch: (async () => { calls++; return new Response('{}') }) as unknown as typeof fetch })
  for (const input of [{ link: '../x', target: 'task-0000bb', expectedVersion: 1 }, { link: 'bundle', target: 'deal/../x', expectedVersion: 1 }, { link: 'bundle', target: 'deal-0001ab', expectedVersion: 1.5 }]) {
    assert.equal((await api.linkRecord('co1', 'task-0000aa', input, false)).success, false)
  }
  assert.equal(calls, 0)
})

test('チームの進め方 on the card is the company\'s setting as the server answers it; unreadable reads as off', async () => {
  const cardWith = async (switches: { status: number; body: unknown }) => {
    const api = createTasksApi({
      baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} },
      fetch: (async (url: string) => {
        const path = new URL(url).pathname
        if (path === '/api/me') return new Response(JSON.stringify({ data: { id: ME } }), { status: 200 })
        if (path.endsWith('/me/work-switches')) return new Response(JSON.stringify(switches.body), { status: switches.status })
        if (path.endsWith('/records/item/task-0000aa')) return new Response(JSON.stringify({ data: { record: task('todo', { assignee: ME, requested_by: BOSS }), links: [] } }), { status: 200 })
        return new Response(JSON.stringify({ data: { entries: [], types: [], runs: [] } }), { status: 200 })
      }) as unknown as typeof fetch,
    })
    const r = await api.card('co1', 'task-0000aa')
    return r.success ? r.card.teamMode : null
  }
  assert.equal(await cardWith({ status: 200, body: { data: { teamMode: { on: true } } } }), true)
  assert.equal(await cardWith({ status: 200, body: { data: { teamMode: { on: false } } } }), false)
  assert.equal(await cardWith({ status: 500, body: {} }), false)
})

test('「議事録を確認する」 carries its meeting\'s summary and decisions, ［そうです］［違う］ as the server says (decision version 6), a 責任者 who cannot read it by name; any other task carries none', () => {
  const meeting: RecordSummary = { ...task('read', { summary_text: '合意しました' }), id: 'meeting-0000mm', type: 'meeting', title: 'A社' }
  const decision = (id: string, state: string, owner: string): RecordSummary => ({ ...task(state, { owner }), id, type: 'decision', title: id, version: 2 })
  const no = { confirm: false, reject: false, retract: false }
  const meetingDetail: RecordDetail = { record: meeting, links: [
    { name: 'meeting', direction: 'in', record: decision('decision-000001', 'unconfirmed', BOSS) },
    { name: 'meeting', direction: 'in', record: decision('decision-000002', 'unconfirmed', ME) },
    { name: 'meeting', direction: 'in', record: decision('decision-000003', 'retracted', ME) },
  ], decisionChecks: {
    'decision-000001': { may: { confirm: true, reject: true, retract: false }, responsible: [], cannotRead: [BOSS] },
    // The member is its 残した人 but there is a 責任者: the server's answer wins over the `owner` field.
    'decision-000002': { may: no, responsible: ['u-tanaka'], cannotRead: [] },
  } }
  const review = taskCardOf({ me: ME, detail: { record: task('todo', { assignee: ME, task_kind: 'minutes_review' }), links: [] }, meeting: meetingDetail, def: defs.get('task'), defs, entries: [], people, runs: [] }).review
  assert.deepEqual(review && { summary: review.summary, decisions: review.decisions.map(d => `${d.id}:${d.may.confirm}:${d.may.reject}:${d.cannotRead.join()}`) },
    { summary: '合意しました', decisions: ['decision-000001:true:true:阿部', 'decision-000002:false:false:'] })
  assert.equal(cannotReadLine(['阿部', '阿部']), '阿部さんはこの会議を見られません。決めたことの案は、この会議を見られる人が確かめます。')
  assert.equal(cannotReadLine([]), null)
  // An older server sends no checks: the decision's owner confirms, as before.
  const older = taskCardOf({ me: ME, detail: { record: task('todo', { assignee: ME, task_kind: 'minutes_review' }), links: [] }, meeting: { ...meetingDetail, decisionChecks: undefined }, def: defs.get('task'), defs, entries: [], people, runs: [] }).review
  assert.deepEqual(older?.decisions.map(d => `${d.id}:${d.may.confirm}`), ['decision-000001:false', 'decision-000002:true'])
  assert.equal(taskCardOf({ me: ME, detail: { record: task('todo', { assignee: ME }), links: [] }, meeting: meetingDetail, def: defs.get('task'), defs, entries: [], people, runs: [] }).review, null)
})

test('見られる人 on the task card is the server\'s answer for that task only; one left out shows nothing', async () => {
  const cardWith = async (viewers: unknown) => {
    const api = createTasksApi({
      baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} },
      fetch: (async (url: string) => {
        const path = new URL(url).pathname
        if (path === '/api/me') return new Response(JSON.stringify({ data: { id: ME } }), { status: 200 })
        if (path.endsWith('/viewers')) return new Response(JSON.stringify({ data: viewers }), { status: 200 })
        if (path.endsWith('/records/item/task-0000aa')) return new Response(JSON.stringify({ data: { record: task('todo', { assignee: ME }), links: [] } }), { status: 200 })
        return new Response(JSON.stringify({ data: { entries: [], types: [], runs: [] } }), { status: 200 })
      }) as unknown as typeof fetch,
    })
    const r = await api.card('co1', 'task-0000aa')
    return r.success ? r.card.viewers ?? null : 'failed'
  }
  assert.deepEqual(await cardWith({ records: { 'task-0000aa': { kind: 'department', text: '営業部のみんな', count: 4 } }, files: {} }), { kind: 'department', text: '営業部のみんな', count: 4 })
  assert.equal(await cardWith({ records: { 'task-other': { kind: 'company', text: '会社のみんな', count: 9 } }, files: {} }), null)
})

test('返事待ち (task version 12): the card shows the 見込み and ［見込みを変える］ while waiting; once the clock gave it back, what came back and 「もう少し待つ」', () => {
  const waiting = card(task('waiting', { assignee: ME, requested_by: BOSS, waiting_on: '先方からの返事', wait_until: '2026-11-06' }))
  assert.deepEqual(waiting.wait, { on: '先方からの返事', until: '2026-11-06', cameBack: null, canChange: true })
  const e = (version: number, action: string, fromState: string | null, toState: string | null, actorId = ME, at = '2026-11-02T01:00:00.000Z') =>
    ({ recordId: 'task-0000aa', version, action, fromState, toState, actorId, actorKind: actorId.startsWith('acb:') ? 'external' : 'human', actorSource: null, at, note: '', changes: [], attachments: [], decision: null, isDecision: false, typeVersion: 12, reversesVersion: null }) as unknown as LedgerEntry
  const entries = [e(1, 'create', null, 'todo', BOSS), e(2, 'wait', 'todo', 'waiting'), e(3, 'wait_over', 'waiting', 'todo', 'acb:clock', '2026-11-07T00:00:00.000Z')]
  const back = card(task('todo', { assignee: ME, requested_by: BOSS, waiting_on: '先方からの返事', wait_until: '2026-11-06' }), { entries, holidays: ['2026-11-05'] })
  assert.deepEqual(back.wait, { on: '先方からの返事', until: '2026-11-06', cameBack: { waitedSince: '2026-11-02T01:00:00.000Z' }, canChange: false })
  assert.deepEqual(back.holidays, ['2026-11-05'])
  assert.ok(back.actions.some(a => a.action === 'wait'))
  // Moved on by a person after it came back: nothing of the wait shows.
  assert.equal(card(task('in_progress', { assignee: ME, wait_until: '2026-11-06' }), { entries: [...entries, e(4, 'start', 'todo', 'in_progress')] }).wait, null)
  // Someone who may not change it (not requester nor assignee) gets no ［見込みを変える］.
  assert.equal(card(task('waiting', { assignee: 'u-tanaka', requested_by: BOSS, wait_until: '2026-11-06' })).wait?.canChange, false)
})

// Task version 16: 「件名・目的を直す」 is offered in place to the requester and the assignee of an open task — never
// to anyone else, never on a finished one, never as a separate item of 「…」.
test('件名・目的を直す: the requester and the assignee of an open task only, in place (not in 「…」)', () => {
  assert.deepEqual(card(task('todo', { assignee: ME, requested_by: BOSS })).canEdit, { title: true, purpose: true })
  assert.deepEqual(card(task('awaiting_acceptance', { assignee: 'u-tanaka', requested_by: ME })).canEdit, { title: true, purpose: true })
  assert.deepEqual(card(task('todo', { assignee: 'u-tanaka', requested_by: BOSS })).canEdit, { title: false, purpose: false })
  assert.deepEqual(card(task('done', { assignee: ME, requested_by: BOSS })).canEdit, { title: false, purpose: false })
  const actions = card(task('todo', { assignee: ME, requested_by: BOSS })).actions.map(a => a.action)
  assert.ok(!actions.includes('retitle') && !actions.includes('set_purpose'))
  // An older server's type (no such actions): nothing offered.
  const older = { ...defs.get('task')!, actions: Object.fromEntries(Object.entries(defs.get('task')!.actions).filter(([n]) => n !== 'retitle' && n !== 'set_purpose')) }
  assert.deepEqual(card(task('todo', { assignee: ME, requested_by: BOSS }), { def: older }).canEdit, { title: false, purpose: false })
})

test('経緯 says 「件名を直しました（「前」→「後」）」, by the member or by the AI at their request, and what an undo brought back', () => {
  const entries = [
    { version: 5, action: 'retitle', actorId: ME, actorKind: 'human', at: '2026-11-05T02:00:00.000Z', note: '', fromState: 'todo', toState: 'todo',
      changes: [{ field: 'record.title', before: '見積書', after: 'A社 見積書' }] },
    { version: 6, action: 'retitle', actorId: ME, actorKind: 'ai', askedBy: ME, at: '2026-11-05T03:00:00.000Z', note: '', fromState: 'todo', toState: 'todo',
      changes: [{ field: 'record.title', before: 'A社 見積書', after: 'A社 見積書（150万円）' }] },
    { version: 7, action: 'undo', actorId: ME, actorKind: 'human', at: '2026-11-05T04:00:00.000Z', note: '', fromState: 'todo', toState: 'todo', reversesVersion: 6,
      changes: [{ field: 'record.title', before: 'A社 見積書（150万円）', after: 'A社 見積書' }] },
  ] as unknown as LedgerEntry[]
  const lines = card(task('todo', { assignee: ME, requested_by: BOSS }), { entries }).history.map(h => h.text)
  assert.deepEqual(lines, [
    '佐藤：取り消しました（件名：「A社 見積書（150万円）」→「A社 見積書」）',
    'AI が（本人の頼みで）件名を直しました（「A社 見積書」→「A社 見積書（150万円）」）',
    '佐藤：件名を直しました（「見積書」→「A社 見積書」）',
  ])
})

// Owner decision 2026-12-19 (4): a 「見てもらう」 with no file attached is still allowed; the card says so in one line.
test('ファイルを添えない見てもらうは、確かめ中のカードに一行だけ出る（添えたとき・確かめ中でないときは出ない）', () => {
  const handOver = (version: number, attachments: unknown[]) => ({
    version, action: 'request_review', actorId: ME, actorKind: 'human', at: '2026-11-05T02:00:00.000Z', note: '', fromState: 'in_progress', toState: 'review', changes: [], attachments,
  })
  const file = { link: 'files', path: '営業部/見積書.md', commit: 'c'.repeat(40) }
  const reviewing = task('review', { assignee: ME, requested_by: BOSS, reviewer: BOSS })
  assert.equal(card(reviewing, { entries: [handOver(5, [])] as unknown as LedgerEntry[] }).noFileHanded, true)
  // The newest hand-over decides: files attached this time.
  assert.equal(card(reviewing, { entries: [handOver(5, []), handOver(7, [file])] as unknown as LedgerEntry[] }).noFileHanded, false)
  assert.equal(card(reviewing, { entries: [handOver(5, [file]), handOver(7, [])] as unknown as LedgerEntry[] }).noFileHanded, true)
  // A later hand-over without files, taken back by an undo: the one in force is the earlier one, with its file.
  const undo = { version: 9, action: 'undo', actorId: ME, actorKind: 'human', at: '2026-11-05T03:00:00.000Z', note: '', fromState: 'review', toState: 'review', changes: [], attachments: [], reversesVersion: 7 }
  assert.equal(card(reviewing, { entries: [handOver(5, [file]), handOver(7, []), undo] as unknown as LedgerEntry[] }).noFileHanded, false)
  // Sent back (not being looked at): nothing to say.
  assert.equal(card(task('in_progress', { assignee: ME, requested_by: BOSS }), { entries: [handOver(5, [])] as unknown as LedgerEntry[] }).noFileHanded, false)
})
