// Performance baseline for the archive search (「しまったもの」, archive memo 2026-12-04 §3 「検索が速いままである理由」):
// 10,000 consultations put away whose ~60 MB of search text all landed in one month (the first move of a large
// history), searched without reading a single body. Targets (memo): the first search under 1 s, later ones under
// 100 ms, and the main thread never held for more than 50 ms at a time. Behaviour is covered by
// tests/chat-history-archive.test.ts; this adds the scale and the numbers.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ChatHistoryStore } from '../../electron/chat-history-store'
import { indexInLine, textLine } from '../../electron/chat-history-archive'
import { normalizeSearchText } from '../../shared/chat-history-summary'
import type { ChatSessionSummary } from '../../shared/chat-history'
import { budget, scratch, timeMs } from './perf'

const box = scratch('archive')
after(() => box.cleanup())
const COMPANY = 'perf-company'
const COUNT = 10_000
const T = '2026-12-01T00:00:00.000Z'

/** About 6 KB of the kind of words consultations hold (Japanese prose, lists, a little code). */
function words(i: number): string {
  const block = `会議の議事録をもとに要点と次の手順を整理しました。見積もりを来週までに更新し、顧客への確認事項をまとめます。担当 ${i % 97} 期限 ${i % 28 + 1} 日\n- 決定事項：資料の改訂\n- 宿題：先方への連絡\nconst total = items.reduce((s, x) => s + x.price, ${i})\n`
  return block.repeat(20)
}

function seed(dir: string): number {
  const archive = path.join(dir, COMPANY, 'archive')
  fs.mkdirSync(path.join(archive, 'sessions'), { recursive: true })
  fs.mkdirSync(path.join(archive, 'text'), { recursive: true })
  const index: string[] = []
  const text: string[] = []
  for (let i = 0; i < COUNT; i++) {
    const id = `archived-${i}`
    const gen = `g${i}`
    const summary: ChatSessionSummary = { id, companyId: COMPANY, title: `相談 ${i}`, createdAt: T, updatedAt: T, messageCount: 12, preview: '以上です。' }
    index.push(JSON.stringify(indexInLine({ id, gen, archivedAt: T, summary })))
    // The text is the store's (title, words); one month holds all of it.
    text.push(textLine(id, gen, normalizeSearchText(`相談 ${i}\u0000${words(i)}${i === COUNT - 1 ? '\u0000いちばん古い約束の話' : ''}`)))
    // The index lists every body; the search never opens them.
    fs.writeFileSync(path.join(archive, 'sessions', `${id}.json`), '{}')
  }
  fs.writeFileSync(path.join(archive, 'index.jsonl'), `${index.join('\n')}\n`)
  const month = `${text.join('\n')}\n`
  fs.writeFileSync(path.join(archive, 'text', '2026-12.jsonl'), month)
  fs.writeFileSync(path.join(dir, `${COMPANY}.json`), JSON.stringify({ sessions: [], deletedSessionIds: [] }))
  return Buffer.byteLength(month)
}

/** The longest the main thread was held while `run` ran (a 1 ms timer's largest lateness). */
async function longestHold<T>(run: () => Promise<T>): Promise<{ value: T; holdMs: number }> {
  let last = performance.now()
  let holdMs = 0
  const timer = setInterval(() => { const now = performance.now(); holdMs = Math.max(holdMs, now - last); last = now }, 1)
  try { return { value: await run(), holdMs } } finally { clearInterval(timer) }
}

test('archive search over 10,000 consultations (~60 MB of text in one month)', async () => {
  const dir = path.join(box.dir, 'history')
  const textBytes = seed(dir)
  console.log(`[perf] archive.text.size=${textBytes} bytes`)
  assert.ok(textBytes > 50_000_000)
  const store = new ChatHistoryStore(dir)
  // The index is read once, at the first archive question (never at startup).
  const ready = await longestHold(() => timeMs(() => store.archiveReady(COMPANY)))
  budget('archive.index.load', ready.value.ms, 'ms', 5_000)
  budget('archive.index.load.hold', ready.holdMs, 'ms', 1_000)

  // First search: the month file is read; nothing matches (the whole text is scanned).
  const first = await longestHold(() => timeMs(() => store.searchArchived(COMPANY, '存在しない言葉')))
  assert.equal(first.value.value.total, 0)
  budget('archive.search.first', first.value.ms, 'ms', 10_000)
  budget('archive.search.first.hold', first.holdMs, 'ms', 500)
  // Later searches use the text kept in memory.
  const again = await longestHold(() => timeMs(() => store.searchArchived(COMPANY, 'いちばん古い約束')))
  assert.deepEqual(again.value.value.hits.map(s => s.id), [`archived-${COUNT - 1}`])
  budget('archive.search.again', again.value.ms, 'ms', 1_000)
  budget('archive.search.again.hold', again.holdMs, 'ms', 500)
  // A word in every consultation: all counted, the newest 50 returned.
  const everywhere = await timeMs(() => store.searchArchived(COMPANY, '見積もり'))
  assert.equal(everywhere.value.total, COUNT)
  assert.equal(everywhere.value.hits.length, 50)
  budget('archive.search.everywhere', everywhere.ms, 'ms', 3_000)
})
