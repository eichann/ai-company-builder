// The task list in main (electron/features/tasks/ipc.ts, client/shared/tasks.ts,
// .claude/rules/tasks-ui.md). Guards: each record is shown once and in the right place (a
// request the member must accept is not 「あなたの番」 work yet, a reply they wait for is not
// something to do now); what the row's ☑ does (task v9); the one-line add makes a task only the member sees, assigned to them; an action name
// never reaches the server's URL as a path; records off is no list, not an error; a task made from a
// meeting's card is the meeting's (never owner-only) and 「似ているやることがあります」 passes through only
// as a record id and a title; ［まとめる］ puts the new one away by an action its state allows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTasksApi } from '../electron/features/tasks/ipc'
import { cameBackLine, classifyTasks, defaultWaitUntil, mergeActionFor, waitChoices, type TaskSources } from '../shared/tasks'
import type { RecordSummary } from '../../shared/types/records'
import { turnTiming } from '../../shared/core/turn-timing'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { thisWeeksTurn, type TurnItem } from '../shared/notifications-app'
import { companyNow, listSections } from '../src/features/tasks/model'

const ME = 'u-me'
function rec(id: string, state: string, fields: Record<string, string | null> = {}, extra: Partial<RecordSummary> = {}): RecordSummary {
  return { id, type: 'task', typeVersion: 7, title: id, summary: '', path: null, state, fields: { assignee: ME, requested_by: ME, ...fields }, version: 3, updatedAt: '2026-11-05T01:00:00.000Z', ...extra }
}
const src = (over: Partial<TaskSources>): TaskSources => ({
  me: ME, myTurn: [], aiTurn: [], asked: [], doneToday: [], typeLabels: { task: 'タスク' }, people: { 'u-tanaka': '田中', [ME]: '佐藤' }, bundles: {}, ...over,
})

test('each record is placed once: 引き受け待ち, the member\'s turn, a reply waited for, the AI, others, today\'s done', () => {
  const items = classifyTasks(src({
    myTurn: [rec('task-acc001', 'awaiting_acceptance', { requested_by: 'u-tanaka' }), rec('task-todo01', 'todo'), rec('task-wait01', 'waiting', { waiting_on: '先方の見積' })],
    aiTurn: [rec('task-prep01', 'preparing'), rec('task-todo01', 'todo')],
    asked: [rec('task-ask001', 'in_progress', { assignee: 'u-tanaka' }), rec('task-ask002', 'awaiting_acceptance', { assignee: 'u-tanaka' }), rec('task-todo01', 'todo')],
    doneToday: [rec('task-done01', 'done')],
    bundles: { 'task-todo01': { id: 'project-abcdef', title: 'AI の仕組みづくり' } },
  }))
  const at = Object.fromEntries(items.map(i => [i.id, [i.turn, i.waitingFor]]))
  assert.equal(items.length, 7)
  assert.deepEqual(at['task-acc001'], ['acceptance', null])
  assert.deepEqual(at['task-todo01'], ['mine', null])
  assert.deepEqual(at['task-wait01'], ['others', '返事待ち：先方の見積'])
  assert.deepEqual(at['task-prep01'], ['ai', null])
  assert.deepEqual(at['task-ask001'], ['others', '田中さんの番'])
  assert.deepEqual(at['task-ask002'], ['others', '田中さんに頼んだ・引き受け待ち'])
  assert.deepEqual(at['task-done01'], ['done', null])
  assert.equal(items.find(i => i.id === 'task-todo01')?.bundle?.title, 'AI の仕組みづくり')
})

test('返事待ち (task version 12): the row says its 見込み; once the clock gave it back, 「…が来ていません（n日）」 in business days', () => {
  const items = classifyTasks(src({
    today: '2026-11-09', holidays: [],
    myTurn: [
      rec('task-wait01', 'waiting', { waiting_on: '先方からの返事', wait_until: '2026-11-06' }),
      // Began Tue 11-03 (文化の日) 10:00 JST; today Mon 11-09 → Wed, Thu, Fri, Mon = 4.
      rec('task-back01', 'todo', { waiting_on: '先方からの返事', wait_until: '2026-11-06' }, { waitCameBack: { waitedSince: '2026-11-03T01:00:00.000Z', overAt: '2026-11-07T00:00:00.000Z' } }),
      rec('task-back02', 'todo', { wait_until: '2026-11-06' }, { waitCameBack: { waitedSince: null, overAt: '2026-11-07T00:00:00.000Z' } }),
      // A past 見込み alone (no mark from the server) is not 「来ていません」.
      rec('task-todo01', 'todo', { waiting_on: 'x', wait_until: '2026-11-01' }),
    ],
  }))
  const at = Object.fromEntries(items.map(i => [i.id, [i.turn, i.waitingFor]]))
  assert.deepEqual(at['task-wait01'], ['others', '返事待ち：先方からの返事（11/6 ごろまで）'])
  assert.deepEqual(at['task-back01'], ['mine', '先方からの返事が来ていません（4日）'])
  assert.deepEqual(at['task-back02'], ['mine', '返事が来ていません'])
  assert.deepEqual(at['task-todo01'], ['mine', null])
  // The company's own holiday is not counted.
  assert.equal(cameBackLine('先方からの返事', '2026-11-03T01:00:00.000Z', '2026-11-09', ['2026-11-05']), '先方からの返事が来ていません（3日）')
})

