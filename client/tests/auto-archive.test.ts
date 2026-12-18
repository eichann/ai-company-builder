// Putting consultations away by themselves (archive memo stage B, 2026-12-04; chat-ui-and-history.md "The archive"):
// the one decision (`keptBecause`, asked again right before each move), its triggers (10 s after an app-started one is
// held nowhere, the sweep), and what the member does with them (［戻す］, 「（前の版）」, deleting a blank tab).
// The real history store on a temporary folder; main's facts (turns, とまり, 「伝える」, windows) are switches.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ChatHistoryStore } from '../electron/chat-history-store'
import { ArchiveDisk } from '../electron/chat-history-archive'
import {
  APP_STARTED_AFTER_MS, MEMBER_UNTOUCHED_MS, SWEEP_BATCH, createAutoArchive, type ConsultationUse, type Timers,
} from '../electron/features/chat-history/auto-archive'
import { tomariConsultationUse } from '../electron/features/tomari/archive-use'
import type { ChatSession } from '../shared/chat-history'
import { AI_TURN_START_LINE } from '../shared/automatic-start'
import { isAppStarted } from '../shared/chat-history-summary'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const company = 'company-1'
const NOW = Date.parse('2026-12-04T09:00:00.000Z')
const DAY = 24 * 60 * 60_000
const iso = (ms: number) => new Date(ms).toISOString()

/** A consultation the member wrote in, last changed `ago` ms before NOW. */
function member(id: string, ago = 30 * DAY, extra: Partial<ChatSession> = {}): ChatSession {
  const at = iso(NOW - ago)
  return { id, companyId: company, title: `相談 ${id}`, createdAt: at, updatedAt: at,
    messages: [{ id: `${id}-m1`, role: 'user', content: `${id} について教えて`, timestamp: at }, { id: `${id}-m2`, role: 'assistant', content: '答え', timestamp: at }], ...extra }
}
/** One the app started by itself (an automatic 「AI の番」), changed a minute ago. */
function appStarted(id: string, extra: Partial<ChatSession> = {}): ChatSession {
  const at = iso(NOW - 60_000)
  return { id, companyId: company, title: `AI の番 ${id}`, createdAt: at, updatedAt: at,
    messages: [{ id: `${id}-m1`, role: 'user', content: `${AI_TURN_START_LINE}\n手順…`, timestamp: at, appSent: true }, { id: `${id}-m2`, role: 'assistant', content: '済みました', timestamp: at }], ...extra }
}

/** Timers the test moves by hand (`advance`), the clock with them. */
function manualTimers() {
  let now = NOW
  let next = 0
  const due = new Map<number, { at: number; fn: () => void }>()
  const timers: Timers = {
    set: (fn, ms) => { const id = ++next; due.set(id, { at: now + ms, fn }); return id },
    clear: id => { due.delete(id as number) },
  }
  return {
    timers,
    now: () => now,
    /** Moves the clock, running every timer due on the way (and what they schedule), letting their promises settle. */
    async advance(ms: number) {
      const end = now + ms
      for (;;) {
        await new Promise(resolve => setImmediate(resolve))
        const first = [...due.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!first) break
        due.delete(first[0])
        now = Math.max(now, first[1].at)
        first[1].fn()
      }
      now = end
      for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
    },
  }
}

interface Switches { window: Set<string>; aiTurn: Set<string>; turn: Set<string>; tomari: Set<string>; tomariStarted: Set<string>; relay: Set<string>; tomariUnreadable: boolean; tomariStartedUnsure: boolean }

/**
 * The live file as an earlier run left it (saving stamps the real time on a new consultation: these keep theirs).
 */
function seed(dir: string, sessions: ChatSession[]): void {
  fs.writeFileSync(path.join(dir, `${company}.json`), JSON.stringify({ sessions, deletedSessionIds: [] }))
}

/** Timers that fire at once (a sweep's pauses), for tests that do not look at time. */
const instant: Timers = { set: fn => setImmediate(fn), clear: timer => clearImmediate(timer as NodeJS.Immediate) }

