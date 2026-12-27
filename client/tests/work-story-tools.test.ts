/**
 * The AI's tools of 「仕事の説明」 (electron/features/work-stories). What a person said must not fall out on the way through
 * the AI, and what the AI was told is what is saved:
 * - only the places handed over change; all of a call's changes stand or none does; what a change took away is answered;
 * - a draft that moved is changed where it stands now, once, and never when that takes away what another consultation wrote; a picture drawn from an older draft is not put over a newer one;
 * - a number the earlier version gives to another box is not given to a new one;
 * - no answer to a write is never said to be a failure;
 * - a long story is answered by its numbers, with what was not read named;
 * - nobody present (a run): no tools; a token that only reads: no writing.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkStoryTools } from '../electron/features/work-stories/tools'
import { RecordsApiError, type RecordTurnAccess } from '../electron/records/api'
import type { WorkStory } from '../../shared/core/work-story'

const ID = 'work_story-0123456789ab'
const story = (over: Partial<WorkStory> = {}): WorkStory => ({
  format: 1, title: '架空の備品の注文', trouble: '毎回聞かれる',
  flow: 'flowchart TD\n  s1["頼まれる"] --> s2{"在庫はあるか"}\n  s2 -->|はい| s3["渡す"]\n  s2 -->|いいえ| s4["注文する"]',
  notes: [{ at: 's1', text: '口頭で来る' }, { at: 's1', text: 'たまにメール' }, { at: 's2>s4', text: '残り2個から' }], open: [{ at: 's4', text: '推測：上限がある' }], from: [], ...over,
})

type Place = { at: string; notes: unknown[]; open: unknown[]; picture_lines?: string[] }
type Answer = { [field: string]: unknown; code?: string; error: string; rev: number; next_number: string; bare: Array<{ at: string }>; places: Place[]; cut: string }
type Draft = { rev: number; base: number | null; story: WorkStory } | null
/** The server as the tools see it: a draft with its rev, versions, and what was asked of it. */
function world(draft: Draft, opts: { versions?: Record<number, WorkStory>; beforePut?: (w: { draft: Draft }) => void; fail?: string; scope?: 'read' | 'act'; bound?: boolean } = {}) {
  const state = { draft, writes: [] as Array<{ method: string; body: Record<string, unknown> }> }
  const access: RecordTurnAccess = {
    scope: opts.scope ?? 'act', ...(opts.bound ? { boundToRun: true } : {}), close: async () => {},
    async call(method, path, body) {
      if (method === 'GET') {
        const version = /\/versions\/(\d+)$/.exec(path)
        if (version) return { story: opts.versions?.[Number(version[1])] ?? null }
        return structuredClone({ title: 'x', versions: Object.keys(opts.versions ?? {}).map(v => ({ version: Number(v), kind: 'now' })), draft: state.draft })
      }
      if (opts.fail) throw new RecordsApiError(opts.fail, opts.fail)
      const b = body as { story: WorkStory; rev: number; base: number | null }
      if (method === 'POST') { state.writes.push({ method, body: b as never }); return { id: ID, rev: 1 } }
      opts.beforePut?.(state)
      if (b.rev !== (state.draft?.rev ?? 0)) throw new RecordsApiError('DRAFT_MOVED', 'moved')
      state.writes.push({ method, body: b as never })
      state.draft = { rev: b.rev + 1, base: b.base, story: b.story }
      return { rev: b.rev + 1 }
    },
  }
  const tools = createWorkStoryTools(access)
  const run = async (name: string, input: unknown) => JSON.parse(await tools!.execute(name, input)) as Answer
  return { state, tools, write: (input: unknown) => run('work_story_write', input), read: (input: unknown) => run('work_story_read', input) }
}

