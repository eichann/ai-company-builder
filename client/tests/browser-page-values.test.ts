/**
 * The asked headings' values off the page a run ended on (page-values.ts). Two unlike made pages; no window, no AI.
 *
 * Guards (each test fails when its guard is removed or inverted):
 * - what one look did not give is looked for once more, no more than that, and only the headings still without a value;
 * - the second look takes a value by the same check as the first, and a page the AI was not sure on is not asked about twice;
 * - no second look past the run's time or after a stop;
 * - each look that gave nothing says why in a fixed word, never the page's words, the heading or a value;
 * - a value shown only on the page right after the last send is read there, unless it stood on a page before that send (or
 *   what stood there is not known); one two pages say differently is not chosen between; a
 *   page with no value (an error, 「もう一度送りますか」) gives none, whatever the AI claims; a sign-in page is never kept.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSentPages, oneValuePerLabel, readPageValues } from '../electron/features/browser/page-values'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { safeLogText, type SafeLog } from '../electron/app-log'
import type { BrowserBrowseSurface, BrowserPageWords } from '../shared/browser-browse'
import { CARRIED_WORDS } from '../shared/browser-carried'
import { pointPage } from '../shared/browser-point'

type Step = Awaited<ReturnType<PreviewOperator['step']>>
const PAGES = [
  { label: '申請番号', lines: [['申請を受け付けました'], ['申請番号は R-2041 です']], words: 'R-2041', line: 2 },
  { label: '伝票', lines: [['配送の詳細'], ['伝票', '00417-A'], ['箱', '3個']], words: '00417-A', line: 2 },
]
const pageOf = (lines: string[][]): BrowserPageWords => ({ lines: lines.map(places => ({ row: places.length > 1, places })), truncated: false, frames: false })
const answer = (line: number | null, words = '', item = 1): Step => ({ ok: true, text: JSON.stringify({ answers: [{ item, line, words, altered: false }] }) })

function world(o: { steps: Step[]; pages: Array<string[][] | null>; labels: string[]; renews?: boolean[]; timeLeft?: number[]; stopAfter?: number; sends?: Array<[string[][] | null, string[][] | null]>; notHere?: number[] }) {
  const logged: string[] = []
  const asked: Array<{ items: Array<{ label: string }>; timeoutMs: number }> = []
  let looks = 0
  let renewed = 0
  let left = 0
  const last = <T>(list: T[], n: number) => list[Math.min(n, list.length - 1)]
  const log = { info: ((what, fields) => { logged.push(safeLogText(what, fields ?? {})) }) as SafeLog['info'] } as SafeLog
  const around = async () => {
    if (!o.sends) return null
    let shown: string[][] | null = null
    const sent = createSentPages({ async words() { return shown && pageOf(shown) } } as unknown as BrowserBrowseSurface)
    for (const [before, after] of o.sends) { shown = before; await sent.looked(false); shown = after; await sent.looked(true) }
    return sent
  }
  const run = async () => readPageValues({
    runId: `bo_${'a'.repeat(32)}`, log, task: '登録する', labels: o.labels, notHere: o.notHere, sent: await around(), cli: { path: '/bin/x', pathDirs: [] }, parentEnv: {}, signal: new AbortController().signal,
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
const FORM = [['新しい登録'], ['下の欄を埋めてください']]
test('a value only on the page right after the send is read there, also when the operator said it is not on the page it ended on', async () => {
  for (const p of PAGES) {
    const sends: Array<[string[][], string[][]]> = [[FORM, p.lines]]
    const gone = world({ steps: [answer(null), answer(p.line, p.words)], pages: [LIST], sends, labels: [p.label] })
    assert.deepEqual(texts(await gone.run()), [p.words])
    const said = world({ steps: [answer(p.line, p.words)], pages: [LIST], sends, labels: [p.label], notHere: [0] })
    assert.deepEqual(texts(await said.run()), [p.words])
    assert.equal(said.asked.length, 1)
    // One step failing does not lose a page that is not shown again.
    const again = world({ steps: [{ ok: false, code: 'timeout' }, answer(p.line, p.words)], pages: [LIST], sends, labels: [p.label], notHere: [0] })
    assert.deepEqual([texts(await again.run()), again.why()], [[p.words], ['timeout']])
    // The page it ended on is the one after the send: asked about once, and not at all for what is not there.
    const same = world({ steps: [answer(p.line, p.words)], pages: [p.lines], sends, labels: [p.label] })
    assert.deepEqual([texts(await same.run()), same.asked.length], [[p.words], 1])
    const notThere = world({ steps: [answer(p.line, p.words)], pages: [p.lines], sends, labels: [p.label], notHere: [0] })
    assert.deepEqual([texts(await notThere.run()), notThere.asked.length], [[null], 0])
  }
})

test('two pages that say a value differently: neither is taken; the same value on both is', async () => {
  for (const p of PAGES) {
    const other = p.lines.map(l => l.map(w => w.replace(p.words, 'Z-77')))
    const w = world({ steps: [answer(p.line, 'Z-77'), answer(p.line, p.words)], pages: [other], sends: [[FORM, p.lines]], labels: [p.label] })
    assert.deepEqual([texts(await w.run()), w.why()], [[null], ['differs']])
    assert.ok(!w.logged.join().includes('Z-77') && !w.logged.join().includes(p.words))
    const both = world({ steps: [answer(p.line, p.words)], pages: [[...p.lines, ['一覧']]], sends: [[FORM, p.lines]], labels: [p.label] })
    assert.deepEqual(texts(await both.run()), [p.words])
  }
})

test('a number that stood there before the send is an earlier one: not taken off an error page or a page not changed yet, and no reason to doubt the page it ended on', async () => {
  for (const p of PAGES) {
    const error = [['登録できませんでした'], ...p.lines]
    for (const after of [error, p.lines]) {
      const w = world({ steps: [answer(p.line + (after === error ? 1 : 0), p.words)], pages: [LIST], sends: [[[...FORM, ...p.lines], after]], labels: [p.label], notHere: [0] })
      assert.deepEqual([texts(await w.run()), w.asked.length], [[null], 1])
    }
    const now = p.lines.map(l => l.map(t => t.replace(p.words, 'Z-77')))
    const later = world({ steps: [answer(p.line, 'Z-77'), answer(p.line, p.words)], pages: [now], sends: [[p.lines, error.slice(1).concat([['少しお待ちください']])]], labels: [p.label] })
    assert.deepEqual(texts(await later.run()), ['Z-77'])
    // What stood there could not be read: nothing rests on the page after the send alone.
    const blind = world({ steps: [answer(p.line, p.words)], pages: [LIST], sends: [[null, p.lines]], labels: [p.label], notHere: [0] })
    assert.deepEqual(texts(await blind.run()), [null])
  }
})

test('the same amount or date before the send counts as the same however it is drawn; part of a longer number does not', async () => {
  for (const [label, before, line, value] of [
    ['合計', '前回 1,200 円', '1200 円', null], ['合計', '前回 11,200 円', '1200 円', 1200],
    ['受付日', '前回 2026年3月5日', '2026-03-05', null], ['受付日', '前回 2026年3月15日', '2026-03-05', '2026-03-05'],
    ['届け先', '前回（株）みほん', '（株）みほん', null], ['届け先', '前回（株）みほ', '（株）みほん', '（株）みほん'],
    ['届け先', '前回 株式会社‹みほん›', '株式会社みほん', null], ['届け先', '前回 ‹みほん商店›‹編集›', 'みほん商店', null],
  ] as const) {
    const w = world({ steps: [answer(1, line)], pages: [LIST], sends: [[[[before]], [[line]]]], labels: [label], notHere: [0] })
    assert.deepEqual(texts(await w.run()), [value], `${before} / ${line}`)
  }
})

test('of two sends only the last one\'s page counts: a number only the first one\'s page showed is not taken, nor when the last page shows it back', async () => {
  for (const p of PAGES) {
    const plain = [['保存しました']]
    const run = async (sends: Array<[string[][], string[][] | null]>) => texts(await world({ steps: [answer(p.line, p.words)], pages: [LIST], sends, labels: [p.label], notHere: [0] }).run())
    assert.deepEqual(await run([[FORM, p.lines], [LIST, plain]]), [null])
    assert.deepEqual(await run([[FORM, p.lines], [LIST, null]]), [null], 'the last page could not be read')
    assert.deepEqual(await run([[FORM, p.lines], [LIST, [...p.lines, ['保存しました']]]]), [null])
    assert.deepEqual(await run([[FORM, plain], [LIST, p.lines]]), [p.words])
  }
})

test('an error or 「もう一度送りますか」 right after the send makes no value of words that are not on it', async () => {
  for (const p of PAGES) {
    for (const lines of [[['エラーが起きました'], ['時間をおいてください']], [['もう一度送りますか'], [`${p.label}はまだありません`]]]) {
      for (const step of [answer(2, p.words), answer(null)]) {
        const w = world({ steps: [step], pages: [LIST], sends: [[FORM, lines]], labels: [p.label], notHere: [0] })
        assert.deepEqual(texts(await w.run()), [null], lines[1][0])
      }
    }
  }
})

test('a value that stood before the send, still on the page it ended on, is taken and said to have stood there; a new one is not', async () => {
  for (const p of PAGES) {
    for (const [before, stood] of [[p.lines, true], [FORM, false]] as const) {
      const w = world({ steps: [answer(p.line, p.words)], pages: [p.lines], sends: [[before.map(l => [...l]), p.lines]], labels: [p.label] })
      const [read] = await w.run()
      assert.deepEqual([read.value, read.line?.endsWith(CARRIED_WORDS.stoodBefore)], [{ kind: 'code', value: p.words }, stood])
    }
  }
})

test('the page after a send counts only when the page the send was made on is known whole; a sign-in page is never kept', async () => {
  const [p] = PAGES
  for (const [spoil, used] of [[{}, true], [{ truncated: true }, false], [{ signingIn: true }, false], [{ words: null }, false]] as const) {
    const at: { signingIn: boolean; truncated: boolean; words: string[][] | null } = { signingIn: false, truncated: false, words: FORM }
    const sent = createSentPages({ words: async () => at.words && { ...pageOf(at.words), truncated: at.truncated }, signingIn: () => at.signingIn } as unknown as BrowserBrowseSurface)
    await sent.looked(false)
    Object.assign(at, spoil)
    await sent.looked(false)
    Object.assign(at, { signingIn: false, truncated: false, words: p.lines })
    await sent.looked(true)
    assert.deepEqual(sent.last().page, used ? pointPage(pageOf(p.lines)) : null, JSON.stringify(spoil))
    // Looks after the send are of no send yet; the next send's page is.
    at.words = LIST
    await sent.looked(false)
    assert.deepEqual(sent.last().page, used ? pointPage(pageOf(p.lines)) : null)
    at.signingIn = true
    await sent.looked(true)
    assert.equal(sent.last().page, null)
  }
})

test('with two windows of the site, the page after a send is the one of the window that sent, known as it was right before; never the other one\'s', async () => {
  const [first, opened] = [{ name: 'first' }, { name: 'opened' }]
  const page = (line: string) => pageOf([[line]])
  for (const [is, o] of Object.entries({
    'sent and still shown': { looked: opened, shown: opened, from: opened, gone: false, reads: '番号 S-1' },
    'sent and gone': { looked: opened, shown: first, from: opened, gone: true, reads: null },
    'sent behind the one shown': { looked: first, shown: opened, from: first, gone: false, reads: '番号 S-1' },
    'sent behind, another one looked at last': { looked: opened, shown: opened, from: first, gone: false, reads: null },
  })) {
    let at = { window: o.looked, words: page('申請する') }
    const sent = createSentPages({ words: async () => at.words, shownWindow: () => at.window } as unknown as BrowserBrowseSurface)
    await sent.looked(false)
    at = { window: o.shown, words: page(o.shown === o.from ? '番号 S-1' : '番号 OTHER-9') }
    await sent.looked(true, { window: o.from, gone: () => o.gone, words: async () => page('番号 S-1') })
    assert.equal(sent.last().page?.lines[0].text ?? null, o.reads, is)
    // Both are pages of before for the next send.
    at = { window: first, words: page('番号 S-1') }
    await sent.looked(false)
    await sent.looked(true)
    assert.ok(sent.last().earlier.some(p => p.lines[0].text === (o.shown === o.from ? '番号 S-1' : '番号 OTHER-9')), is)
  }
})

test('the site\'s answer and its page under one heading: the same value goes on once, two that differ not at all (two unlike subjects)', () => {
  const none = { value: { kind: 'unsure' }, line: null }
  for (const [label, value, other] of [['申請番号', 'R-2041', 'R-2040'], ['伝票', '00417', '00416']]) {
    const read = (v: string) => ({ label, read: { value: { kind: 'code' as const, value: v }, line: v } })
    const receipts = [{ label, value }]
    const more = { label: '合計', read: { value: { kind: 'number' as const, value: 3 }, line: '3' } }
    assert.deepEqual(oneValuePerLabel(receipts, [read(value), more]), { receipts, seen: [more] })
    assert.deepEqual(oneValuePerLabel(receipts, [read(other), more]), { receipts: [], seen: [{ label, read: none }, more] })
    assert.deepEqual(oneValuePerLabel(receipts, [{ label, read: none } as never]), { receipts, seen: [{ label, read: none }] })
  }
})

const shownWorld = () => {
  const at = { words: '' as string | null, truncated: false, frames: false }
  const sent = createSentPages({ words: async () => (at.words === null ? null : { ...pageOf(at.words.split('\n').map(l => [l])), truncated: at.truncated, frames: at.frames }) } as unknown as BrowserBrowseSurface)
  return { at, sent, see: async (words: string | null, afterSend = false) => { at.words = words; await sent.looked(afterSend) } }
}

test('the card\'s lines after a send: only what no earlier page showed, the last send\'s own, and nothing that names a password or a key', async () => {
  const { sent, see } = shownWorld()
  await see('練習用の申請\n前回の受付番号 R-0000')
  await see('入力内容の確認\n件名 出張')
  assert.deepEqual(sent.shownAfterLastSend(0), [], 'nothing was sent yet')
  await see('練習用の申請\n前回の受付番号 R-0000\n申請しました。受付番号 R-0001\n仮パスワード abc123\nkey Ab3dEf6hIj9kLm2nOp5qRs', true)
  assert.deepEqual(sent.shownAfterLastSend(1), ['申請しました。受付番号 R-0001'])
  assert.deepEqual(sent.shownAfterLastSend(2), [], 'the site took a later send that was not looked after')
  // A later send whose page shows nothing new takes the earlier lines off.
  await see('練習用の申請', true)
  assert.deepEqual(sent.shownAfterLastSend(2), [])
})

test('no lines when a page before the send, or the page after it, was not read whole: an old line could pass for a new one', async () => {
  for (const spoil of [{ truncated: true }, { frames: true }, { words: null }] as const) {
    const before = shownWorld()
    await before.see('a')
    Object.assign(before.at, spoil)
    await before.sent.looked(false)
    Object.assign(before.at, { truncated: false, frames: false })
    await before.see('b')
    await before.see('申請しました', true)
    assert.deepEqual(before.sent.shownAfterLastSend(1), [], `before: ${JSON.stringify(spoil)}`)

    const after = shownWorld()
    await after.see('a')
    Object.assign(after.at, { words: '申請しました', ...spoil })
    await after.sent.looked(true)
    assert.deepEqual(after.sent.shownAfterLastSend(1), [], `after: ${JSON.stringify(spoil)}`)
  }
})

test('a line that holds a secret by the shared rules is left off the card', async () => {
  const win = { words: async () => pageOf(at), signingIn: () => false } as unknown as BrowserBrowseSurface
  let at: string[][] = [['練習用の申請']]
  const sent = createSentPages(win)
  await sent.looked(false)
  at = [['申請しました'], ['秘密鍵 abcd'], ['API Key abcd'], ['ワンタイム otp 123456'], [`鍵 ${'AKIA'}ABCDEFGHIJKLMNOP`], ['暗証 0000'], ['認証コード 1111'], ['yourtoken=abc']]
  await sent.looked(true)
  assert.deepEqual(sent.shownAfterLastSend(1), ['申請しました'])
})
