/**
 * The card of a 「仕事の説明」 (shared/work-story-card.ts, electron/features/work-stories/ipc.ts). Fictional data.
 *
 * Guards: what stands before the person needs no choosing and never hides what came back; only the main window presses, and
 * only a well-formed press goes; a press sends what the card drew; without an answer it is never said to have gone.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createWorkStoryHttp, registerWorkStoryIpc } from '../electron/features/work-stories/ipc'
import type { IpcInvokeEvent, IpcRegistrar } from '../electron/ipc/registrar'
import { chooseStory, lastReceiver, readStoryPress, STORY_WORDS as W, type StoryPress } from '../shared/work-story-card'
import { historyLines } from '../shared/record-views'
import type { LedgerEntry } from '../../shared/core/record-ledger'
import type { StoryRead } from '../../shared/types/work-stories'
import { draftOf, line, VIEWS, viewOf } from './ui/fixtures/story-card'
import { COMPARED, DONE } from './ui/fixtures/work-stories'

const SPEAKER = 'u-tanaka'
const MAKER = 'u-sato'

void test('what stands before the person, and the one press on it', () => {
  const cases: Array<[string, StoryRead, string, ReturnType<typeof chooseStory>]> = [
    ['told, not handed over', VIEWS.first, SPEAKER, { version: null, against: null, press: 'handOver' }],
    ['just handed over: the draft that says the same is none', VIEWS.handed, SPEAKER, { version: 1, against: null, press: 'pass' }],
    ['a proposal came back', VIEWS.proposed, SPEAKER, { version: 2, against: 1, press: 'agree' }],
    ['…the maker who sent it sees how the work is now', { ...VIEWS.proposed, draft: null }, MAKER, { version: 1, against: null, press: 'pass' }],
    ['…and a third person on the list may not answer it', { ...VIEWS.proposed, draft: null }, 'u-suzuki', { version: 1, against: null, press: 'pass' }],
    ['its writer writes on: theirs first', VIEWS.both, SPEAKER, { version: null, against: 1, press: 'handOver' }],
    ['the maker writes on what was handed over', VIEWS.proposing, MAKER, { version: null, against: 1, press: 'propose' }],
    ['switched off: only to be read', { ...VIEWS.proposed, writable: false }, SPEAKER, { version: 1, against: null, press: null }],
    ['switched off, a draft', { ...VIEWS.first, writable: false }, SPEAKER, { version: null, against: null, press: null }],
    ['nothing left', viewOf({ versions: [{ ...line(1, 'now', SPEAKER, 'done'), erased: true }] }), SPEAKER, null],
  ]
  for (const [name, view, me, expected] of cases) assert.deepEqual(chooseStory(view, me), expected, name)
})

void test('what was not written from how the work is now says so, and is not compared with it', () => {
  const now3 = [line(1, 'now', SPEAKER, 'done'), line(2, 'now', SPEAKER, 'talking', 1)]
  assert.deepEqual(chooseStory(viewOf({ versions: now3, draft: draftOf('proposed', 1) }), SPEAKER), { version: null, against: null, behind: 2, press: 'handOver' })
  assert.deepEqual(chooseStory(viewOf({ versions: now3, draft: draftOf('proposed', 1) }), MAKER), { version: null, against: null, behind: 2, press: 'propose' })
  assert.deepEqual(chooseStory(viewOf({ versions: now3, draft: draftOf('proposed') }), SPEAKER), { version: null, against: null, behind: 2, press: 'handOver' }, 'from no version')
  const gone = [now3[0], { ...now3[1], erased: true as const }]
  assert.deepEqual(chooseStory(viewOf({ versions: gone, draft: draftOf('proposed', 1) }), SPEAKER)?.behind, 2, 'the newest, its text erased')
  // Written on from a proposal that went on from the work now; and from one that has become it.
  const proposal = [line(1, 'now', SPEAKER, 'done'), line(2, 'proposal', MAKER, 'proposed', 1)]
  assert.deepEqual(chooseStory(viewOf({ versions: proposal, draft: draftOf('talking', 2) }), MAKER), { version: null, against: 1, press: 'propose' })
  assert.deepEqual(chooseStory(viewOf({ versions: [...proposal, line(3, 'now', SPEAKER, 'proposed', 2)], draft: draftOf('talking', 2) }), MAKER), { version: null, against: 3, press: 'propose' })
  for (const press of ['handOver', 'propose', 'agree'] as const) assert.match(W.behind(W.draftSide, 3, press), /（3版）が変わる前の版から書いたものです。.*置き換わります/)
})

void test('of two proposals from the same version, the second does not have what the first made of the work', () => {
  const versions = [line(1, 'now', SPEAKER, 'done'), line(2, 'proposal', MAKER, 'proposed', 1), line(3, 'proposal', 'u-suzuki', 'talking', 1), line(4, 'now', SPEAKER, 'proposed', 2)]
  const view = viewOf({ versions })
  assert.deepEqual(chooseStory(view, SPEAKER), { version: 4, against: null, press: 'pass' }, 'older than how the work is now: not put before them')
  assert.deepEqual(chooseStory(view, SPEAKER, 3), { version: 3, against: null, behind: 4, press: 'agree' })
  assert.deepEqual(chooseStory(view, SPEAKER, 2), { version: 2, against: 1, press: null }, 'agreed to already')
  const since = viewOf({ versions: [...versions, line(5, 'now', SPEAKER, 'talking', 4)] })
  assert.deepEqual(chooseStory(since, SPEAKER, 2), { version: 2, against: null, behind: 5, press: 'agree' }, 'and once more, when the work was said another way since')
})

void test('a draft that goes back to what an earlier version said is still a draft to hand over', () => {
  const versions = [line(1, 'now', SPEAKER, 'done'), line(2, 'now', SPEAKER, 'talking', 1)]
  assert.deepEqual(chooseStory(viewOf({ versions, draft: draftOf('done', 2) }), SPEAKER), { version: null, against: 2, press: 'handOver' })
})

void test('whom it was handed to last is whom it goes to next', () => {
  const tasks = [{ id: 'task-1', version: 1, assignee: 'u-suzuki' }, { id: 'task-2', version: 2, assignee: MAKER }, { id: 'task-3', version: 3, assignee: SPEAKER }]
  assert.equal(lastReceiver(viewOf({ tasks }), SPEAKER), MAKER)
  assert.equal(lastReceiver(VIEWS.first, SPEAKER), null)
})

const HAND: StoryPress = { kind: 'handOver', requestId: 'press-0001', recordVersion: 4, of: { rev: 3 }, hash: 'done', assignee: MAKER, to: { type: 'group', id: 'g-make' } }
type Reply = { status: number; body: unknown } | 'none'
function world(post: Reply, view: StoryRead | null | 'none' = VIEWS.proposed) {
  const sent: Array<[string, unknown]> = []
  const pressed: string[] = []
  const http = createWorkStoryHttp({
    baseUrl: () => 'https://acb.example/', cookies: () => ['s=1'], userId: () => SPEAKER, pressed: c => pressed.push(c),
    fetch: (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname.replace('/api/companies/co-1/work-stories/', '')
      sent.push([`${init.method} ${path}`, init.body ? JSON.parse(init.body as string) : undefined])
      const version = /\/versions\/(\d+)$/.exec(path)
      const r: Reply = init.method === 'POST' ? post : view === 'none' ? 'none' : view === null ? { status: 404, body: { error: 'Not found' } }
        : { status: 200, body: { data: version ? { ...view.versions[Number(version[1]) - 1], story: version[1] === '2' ? COMPARED : DONE } : view } }
      if (r === 'none') throw new Error('offline')
      return new Response(JSON.stringify(r.body), { status: r.status })
    }) as typeof fetch,
  })
  return { ...http, sent, pressed }
}

void test('read: the content that matters now, with the one it is told against', async () => {
  const r = await world('none').card('co-1', 'work_story-hiring01', { kind: 'read' })
  assert.ok(r.ok && r.now)
  assert.deepEqual([r.now.story, r.now.against, r.now.me], [COMPARED, DONE, SPEAKER])
  assert.deepEqual(await world('none', null).card('co-1', 'work_story-hiring01', { kind: 'read' }), { ok: true, now: null })
})

void test('each press goes to its own address with what was on the card, and the story is read again', async () => {
  const seen = { requestId: 'press-0001', recordVersion: 4, hash: 'done' }
  const cases: Array<[StoryPress, string, unknown]> = [
    [HAND, '/hand-over', { ...seen, rev: 3, assignee: MAKER, to: { type: 'group', id: 'g-make' } }],
    [{ kind: 'handOver', of: { version: 1 }, assignee: 'u-suzuki', ...seen }, '/hand-over', { ...seen, version: 1, assignee: 'u-suzuki' }],
    [{ kind: 'propose', rev: 3, ...seen }, '/propose', { ...seen, rev: 3 }],
    [{ kind: 'agree', version: 2, ...seen }, '/versions/2/agree', seen],
    [{ kind: 'discard', rev: 3 }, '/discard-draft', { rev: 3 }],
  ]
  for (const [press, path, body] of cases) {
    const w = world({ status: 200, body: { data: { version: 3, task: 'task-9' } } })
    assert.ok((await w.card('co-1', 'work_story-hiring01', press)).ok)
    assert.deepEqual(w.sent[0], [`POST work_story-hiring01${path}`, body])
    assert.equal(w.sent[1][0], 'GET work_story-hiring01')
    assert.deepEqual(w.pressed, ['co-1'])
  }
})

void test('agreed, with its proposer off the list since: that they are not told is said', async () => {
  const r = await world({ status: 200, body: { data: { version: 3, task: null } } }).card('co-1', 'work_story-hiring01', { kind: 'agree', version: 2, requestId: 'press-0001', recordVersion: 4, hash: 'proposed' })
  assert.ok(r.ok && r.untold)
})

void test('done, and what it is now could not be read: it is said to be done, never that it is gone', async () => {
  const r = await world({ status: 200, body: { data: { version: 3, task: 'task-9' } } }, 'none').card('co-1', 'work_story-hiring01', HAND)
  assert.deepEqual(r, { ok: true })
})

void test('refused: the server\'s words; no answer: that it is not known, never that it went', async () => {
  const said = async (post: Reply) => {
    const r = await world(post).card('co-1', 'work_story-hiring01', HAND)
    if (r.ok) return 'ok'
    assert.equal(r.unanswered === true, r.said === W.unsure, 'not known to have been refused: the same press again is that press')
    return r.said
  }
  assert.equal(await said({ status: 409, body: { error: '中身が変わりました', code: 'VERSION_CONFLICT' } }), '中身が変わりました')
  assert.equal(await said('none'), W.unsure)
  // A guard's own words are no words for a member.
  for (const [status, body] of [[401, { error: 'Unauthorized', code: 'UNAUTHORIZED' }], [404, { error: 'Not found' }], [500, { error: 'x', code: 'X' }]] as const) assert.equal(await said({ status, body }), W.unsure)
})

void test('only the main window, and only a well-formed press', async () => {
  let handler: ((event: IpcInvokeEvent, ...args: unknown[]) => unknown) | undefined
  const reached: unknown[] = []
  registerWorkStoryIpc({ handle: (_: string, h: never) => { handler = h } } as unknown as IpcRegistrar, {
    card: async (...args) => { reached.push(args); return { ok: true, now: null } }, fromMainWindow: event => event.sender.id === 1,
  })
  const call = (window: number, ...args: unknown[]) => handler!({ sender: { id: window } } as IpcInvokeEvent, ...args)
  const no = { ok: false, said: W.notHere }
  assert.deepEqual(await call(2, 'co-1', 'work_story-hiring01', HAND), no)
  for (const args of [['co/1', 'work_story-hiring01', HAND], ['co-1', 'work_story-../x', HAND], ['co-1', 'task-hiring01', HAND], ['co-1', 'work_story-hiring01', { kind: 'approve' }]]) assert.deepEqual(await call(1, ...args), no)
  assert.deepEqual(reached, [])
  for (const bad of [{ ...HAND, to: { type: 'user', id: 'u' } }, { ...HAND, hash: '' }, { ...HAND, of: { rev: 0 } }, { ...HAND, of: undefined }, { ...HAND, assignee: undefined }, { kind: 'discard' }]) {
    assert.equal(readStoryPress(bad), null, JSON.stringify(bad))
  }
  assert.deepEqual(readStoryPress({ ...HAND, more: 1 }), HAND, 'nothing else goes with it')
  assert.deepEqual(await call(1, 'co-1', 'work_story-hiring01', HAND), { ok: true, now: null })
})

void test('its 経緯 is told in words, and the title it had before the first hand-over is not in it', () => {
  const entry = (action: string, changes: LedgerEntry['changes'] = []) => ({ recordId: 'work_story-hiring01', version: 2, action, actorId: SPEAKER, actorKind: 'human', at: '2026-12-26T03:00:00.000Z', note: '', changes } as unknown as LedgerEntry)
  const said = (e: LedgerEntry) => historyLines([e], undefined, { [SPEAKER]: '田中' })[0].text
  assert.equal(said(entry('hand_over', [{ field: 'record.title', before: null, after: '採用の受付' }])), '田中：渡しました（「採用の受付」）')
  assert.equal(said(entry('hand_over', [{ field: 'record.title', before: '採用', after: '採用の受付' }])), '田中：渡しました（「採用」→「採用の受付」）')
  for (const action of ['keep', 'propose', 'agree', 'invite']) assert.doesNotMatch(said(entry(action)), /[a-z]/)
})