test('the list\'s 期限切れ + 今日 + このあと are exactly this week\'s turn (the morning summary\'s count): a resting task goes to 先のこと / いつか in both', () => {
  // Tuesday 2026-11-03 10:00 in Japan.
  const now = companyNow(Date.parse('2026-11-03T01:00:00.000Z'))
  const myTurn = [
    rec('task-week01', 'todo', { due: '2026-11-06' }),
    rec('task-next01', 'todo', { due: '2026-11-20' }),
    rec('task-none01', 'todo'),
    rec('task-asked1', 'todo', { requested_by: 'u-tanaka' }),
    rec('task-strt01', 'in_progress'),
    rec('task-strt02', 'in_progress', { due: '2026-12-01' }),
    rec('task-mins01', 'todo', { task_kind: 'minutes_review' }),
    rec('task-prep01', 'todo', { prep_summary: '下書きを用意しました' }),
    rec('task-back01', 'todo', {}, { waitCameBack: { waitedSince: null, overAt: '2026-11-02T00:00:00.000Z' } }),
    rec('task-decl01', 'declined', { assignee: 'u-tanaka' }),
  ]
  const items = classifyTasks(src({ myTurn, today: now.date }))
  const sections = Object.fromEntries(listSections(items, [], 'turn', now).map(x => [x.key, x.items.map(i => i.id).sort()]))
  const turnItems: TurnItem[] = myTurn.map(r => {
    const t = turnTiming(r, now.date)
    return { id: r.id, type: r.type, title: r.title, state: r.state, due: null, ...(t !== 'now' ? { timing: t } : {}) }
  })
  const bar = thisWeeksTurn(turnItems, turnItems.length)
  assert.deepEqual([...(sections.overdue ?? []), ...(sections.today ?? []), ...(sections.next ?? [])].sort(), bar.items.map(i => i.id).sort())
  assert.equal(bar.total, 7)
  assert.deepEqual(sections.later, ['task-next01'])
  assert.deepEqual(sections.someday, ['task-asked1', 'task-none01'])
  assert.equal(bar.resting, 3)
})

test('「いつごろ来そうか」 chips: 明日 (the next business day), 3日後 (3 business days, the default), 来週 (same weekday, or the next business day)', () => {
  // Monday 11-02; 11-03 文化の日.
  assert.deepEqual(waitChoices('2026-11-02').map(c => [c.label, c.until]), [['次の営業日', '2026-11-04'], ['3日後', '2026-11-06'], ['来週', '2026-11-09']])
  assert.equal(defaultWaitUntil('2026-11-02'), '2026-11-06')
  // Wednesday 11-04 with the company's own holiday on Friday 11-06.
  assert.deepEqual(waitChoices('2026-11-04', ['2026-11-06']).map(c => [c.label, c.until]), [['明日', '2026-11-05'], ['3日後', '2026-11-10'], ['来週', '2026-11-11']])
  // Friday → 明日 is Saturday: the next business day is Monday; 来週 Friday 11-13.
  assert.deepEqual(waitChoices('2026-11-06').map(c => [c.label, c.until]), [['次の営業日', '2026-11-09'], ['3日後', '2026-11-11'], ['来週', '2026-11-13']])
  // 来週 on a holiday (11-23 勤労感謝の日, Monday) → the business day after it.
  assert.equal(waitChoices('2026-11-16').find(c => c.key === 'next-week')?.until, '2026-11-24')
})

test('each item carries the interfaces its type implements (a plugin\'s peek lists by them, A6)', () => {
  const items = classifyTasks(src({
    typeImplements: { task: ['work'] },
    myTurn: [rec('task-req001', 'todo'), rec('meeting-ab1234', 'read', {}, { type: 'meeting' })],
  }))
  assert.deepEqual(items.find(i => i.id === 'task-req001')?.implements, ['work'])
  assert.equal(items.find(i => i.id === 'meeting-ab1234')?.implements, undefined)
})

test('☑ (task v9): 完了 from any state but 準備中; asked with 確かめてから → 見てもらう; done → やり直す only for who asked; never on what the member asked of someone', () => {
  const items = classifyTasks(src({
    myTurn: [
      rec('task-own001', 'todo'), rec('task-acc001', 'awaiting_acceptance', { requested_by: 'u-tanaka' }),
      rec('task-tell01', 'todo', { requested_by: 'u-tanaka', when_done: 'notify' }),
      rec('task-chk001', 'in_progress', { requested_by: 'u-tanaka', when_done: 'check', reviewer: 'u-tanaka' }),
      rec('task-rev001', 'review', { assignee: 'u-tanaka', requested_by: ME, when_done: 'check', reviewer: ME }),
    ],
    aiTurn: [rec('task-prep01', 'preparing')],
    asked: [rec('task-ask001', 'in_progress', { assignee: 'u-tanaka' })],
    doneToday: [rec('task-done01', 'done'), rec('task-done02', 'done', { requested_by: 'u-tanaka' })],
  }))
  const check = (id: string) => items.find(i => i.id === id)?.check
  assert.deepEqual(check('task-own001'), { action: 'complete' })
  assert.deepEqual(check('task-acc001'), { action: 'complete' })
  assert.deepEqual(check('task-tell01'), { action: 'complete' })
  assert.deepEqual(check('task-chk001'), { action: 'request_review', reviewer: 'u-tanaka' })
  assert.deepEqual(check('task-rev001'), { action: 'complete' })
  assert.equal(check('task-prep01'), undefined)
  assert.equal(check('task-ask001'), undefined)
  assert.deepEqual(check('task-done01'), { action: 'reopen' })
  assert.equal(check('task-done02'), undefined)
})

// Guards the row's 「人に頼んだもの」 mark (owner 2026-11-02): a task asked of someone else showed the
// task icon, read as 「もう済んだ」; the member's own, one asked of them, or a finished one never gets it.
test('「人に頼んだもの」 only on an unfinished task the member asked of someone else', () => {
  const items = classifyTasks(src({
    myTurn: [rec('task-own001', 'todo'), rec('task-acc001', 'awaiting_acceptance', { requested_by: 'u-tanaka' })],
    asked: [rec('task-ask001', 'awaiting_acceptance', { assignee: 'u-tanaka' }), rec('task-ask002', 'in_progress', { assignee: 'u-tanaka' })],
    doneToday: [rec('task-done01', 'done', { assignee: 'u-tanaka' })],
  }))
  const asked = (id: string) => items.find(i => i.id === id)?.askedOfOthers === true
  assert.deepEqual(['task-own001', 'task-acc001', 'task-ask001', 'task-ask002', 'task-done01'].map(asked), [false, false, true, true, false])
})

