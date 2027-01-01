/**
 * A look at one page (shared/browser-look.ts, electron/features/browser/look.ts) on a fictional site: a window of its own goes
 * to the one address, the AI only points, the app reads. The hidden window's own guards run in a real Electron.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserContext } from '../electron/features/browser/context'
import { createBrowserLook } from '../electron/features/browser/look'
import type { BrowserLinesAnswer, BrowserRunsApi } from '../electron/features/browser/lines-api'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { readBrowserPageSnapshot } from '../shared/browser-browse'
import { lookTargetOn, sameLookPage, type LookPage } from '../shared/browser-look'
import { BROWSER_OPERATOR_REFUSED_WORDS, type BrowserOperatorRefusal } from '../shared/browser-operator'
import { seenWords } from '../shared/seen-on-site'
import { readSeen, seenItem } from '../shared/browser-seen-state'
import { browserRunLogProblem } from '../../shared/core/browser-run-log'

const HOST = 'approval.example.test'
const RUN = `bo_${'b'.repeat(32)}`
const PATH = '/requests/view?id=1042'
const KEY = 'R-1042'
const SEEN = { words: { waiting: ['承認待ち'], approved: ['承認済み'] }, stateHeading: ['状態'], keyHeading: ['申請番号'] }
const WAITING = `申請番号\t${KEY}\n状態\t承認待ち`

function world(over: Partial<ReturnType<typeof start>> = {}) {
  const w = { ...start(), ...over }
  const calls: string[] = []
  const finished: Array<{ outcome: string; reason?: string; steps: unknown[] }> = []
  const jobs: Array<{ prompt?: string; material: unknown; image?: unknown }> = []
  const page: LookPage = {
    snapshot: async () => readBrowserPageSnapshot(JSON.stringify({
      address: `https://${HOST}${w.address}`, title: '申請', text: w.text, truncated: w.truncated,
      elements: w.password ? [{ ref: 0, role: 'password', name: 'パスワード' }] : [],
    }), HOST),
    words: async () => { w.onWords?.(); return { lines: w.text.split('\n').map(l => ({ row: false, places: l.split('\t') })), truncated: w.truncated, frames: w.frames } },
    pictures: async lines => { calls.push(`pictures ${lines.join()}`); return w.pictures },
    writesRefused: () => w.writes, signIn: () => w.signIn, pageClean: () => w.clean, closed: () => w.closed,
    close: async () => { calls.push('close') },
  }
  const api: BrowserRunsApi = {
    async runStart() { calls.push('start'); return w.start },
    async runContinue() { calls.push('continue'); return w.going },
    async runFinish(_c, _r, body) { finished.push(body as never); return { kind: 'ok', value: {} } },
  }
  const operator: PreviewOperator = {
    model: 'm',
    async resolve() { return w.refusedCli ? { ok: false, code: w.refusedCli } : { ok: true, cli: { path: '/bin/claude', pathDirs: [] } } },
    async step(job) { calls.push('ai'); jobs.push(job); await w.onStep?.(job.signal); return { ok: true, text: w.answer } },
  }
  let t = 0
  const look = createBrowserLook({
    aiSwitch: () => w.on, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => w.on }), stopped: () => w.stopped,
    registered: (_c, host) => host === HOST, api, operator: () => operator, cliPath: () => '/bin/claude', parentEnv: () => ({}),
    openPage: async (_c, host, path) => { calls.push(`open ${host}${path}`); return w.opens === 'page' ? page : w.opens },
    windowOpen: () => w.windowOpen, busyWindows: w.busy, now: () => t, pause: async ms => { t += ms },
    // As the controller does it: only a window the AI is done with goes.
    closeDone: () => { calls.push('closeDone'); if (w.doneWithIt) w.windowOpen = false },
  })
  const run = (more: { path?: string; host?: string; signal?: AbortSignal; pictures?: boolean; item?: null; asked?: boolean } = {}) => look({
    ...(more.asked ? { asked: true } : {}),
    companyId: 'company-1', host: more.host ?? HOST, path: more.path ?? PATH, target: KEY, item: more.item === null ? null : seenItem({ label: '申請の状態' }, SEEN),
    read: (said, lines) => { const answer = more.item === null ? w.answer : said; const seen = readSeen(answer, SEEN, lines, KEY); return seen && { seen, lines: seen.kind === 'seen' ? [seen.at] : [] } }, pictures: more.pictures ?? true, ...(more.signal ? { signal: more.signal } : {}),
  })
  return { w, run, calls, finished, jobs }
}
function start() {
  return {
    text: WAITING, address: PATH, password: false, truncated: false, frames: false, writes: 0, signIn: false, clean: true, closed: false,
    answer: JSON.stringify({ answers: [{ item: 1, line: 2, words: '承認待ち' }] }), pictures: ['data:image/png;base64,AA'] as string[] | null,
    start: { kind: 'ok', value: { runId: RUN } } as BrowserLinesAnswer, going: { kind: 'ok', value: {} } as BrowserLinesAnswer,
    windowOpen: false, doneWithIt: false, opens: 'page' as 'page' | 'need-login' | 'window-open' | null, stopped: false, on: true, busy: new Set<string>(), refusedCli: undefined as BrowserOperatorRefusal | undefined,
    onStep: undefined as ((signal: AbortSignal) => unknown) | undefined, onWords: undefined as (() => void) | undefined,
  }
}

test('the one page is opened, read once where the AI points, and closed; its log holds no number', async () => {
  const { w, run, calls, finished, jobs } = world()
  const r = await run()
  assert.ok(r.kind === 'read' && r.seen.kind === 'seen')
  assert.deepEqual([r.seen.value, r.seen.number, r.pictures], ['waiting', KEY, ['data:image/png;base64,AA']])
  assert.deepEqual(calls, ['start', `open ${HOST}${PATH}`, 'continue', 'ai', 'pictures 1', 'close'])
  assert.equal(finished[0].outcome, 'done')
  assert.equal(browserRunLogProblem(finished[0].steps), null)
  assert.ok(!JSON.stringify(finished).includes('1042'))
  // The AI is given the thing, the item and the page: nothing else, no picture.
  assert.equal(jobs[0].prompt, 'point')
  assert.deepEqual(Object.keys(jobs[0].material as object), ['target', 'items', 'page'])
  assert.equal(jobs[0].image, undefined)
  assert.equal(w.busy.size, 0)
})

test('with nothing to point at, the page is read under the same rules and the AI is shown nothing', async () => {
  const { run, calls } = world()
  assert.equal((await run({ item: null })).kind, 'read')
  assert.deepEqual(calls, ['start', `open ${HOST}${PATH}`, 'continue', 'pictures 1', 'close'])
})

test('no picture is made where nobody looks, nor of what could not be said', async () => {
  const alone = world()
  const r = await alone.run({ pictures: false })
  assert.ok(r.kind === 'read' && r.pictures === null)
  const unsure = world({ text: `申請番号\t${KEY}\n状態\t保留`, answer: JSON.stringify({ answers: [{ item: 1, line: 2, words: '保留' }] }) })
  const u = await unsure.run()
  assert.ok(u.kind === 'read' && u.seen.kind === 'unsure')
  for (const w of [alone, unsure]) assert.ok(!w.calls.some(c => c.startsWith('picture')))
})

test('an undeclared word on a page that also asked by a write is read as that word, not as a page that could not be seen', async () => {
  const { run } = world({ text: `申請番号\t${KEY}\n状態\t保留`, writes: 1, answer: JSON.stringify({ answers: [{ item: 1, line: 2, words: '保留' }] }) })
  const r = await run()
  assert.ok(r.kind === 'read' && r.seen.kind === 'unsure' && r.seen.why === 'other-words')
})

test('another page, a login, a frame, a page that did not draw and a missing number are each said, and the AI is not asked', async () => {
  for (const [what, over, why] of [
    ['sign-in form', { password: true }, 'need-login'], ['sent to sign-in', { signIn: true }, 'need-login'], ['no login on this PC', { opens: 'need-login' }, 'need-login'],
    ['not opened', { opens: null }, 'cannot-see'], ['another path', { address: '/home' }, 'moved'], ['another item', { address: '/requests/view?id=7' }, 'moved'],
    ['the asked part gone', { address: '/requests/view' }, 'moved'], ['a frame', { frames: true }, 'cannot-see'], ['a frame unseen', { clean: false }, 'cannot-see'],
    ['another number', { text: '申請番号\tR-10421\n状態\t承認済み' }, 'not-found'], ['asked by a write', { text: '読み込み中', writes: 1 }, 'cannot-see'],
    ['cut short', { text: '申請番号\tR-7', truncated: true }, 'cannot-see'],
  ] as const) {
    const { run, calls, finished } = world(over)
    // What is of this page alone is said so: the thing may be read off another of the site's pages; a login no page has.
    const here = { 'need-login': null, 'not-found': 'absent', moved: 'unread', 'cannot-see': 'unread' }[why]
    assert.deepEqual(await run(), { kind: 'not-read', why, ...(here ? { here } : {}) }, what)
    assert.ok(!calls.includes('ai'), what)
    assert.equal(finished[0].outcome, 'stopped', what)
    if (!('opens' in over)) assert.equal(calls.at(-1), 'close', what)
  }
})

test('a Claude Code of this PC that cannot be used is said by its own reason, in the member\'s words, and no page is opened', async () => {
  const told = new Set([seenWords({ kind: 'not-looked', why: 'failed' }).text])
  for (const refusedCli of Object.keys(BROWSER_OPERATOR_REFUSED_WORDS) as BrowserOperatorRefusal[]) {
    const { run, calls, finished } = world({ refusedCli })
    assert.deepEqual(await run(), { kind: 'not-read', why: refusedCli })
    assert.ok(!calls.some(c => c.startsWith('open') || c === 'ai'))
    assert.deepEqual([finished[0].outcome, finished[0].reason], ['stopped', 'operator-failed'])
    const { text } = seenWords({ kind: 'not-looked', why: refusedCli })
    assert.ok(!told.has(text) && !/ユーザー/.test(text), text)
    told.add(text)
  }
})

test('nothing is opened for a site not registered, the AI switched off or stopped, a site in use, or an address that is no path', async () => {
  for (const [over, more, why] of [
    [{}, { host: 'other.example.test' }, 'not-allowed'], [{ on: false }, {}, 'not-allowed'], [{ stopped: true }, {}, 'interrupted'],
    [{ busy: new Set([`company-1\0${HOST}`]) }, {}, 'busy'], [{}, { path: '//evil.example/x' }, 'failed'],
    [{ start: { kind: 'refused', code: 'BROWSER_RUN_BUSY' } as BrowserLinesAnswer }, {}, 'busy'],
  ] as const) {
    const { run, calls } = world(over as Partial<ReturnType<typeof start>>)
    assert.deepEqual(await run(more), { kind: 'not-read', why })
    assert.ok(!calls.some(c => c.startsWith('open')), JSON.stringify(more))
  }
})

test('the site\'s own window open: nothing is opened; opened meanwhile: said so, whatever else came of it', async () => {
  const before = world({ windowOpen: true })
  assert.deepEqual(await before.run(), { kind: 'not-read', why: 'window-open' })
  assert.deepEqual(before.calls, [])
  const raced = world({ opens: 'window-open' })
  assert.deepEqual(await raced.run(), { kind: 'not-read', why: 'window-open' })
  const during = world()
  during.w.onStep = () => { during.w.closed = true; during.w.windowOpen = true }
  assert.deepEqual(await during.run(), { kind: 'not-read', why: 'window-open' })
  assert.equal(during.finished[0].outcome, 'stopped')
})

test('a look the member asked for puts away a window the AI is done with first; no other look does, and theirs still refuses', async () => {
  const done = world({ windowOpen: true, doneWithIt: true })
  assert.deepEqual(await done.run(), { kind: 'not-read', why: 'window-open' }, 'nobody asked: the window stays')
  assert.deepEqual(done.calls, [])
  assert.equal((await done.run({ asked: true })).kind, 'read')
  const theirs = world({ windowOpen: true })
  assert.deepEqual(await theirs.run({ asked: true }), { kind: 'not-read', why: 'window-open' })
  const running = world({ windowOpen: true, doneWithIt: true, busy: new Set([`company-1\0${HOST}`]) })
  assert.deepEqual(await running.run({ asked: true }), { kind: 'not-read', why: 'busy' })
  assert.deepEqual(running.calls, [], 'a run\'s window is never closed')
})

test('the window closed because the person opened the site\'s ends the AI\'s step at once', async () => {
  const { w, run } = world()
  w.onStep = signal => new Promise<void>((resolve, reject) => {
    w.closed = true
    w.windowOpen = true
    const late = setTimeout(() => reject(new Error('the step went on')), 5_000)
    signal.addEventListener('abort', () => { clearTimeout(late); resolve() }, { once: true })
  })
  assert.deepEqual(await run(), { kind: 'not-read', why: 'window-open' })
})

test('a stop, a cancel or a server that takes the site away ends it: nothing is read and the window is closed', async () => {
  const stopped = world()
  stopped.w.onStep = () => { stopped.w.stopped = true }
  assert.deepEqual(await stopped.run(), { kind: 'not-read', why: 'interrupted' })
  const cancel = new AbortController()
  const cancelled = world({ onWords: () => cancel.abort() })
  assert.deepEqual(await cancelled.run({ signal: cancel.signal }), { kind: 'not-read', why: 'interrupted' })
  const refused = world({ going: { kind: 'refused', code: 'BROWSER_AI_STOPPED' } as BrowserLinesAnswer })
  assert.deepEqual(await refused.run(), { kind: 'not-read', why: 'interrupted' })
  assert.ok(!refused.calls.includes('ai'))
  for (const w of [stopped, cancelled, refused]) {
    assert.equal(w.calls.at(-1), 'close')
    assert.equal(w.w.busy.size, 0)
  }
})

test('the asked page is its path with every asked part; the site may add its own', () => {
  assert.ok(sameLookPage('/a?id=1', '/a?tab=x&id=1'))
  for (const shown of ['/a?id=2', '/a', '/b?id=1', '/a/?id=1']) assert.ok(!sameLookPage('/a?id=1', shown), shown)
  assert.ok(lookTargetOn(['番号 ‹R-1042›'], 'R-1042'))
  assert.ok(!lookTargetOn(['R-10421', 'XR-1042'], 'R-1042'))
})