test('only what is handed over changes: the rest of what the person said is saved as it was, and what was taken away is answered', async () => {
  const w = world({ rev: 3, base: null, story: story() })
  const said = await w.write({ id: ID, changes: {
    picture: [{ find: 's3["渡す"]', replace: 's3["渡して控えに書く"]\n  s3 --> s5["月末に数える"]' }],
    notes: [{ at: 's3', add: '控えは紙' }, { at: 's1', set: ['口頭で来る', '月に4回'] }, { at: 's2 > s4', add: '残り2個から' }],
  } })
  assert.deepEqual(w.state.draft, { rev: 4, base: null, story: story({
    flow: story().flow.replace('s3["渡す"]', 's3["渡して控えに書く"]\n  s3 --> s5["月末に数える"]'),
    notes: [{ at: 's2>s4', text: '残り2個から' }, { at: 's3', text: '控えは紙' }, { at: 's1', text: '口頭で来る' }, { at: 's1', text: '月に4回' }],
  }) })
  assert.deepEqual(said.replaced, [{ kind: 'notes', at: 's1', was: ['たまにメール'] }])
  assert.deepEqual(said.bare.map(b => b.at), ['s2', 's5', 's4'])
  assert.equal(said.next_number, 's6')
})

test('one place that cannot be told apart, or a shape that is not a story: nothing of the call is saved', async () => {
  const w = world({ rev: 1, base: null, story: story() })
  for (const [picture, found] of [[{ find: 's2', replace: 's9' }, 3], [{ find: 'どこにも無い', replace: '' }, 0]] as const) {
    const said = await w.write({ id: ID, changes: { notes: [{ at: 's3', add: '控えは紙' }], picture: [picture] } })
    assert.deepEqual([said.code, said.found], ['NOT_ONE_PLACE', found])
  }
  assert.equal((await w.write({ id: ID, changes: { title: ' ', notes: [{ at: 's3', add: '控えは紙' }] } })).code, 'BAD_STORY')
  assert.deepEqual(w.state.writes, [])
})

test('a draft another consultation changed meanwhile: the same places are changed on it, once; a picture drawn anew is not put over it', async () => {
  const other = story({ notes: [...story().notes, { at: 's4', text: 'ほかの相談で書いた' }] })
  const moved = (times: number) => (s: { draft: Draft }) => { if (times-- > 0) s.draft = { rev: s.draft!.rev + 1, base: null, story: other } }
  const once = world({ rev: 1, base: null, story: story() }, { beforePut: moved(1) })
  assert.equal((await once.write({ id: ID, changes: { notes: [{ at: 's3', add: '控えは紙' }] } })).rev, 3)
  assert.deepEqual(once.state.draft!.story.notes, [...other.notes, { at: 's3', text: '控えは紙' }])

  // Another consultation wrote at the same number: the list the AI meant to put in its place is another one now.
  const there = story({ notes: [...story().notes, { at: 's1', text: 'ほかの相談で書いた' }] })
  const same = world({ rev: 1, base: null, story: story() }, { beforePut: s => { if (s.draft!.rev === 1) s.draft = { rev: 2, base: null, story: there } } })
  assert.equal((await same.write({ id: ID, changes: { notes: [{ at: 's1', set: ['月に4回'] }] } })).code, 'DRAFT_MOVED')
  assert.deepEqual(same.state.draft!.story, there)

  const twice = world({ rev: 1, base: null, story: story() }, { beforePut: moved(2) })
  assert.equal((await twice.write({ id: ID, changes: { notes: [{ at: 's3', add: '控えは紙' }] } })).code, 'DRAFT_MOVED')

  const anew = world({ rev: 1, base: null, story: story() }, { beforePut: moved(1) })
  assert.equal((await anew.write({ id: ID, changes: { redraw: { rev: 1, flow: 'flowchart TD\n  s1["頼まれる"]' } } })).code, 'DRAWN_FROM_ANOTHER')
  assert.equal(anew.state.draft!.story.flow, story().flow)
  // From the draft it was read from: the picture is new, what was said stays, and what has no box any more is told.
  const said = await anew.write({ id: ID, changes: { redraw: { rev: 2, flow: 'flowchart TD\n  s1["頼まれる"]' } } })
  assert.deepEqual(said.not_in_picture, ['s2>s4', 's4'])
  assert.deepEqual(anew.state.draft!.story.notes, other.notes)
})