// Owner decision 2026-11-03: a company without mail or chat sees no mail / chat parts, but never
// loses work — a 返事のお願い or 確認待ち left from before a disconnect is listed until it is finished.
test('a 返事のお願い or a 来た連絡 to confirm in the member\'s turn is listed as theirs, with nothing about connections asked', async () => {
  const reply = rec('reply_request-0001', 'open', { requested_by: null }, { type: 'reply_request', title: 'Re: 見積のご相談' })
  const unsure = rec('interaction-0001', 'unsure', { requested_by: null }, { type: 'interaction', title: '日程のご相談' })
  const items = classifyTasks(src({ myTurn: [reply, unsure], typeLabels: { task: 'タスク', reply_request: '返事のお願い', interaction: '来た連絡' } }))
  assert.deepEqual(items.map(i => [i.id, i.turn]), [['reply_request-0001', 'mine'], ['interaction-0001', 'mine']])

  // Main reads the list with the company's switches saying neither mail nor chat is connected.
  const h = harness({
    '/api/me': { status: 200, body: { data: { id: ME } } },
    '/api/companies/co1/records/my-turn': { status: 200, body: { data: { records: [reply, unsure] } } },
    '/api/companies/co1/records/ai-turn': { status: 200, body: { data: { records: [] } } },
    'POST /api/companies/co1/records/query': { status: 200, body: { data: { records: [] } } },
    '/api/companies/co1/me/work-switches': { status: 200, body: { data: { channels: { mail: false, chat: false } } } },
  })
  const listed = await h.api.list('co1')
  assert.ok(listed.success && listed.data.available)
  assert.deepEqual(listed.data.items.filter(i => i.turn === 'mine').map(i => i.id).sort(), ['interaction-0001', 'reply_request-0001'])
})

function harness(answers:Record<string, { status: number; body: unknown }>) {
  const requests: Array<{ url: string; method: string; body: unknown }> = []
  const api = createTasksApi({
    baseUrl: () => 'https://acb.test',
    cookies: () => ['session=abc'],
    log: { warn: () => {} },
    now: () => Date.parse('2026-11-05T06:00:00.000Z'),
    fetch: (async (url: string, init: RequestInit) => {
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      requests.push({ url, method: String(init.method), body })
      const path = url.replace('https://acb.test', '')
      const a = answers[`${init.method} ${path}`] ?? answers[path] ?? { status: 404, body: {} }
      return new Response(JSON.stringify(a.body), { status: a.status })
    }) as unknown as typeof fetch,
  })
  return { api, requests }
}

test('the one-line add makes a task only the member sees, assigned to them, with its due and tags', async () => {
  const h = harness({ '/api/me': { status: 200, body: { data: { id: ME } } }, 'POST /api/companies/co1/records/item': { status: 201, body: { data: { record: { id: 'task-new001' } } } } })
  const r = await h.api.create('co1', { title: '見積を直す', due: '2026-11-06T15:00', tags: ['営業'] })
  assert.deepEqual(r, { success: true, recordId: 'task-new001' })
  const sent = h.requests.find(q => q.url.endsWith('/records/item'))
  assert.deepEqual(sent?.body, { type: 'task', title: '見積を直す', personal: true, fields: { assignee: ME, due: '2026-11-06T15:00', tags: ['営業'] } })
  assert.equal((await h.api.create('co1', { title: 'x', due: '明日' })).success, false)
})

test('「頼む」 from the one line: shared with the department\'s readers (never owner-only), 終わったら, and the checker when 確かめてから', async () => {
  const h = harness({ '/api/me': { status: 200, body: { data: { id: ME } } }, 'POST /api/companies/co1/records/item': { status: 201, body: { data: { record: { id: 'task-new002' } } } } })
  const sent = () => h.requests.filter(q => q.url.endsWith('/records/item')).at(-1)?.body
  await h.api.create('co1', { title: '見積を直す', assignee: 'u-tanaka', whenDone: 'check', folder: '営業部', bundleId: 'deal-a00001' })
  // For a 案件 the server gives it the 案件's 見える範囲: the screen's department is not sent.
  assert.deepEqual(sent(), {
    type: 'task', title: '見積を直す', links: { bundle: 'deal-a00001' },
    fields: { assignee: 'u-tanaka', when_done: 'check', reviewer: ME },
  })
  await h.api.create('co1', { title: '見積を直す', assignee: 'u-tanaka', folder: '営業部' })
  assert.equal((sent() as { folder?: string }).folder, '営業部')
  // 知らせるだけ is the default; 全社 (no folder) is the whole company, said on purpose (records.md "全社 is a choice").
  await h.api.create('co1', { title: '資料を送る', assignee: 'u-tanaka' })
  assert.deepEqual(sent(), { type: 'task', title: '資料を送る', place: 'company', fields: { assignee: 'u-tanaka', when_done: 'notify' } })
  // The member themselves as 担当 is their own task: owner-only, no 終わったら.
  await h.api.create('co1', { title: '自分の', assignee: ME, whenDone: 'check' })
  assert.deepEqual(sent(), { type: 'task', title: '自分の', personal: true, fields: { assignee: ME } })
  const before = h.requests.length
  for (const bad of [{ assignee: '../x' }, { whenDone: 'later' }, { folder: '../営業部' }, { folder: '/Users/me/会社' }, { bundleId: 'deal/../x' }]) {
    assert.equal((await h.api.create('co1', { title: 'x', assignee: 'u-tanaka', ...bad } as never)).success, false, JSON.stringify(bad))
  }
  assert.equal(h.requests.length, before)
})

