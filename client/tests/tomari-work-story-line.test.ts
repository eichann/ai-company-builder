/**
 * とまり's one-line offer of 「仕事の説明」 (electron/features/tomari/work-story-line-tool.ts,
 * client/shared/tomari-work-story-line.ts). Guards:
 * - the app, not the AI, keeps the once-a-day note: a second offer the same local day has no line, the next day has one;
 * - a note or a file that cannot be read is never written over, and no line is offered then;
 * - a company with 「仕事の説明」 off gets no tool and no instruction bytes at all;
 * - a declined work is its short name and day only — never the member's sentence — and nothing reaches the server;
 * - ［まとめを聞く］'s read-only turn and a consultation とまり handed work to never get the tool;
 * - 「全部忘れる」 forgets the declined names but not the day's anti-repeat mark.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { createTomariStore } from '../electron/features/tomari/store'
import { tomariWorkStoryLineProvider, TOMARI_WORK_STORY_LINE_TOOL } from '../electron/features/tomari/work-story-line-tool'
import { tomariTurnNarrowing } from '../electron/features/tomari/turn'
import { createRecordTools, type RecordToolProvider } from '../electron/records/tools'
import type { RecordTurnAccess } from '../electron/records/api'
import type { NarrowedTurnContext } from '../electron/features/chat/narrowed-turn'
import { emptyTomariState, tomariStateJson } from '../shared/tomari-file'
import {
  TOMARI_WORK_STORY_LINE, TOMARI_WORK_STORY_LINE_KEY, TOMARI_WORK_STORY_LINE_NAME_MAX, tomariWorkStoryLineDay,
  type TomariWorkStoryLineNote,
} from '../shared/tomari-work-story-line'
import { defaultFeatures, type CompanyFeatures } from '../../shared/core/features'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../shared/core/outside-text'

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })

function world() {
  const root = makeTempDir('acb-tomari-work-story-line-')
  roots.push(root)
  const dir = path.join(root, 'tomari')
  const user = 'user_a'
  const session = ['cookie-user_a']
  const store = createTomariStore({
    dir: () => dir, userId: () => user, session: () => session, log: { warn: () => {} },
  })
  return {
    store,
    folder: path.join(dir, user, 'co'),
    stateFile: path.join(dir, user, 'co', 'state.json'),
  }
}

const features = (workStories: boolean): CompanyFeatures => ({ ...defaultFeatures(), workStories })

function fakeAccess() {
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  const access: RecordTurnAccess = {
    scope: 'act', memberTurn: true,
    async call(method, p, body) { calls.push({ method, path: p, body }); return { ok: true } },
    async close() {},
  }
  return { access, calls }
}

async function lineTools(store: ReturnType<typeof createTomariStore>, opts: { now: () => number; on?: boolean }) {
  const provider = tomariWorkStoryLineProvider({
    store, workStoriesOn: turn => turn?.features.workStories === true, now: opts.now,
  })('co')
  const { access, calls } = fakeAccess()
  const made = await provider(access, undefined, { features: features(opts.on ?? true) })
  return { made, calls }
}

const dayMs = (day: number) => new Date(2026, 11, day, 10).getTime()

test('the app keeps the once-a-day note: never twice in one local day, again the next day', async () => {
  const w = world()
  let now = dayMs(28)
  const { made } = await lineTools(w.store, { now: () => now })
  assert.ok(made)
  assert.deepEqual(made.specs.map(s => s.name), [TOMARI_WORK_STORY_LINE_TOOL])
  assert.ok(made.instructions.includes(TOMARI_WORK_STORY_LINE_TOOL))
  const first = JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'offer' }))
  assert.equal(first.line, TOMARI_WORK_STORY_LINE)
  assert.deepEqual(first.declined, [])
  const second = JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'offer' }))
  assert.equal(second.code, 'ALREADY_TODAY')
  assert.equal(second.line, undefined)
  now = dayMs(29)
  const tomorrow = JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'offer' }))
  assert.equal(tomorrow.line, TOMARI_WORK_STORY_LINE)
})

test('a malformed note is not read as never shown and is not written over', async () => {
  const w = world()
  fs.mkdirSync(w.folder, { recursive: true })
  const before = tomariStateJson(emptyTomariState(), { [TOMARI_WORK_STORY_LINE_KEY]: { version: 999, shownDay: null, declined: [] } })
  fs.writeFileSync(w.stateFile, before)
  const { made } = await lineTools(w.store, { now: () => dayMs(28) })
  assert.ok(made)
  const answer = JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'offer' }))
  assert.equal(answer.code, 'NOTE_UNREADABLE')
  assert.equal(answer.line, undefined)
  assert.equal(fs.readFileSync(w.stateFile, 'utf8'), before)
})

test('a state file that cannot be read gives no line and no fresh note', async () => {
  const w = world()
  fs.mkdirSync(w.folder, { recursive: true })
  fs.writeFileSync(w.stateFile, '{ broken')
  const { made } = await lineTools(w.store, { now: () => dayMs(28) })
  assert.ok(made)
  const answer = JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'offer' }))
  assert.equal(answer.code, 'NOTE_UNREADABLE')
  assert.equal(answer.line, undefined)
  assert.equal(fs.existsSync(w.stateFile), false, 'the broken file was kept aside and nothing was written in its place')
})

test('a company with 「仕事の説明」 off gets no tool and no instructions at all', async () => {
  const w = world()
  const { made, calls } = await lineTools(w.store, { now: () => dayMs(28), on: false })
  assert.equal(made, null)
  assert.deepEqual(calls, [])
  // In the turn's record tools, exactly zero bytes are added while the switch is off.
  const provider = tomariWorkStoryLineProvider({ store: w.store, workStoriesOn: turn => turn?.features.workStories === true })('co')
  const accessWithFeatures = () => {
    const access: RecordTurnAccess = {
      scope: 'act', memberTurn: true,
      async call(_method, p) {
        if (p === '/types') return { types: [], features: features(false) }
        if (p === '/plugins') return { plugins: [] }
        return { ok: true }
      },
      async close() {},
    }
    return access
  }
  const without = await createRecordTools(accessWithFeatures(), undefined, { toolProviders: [] })
  const withLine = await createRecordTools(accessWithFeatures(), undefined, { toolProviders: [provider] })
  assert.deepEqual(withLine.specs.map(s => s.name), without.specs.map(s => s.name))
  assert.equal(withLine.instructions, without.instructions)
})

test('a declined work is a short name and day only: never the member\'s sentence, never the server', async () => {
  const w = world()
  const now = dayMs(28)
  const { made, calls } = await lineTools(w.store, { now: () => now })
  assert.ok(made)
  const sentence = '請求書の転記が毎回面倒で、開いてコピーして貼って確認して、終わったかどうかまで見直すのが本当に手間'
  assert.ok(sentence.length > TOMARI_WORK_STORY_LINE_NAME_MAX)
  const refused = JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'declined', work: sentence }))
  assert.equal(refused.noted, undefined)
  const written = JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'declined', work: '請求書の\u0007転記' }))
  assert.equal(written.noted, undefined, 'a control character is not a short name')
  const noted = JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'declined', work: '請求書の転記' }))
  assert.equal(noted.noted, true)
  const raw = fs.readFileSync(w.stateFile, 'utf8')
  const note = (JSON.parse(raw) as Record<string, unknown>)[TOMARI_WORK_STORY_LINE_KEY] as TomariWorkStoryLineNote
  assert.deepEqual(note.declined, [{ name: '請求書の転記', day: tomariWorkStoryLineDay(now) }])
  assert.deepEqual(Object.keys(note.declined[0]).sort(), ['day', 'name'])
  assert.equal(raw.includes(sentence), false)
  const offer = JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'offer' }))
  assert.equal(offer.outsideNote, OUTSIDE_VALUE_NOTE)
  assert.deepEqual(offer.declined, [{ name: outsideValue('請求書の転記'), day: tomariWorkStoryLineDay(now) }])
  assert.deepEqual(calls, [], 'the note never leaves this PC')
})

test('全部忘れる forgets declined names but keeps the anti-repeat day', async () => {
  const w = world()
  const now = dayMs(28)
  const { made } = await lineTools(w.store, { now: () => now })
  assert.ok(made)
  assert.equal(JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'declined', work: '請求書の転記' })).noted, true)
  assert.equal(JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'offer' })).line, TOMARI_WORK_STORY_LINE)
  const handle = w.store.forSignedIn('co')!
  assert.equal(handle.forgetAll(handle.read()!.revision), true)
  const note = (JSON.parse(fs.readFileSync(w.stateFile, 'utf8')) as Record<string, unknown>)[TOMARI_WORK_STORY_LINE_KEY] as TomariWorkStoryLineNote
  assert.equal(note.shownDay, tomariWorkStoryLineDay(now))
  assert.deepEqual(note.declined, [])
  const again = JSON.parse(await made.execute(TOMARI_WORK_STORY_LINE_TOOL, { do: 'offer' }))
  assert.equal(again.code, 'ALREADY_TODAY')
  assert.equal(again.line, undefined)
})

test("［まとめを聞く］ read-only turn and a handed consultation never get the tool", () => {
  const TOMARI = 'tomari-conv'
  const HANDED = 'handed-conv'
  const marker: RecordToolProvider = async () => null
  const narrowing = tomariTurnNarrowing({
    isTomari: id => id === TOMARI, isHanded: id => id === HANDED, reads: () => [], workStoryLine: () => marker,
  })
  const context = (conversationId: string, readOnly: boolean): NarrowedTurnContext => ({ conversationId, ownWords: null, memberMessageId: 'm1', readOnly })
  const tomari = narrowing.turnOf(TOMARI)!
  assert.ok(tomari.reads!('co', context(TOMARI, false)).includes(marker), 'an ordinary とまり turn has it')
  assert.equal(tomari.readOnlyFor?.('ts-msg-1'), true)
  assert.ok(!tomari.reads!('co', context(TOMARI, tomari.readOnlyFor!('ts-msg-1'))).includes(marker), 'the read-only summing turn does not')
  const handed = narrowing.turnOf(HANDED)!
  assert.ok(handed, 'a handed consultation is narrowed')
  assert.ok(!handed.reads!('co', context(HANDED, false)).includes(marker), 'a handed consultation does not')
})