function fixture(t: TestContext, sessions: ChatSession[] = [], dir = makeTempDir('acb-auto-archive-'), timing: 'manual' | 'instant' = 'instant') {
  if (sessions.length) seed(dir, sessions)
  const on: Switches = { window: new Set(), aiTurn: new Set(), turn: new Set(), tomari: new Set(), tomariStarted: new Set(), relay: new Set(), tomariUnreadable: false, tomariStartedUnsure: false }
  const use: ConsultationUse = {
    shownInWindow: id => on.window.has(id),
    aiTurnRuns: id => on.aiTurn.has(id),
    turnBusy: id => on.turn.has(id),
    tomariWorking: (_c, id) => { if (on.tomariUnreadable) throw new Error('unreadable'); return on.tomari.has(id) },
    tomariStarted: (_c, id) => { if (on.tomariUnreadable || on.tomariStartedUnsure) throw new Error('unreadable'); return on.tomariStarted.has(id) },
    relayWaiting: (_c, id) => on.relay.has(id),
  }
  const clock = manualTimers()
  let decide: (c: string, s: ChatSession) => boolean = () => false
  const store = new ChatHistoryStore(dir, { writeDelayMs: 0, mayArchive: (c, s) => decide(c, s) })
  const notices: string[] = []
  let quiet = true
  const auto = createAutoArchive({
    history: store, use, archived: c => notices.push(c), quiet: () => quiet,
    now: clock.now, timers: timing === 'manual' ? clock.timers : instant, log: { info: () => {}, warn: () => {} },
  })
  decide = auto.archivable
  t.after(async () => {
    auto.dispose()
    await store.flush().catch(() => {})
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const alive = () => true
  /** The main window's pane `chat` holds these. */
  const hold = (...ids: string[]) => auto.holding('1', 'page-a', 'chat', company, ids, alive)
  const live = () => store.list(company).map(s => s.id).sort()
  /** Moves the clock (manual timers) and waits for the moves it started. */
  const tick = async (ms: number) => { await clock.advance(ms); await auto.settled() }
  return { dir, store, auto, on, clock, tick, notices, hold, live, setQuiet: (q: boolean) => { quiet = q }, alive }
}

test('app-started or the member\'s: the first message decides (a Skill\'s ［実行］ and anything the member wrote are the member\'s)', () => {
  assert.equal(isAppStarted(appStarted('a')), true)
  // A Skill's ［実行］ is sent by the app too, but is not an automatic start (owner decision 2).
  assert.equal(isAppStarted(member('s', 0, { messages: [{ id: 'm', role: 'user', content: '/report を実行', timestamp: iso(NOW), appSent: true }] })), false)
  // The member wrote after the app's start, steered it, or left a draft.
  const base = appStarted('b')
  assert.equal(isAppStarted({ ...base, messages: [...base.messages, { id: 'm3', role: 'user', content: 'もう少し', timestamp: iso(NOW) }] }), false)
  assert.equal(isAppStarted({ ...base, messages: [{ ...base.messages[0] }, { ...base.messages[1], steerInstructions: [{ text: 'ここも', at: iso(NOW) }] }] }), false)
  assert.equal(isAppStarted({ ...base, draftInput: '書きかけ' }), false)
  // The automatic start's words typed by the member (not appSent) are the member's.
  assert.equal(isAppStarted({ ...base, messages: [{ ...base.messages[0], appSent: undefined }, base.messages[1]] }), false)
})

test('each thing in use keeps an ended app-started consultation live; with none, the sweep puts it away', async t => {
  const ids = ['pinned', 'draft', 'held', 'window', 'aiturn', 'turn', 'tomari', 'relay', 'free']
  const { store, auto, on, hold, live } = fixture(t, ids.map(id => appStarted(id, id === 'draft' ? { draftInput: '書きかけ' } : id === 'pinned' ? { pinned: true } : {})))
  hold('held')
  on.window.add('window'); on.aiTurn.add('aiturn'); on.turn.add('turn'); on.tomari.add('tomari'); on.relay.add('relay')
  const reasons = Object.fromEntries(store.list(company).map(s => [s.id, auto.keptBecause(company, s)]))
  assert.deepEqual(reasons, { pinned: 'pinned-or-draft', draft: 'pinned-or-draft', held: 'held', window: 'window', aiturn: 'ai-turn', turn: 'turn', tomari: 'tomari', relay: 'relay', free: null })
  assert.equal(await auto.sweep(company), 1)
  assert.deepEqual(live(), ids.filter(id => id !== 'free').sort())
  // とまり's file unreadable: unsure, so kept.
  on.tomari.clear(); on.tomariUnreadable = true
  assert.equal(auto.keptBecause(company, store.get(company, 'tomari')!), 'tomari')
})

test('the member\'s consultation goes 14 days after its last change, not a moment before; a time in the future never counts', async t => {
  const { store, auto, live } = fixture(t, [
    member('just-under', MEMBER_UNTOUCHED_MS - 1),
    member('exactly', MEMBER_UNTOUCHED_MS),
    member('future', -DAY),
    member('recent', DAY),
    // A Skill's ［実行］ follows the member's rule: two days old stays.
    member('skill', 2 * DAY, { messages: [{ id: 'k', role: 'user', content: '/report を実行', timestamp: iso(NOW - 2 * DAY), appSent: true }] }),
  ])
  assert.equal(await auto.sweep(company), 1)
  assert.deepEqual(live(), ['future', 'just-under', 'recent', 'skill'])
  assert.ok(store.get(company, 'exactly'), 'put away, still readable')
})

test('とまり\'s hand-off counts as app-started; unsure whether とまり started it → the member\'s rule', async t => {
  const { auto, on, live } = fixture(t, [member('handed', DAY)])
  on.tomariStarted.add('handed')
  on.tomariStartedUnsure = true
  assert.equal(await auto.sweep(company), 0)
  on.tomariStartedUnsure = false
  assert.equal(await auto.sweep(company), 1)
  assert.deepEqual(live(), [])
  // The facts from とまり's file: underway = queued / working / needsYou.
  const read = tomariConsultationUse(() => ({ health: 'ok', state: { requests: [{ handoff: { sessionId: 'w', status: 'working' } }, { handoff: { sessionId: 'f', status: 'finished' } }, { handoff: null }] } }))
  assert.equal(read.tomariWorking(company, 'w'), true)
  assert.equal(read.tomariWorking(company, 'f'), false)
  assert.equal(read.tomariStarted(company, 'f'), true)
  assert.throws(() => tomariConsultationUse(() => null).tomariWorking(company, 'w'))
  // Put back from its backup (it may lack the newest hand-off) or unreadable: unsure too.
  for (const health of ['restored', 'unreadable'] as const) {
    assert.throws(() => tomariConsultationUse(() => ({ health, state: { requests: [] } })).tomariWorking(company, 'w'))
  }
})

test('an app-started consultation goes 10 s after its tab let it go, not before; held again meanwhile, it stays', async t => {
  const { auto, store, tick, hold, live, notices } = fixture(t, [appStarted('a'), appStarted('b'), appStarted('c'), appStarted('d'), member('m', DAY)], undefined, 'manual')
  hold('a', 'b', 'c', 'd')
  await tick(60 * 60_000)
  assert.deepEqual(live(), ['a', 'b', 'c', 'd', 'm'], 'held: never put away')
  hold('b', 'c', 'd')
  await tick(APP_STARTED_AFTER_MS - 1)
  assert.deepEqual(live(), ['a', 'b', 'c', 'd', 'm'], 'not before 10 s')
  await tick(1)
  assert.deepEqual(live(), ['b', 'c', 'd', 'm'])
  assert.deepEqual(notices, [company])
  // Each waits its own 10 s: one let go 5 s after another goes 5 s later.
  hold('b', 'd')
  await tick(5_000)
  hold('b')
  await tick(APP_STARTED_AFTER_MS - 5_000)
  assert.deepEqual(live(), ['b', 'd', 'm'])
  await tick(5_000)
  assert.deepEqual(live(), ['b', 'm'])
  // Let go and taken back within 10 s (moved to another pane, reopened): stays.
  hold()
  await tick(5_000)
  hold('b')
  await tick(APP_STARTED_AFTER_MS)
  assert.deepEqual(live(), ['b', 'm'])
  // The member's own consultation is not put away by its tab closing (14 days).
  hold('b', 'm'); hold('b')
  await tick(APP_STARTED_AFTER_MS)
  assert.deepEqual(live(), ['b', 'm'])
  assert.ok(store.get(company, 'a'))
  // Brought back by the member (opened from 「しまったもの」): its tab closing does not put it away again.
  auto.broughtBack(company, 'b')
  hold()
  await tick(APP_STARTED_AFTER_MS)
  assert.deepEqual(live(), ['b', 'm'])
})

test('a page reloaded: what its panes held before is let go (the new page says what it holds)', async t => {
  const { store, auto, tick, live, alive } = fixture(t, [appStarted('a'), appStarted('b')], undefined, 'manual')
  auto.holding('1', 'page-a', 'chat', company, ['a'], alive)
  auto.holding('1', 'page-b', 'chat-2', company, [], alive)
  await tick(APP_STARTED_AFTER_MS)
  assert.deepEqual(live(), ['b'])
  // A window that is gone holds nothing either.
  auto.holding('2', 'page-c', 'chat', company, ['b'], () => false)
  assert.equal(auto.keptBecause(company, store.get(company, 'b')!), null)
})

test('checked again right before the move: something that starts in it meanwhile keeps it live', async t => {
  const { auto, on, live } = fixture(t, [appStarted('a')])
  // Asked when the sweep chooses (1), before the body is written (2), and at the move (3): a turn starts by then.
  let asks = 0
  on.aiTurn = { has: (id: string) => id === 'a' && ++asks > 2 } as unknown as Set<string>
  assert.equal(await auto.sweep(company), 0)
  assert.deepEqual(live(), ['a'])
  assert.equal(asks, 3)
})

test('the sweep is safe to run twice at once and again: each consultation moves once, and notices come per batch', async t => {
  const n = SWEEP_BATCH * 2 + 50
  const { store, auto, notices, live } = fixture(t, Array.from({ length: n }, (_, i) => appStarted(`s${String(i).padStart(4, '0')}`)))
  const [a, b] = await Promise.all([auto.sweep(company), auto.sweep(company)])
  assert.equal(a + b, n)
  assert.deepEqual(live(), [])
  // One notice per batch of 200, never one per consultation (the list re-reads once each: chatSummariesStore).
  assert.equal(notices.length, 3)
  assert.equal(await auto.sweep(company), 0)
  const listed = await store.archivedList(company, { limit: 0 })
  assert.equal(listed.total, n)
  assert.deepEqual(auto.lastSweep(company)?.moved, n)
})

test('the sweep waits while the AI works', async t => {
  const { auto, live, setQuiet } = fixture(t, [appStarted('a')])
  setQuiet(false)
  const run = auto.sweep(company)
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.deepEqual(live(), ['a'])
  setQuiet(true)
  assert.equal(await run, 1)
})

test('a sweep cut off halfway (the app quit) loses nothing; the next start goes on from there', async t => {
  const dir = makeTempDir('acb-auto-archive-crash-')
  const n = SWEEP_BATCH + 120
  const ids = Array.from({ length: n }, (_, i) => `c${String(i).padStart(4, '0')}`)
  // The pause between batches never ends by itself here: the app quits during it.
  const first = fixture(t, ids.map(id => appStarted(id)), dir, 'manual')
  const run = first.auto.sweep(company)
  // The first batch moves; the app quits during the 5 s pause (the history is flushed on will-quit).
  await new Promise<void>(resolve => { const tick = () => (first.notices.length ? resolve() : setImmediate(tick)); tick() })
  first.auto.dispose()
  first.store.flushSync()
  await run
  // A new start reads the same folder.
  const again = new ChatHistoryStore(dir, { writeDelayMs: 0 })
  const liveNow = new Set(again.list(company).map(s => s.id))
  await again.archiveReady(company)
  const archived = new Set((await again.archivedList(company, { limit: 2_000 })).items.map(s => s.id))
  for (const id of ids) assert.ok(liveNow.has(id) !== archived.has(id), `${id} is in exactly one place`)
  assert.equal(archived.size, SWEEP_BATCH)
  const next = createAutoArchive({ history: again, use: { shownInWindow: () => false, aiTurnRuns: () => false, turnBusy: () => false, tomariWorking: () => false, tomariStarted: () => false, relayWaiting: () => false }, archived: () => {}, quiet: () => true, log: { info: () => {}, warn: () => {} } })
  assert.equal(await next.sweep(company), 120)
  assert.equal(again.list(company).length, 0)
  next.dispose()
  await again.flush()
})

test('「しまったもの」: ［戻す］ brings one back to the list; the list counts and pages them newest first', async t => {
  const { store, auto, live } = fixture(t, [member('old', 40 * DAY), member('older', 50 * DAY)])
  assert.equal(await auto.sweep(company), 2)
  const page = await store.archivedList(company, { limit: 1 })
  assert.equal(page.total, 2)
  assert.deepEqual(page.items.map(s => [s.id, s.archived]), [['old', true]])
  assert.equal(await store.restore(company, 'older'), 'restored')
  assert.deepEqual(live(), ['older'])
  assert.equal((await store.archivedList(company, { limit: 10 })).total, 1)
  // The member asked for it back: not put away again for 14 days (main tells the rules: `broughtBack`).
  auto.broughtBack(company, 'older')
  assert.equal(await auto.sweep(company), 0)
  assert.deepEqual(live(), ['older'])
})

test('a record\'s 「つながっているもの」 lists the archived ones linked to records', async t => {
  const { store, auto } = fixture(t, [member('about', 30 * DAY, { topicRecordId: 'task-0000aa' }), member('plain', 30 * DAY)])
  await auto.sweep(company)
  const linked = await store.archivedList(company, { limit: 2_000, linked: true })
  assert.deepEqual(linked.items.map(s => [s.id, s.topicRecordId]), [['about', 'task-0000aa']])
})

test('a blank tab left behind: main deletes only a blank live copy, never one put away (P5)', async t => {
  const { store, auto } = fixture(t, [{ id: 'blank', companyId: company, title: '新しい相談', createdAt: iso(NOW), updatedAt: iso(NOW), messages: [] }, member('written', 30 * DAY)])
  await auto.sweep(company)
  assert.equal(store.deleteIfBlank(company, 'written'), 'kept', 'put away: never deleted from here')
  assert.ok(store.get(company, 'written'))
  assert.equal(store.deleteIfBlank(company, 'blank'), 'deleted')
  assert.equal(store.get(company, 'blank'), null)
  assert.equal(store.deleteIfBlank(company, 'never-saved'), 'absent')
  store.save(company, member('renamed', 0, { messages: [], title: '来期の計画', titleAutoGenerated: false }))
  assert.equal(store.deleteIfBlank(company, 'renamed'), 'kept')
})

test('「（前の版）」: a copy kept aside comes back as a consultation of its own (new id, no links) and leaves the archive', async t => {
  const { dir, store } = fixture(t)
  store.save(company, member('a', DAY, { topicRecordId: 'task-0000aa' }))
  await store.flush()
  // An archived copy that differed from the live one (a bring-back cut short), kept aside by the check after startup.
  const disk = new ArchiveDisk(dir, company, () => {})
  const older = member('a', 9 * DAY, { title: '古い版の題', topicRecordId: 'task-0000aa', claudeSessionId: 'claude-session-of-a' })
  disk.placeSync(await disk.writeTemporary({ v: 1, gen: 'old', archivedAt: iso(NOW), session: older }, 'op'), older)
  await store.reconcileArchive(company)
  const previous = await store.previousVersions(company)
  assert.equal(previous.length, 1)
  // Nothing else put away: the list still offers the screen that holds it.
  assert.deepEqual(await store.archivedList(company, { limit: 0 }), { items: [], total: 0, previous: 1 })
  assert.equal(previous[0].summary.title, '古い版の題')
  const id = await store.restorePrevious(company, previous[0].key)
  assert.ok(id && id !== 'a')
  const copy = store.get(company, id!)!
  assert.equal(copy.title, '古い版の題（前の版）')
  assert.equal(copy.topicRecordId, undefined, 'the live one keeps the 件')
  assert.equal(copy.claudeSessionId, undefined, 'its next turn does not continue the live one\'s AI conversation')
  assert.equal(store.get(company, 'a')!.topicRecordId, 'task-0000aa')
  assert.deepEqual(await store.previousVersions(company), [])
  assert.equal(fs.readdirSync(path.join(dir, company, 'archive', 'displaced')).length, 0)
  // A deleted consultation's copies are never offered.
  disk.placeSync(await disk.writeTemporary({ v: 1, gen: 'old2', archivedAt: iso(NOW), session: older }, 'op2'), older)
  await store.reconcileArchive(company)
  store.delete(company, 'a')
  assert.deepEqual(await store.previousVersions(company), [])
})