test('「やることを足す」 on a meeting: the meeting\'s task (never owner-only, no folder), and the server\'s 「似ている」 passed on checked', async () => {
  const made = (similar: unknown) => ({ status: 201, body: { data: { record: { id: 'task-new003', state: 'todo' }, similar } } })
  let answer = made({ id: 'task-old001', title: '見積を送る' })
  const h = harness({ '/api/me': { status: 200, body: { data: { id: ME } } } })
  const api = createTasksApi({
    baseUrl: () => 'https://acb.test', cookies: () => ['session=abc'], log: { warn: () => {} },
    fetch: (async (url: string, init: RequestInit) => {
      h.requests.push({ url, method: String(init.method), body: init.body ? JSON.parse(String(init.body)) : undefined })
      const a = url.endsWith('/api/me') ? { status: 200, body: { data: { id: ME } } } : answer
      return new Response(JSON.stringify(a.body), { status: a.status })
    }) as unknown as typeof fetch,
  })
  const r = await api.create('co1', { title: '見積を送る', meetingId: 'meeting-00aa11' })
  assert.deepEqual(r, { success: true, recordId: 'task-new003', state: 'todo', similar: { id: 'task-old001', title: '見積を送る' } })
  assert.deepEqual(h.requests.at(-1)?.body, { type: 'task', title: '見積を送る', fields: { assignee: ME }, links: { meeting: 'meeting-00aa11' } })
  // Anything but a record id and a title is not a hint (nothing else of the server's answer reaches the screen).
  for (const bad of [{ id: '../x', title: 'a' }, { id: 'task-old001', title: '' }, 'task-old001', null]) {
    answer = made(bad)
    assert.deepEqual(await api.create('co1', { title: 'x', meetingId: 'meeting-00aa11' }), { success: true, recordId: 'task-new003', state: 'todo' }, JSON.stringify(bad))
  }
  const before = h.requests.length
  assert.equal((await api.create('co1', { title: 'x', meetingId: '../meeting' })).success, false)
  assert.equal(h.requests.length, before)
})

test('「人に見てもらう」 (U5): the asked やること links the document; a path off the company folder is never sent', async () => {
  const h = harness({ '/api/me': { status: 200, body: { data: { id: ME } } } })
  const api = createTasksApi({
    baseUrl: () => 'https://acb.test', cookies: () => ['session=abc'], log: { warn: () => {} },
    fetch: (async (url: string, init: RequestInit) => {
      h.requests.push({ url, method: String(init.method), body: init.body ? JSON.parse(String(init.body)) : undefined })
      const a = url.endsWith('/api/me') ? { status: 200, body: { data: { id: ME } } } : { status: 201, body: { data: { record: { id: 'task-new004', state: 'awaiting_acceptance' } } } }
      return new Response(JSON.stringify(a.body), { status: a.status })
    }) as unknown as typeof fetch,
  })
  assert.equal((await api.create('co1', { title: '「提案.md」を見る', assignee: 'u-tanaka', folder: '営業部', files: ['営業部/提案.md'] })).success, true)
  assert.deepEqual(h.requests.at(-1)?.body?.links, { files: ['営業部/提案.md'] })
  const before = h.requests.length
  for (const files of [['/Users/me/x.md'], ['../x.md'], 'x.md', Array.from({ length: 11 }, (_, i) => `営業部/${i}.md`)]) {
    assert.equal((await api.create('co1', { title: 'x', assignee: 'u-tanaka', folder: '営業部', files } as never)).success, false, JSON.stringify(files))
  }
  assert.equal(h.requests.length, before)
})

test('［まとめる］ puts the new task away by an action its state allows (取り消す brings it back); a finished one is not offered', () => {
  const task = coreTypeDefinitions().find(d => d.name === 'task')
  assert.ok(task)
  for (const state of task.states) {
    const action = mergeActionFor(state)
    if (task.final.includes(state)) { assert.equal(action, null, state); continue }
    assert.ok(action, state)
    assert.ok(task.actions[action].from?.includes(state), `${action} from ${state}`)
  }
  // 要らない wherever the task allows it, so a just-made one is put away, not stopped.
  assert.equal(mergeActionFor('todo'), 'dismiss')
})

test('an action name or record id that is not one never reaches the server', async () => {
  const h = harness({})
  for (const action of ['../share', 'complete/../../x', 'Complete']) {
    assert.equal((await h.api.act('co1', 'task-abc123', { action, expectedVersion: 1 })).success, false)
  }
  assert.equal((await h.api.act('co1', '../task-abc123', { action: 'accept', expectedVersion: 1 })).success, false)
  assert.equal(h.requests.length, 0)
})

test('records off for the company: no list, not an error', async () => {
  const h = harness({ '/api/me': { status: 200, body: { data: { id: ME } } }, 'GET /api/companies/co1/records/my-turn': { status: 404, body: { code: 'RECORDS_DISABLED' } } })
  assert.deepEqual(await h.api.list('co1'), { success: true, data: { available: false, listDepartmentIds: null, items: [] } })
})

test('linking a file sends only a path inside the company folder; taking it away uses the remove route', async () => {
  const h = harness({
    'POST /api/companies/co1/records/item/task-abc123/file-links': { status: 200, body: { data: { changed: true } } },
    'POST /api/companies/co1/records/item/task-abc123/file-links/remove': { status: 200, body: { data: { changed: true } } },
  })
  for (const bad of ['/Users/me/会社/見積.xlsx', '../見積.xlsx', '営業/../../x', 'C:/x', '']) {
    assert.equal((await h.api.linkFile('co1', 'task-abc123', bad, 3, false)).success, false, bad)
  }
  assert.equal(h.requests.length, 0)
  assert.equal((await h.api.linkFile('co1', 'task-abc123', '営業/見積.xlsx', 3, false)).success, true)
  assert.equal((await h.api.linkFile('co1', 'task-abc123', '営業/見積.xlsx', 4, true)).success, true)
  assert.deepEqual(h.requests.map(r => [r.url.replace('https://acb.test/api/companies/co1', ''), r.body]), [
    ['/records/item/task-abc123/file-links', { path: '営業/見積.xlsx', expectedVersion: 3 }],
    ['/records/item/task-abc123/file-links/remove', { path: '営業/見積.xlsx', expectedVersion: 4 }],
  ])
})

