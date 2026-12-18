// The first sweep on the owner's history (archive memo stage B §8: 「見回りそのものが移行」): 905 consultations of ~9 KB,
// ~750 of them ended app-started ones or the member's untouched for 14 days, put away 200 at a time. Measured: the
// whole sweep's work (the 5 s pauses between batches left out), the longest the main thread is held at once, and the
// startup read of the live file before and after. Behaviour: tests/auto-archive.test.ts.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ChatHistoryStore } from '../../electron/chat-history-store'
import { createAutoArchive, type Timers } from '../../electron/features/chat-history/auto-archive'
import type { ChatSession } from '../../shared/chat-history'
import { AI_TURN_START_LINE } from '../../shared/automatic-start'
import { budget, scratch, timeMs } from './perf'

const box = scratch('auto-archive')
after(() => box.cleanup())
const COMPANY = 'perf-company'
const COUNT = 905
const NOW = Date.parse('2026-12-04T09:00:00.000Z')
const DAY = 24 * 60 * 60_000

/** ~9 KB: the owner's history averages 8.4 MB / 905. */
function words(i: number): string {
  return `会議の議事録をもとに要点と次の手順を整理しました。見積もりを来週までに更新し、顧客への確認事項をまとめます。担当 ${i % 97}\n- 決定事項：資料の改訂\n`.repeat(30)
}

/** 600 app-started (AI の番), 150 of the member's older than 14 days, 155 of the member's recent ones. */
function history(): ChatSession[] {
  return Array.from({ length: COUNT }, (_, i) => {
    const kind = i < 600 ? 'app' : i < 750 ? 'old' : 'recent'
    const at = new Date(NOW - (kind === 'recent' ? (i % 13) * DAY : kind === 'old' ? (20 + i % 60) * DAY : (i % 40) * DAY)).toISOString()
    const first = kind === 'app'
      ? { id: `m${i}-1`, role: 'user' as const, content: `${AI_TURN_START_LINE}\n手順「判断」を、記録 task-${String(i).padStart(6, '0')} について`, timestamp: at, appSent: true }
      : { id: `m${i}-1`, role: 'user' as const, content: `相談 ${i} について教えて`, timestamp: at }
    return { id: `s${String(i).padStart(4, '0')}`, companyId: COMPANY, title: `相談 ${i}`, createdAt: at, updatedAt: at,
      messages: [first, { id: `m${i}-2`, role: 'assistant' as const, content: words(i), timestamp: at }] }
  })
}

/** The longest the main thread was held while `run` ran (a 1 ms timer's largest lateness). */
async function longestHold<T>(run: () => Promise<T>): Promise<{ value: T; holdMs: number }> {
  let last = performance.now()
  let holdMs = 0
  const timer = setInterval(() => { const now = performance.now(); holdMs = Math.max(holdMs, now - last); last = now }, 1)
  try { return { value: await run(), holdMs } } finally { clearInterval(timer) }
}

test(`the first sweep of ${COUNT} consultations (the owner's history)`, async () => {
  const dir = path.join(box.dir, 'history')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${COMPANY}.json`)
  fs.writeFileSync(file, JSON.stringify({ sessions: history(), deletedSessionIds: [] }))
  const before = await timeMs(() => new ChatHistoryStore(dir).summaries(COMPANY).length)
  budget('autoArchive.startupRead.before', before.ms, 'ms', 5_000)
  console.log(`[perf] autoArchive.liveFile.before=${fs.statSync(file).size} bytes`)

  let decide: (c: string, s: ChatSession) => boolean = () => false
  const store = new ChatHistoryStore(dir, { mayArchive: (c, s) => decide(c, s) })
  // The pauses between batches are left out of the time (they only spread the work).
  const instant: Timers = { set: fn => setImmediate(fn), clear: t => clearImmediate(t as NodeJS.Immediate) }
  let notices = 0
  const auto = createAutoArchive({
    history: store, archived: () => { notices++ }, quiet: () => true, now: () => NOW, timers: instant,
    use: { shownInWindow: () => false, aiTurnRuns: () => false, turnBusy: () => false, tomariWorking: () => false, tomariStarted: () => false, relayWaiting: () => false },
    log: { info: () => {}, warn: () => {} },
  })
  decide = auto.archivable
  const swept = await longestHold(() => timeMs(() => auto.sweep(COMPANY)))
  await store.flush()
  assert.equal(swept.value.value, 750)
  assert.equal(notices, 4, 'one notice per batch of 200')
  budget('autoArchive.sweep.total', swept.value.ms, 'ms', 60_000)
  budget('autoArchive.sweep.hold', swept.holdMs, 'ms', 500)

  const after = await timeMs(() => new ChatHistoryStore(dir).summaries(COMPANY).length)
  assert.equal(after.value, COUNT - 750)
  budget('autoArchive.startupRead.after', after.ms, 'ms', 2_000)
  console.log(`[perf] autoArchive.liveFile.after=${fs.statSync(file).size} bytes`)
  // A second sweep finds nothing (idempotent) and is quick.
  const again = await timeMs(() => auto.sweep(COMPANY))
  assert.equal(again.value, 0)
  budget('autoArchive.sweep.again', again.ms, 'ms', 1_000)
  auto.dispose()
})