test('after handing over: the first change starts from the newest version, and a number it gives to another box is not used again', async () => {
  const w = world(null, { versions: { 1: story({ title: '古い' }), 2: story() } })
  assert.equal((await w.write({ id: ID, changes: { picture: [{ find: '\n  s2 -->|いいえ| s4["注文する"]', replace: '' }] } })).next_number, 's5')
  assert.deepEqual([w.state.writes[0].body.rev, w.state.writes[0].body.base], [0, 2])
  const again = (box: string) => w.write({ id: ID, changes: { picture: [{ find: 's3["渡す"]', replace: `s3["渡す"] --> ${box}` }] } })
  const said = await again('s4["部長に聞く"]')
  assert.deepEqual([said.code, said.numbers, said.next_number], ['NUMBER_USED', ['s4'], 's5'])
  // Told the same by a read and by a change that draws nothing.
  assert.equal((await w.read({ id: ID })).next_number, 's5')
  assert.equal((await w.write({ id: ID, changes: { title: '備品' } })).next_number, 's5')
  // The same box put back is the same box.
  assert.equal((await again('s4["注文する"]')).rev, 3)
})

test('making one: the record is linked by its id; no answer from the server is never said to be a failure', async () => {
  const { title, trouble, flow, notes, open } = story()
  const create = { title, trouble, flow, notes, open }
  const w = world(null)
  const said = await w.write({ create })
  assert.equal(said.link, `[架空の備品の注文](acb-record:${ID})`)
  assert.deepEqual(w.state.writes[0].body.story, story())
  assert.match(String(w.state.writes[0].body.requestId), /^[A-Za-z0-9_-]{8,64}$/)
  assert.match((await world(null, { fail: 'OFFLINE' }).write({ create })).error, /確かめられませんでした/)
  assert.equal((await world(null, { fail: 'FEATURE_OFF' }).write({ create })).error, 'FEATURE_OFF')
  assert.equal((await w.write({ id: ID, create, changes: {} })).code, 'BAD_INPUT')
})

test('reading: a box comes with its arrows and the lines of the picture it is in; a long story by its numbers, naming what was not read', async () => {
  const w = world({ rev: 5, base: null, story: story() })
  assert.deepEqual((await w.read({ id: ID })).story, story())
  const { places } = await w.read({ id: ID, at: ['s4'] })
  assert.deepEqual(places, [{ at: 's4', notes: [{ at: 's2>s4', text: '残り2個から' }], open: story().open, picture_lines: ['  s2 -->|いいえ| s4["注文する"]'] }])

  const spaced = world({ rev: 5, base: null, story: story({ notes: [{ at: 's2 > s4', text: '残り2個から' }] }) })
  assert.equal((await spaced.read({ id: ID, at: ['s4'] })).places[0].notes.length, 1)

  const long = world({ rev: 5, base: null, story: story({ from: [{ at: 's4', was: ['s9'] }], notes: ['s1', 's2', 's3'].map(at => ({ at, text: at + 'あ'.repeat(30_000) })) }) })
  const whole = await long.read({ id: ID })
  assert.ok(whole.too_long && !('story' in whole))
  assert.deepEqual([whole.flow, whole.trouble, whole.from, whole.explained_at], [story().flow, '毎回聞かれる', [{ at: 's4', was: ['s9'] }], ['s1', 's2', 's3']])
  const some = await long.read({ id: ID, at: ['s1', 's2', 's3'] })
  assert.deepEqual([some.places.map(p => p.at), some.not_read], [['s1'], ['s2', 's3']])
  assert.match((await world({ rev: 1, base: null, story: story({ notes: [{ at: 's1', text: 'あ'.repeat(90_000) }] }) }).read({ id: ID, at: ['s1'] })).cut, /途中まで/)
})

test('nobody present: no tools. A token that only reads: no writing', () => {
  assert.equal(world(null, { bound: true }).tools, null)
  assert.deepEqual(world(null, { scope: 'read' }).tools!.specs.map(s => s.name), ['work_story_read'])
})