test('「部署に出す」 sends only a company folder at the version shown; the server\'s refusal comes back in its words', async () => {
  const h = harness({
    'POST /api/companies/co1/records/item/task-abc123/share': { status: 200, body: { data: { record: { id: 'task-abc123' } } } },
    'POST /api/companies/co1/records/item/task-sim123/share': { status: 200, body: { data: { record: { id: 'task-sim123' }, similar: { id: 'task-old001', title: '見積を送る' } } } },
    'POST /api/companies/co1/records/item/task-old123/share': { status: 409, body: { code: 'NOT_PERSONAL', error: 'もう部署に出ています。' } },
  })
  for (const bad of ['/Users/me/会社/営業', '../営業', '営業/../../x', '']) {
    assert.equal((await h.api.share('co1', 'task-abc123', bad, 3)).success, false, bad)
  }
  assert.equal((await h.api.share('co1', '../task-abc123', '営業', 3)).success, false)
  assert.equal(h.requests.length, 0)
  assert.deepEqual(await h.api.share('co1', 'task-abc123', '営業', 3), { success: true, recordId: 'task-abc123' })
  assert.deepEqual(await h.api.share('co1', 'task-sim123', '営業', 3), { success: true, recordId: 'task-sim123', similar: { id: 'task-old001', title: '見積を送る' } })
  h.requests.pop()
  assert.deepEqual(h.requests.map(r => [r.url.replace('https://acb.test/api/companies/co1', ''), r.body]), [
    ['/records/item/task-abc123/share', { folder: '営業', expectedVersion: 3 }],
  ])
  const refused = await h.api.share('co1', 'task-old123', '営業', 2)
  assert.equal(refused.success, false)
  assert.equal(!refused.success && refused.error, 'もう部署に出ています。')
})

test('「全社に出す」 says the whole company on purpose (place: company, never a folder) for any record id; a bad id or version sends nothing', async () => {
  const h = harness({
    'POST /api/companies/co1/records/item/project-abc123/share': { status: 200, body: { data: { record: { id: 'project-abc123' } } } },
    'POST /api/companies/co1/records/item/task-wide12/share': { status: 400, body: { code: 'WIDER_THAN_BUNDLE', error: 'このやることは、つながっているまとまりより多くの人には見せられません。' } },
  })
  assert.equal((await h.api.shareCompany('co1', '../project-abc123', 3)).success, false)
  assert.equal((await h.api.shareCompany('co1', 'project-abc123', 1.5)).success, false)
  assert.equal(h.requests.length, 0)
  assert.deepEqual(await h.api.shareCompany('co1', 'project-abc123', 3), { success: true, recordId: 'project-abc123' })
  assert.deepEqual(h.requests.map(r => [r.url.replace('https://acb.test/api/companies/co1', ''), r.body]), [
    ['/records/item/project-abc123/share', { place: 'company', expectedVersion: 3 }],
  ])
  const refused = await h.api.shareCompany('co1', 'task-wide12', 2)
  assert.equal(!refused.success && refused.error, 'このやることは、つながっているまとまりより多くの人には見せられません。')
})

test('a meeting the server asks about waits in あなたの番 to be chosen, once, with its group', () => {
  const meeting: RecordSummary = { ...rec('meeting-00aa11', 'read', { assignee: ME }), type: 'meeting' }
  const q = { recordId: 'meeting-00aa11', title: 'A社 定例', version: 4, meetingAt: '2026-11-04T05:00:00.000Z', readAt: '2026-11-04T06:00:00.000Z', group: { key: 'g1', label: 'A社' }, suggested: null }
  const items = classifyTasks(src({ bundleQuestions: [q], doneToday: [meeting] }))
  assert.equal(items.length, 1)
  assert.deepEqual([items[0].turn, items[0].needsBundle, items[0].waitingFor, items[0].version], ['mine', true, 'どの案件・プロジェクトの会議か選んでください', 4])
  assert.deepEqual(items[0].bundleGroup, { key: 'g1', label: 'A社' })
})

test('a suggested まとまり asks 「『…』の会議ですか？」 and is only carried, never linked by the list', () => {
  const q = { recordId: 'meeting-00aa12', title: 'A社 定例', version: 4, meetingAt: null, readAt: '2026-11-04T06:00:00.000Z', group: { key: 'g1', label: 'A社' }, suggested: { id: 'deal-abcdef01', title: 'A社 研修導入', typeLabel: '案件' } }
  const [item] = classifyTasks(src({ bundleQuestions: [q] }))
  assert.equal(item.waitingFor, '『A社 研修導入』の会議ですか？')
  assert.deepEqual(item.suggestedBundle, { id: 'deal-abcdef01', title: 'A社 研修導入' })
  assert.equal(item.bundle, null)
  // Another is as near: said, so a quick はい is not taken for the only one.
  const [oneOf] = classifyTasks(src({ bundleQuestions: [{ ...q, suggested: { ...q.suggested, others: true } }] }))
  assert.equal(oneOf.waitingFor, '『A社 研修導入』の会議ですか？（ほかにも近いものがあります）')
  const [plain] = classifyTasks(src({ bundleQuestions: [{ ...q, suggested: null }] }))
  assert.equal(plain.suggestedBundle, undefined)
  assert.equal(plain.waitingFor, 'どの案件・プロジェクトの会議か選んでください')
})

