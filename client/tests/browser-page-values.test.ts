/**
 * The asked headings' values off the page a run ended on (page-values.ts). Two unlike made pages; no window, no AI.
 *
 * Guards (each test fails when its guard is removed or inverted):
 * - what one look did not give is looked for once more, no more than that, and only the headings still without a value;
 * - the second look takes a value by the same check as the first, and a page the AI was not sure on is not asked about twice;
 * - no second look past the run's time or after a stop;
 * - each look that gave nothing says why in a fixed word, never the page's words, the heading or a value;
 * - a value shown only on the page right after a send is read there; one two pages say differently is not chosen between; a
 *   page with no value (an error, 「もう一度送りますか」) gives none, whatever the AI claims; a sign-in page is never kept.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSentPages, readPageValues } from '../electron/features/browser/page-values'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { safeLogText, type SafeLog } from '../electron/app-log'
import type { BrowserBrowseSurface, BrowserPageWords } from '../shared/browser-browse'
import { pointPage } from '../shared/browser-point'

type Step = Awaited<ReturnType<PreviewOperator['step']>>
const PAGES = [
  { label: '申請番号', lines: [['申請を受け付けました'], ['申請番号は R-2041 です']], words: 'R-2041', line: 2 },
  { label: '伝票', lines: [['配送の詳細'], ['伝票', '00417-A'], ['箱', '3個']], words: '00417-A', line: 2 },
]
const pageOf = (lines: string[][]): BrowserPageWords => ({ lines: lines.map(places => ({ row: places.length > 1, places })), truncated: false, frames: false })
const answer = (line: number | null, words = '', item = 1): Step => ({ ok: true, text: JSON.stringify({ answers: [{ item, line, words, altered: false }] }) })

function world(o: { steps: Step[]; pages: Array<string[][] | null>; labels: string[]; renews?: boolean[]; timeLeft?: number[]; stopAfter?: number; sent?: string[][][]; notHere?: number[] }) {
  const logged: string[] = []
  const asked: Array<{ items: Array<{ label: string }>; timeoutMs: number }> = []
  let looks = 0
  let renewed = 0
  let left = 0
  const last = <T>(list: T[], n: number) => list[Math.min(n, list.length - 1)]
  const log = { info: ((what, fields) => { logged.push(safeLogText(what, fields ?? {})) }) as SafeLog['info'] } as SafeLog
  const run = () => readPageValues({
    runId: `bo_${'a'.repeat(32)}`, log, task: '登録する', labels: o.labels, notHere: o.notHere, sent: o.sent?.map(p => pointPage(pageOf(p))), cli: { path: '/bin/x', pathDirs: [] }, parentEnv: {}, signal: new AbortController().signal,
    win: { async settled() {}, async words() { const p = last(o.pages, looks++); return p && pageOf(p) } } as unknown as BrowserBrowseSurface,
    operator: { model: 'm', async step(job: { material: unknown; timeoutMs: number }) { asked.push({ items: (job.material as { items: Array<{ label: string }> }).items, timeoutMs: job.timeoutMs }); return o.steps[asked.length - 1] ?? { ok: false, code: 'start-failed' } } } as unknown as PreviewOperator,
    renew: async () => last(o.renews ?? [true], renewed++), current: () => o.stopAfter === undefined || asked.length < o.stopAfter, timeLeft: () => last(o.timeLeft ?? [600_000], left++),
  })
  const why = () => logged.map(l => / why=(\S+)/.exec(l)?.[1])
  return { run, logged, asked, why, renewed: () => renewed }
}
const texts = (read: Awaited<ReturnType<typeof readPageValues>>) => read.map(r => ('value' in r.value ? r.value.value : null))

test('a look that failed is made once more, and the value is read by the second', async () => {
  for (const p of PAGES) {
    const good = answer(p.line, p.words)
    const cases: Array<[string, Partial<Parameters<typeof world>[0]>]> = [
      ['timeout', { steps: [{ ok: false, code: 'timeout' }, good] }],
      ['failed', { steps: [{ ok: false, code: 'start-failed' }, good] }],
      ['bad-answer', { steps: [{ ok: true, text: 'すみません' }, good] }],
      ['no-page', { steps: [good], pages: [null, p.lines] }],
      ['not-renewed', { steps: [good], renews: [false, true] }],
      ['unsure', { steps: [answer(null), good], pages: [[['読み込んでいます']], p.lines] }],
    ]
    for (const [why, over] of cases) {
      const w = world({ steps: [], pages: [p.lines], labels: [p.label], ...over })
      assert.deepEqual(texts(await w.run()), [p.words], why)
      assert.deepEqual(w.why(), [why])
      assert.ok(!w.logged.join().includes(p.label) && !w.logged.join().includes(p.words), w.logged.join())
    }
  }
})

test('twice and no more; a value read at once is not looked for again', async () => {
  for (const p of PAGES) {
    const never = world({ steps: [], pages: [p.lines], labels: [p.label] })
    assert.deepEqual(texts(await never.run()), [null])
    assert.deepEqual([never.asked.length, never.why()], [2, ['failed', 'failed']])
    const once = world({ steps: [answer(p.line, p.words)], pages: [p.lines], labels: [p.label] })
    assert.deepEqual(texts(await once.run()), [p.words])
    assert.deepEqual([once.asked.length, once.logged], [1, []])
  }
})

test('the second look is no looser: what is not on the page is not taken, and a page it was not sure on is not asked about again', async () => {
  for (const p of PAGES) {
    const made = world({ steps: [{ ok: false, code: 'timeout' }, answer(p.line, 'X-9999')], pages: [p.lines], labels: [p.label] })
    assert.deepEqual(texts(await made.run()), [null])
    assert.deepEqual(made.why(), ['timeout', 'unsure'])
    // Two alike on the page: the AI could not tell which, and is not given a second guess at the same page.
    const alike = world({ steps: [answer(null), answer(p.line, p.words)], pages: [[...p.lines, ...p.lines]], labels: [p.label] })
    assert.deepEqual(texts(await alike.run()), [null])
    assert.deepEqual([alike.asked.length, alike.renewed(), alike.why()], [1, 1, ['unsure']])
  }
})

test('only the headings still without a value are asked for again, and what was read stays', async () => {
  const [p] = PAGES
  const w = world({ steps: [answer(p.line, p.words, 2), answer(1, 'K-7')], pages: [p.lines, [['受付 K-7 です']]], labels: ['受付', p.label] })
  assert.deepEqual(texts(await w.run()), ['K-7', p.words])
  assert.deepEqual(w.asked.map(a => a.items.map(i => i.label)), [['受付', p.label], ['受付']])
})

test('no second look past the run\'s time, and none after a stop', async () => {
  const [p] = PAGES
  const late = world({ steps: [{ ok: false, code: 'timeout' }, answer(p.line, p.words)], pages: [p.lines], labels: [p.label], timeLeft: [30_000, 30_000, 4_000] })
  assert.deepEqual(texts(await late.run()), [null])
  assert.deepEqual([late.asked.map(a => a.timeoutMs), late.why()], [[25_000], ['timeout', 'no-time']])
  const stopped = world({ steps: [answer(p.line, p.words)], pages: [p.lines], labels: [p.label], stopAfter: 1 })
  assert.deepEqual(texts(await stopped.run()), [null])
  assert.deepEqual([stopped.asked.length, stopped.why()], [1, ['stopped']])
  // Stopped at the second look: what the first one read is not used either.
  const partly = world({ steps: [answer(p.line, p.words, 2), answer(1, 'K-7')], pages: [p.lines, [['受付 K-7 です']]], labels: ['受付', p.label], stopAfter: 2 })
  assert.deepEqual(texts(await partly.run()), [null, null])
})

const LIST = [['一覧'], ['新しく登録する']]
test('a value only on the page right after the send is read there, also when the operator said it is not on the page it ended on', async () => {
  for (const p of PAGES) {
    const gone = world({ steps: [answer(null), answer(p.line, p.words)], pages: [LIST], sent: [p.lines], labels: [p.label] })
    assert.deepEqual(texts(await gone.run()), [p.words])
    const said = world({ steps: [answer(p.line, p.words)], pages: [LIST], sent: [p.lines], labels: [p.label], notHere: [0] })
    assert.deepEqual(texts(await said.run()), [p.words])
    assert.equal(said.asked.length, 1)
    // One step failing does not lose a page that is not shown again.
    const again = world({ steps: [{ ok: false, code: 'timeout' }, answer(p.line, p.words)], pages: [LIST], sent: [p.lines], labels: [p.label], notHere: [0] })
    assert.deepEqual([texts(await again.run()), again.why()], [[p.words], ['timeout']])
    // The page it ended on is the one after the send: asked about once, and not at all for what is not there.
    const same = world({ steps: [answer(p.line, p.words)], pages: [p.lines], sent: [p.lines], labels: [p.label] })
    assert.deepEqual([texts(await same.run()), same.asked.length], [[p.words], 1])
    const notThere = world({ steps: [answer(p.line, p.words)], pages: [p.lines], sent: [p.lines], labels: [p.label], notHere: [0] })
    assert.deepEqual([texts(await notThere.run()), notThere.asked.length], [[null], 0])
  }
})

test('two pages that say a value differently: neither is taken; the same value on both is', async () => {
  for (const p of PAGES) {
    const other = p.lines.map(l => l.map(w => w.replace(p.words, 'Z-77')))
    const w = world({ steps: [answer(p.line, 'Z-77'), answer(p.line, p.words)], pages: [other], sent: [p.lines], labels: [p.label] })
    assert.deepEqual([texts(await w.run()), w.why()], [[null], ['differs']])
    assert.ok(!w.logged.join().includes('Z-77') && !w.logged.join().includes(p.words))
    const two = world({ steps: [answer(p.line, p.words), answer(p.line, 'Z-77'), answer(p.line, p.words)], pages: [LIST], sent: [p.lines, other, [...p.lines, ['控え']]], labels: [p.label], notHere: [0] })
    assert.deepEqual(texts(await two.run()), [null], 'a third page agreeing with the first does not settle it')
    const both = world({ steps: [answer(p.line, p.words)], pages: [[...p.lines, ['一覧']]], sent: [p.lines], labels: [p.label] })
    assert.deepEqual(texts(await both.run()), [p.words])
  }
})

test('an error or 「もう一度送りますか」 right after the send makes no value, whatever the AI claims', async () => {
  for (const p of PAGES) {
    for (const lines of [[['エラーが起きました'], ['時間をおいてください']], [['もう一度送りますか'], [`${p.label}はまだありません`]]]) {
      for (const claim of [p.words, lines[1][0]]) {
        const w = world({ steps: [answer(2, claim)], pages: [LIST], sent: [lines], labels: [p.label], notHere: [0] })
        assert.deepEqual(texts(await w.run()), [null], claim)
      }
    }
  }
})

test('a page is kept only while it is the site\'s own and readable; past the limit none is used', async () => {
  let signingIn = false
  let lines: string[][] | null = PAGES[0].lines
  const sent = createSentPages({ words: async () => lines && pageOf(lines), signingIn: () => signingIn } as unknown as BrowserBrowseSurface)
  await sent.keep()
  signingIn = true
  await sent.keep()
  signingIn = false
  lines = null
  await sent.keep()
  assert.deepEqual(sent.pages(), [pointPage(pageOf(PAGES[0].lines))])
  lines = PAGES[1].lines
  for (let i = 0; i < 2; i++) await sent.keep()
  assert.equal(sent.pages().length, 3)
  await sent.keep()
  assert.deepEqual(sent.pages(), [])
})