test('which meetings ask is the server\'s answer: the app adds none and drops none; an older server asks nothing', async () => {
  const empty = { status: 200, body: { data: { total: 0, records: [] } } }
  const question = (id: string) => ({ recordId: id, title: id, version: 2, meetingAt: null, readAt: '2026-11-04T06:00:00.000Z', group: { key: id, label: id }, suggested: null })
  for (const [answer, expected] of [
    [{ status: 200, body: { data: { days: 7, questions: [question('meeting-free01'), question('meeting-free02')] } } }, ['meeting-free01', 'meeting-free02']],
    [{ status: 404, body: { error: 'Not found' } }, []],
  ] as const) {
    const asked: string[] = []
    const routes: Record<string, { status: number; body: unknown }> = {
      '/api/me': { status: 200, body: { data: { id: ME } } },
      'GET /api/companies/co1/records/my-turn': empty, 'GET /api/companies/co1/records/ai-turn': empty,
      'GET /api/companies/co1/me/minutes/bundle-questions': answer,
    }
    const api = createTasksApi({
      baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} }, now: () => Date.parse('2026-11-05T06:00:00.000Z'),
      fetch: (async (url: string, init: RequestInit) => {
        const path = url.replace('https://acb.test', '')
        asked.push(`${init.method} ${path}`)
        if (path.endsWith('/records/query')) return new Response(JSON.stringify(empty.body), { status: 200 })
        const a = routes[`${init.method} ${path}`] ?? routes[path] ?? { status: 503, body: {} }
        return new Response(JSON.stringify(a.body), { status: a.status })
      }) as unknown as typeof fetch,
    })
    const r = await api.list('co1')
    assert.ok(r.success)
    assert.deepEqual(r.data.items.filter(i => i.needsBundle).map(i => i.id), expected)
    // No meeting is looked up to decide it here.
    assert.equal(asked.some(a => a.includes('/records/item/meeting-')), false)
  }
})

test('a row\'s 案件・プロジェクト chip names the kind as the company calls it (bundle kinds), else the type\'s label', () => {
  const items = classifyTasks(src({
    myTurn: [rec('task-a00001', 'todo'), rec('task-b00001', 'todo')],
    typeLabels: { task: 'タスク', project: 'プロジェクト', deal: '案件' },
    bundles: { 'task-a00001': { id: 'project-abc123', title: '新サービス' }, 'task-b00001': { id: 'deal-abc123', title: 'A社' } },
    bundleKindNames: { project: '取り組み' },
  }))
  assert.equal(items.find(i => i.id === 'task-a00001')?.bundle?.typeLabel, '取り組み')
  assert.equal(items.find(i => i.id === 'task-b00001')?.bundle?.typeLabel, '案件')
})

test('an AI proposal put away (dismissed) is not among today\'s done', () => {
  const items = classifyTasks(src({ doneToday: [rec('task-done01', 'done'), rec('task-prop01', 'dismissed')] }))
  assert.deepEqual(items.map(i => i.id), ['task-done01'])
})

test('bundle kinds: what the server names each department\'s kind, as it answered; a bad company id never reaches it', async () => {
  const kinds = {
    core: { type: 'project', name: '取り組み', source: 'core' },
    departments: [{ departmentId: 'd1', folder: '営業部', kind: { type: 'deal', name: '案件', source: 'plugin' } }],
    kinds: [{ type: 'deal', name: '案件', source: 'plugin' }, { type: 'project', name: '取り組み', source: 'core' }],
  }
  const h = harness({ 'GET /api/companies/co1/records/bundle-kinds': { status: 200, body: { data: kinds } } })
  assert.deepEqual(await h.api.bundleKinds('co1'), { success: true, kinds })
  assert.equal((await h.api.bundleKinds('../x')).success, false)
  assert.equal(h.requests.length, 1)
  // An older server without the route: a failure the screen can fall back from, not a crash.
  const old = harness({})
  const r = await old.api.bundleKinds('co1')
  assert.equal(r.success, false)
})

test('a task only the member sees (their AI made it for them) is in their list whatever department is on screen: the list is read per company, never per department', async () => {
  const empty = { status: 200, body: { data: { total: 0, records: [] } } }
  const mine = rec('task-self01', 'todo', {}, { personal: true })
  const asked: string[] = []
  const routes: Record<string, { status: number; body: unknown }> = {
    '/api/me': { status: 200, body: { data: { id: ME } } },
    'GET /api/companies/co1/records/my-turn': { status: 200, body: { data: { total: 1, records: [mine] } } },
    'GET /api/companies/co1/records/ai-turn': empty,
  }
  const api = createTasksApi({
    baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} }, now: () => Date.parse('2026-11-05T06:00:00.000Z'),
    fetch: (async (url: string, init: RequestInit) => {
      const path = url.replace('https://acb.test', '')
      asked.push(`${init.method} ${path} ${typeof init.body === 'string' ? init.body : ''}`)
      if (path.endsWith('/records/query')) return new Response(JSON.stringify(empty.body), { status: 200 })
      const a = routes[`${init.method} ${path}`] ?? routes[path] ?? { status: 404, body: {} }
      return new Response(JSON.stringify(a.body), { status: a.status })
    }) as unknown as typeof fetch,
  })
  const r = await api.list('co1')
  assert.ok(r.success)
  assert.deepEqual(r.data.items.filter(i => i.id === 'task-self01').map(i => [i.turn, i.personal]), [['mine', true]])
  // Nothing the list asks names a folder: a department tab cannot narrow it.
  assert.equal(asked.some(a => /folder/.test(a)), false)
})

// Owner FB #20 (interaction version 6): a 確認待ち message that is the member's gets the ☑ 「済んだ」; one
// they closed today is in 今日終わったこと with 「元に戻す」 (the undo of that entry); one the AI judged
// or someone else's gets nothing.
test('a 来た連絡: ☑ 「済んだ」 on the member\'s 確認待ち; 「元に戻す」 on one they closed; nothing on the AI\'s or someone else\'s', () => {
  const msg = (id: string, state: string, fields: Record<string, string | null>) => rec(id, state, { requested_by: null, ...fields }, { type: 'interaction' })
  const items = classifyTasks(src({
    myTurn: [msg('interaction-0001', 'unsure', {})],
    aiTurn: [msg('interaction-0002', 'received', {})],
    asked: [msg('interaction-0003', 'unsure', { assignee: 'u-tanaka' })],
    doneToday: [msg('interaction-0004', 'handled', { settled_by: ME }), msg('interaction-0005', 'handled', { settled_by: 'u-tanaka' })],
    typeLabels: { task: 'タスク', interaction: '来た連絡' },
  }))
  const check = (id: string) => items.find(i => i.id === id)?.check
  assert.deepEqual(check('interaction-0001'), { action: 'settle' })
  assert.equal(check('interaction-0002'), undefined)
  assert.equal(check('interaction-0003'), undefined)
  assert.deepEqual(check('interaction-0004'), { action: 'undo', version: 3 })
  assert.equal(items.find(i => i.id === 'interaction-0004')?.turn, 'done')
  assert.equal(check('interaction-0005'), undefined)
})

test('今日終わったこと asks for the 来た連絡 the member settled today (settled_by), and an older server that refuses it still lists', async () => {
  const settled = rec('interaction-0004', 'handled', { requested_by: null, settled_by: ME }, { type: 'interaction', title: '日程のご相談' })
  for (const status of [200, 400]) {
    const bodies: unknown[] = []
    const api = createTasksApi({
      baseUrl: () => 'https://acb.test', cookies: () => ['session=abc'], log: { warn: () => {} }, now: () => Date.parse('2026-11-05T06:00:00.000Z'),
      fetch: (async (url: string, init: RequestInit) => {
        const path = url.replace('https://acb.test', '')
        const body = init.body ? JSON.parse(String(init.body)) as { type?: string } : undefined
        if (path === '/api/me') return new Response(JSON.stringify({ data: { id: ME } }), { status: 200 })
        if (path.endsWith('/records/query')) {
          bodies.push(body)
          if (body?.type === 'interaction') return new Response(JSON.stringify(status === 200 ? { data: { records: [settled] } } : { error: 'Unknown field settled_by' }), { status })
          return new Response(JSON.stringify({ data: { records: [] } }), { status: 200 })
        }
        if (path.endsWith('/records/my-turn') || path.endsWith('/records/ai-turn')) return new Response(JSON.stringify({ data: { records: [] } }), { status: 200 })
        return new Response('{}', { status: 404 })
      }) as unknown as typeof fetch,
    })
    const listed = await api.list('co1')
    assert.ok(listed.success && listed.data.available)
    assert.deepEqual(bodies.find(b => (b as { type?: string }).type === 'interaction'), { type: 'interaction', finishedSince: '2026-11-04T15:00:00.000Z', fields: { settled_by: ME }, limit: 100 })
    assert.deepEqual(listed.data.items.map(i => [i.id, i.turn]), status === 200 ? [['interaction-0004', 'done']] : [])
  }
})

test('a meeting\'s proposals: the buttons follow the type\'s who — every reader of the meeting on task 13, the requester only on an older server', async () => {
  const task13 = coreTypeDefinitions().find(d => d.name === 'task')!
  // An older server's type (task 12): adopt / dismiss / propose_again for requested_by and the roles, no 別のもの.
  const strip = (who: string[]) => who.filter(w => w !== 'link:meeting')
  const older = Object.fromEntries(Object.entries(task13.actions).filter(([n]) => n !== 'keep_apart'))
  const task12 = { ...task13, version: 12, actions: Object.fromEntries(Object.entries(older).map(([n, a]) => [n, { ...a, who: strip(a.who) }])) }
  const proposal = (id: string, requestedBy: string, extra: Record<string, string> = {}) =>
    rec(id, 'proposed', { requested_by: requestedBy, assignee: 'u-tanaka', basis: '来週までに見積を送ります', ...extra })
  const run = async (def: typeof task13) => {
    const h = harness({
      '/api/me': { status: 200, body: { data: { id: ME } } },
      '/api/companies/co1/records/types': { status: 200, body: { data: { types: [{ definition: def }] } } },
      '/api/companies/co1/records/item/meeting-000001': { status: 200, body: { data: { record: { id: 'meeting-000001', fields: { assignee: 'u-reader' } }, links: [] } } },
      'POST /api/companies/co1/records/query': { status: 200, body: { data: { records: [
        proposal('task-p00001', 'u-reader'),
        proposal('task-p00002', ME, { similar_to: 'task-p00001' }),
        proposal('task-p00003', 'u-reader', { similar_to: 'task-p00001', apart_by: 'u-reader' }),
      ] } } },
    })
    const r = await h.api.proposals('co1', 'meeting-000001')
    assert.ok(r.success)
    return r
  }
  const now = await run(task13)
  assert.equal(now.readerId, 'u-reader')
  // Not the reader nor the requester of p1, yet a reader of the meeting (the list came through it): every button.
  assert.deepEqual(now.proposals[0].may, { adopt: true, dismiss: true, proposeAgain: true, keepApart: true })
  assert.equal(now.proposals[0].basis, '来週までに見積を送ります')
  // 「似ている案があります」 until someone says 「別のもの」.
  assert.equal(now.proposals[1].similarTo?.id, 'task-p00001')
  assert.equal(now.proposals[2].similarTo, null)
  const before = await run(task12 as typeof task13)
  assert.deepEqual(before.proposals[0].may, { adopt: false, dismiss: false, proposeAgain: false, keepApart: false })
  assert.deepEqual(before.proposals[1].may, { adopt: true, dismiss: true, proposeAgain: true, keepApart: false })
})

// 使い心地のメモ #40: several 「議事録を確認する：<会議名>」 of one title side by side. Each row carries its meeting's time —
// only from a meeting the server answered (`POST /records/query { type: meeting, ids }` lists only what the member reads now),
// read for all such rows in one query per list, never one detail read per row (PR #831's 222 reads in 20 minutes).
function meetingTimeWorld() {
  const empty = { total: 0, records: [] as unknown[] }
  const review = (id: string) => rec(id, 'todo', { task_kind: 'minutes_review' }, { title: '議事録を確認する：A社 定例' })
  const meeting = (id: string) => ({ id, type: 'meeting', typeVersion: 5, title: 'A社 定例', summary: '', path: null, state: 'read', fields: { meeting_at: '2026-11-24T01:00:00.000Z' }, version: 4, updatedAt: '2026-11-24T02:00:00.000Z' })
  const detail = (r: RecordSummary, links: unknown[]) => ({ data: { record: r, links } })
  const homework = rec('task-hw0001', 'todo')
  const details: Record<string, unknown> = {
    'task-rv0001': detail(review('task-rv0001'), [{ name: 'meeting', direction: 'out', record: meeting('meeting-aaaaaa01') }]),
    'task-rv0002': detail(review('task-rv0002'), [{ name: 'meeting', direction: 'out', record: meeting('meeting-bbbbbb02') }]),
    // Not a 「議事録を確認する」: a meeting's homework says nothing of the meeting's time.
    'task-hw0001': detail(homework, [{ name: 'meeting', direction: 'out', record: meeting('meeting-aaaaaa01') }]),
  }
  const world = {
    /** The meetings the member reads now: what the server answers to the ids query. */
    readable: new Set(['meeting-aaaaaa01', 'meeting-bbbbbb02']),
    detailReads: 0,
    meetingQueries: [] as unknown[],
    now: Date.parse('2026-11-25T06:00:00.000Z'),
  }
  const api = createTasksApi({
    baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} }, now: () => world.now,
    fetch: (async (url: string, init: RequestInit) => {
      const path = url.replace('https://acb.test/api/companies/co1', '')
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
      if (url.endsWith('/api/me')) return json({ data: { id: ME } })
      if (path === '/records/my-turn') return json({ data: { total: 3, records: [review('task-rv0001'), review('task-rv0002'), homework] } })
      if (path === '/records/query') {
        const body = JSON.parse(String(init.body)) as { type?: string; ids?: string[] }
        if (body.type !== 'meeting') return json({ data: empty })
        world.meetingQueries.push(body)
        return json({ data: { total: 0, records: (body.ids ?? []).filter(id => world.readable.has(id)).map(meeting) } })
      }
      const item = /^\/records\/item\/([^/]+)$/.exec(path)
      if (item && init.method === 'GET') {
        world.detailReads++
        return details[item[1]] ? json(details[item[1]]) : new Response('{}', { status: 404 })
      }
      if (path === '/records/ai-turn') return json({ data: empty })
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch,
  })
  /** The task's detail as the server answers it now: the meeting's record only while the member reads it. */
  const withMeeting = (id: string, meetingId: string | null) => {
    details[id] = detail(review(id), [{ name: 'meeting', direction: 'out', ...(meetingId ? { record: meeting(meetingId) } : {}) }])
  }
  return { api, world, withMeeting }
}

test('a 「議事録を確認する」 row carries its meeting\'s time only while the server answers that meeting to the member', async () => {
  const { api, world } = meetingTimeWorld()
  world.readable.delete('meeting-bbbbbb02')
  const r = await api.list('co1')
  assert.ok(r.success)
  const at = Object.fromEntries(r.data.items.map(i => [i.id, i.meetingAt ?? null]))
  assert.deepEqual(at, { 'task-rv0001': '2026-11-24T01:00:00.000Z', 'task-rv0002': null, 'task-hw0001': null })
  // Access to the meeting goes while the task's version stays: the next list no longer shows its time (never kept).
  world.readable.delete('meeting-aaaaaa01')
  const again = await api.list('co1')
  assert.ok(again.success)
  assert.equal(again.data.items.find(i => i.id === 'task-rv0001')?.meetingAt, undefined)
})

test('the meetings\' times cost one query per list: no task detail is read again while its version stays', async () => {
  const { api, world } = meetingTimeWorld()
  assert.ok((await api.list('co1')).success)
  const first = world.detailReads
  assert.equal(world.meetingQueries.length, 1)
  assert.deepEqual(world.meetingQueries[0], { type: 'meeting', ids: ['meeting-aaaaaa01', 'meeting-bbbbbb02'], limit: 2 })
  for (let i = 0; i < 3; i++) assert.ok((await api.list('co1')).success)
  assert.equal(world.detailReads, first)
  assert.equal(world.meetingQueries.length, 4)
})

test('a meeting the member could not read when its 「議事録を確認する」 was first read is looked for again after a while, not on every list', async () => {
  const { api, world, withMeeting } = meetingTimeWorld()
  world.readable.delete('meeting-bbbbbb02')
  withMeeting('task-rv0002', null)
  assert.ok((await api.list('co1')).success)
  const reads = world.detailReads
  // The member is given the meeting; the task's version stays.
  world.readable.add('meeting-bbbbbb02')
  withMeeting('task-rv0002', 'meeting-bbbbbb02')
  const soon = await api.list('co1')
  assert.ok(soon.success)
  assert.equal(world.detailReads, reads)
  assert.equal(soon.data.items.find(i => i.id === 'task-rv0002')?.meetingAt, undefined)
  world.now += 10 * 60_000
  const later = await api.list('co1')
  assert.ok(later.success)
  assert.equal(world.detailReads, reads + 1)
  assert.equal(later.data.items.find(i => i.id === 'task-rv0002')?.meetingAt, '2026-11-24T01:00:00.000Z')
})

// records.md "Audiences": the yes to 「…を変えると、あなたはこの記録を見られなくなります」 goes to the server only as `true`,
// and the server's question comes back with its code (the screen asks with it).
test('the yes to losing sight is sent only as true; the question comes back with its code', async () => {
  const h = harness({ 'POST /api/companies/co1/records/item/task-abc123/actions/hand_over': { status: 409, body: { code: 'WOULD_LOSE_SIGHT', error: '「担当の営業」を変えると、あなたはこの記録を見られなくなります。' } } })
  const r = await h.api.act('co1', 'task-abc123', { action: 'hand_over', expectedVersion: 1 })
  assert.deepEqual(r, { success: false, offline: false, code: 'WOULD_LOSE_SIGHT', error: '「担当の営業」を変えると、あなたはこの記録を見られなくなります。' })
  assert.equal(h.requests.at(-1)?.body?.loseSight, undefined)
  await h.api.act('co1', 'task-abc123', { action: 'hand_over', expectedVersion: 1, loseSight: true })
  assert.equal(h.requests.at(-1)?.body?.loseSight, true)
  await h.api.act('co1', 'task-abc123', { action: 'hand_over', expectedVersion: 1, loseSight: 'yes' } as never)
  assert.equal(h.requests.at(-1)?.body?.loseSight, undefined)
})
