/**
 * One reply goes on from a write on one site to a write on another, by the app's own word that the first surely finished
 * (`workSettled`), never by the consultation AI's. Fictional sites and made windows only.
 *
 * Guards (each test fails when its guard is removed or inverted):
 * - only a run that wrote something, all of it taken by the site and nothing read back otherwise, opens the next one;
 * - the same site never twice in a reply, three at most, one at a time; no word of finishing (an error included): no more;
 * - a number the site shows after a write, on the same page or the one it moves to, goes on with nothing declared: read by
 *   the app where the operator points, its words never the consultation AI's, its line on the next site's card;
 * - a run the connection cut with nothing written may be asked again on the same site, once; one that held a write, or whose
 *   window lost its hold on the page, never: the card and the consultation AI say the same of it;
 * - a request refused before anything began is as if not asked (only its own word says so): put right, it goes on;
 * - through the real wiring: the first site's number is typed into the second, and a refused, unanswered, unsent, stopped
 *   or tested first task starts nothing on the second;
 * - the number is in the company's record before the second site is asked, put there by the app where the AI only named it:
 *   in one of the action's `text` arguments, of this member's, company's and consultation's; anywhere else nothing is recorded.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserWorkTool } from '../electron/browser-request/inspect-tool'
import type { RunForRecord } from '../electron/features/browser/for-record'
import { createCarriedValues, workWithCarried } from '../electron/features/browser/carried-values'
import { createBrowserContext } from '../electron/features/browser/context'
import { wireBrowserWork } from '../electron/features/browser/work'
import { createChatServerConfig, type ChatServerConfigDeps } from '../electron/features/chat/server-config'
import { parseTypeFile } from '../../shared/core/record-types'
import type { LedgerEntry } from '../../shared/core/record-ledger'
import type { AppCardPart } from '../shared/app-card'
import { readCarriedRecordedCard, type CarriedRecordedCard } from '../shared/carried-recorded-card'
import { historyLines } from '../shared/record-views'
import { createRecordTools } from '../electron/records/tools'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { readBrowserPageSnapshot, type BrowserBrowseSurface } from '../shared/browser-browse'
import { CARRIED_WORDS } from '../shared/browser-carried'
import { pointPage, readPointed } from '../shared/browser-point'
import { BROWSER_WORK_CARD_WORDS as CW, BROWSER_WORK_LIMITS, BROWSER_WORK_WORDS as W, type BrowserWorkHooks, type WorkAnswered } from '../shared/browser-frame-writes'
import { workEndOfRun, workMayAskAgain, workSettled } from '../shared/browser-work-outcome'
import { readBrowserWriteView } from '../shared/browser-line-writes'
import type { BrowserWriteSteps } from '../shared/browser-runner'

/** Two unlike pairs: an application's number into another application, a parcel's into a ledger. */
const PAIRS = [
  { from: 'shinsei.example.test', to: 'keihi.example.test', receipt: { label: '受付番号', number: 'R-{n}' }, body: '{"no":"R-2041"}', value: 'R-2041' },
  { from: 'haiso.example.test', to: 'daicho.example.test', receipt: { label: '伝票番号', number: '{n}' }, body: '<b>00417</b>', value: '00417' },
]
const SITES = ['a.example.test', 'b.example.test', 'c.example.test', 'd.example.test']
const SETTLED: WorkAnswered = { words: 'one', onward: 'one, and on' }

function toolOf(answer: (site: string) => Promise<WorkAnswered>) {
  const ran: string[] = []
  const tool = createBrowserWorkTool(input => { ran.push(input.site); return answer(input.site) }, SITES)
  return { ran, ask: (site: string) => tool.execute({ site, task: '登録する' }) }
}

test('a task surely finished only when it wrote something and the site took every write, with nothing read back otherwise', () => {
  assert.equal(workSettled({ kind: 'done', business: 'matched' }, ['done']), true)
  assert.equal(workSettled({ kind: 'done', business: 'unconfirmed' }, ['done', 'done']), true, 'a plan of the card is not read back')
  assert.equal(workSettled({ kind: 'done', business: 'differs' }, ['done']), false)
  assert.equal(workSettled({ kind: 'done', business: 'nothing-sent' }, []), false)
  for (const other of ['unknown', 'site-refused', 'refused', 'not-sent'] as const) assert.equal(workSettled({ kind: 'done', business: 'unconfirmed' }, ['done', other]), false, other)
  assert.equal(workSettled({ kind: 'unknown' }, ['done']), false)
  assert.equal(workSettled({ kind: 'stopped', why: 'need-person' }, ['done']), false)
  assert.equal(workSettled({ kind: 'stopped', why: 'need-login' }, ['done']), false)
})

test('after a task that surely finished the reply goes on to another site, three at most, the words for going on only while one is left', async () => {
  const t = toolOf(async () => SETTLED)
  assert.equal(await t.ask(SITES[0]), 'one, and on')
  assert.equal(await t.ask(SITES[1]), 'one, and on')
  assert.equal(await t.ask(SITES[2]), 'one')
  assert.equal(await t.ask(SITES[3]), W.tooMany)
  assert.deepEqual(t.ran, SITES.slice(0, 3))
  assert.equal(BROWSER_WORK_LIMITS.callsPerTurn, 3)
})

test('the same site is never written twice in one reply, not even after another site', async () => {
  for (const [first, second] of [[SITES[0], SITES[1]], [SITES[2], SITES[3]]]) {
    const t = toolOf(async () => SETTLED)
    await t.ask(first)
    assert.equal(await t.ask(first), W.sameSite)
    await t.ask(second)
    assert.equal(await t.ask(first), W.sameSite)
    assert.deepEqual(t.ran, [first, second])
  }
})

test('a task with no word that it surely finished, or an error, ends the reply\'s writing', async () => {
  for (const answer of [async () => ({ words: W.done }), async () => { throw new Error('x') }]) {
    const t = toolOf(answer)
    await t.ask(SITES[0])
    assert.equal(await t.ask(SITES[1]), W.notSettled)
    assert.deepEqual(t.ran, [SITES[0]])
  }
})

test('two tasks asked for at the same time: only the first runs', async () => {
  let finish: (answer: WorkAnswered) => void = () => {}
  const t = toolOf(() => new Promise(resolve => { finish = resolve }))
  const first = t.ask(SITES[0])
  assert.equal(await t.ask(SITES[1]), W.notSettled)
  finish(SETTLED)
  await first
  assert.deepEqual(t.ran, [SITES[0]])
})

test('a request that never began uses up nothing: put right, the same site and the others still go', async () => {
  let never = 5
  const t = toolOf(async () => (never-- > 0 ? { words: 'put it right', notStarted: true } : SETTLED))
  for (let i = 0; i < 5; i++) assert.equal(await t.ask(SITES[0]), 'put it right')
  for (const site of SITES.slice(0, 3)) await t.ask(site)
  assert.equal(await t.ask(SITES[3]), W.tooMany)
  assert.deepEqual(t.ran.slice(5), SITES.slice(0, 3))
})

test('nothing of a run reached the site: said only of a stop that held no write in a window that kept its hold', () => {
  const cut = { kind: 'stopped', why: 'network' } as const
  assert.deepEqual(workEndOfRun(cut, 0, false), { ...cut, nothingWritten: true })
  assert.deepEqual(workEndOfRun(cut, 1, false), cut, 'a held write, whatever became of it')
  for (const end of [cut, { kind: 'done' as const }]) assert.deepEqual(workEndOfRun(end, 0, true), { kind: 'unknown' }, 'a write may have left with no record')
  assert.equal(workMayAskAgain({ ...cut, nothingWritten: true }), true)
  for (const end of [cut, { kind: 'unknown' as const }, { kind: 'stopped' as const, why: 'stop-button' as const, nothingWritten: true as const }]) assert.equal(workMayAskAgain(end), false)
})

test('a stop that wrote nothing is asked again on the same site once, within the three; a second one ends the reply\'s writing', async () => {
  const again: WorkAnswered = { words: 'later', again: 'now' }
  const twice = toolOf(async () => again)
  assert.equal(await twice.ask(SITES[0]), 'now')
  assert.equal(await twice.ask(SITES[0]), 'later')
  for (const site of SITES.slice(0, 2)) assert.equal(await twice.ask(site), W.notSettled)
  const last = toolOf(async site => (site === SITES[2] ? again : SETTLED))
  for (const site of SITES.slice(0, 2)) await last.ask(site)
  assert.equal(await last.ask(SITES[2]), 'later', 'no task left in this reply')
})

// ── Through the real wiring ─────────────────────────────────────────────────────────────────────────────────────────

const SAVE = '{"do":"click","ref":1}'
const TYPE = '{"do":"type","ref":2,"text":"<<値1>>"}'
const DONE = '{"do":"done","result":"登録しました","unread":[]}'

/** Both sites' windows and one wiring. `first`: the first site's answer to its write (null: none came back). */
/** An operator's answer that also says how many writes this time is about. */
const counted = (answer: string, times: number) => JSON.stringify({ ...JSON.parse(answer) as object, sends: [{ frame: 1, times }] })

function world(pair: typeof PAIRS[number], first: { status: number } | null = { status: 201 }, over: { max?: number; steps?: string[]; stopWhenDone?: boolean; start?: BrowserLinesAnswer; after?: string[][]; point?: string; noReceipt?: true; before?: string[][]; later?: string[][]; cutAt?: number; detached?: true; forRecord?: RunForRecord; end?: () => Promise<void> } = {}) {
  const sent: string[] = []
  const typed: string[] = []
  const turn = new AbortController()
  const surfaceOf = (host: string): BrowserBrowseSurface => {
    let hooks: BrowserWorkHooks | null = null
    let entered = false
    let moved = false
    return {
      async enter(_stopped, h) { hooks = h ?? null; entered = true; return true }, async leave() { entered = false }, async settled() {},
      async snapshot() {
        return readBrowserPageSnapshot(JSON.stringify({
          address: `https://${host}/new`, title: '登録', text: '登録', truncated: false,
          elements: [{ ref: 1, role: 'button', name: '登録', logLabel: '登録' }, { ref: 2, role: 'textbox', name: '番号', value: '', logLabel: '番号' }, { ref: 3, role: 'textbox', name: '名前', value: '', logLabel: '名前' }],
        }), host)
      },
      async words() {
        // Only while the run holds the window: afterwards the page is the member's again.
        const lines = entered && sent.includes(host) ? (moved && over.later) || (over.after ?? []) : entered && over.before ? over.before : [['新しく登録する']]
        return { lines: lines.map(places => ({ row: places.length > 1, places })), truncated: false, frames: false }
      },
      async screenshot() { return null },
      async aim() { return { ok: true, role: 'textbox', logLabel: '番号' } },
      async act(a) {
        if (a.do === 'go') moved = true
        if (a.do === 'type') typed.push(`${host} ${a.text}`)
        if (a.do === 'click' && over.detached) hooks?.detached?.(true)
        else if (a.do === 'click') {
          await hooks?.holdWrite({
            method: 'POST', url: `https://${host}/items`, contentType: 'application/json', body: { kind: 'text', text: '{"title":"x"}' },
            async send(steps: BrowserWriteSteps) {
              if (!(await steps.ready())) return { sent: false, stage: 'ready' }
              if (!steps.beforeSend()) return { sent: false, stage: 'before-send' }
              sent.push(host)
              const answer = host === pair.from ? first : { status: 201 }
              return { sent: true, answer: answer && { status: answer.status, body: pair.body, headers: [['content-type', 'text/html']], bytes: new TextEncoder().encode(pair.body) } }
            },
          })
        }
        return { outcome: 'ok' }
      },
      pageClean: () => true, closed: () => false, address: () => null,
    }
  }
  const surfaces = new Map([pair.from, pair.to].map(h => [h, surfaceOf(h)]))
  const ok = (value: unknown) => ({ kind: 'ok', value }) as BrowserLinesAnswer
  let runs = 0
  let continued = 0
  const id = (kind: string) => `${kind}_${(++runs).toString(16).padStart(32, '0')}`
  const api = {
    async runStart() { return ok({ runId: id('bo'), leaseMs: 120_000 }) },
    async runContinue() { return ++continued === over.cutAt ? { kind: 'no-answer' } as BrowserLinesAnswer : ok({}) },
    // The operator has already said it was done here: only the turn's own stop is left to say no.
    async runFinish() { if (over.stopWhenDone) turn.abort(); return ok({}) },
    async frameStart(_c: string, body: { trial?: 1 }) {
      const first = over.start
      over.start = undefined
      if (first) return first
      const host = asked[asked.length - 1]
      return ok({
        runId: id('bf'), state: 'open', endReason: null, host, source: 'skill', skill: 'items', planHash: `sha256:${'c'.repeat(64)}`, needsApproval: host === pair.to, approval: null,
        createdAt: '', expiresAt: '', endedAt: null, writes: [], approvalToken: host === pair.to ? 'f'.repeat(64) : null, afterRead: [], neverRead: [], ...(body.trial ? { trial: true } : {}),
        frames: [{ frame: 1, method: 'POST', path: '/items', fields: {}, max: over.max ?? 1, used: 0, left: over.max ?? 1, ...(host === pair.from && !over.noReceipt ? { receipt: pair.receipt } : {}) }],
      })
    },
    async frameApprove() { return ok({}) },
    async framePermit(_c: string, _r: string, body: { frame: number }) { return ok({ write: 1, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 }) },
    async frameGet() { return { kind: 'no-answer' } as BrowserLinesAnswer },
    async frameReport() { return ok({}) },
    async frameEnd() { await over.end?.(); return ok({}) },
    async frameTrialCheck() { return ok({ outcome: 'would_permit', code: null, card: null }) },
  }
  const answers = [...(over.steps ?? [SAVE, DONE]), '{"do":"plan","summary":"番号を入れて登録します","affects":"","values":[],"unread":[]}', TYPE, SAVE, DONE]
  const operator: PreviewOperator = {
    model: 'm',
    async resolve() { return { ok: true, cli: { path: '/bin/claude', pathDirs: [] } } },
    async step(job) { if (job.prompt === 'point') return { ok: true, text: over.point ?? '{"answers":[]}' }; return { ok: true, text: answers.shift() ?? '{"do":"stop","why":"blocked","unread":[]}' } },
  }
  const carried = createCarriedValues({ first: 1 })
  const wiring = wireBrowserWork({
    aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }), stopped: () => false, registered: () => true,
    window: (_c, host) => surfaces.get(host) ?? null, reader: () => ({ async read() { return { status: 404, body: '' } }, closed: () => false }),
    api: api as never, operator: () => operator, cliPath: () => '/bin/claude', parentEnv: () => ({}), writeStartMs: 5, pressGapMs: 5, carried,
  })
  const cards: string[] = []
  const asked: string[] = []
  const work = workWithCarried(wiring.work, carried, () => 'u-1')
  const tool = createBrowserWorkTool((input) => {
    asked.push(input.site)
    return work({ ...input, forRecord: over.forRecord, companyId: 'co-1', conversationId: 'c-1', companyRoot: null, signal: turn.signal, onCard: c => cards.push(c) })
  }, [pair.from, pair.to])
  return { tool, wiring, carried, cards, sent, typed, asked, stop: () => turn.abort() }
}

test('one reply: the number the first site answered is typed into the second, after the member\'s own ［任せる］ there', async () => {
  for (const pair of PAIRS) {
    const w = world(pair)
    const first = await w.tool.execute({ site: pair.from, task: '登録する', skill: 'items' })
    assert.ok(first.includes(`<<読んだ値1>>「${pair.receipt.label}」`) && first.startsWith(W.doneOnward(false)), first)
    // Told to go on, it is not told in the same breath to send the person to the site first.
    assert.ok(!first.includes(W.doneUnconfirmed), first)
    const second = w.tool.execute({ site: pair.to, task: '番号を入れて登録する', skill: 'items', values: [{ label: '番号', value: '<<読んだ値1>>' }] })
    for (let i = 0; i < 200 && w.cards.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(w.sent, [pair.from], 'nothing is written on the second site before the press')
    await w.wiring.approve('co-1', w.cards[1], `sha256:${'c'.repeat(64)}`)
    assert.ok((await second).startsWith(W.doneOnward(false)), await second)
    assert.deepEqual(w.typed, [`${pair.to} ${pair.value}`])
    assert.deepEqual(w.sent, [pair.from, pair.to])
  }
})

test('work for a record: its start goes through the record\'s, its card says for what, and it is over at the server before the task answers', async () => {
  for (const pair of PAIRS) {
    const seen: string[] = []
    const w = world(pair, undefined, {
      steps: [counted(SAVE, 1), DONE],
      end: async () => { await new Promise(resolve => setTimeout(resolve, 5)); seen.push('over') },
      forRecord: { start: (body, send) => { seen.push(`start ${'skill' in body}`); return send(body) }, line: () => ({ line: `for it ${seen.length}`, checking: true as const }), ended: (o, { decided, approved }) => { seen.push(`ended ${o.standing} of ${approved?.map(a => `${a.line} ×${a.max}`)}`); assert.deepEqual(decided, [{ line: 'POST /items', frame: 1, times: 1 }]); assert.equal(o.done[0].line, approved?.[0].line, 'a write is counted by the very line it is approved under') } },
    })
    await w.tool.execute({ site: pair.from, task: '登録する', skill: 'items' })
    assert.deepEqual(seen, ['start true', 'ended done of POST /items ×1', 'over'])
    const card = w.wiring.card('co-1', w.cards[0])
    // Read as it stands when the card is, and through what the renderer lets in.
    assert.deepEqual(card.ok && readBrowserWriteView(card.view, () => ({}) as never)?.about, { line: 'for it 3', checking: true })
  }
  const w = world(PAIRS[0])
  await w.tool.execute({ site: PAIRS[0].from, task: '登録する', skill: 'items' })
  const card = w.wiring.card('co-1', w.cards[0])
  assert.ok(card.ok && !('about' in card.view))
})

test('work for a record that starts without a card: how many go this time is said before anything is done, and never less later', async () => {
  for (const pair of PAIRS) {
    let counts: unknown
    const w = world(pair, undefined, {
      // The press without the count, or with one the procedure does not allow, is not made; saying it over with less changes nothing.
      max: 5, steps: [SAVE, counted(SAVE, 6), counted(SAVE, 3), counted(DONE, 1)],
      forRecord: { start: (body, send) => send(body), line: () => ({ line: 'x' }), ended: (o, c) => { counts = { ...c, went: o.done.length } } },
    })
    await w.tool.execute({ site: pair.from, task: '3件を登録する', skill: 'items' })
    assert.deepEqual(counts, { decided: [{ line: 'POST /items', frame: 1, times: 3 }], approved: [{ line: 'POST /items', frame: 1, max: 5 }], went: 1 })
    assert.deepEqual(w.sent, [pair.from], 'pressed once')
  }
})

test('work for a record with a plan\'s card: how many go this time is always said, stands on the card, and is what the end is counted by', async () => {
  for (const pair of PAIRS) {
    const plan = (writes?: unknown) => JSON.stringify({ do: 'plan', summary: '3件を登録します', affects: '', values: [], ...(writes ? { writes } : {}), unread: [] })
    let counts: unknown
    const w = world(pair, undefined, {
      max: 5, steps: [plan(), plan([{ frame: 2, times: 1 }]), plan([{ frame: 1, times: 3 }]), SAVE, DONE],
      forRecord: { start: (body, send) => send(body), line: () => ({ line: 'x' }), ended: (o, c) => { counts = { ...c, went: o.done.map(d => d.line) } } },
    })
    const asked = w.tool.execute({ site: pair.to, task: '3件を登録する', skill: 'items' })
    for (let i = 0; i < 400 && w.cards.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 5))
    const card = w.wiring.card('co-1', w.cards[0])
    assert.ok(card.ok && /今回：[^"]* 3回/.test(JSON.stringify(card.view)), JSON.stringify(card))
    await w.wiring.approve('co-1', w.cards[0], `sha256:${'c'.repeat(64)}`)
    await asked
    assert.deepEqual(counts, { decided: [{ line: 'POST /items', frame: 1, times: 3 }], approved: [{ line: 'POST /items', frame: 1, max: 5 }], went: ['POST /items'] })
  }
})

test('work for a record with a plan\'s card: a write past this time\'s approved count is never sent', async () => {
  for (const pair of PAIRS) {
    const plan = JSON.stringify({ do: 'plan', summary: '1件を登録します', affects: '', values: [], writes: [{ frame: 1, times: 1 }], unread: [] })
    let counts: unknown
    const w = world(pair, undefined, {
      max: 2, steps: [plan, SAVE, SAVE, DONE],
      forRecord: { start: (body, send) => send(body), line: () => ({ line: 'x' }), ended: (o, c) => { counts = { ...c, went: o.done.length } } },
    })
    const asked = w.tool.execute({ site: pair.to, task: '1件を登録する', skill: 'items' })
    for (let i = 0; i < 400 && w.cards.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 5))
    await w.wiring.approve('co-1', w.cards[0], `sha256:${'c'.repeat(64)}`)
    await asked
    assert.deepEqual(w.sent, [pair.to], 'the second press is kept back')
    assert.deepEqual(counts, { decided: [{ line: 'POST /items', frame: 1, times: 1 }], approved: [{ line: 'POST /items', frame: 1, max: 2 }], went: 1 })
  }
})

test('work for a record that starts without a card: a count inside a fill stands only after the whole answer is read', async () => {
  for (const pair of PAIRS) {
    const fill = (fields: unknown[], times: number) => JSON.stringify({ do: 'fill', fields, sends: [{ frame: 1, times }] })
    let counts: unknown
    const w = world(pair, undefined, {
      max: 2,
      steps: [
        fill([{ ref: 2, text: '一' }, { ref: 99, text: '二' }], 1),
        fill([{ ref: 2, text: '一' }, { ref: 3, text: '二' }], 2),
        DONE,
      ],
      forRecord: { start: (body, send) => send(body), line: () => ({ line: 'x' }), ended: (_o, c) => { counts = c } },
    })
    await w.tool.execute({ site: pair.from, task: '2件を登録する', skill: 'items' })
    assert.deepEqual(counts, { decided: [{ line: 'POST /items', frame: 1, times: 2 }], approved: [{ line: 'POST /items', frame: 1, max: 2 }] })
  }
})

test('the connection cut before anything was sent: the card and the AI both say so, and the same request goes through in the same reply', async () => {
  for (const pair of PAIRS) {
    const w = world(pair, undefined, { steps: ['{"do":"wait","seconds":1}', SAVE, DONE], cutAt: 2 })
    const ask = () => w.tool.execute({ site: pair.from, task: '登録する', skill: 'items' })
    const words = await ask()
    assert.ok(words.includes(W.nothingWrittenFooter) && words.includes(W.askAgainNow) && !words.includes(W.stoppedFooter), words)
    const card = w.wiring.card('co-1', w.cards[0])
    assert.ok(card?.ok && card.view.card?.headline === `${W.stoppedBy.network}${CW.stoppedNothingSent}`, JSON.stringify(card))
    assert.deepEqual(w.sent, [])
    assert.ok((await ask()).startsWith(W.doneOnward(false)))
    assert.deepEqual(w.sent, [pair.from], 'sent once')
  }
})

test('the connection cut after a write was held, or a window that lost its hold: never said as nothing written, never asked again', async () => {
  for (const pair of PAIRS) {
    for (const [name, w, sent] of [
      ['sent, then cut', world(pair, undefined, { cutAt: 2 }), 1],
      ['no answer to the send', world(pair, null, { cutAt: 2 }), 1],
      ['lost its hold, then cut', world(pair, undefined, { detached: true, cutAt: 2 }), 0],
      ['lost its hold, said done', world(pair, undefined, { detached: true }), 0],
    ] as const) {
      const words = await w.tool.execute({ site: pair.from, task: '登録する', skill: 'items' })
      const card = w.wiring.card('co-1', w.cards[0])
      const headline = card?.ok ? card.view.card?.headline ?? '' : ''
      assert.ok(!words.includes('何も書いていません') && !words.includes('何も送っていません') && !words.includes(W.askAgainNow), `${name}: ${words}`)
      assert.ok(headline !== '' && !headline.includes(CW.stoppedNothingSent) && !headline.includes(CW.doneNothingSent), `${name}: ${headline}`)
      assert.equal(await w.tool.execute({ site: pair.from, task: '登録する', skill: 'items' }), W.notSettled, name)
      assert.equal(w.sent.length, sent, name)
    }
  }
})

test('nothing starts on the second site after a first task that was refused by the site, unanswered, never sent, stopped, or only a test', async () => {
  for (const pair of PAIRS) {
    const cases: Array<{ name: string; w: ReturnType<typeof world>; more?: { trial: true }; sent: number }> = [
      { name: 'refused by the site', w: world(pair, { status: 422 }), sent: 1 },
      { name: 'no answer', w: world(pair, null), sent: 1 },
      { name: 'nothing sent', w: world(pair, undefined, { steps: [DONE] }), sent: 0 },
      { name: 'the turn stopped once it was done', w: world(pair, undefined, { stopWhenDone: true }), sent: 1 },
      { name: 'a test', w: world(pair), more: { trial: true }, sent: 0 },
    ]
    for (const { name, w, more, sent } of cases) {
      await w.tool.execute({ site: pair.from, task: '登録する', skill: 'items', ...more })
      // A second task that did start would wait for its card: stopped, so the test fails instead of hanging.
      const giveUp = setTimeout(w.stop, 2000)
      assert.equal(await w.tool.execute({ site: pair.to, task: '登録する', skill: 'items' }), W.notSettled, name)
      clearTimeout(giveUp)
      assert.deepEqual([w.asked, w.sent.length], [[pair.from], sent], name)
    }
  }
})

test('a second request refused for how it names the number goes through once put right; a first one whose server gave no answer stays closed', async () => {
  for (const pair of PAIRS) {
    const w = world(pair)
    await w.tool.execute({ site: pair.from, task: '登録する', skill: 'items' })
    assert.equal(await w.tool.execute({ site: pair.to, task: '<<読んだ値1>> を入れて登録する', skill: 'items' }), CARRIED_WORDS.misplaced)
    const second = w.tool.execute({ site: pair.to, task: '番号を入れて登録する', skill: 'items', values: [{ label: '番号', value: '<<読んだ値1>>' }] })
    for (let i = 0; i < 200 && w.cards.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5))
    await w.wiring.approve('co-1', w.cards[1], `sha256:${'c'.repeat(64)}`)
    await second
    assert.deepEqual(w.sent, [pair.from, pair.to])

    const refused = world(pair, undefined, { start: { kind: 'refused', code: 'BROWSER_SKILL_NOT_FOUND' } as BrowserLinesAnswer })
    await refused.tool.execute({ site: pair.from, task: '登録する', skill: 'itemz' })
    assert.ok((await refused.tool.execute({ site: pair.from, task: '登録する', skill: 'items' })).startsWith(W.doneOnward(false)))

    const lost = world(pair, undefined, { start: { kind: 'no-answer' } })
    await lost.tool.execute({ site: pair.from, task: '登録する', skill: 'items' })
    assert.equal(await lost.tool.execute({ site: pair.from, task: '登録する', skill: 'items' }), W.notSettled, 'a run may have been made')
    assert.deepEqual(lost.sent, [])
  }
})

test('a number the site shows after the write goes on with nothing declared: beside the form it stayed on, or on the page it moved to', async () => {
  const shown = [
    // The same page, a sentence of it; another page, a row of its table.
    { pair: PAIRS[0], body: '{"ok":true}', after: [['申請を受け付けました。申請番号は R-2041 です 社外秘']], point: '{"answers":[{"item":1,"line":1,"words":"R-2041","altered":false}]}', value: 'R-2041', label: '申請番号' },
    { pair: PAIRS[1], body: '', after: [['登録の詳細'], ['控え番号', '00417-A']], point: '{"answers":[{"item":1,"line":2,"words":"00417-A","altered":false}]}', value: '00417-A', label: '控え番号' },
  ]
  for (const s of shown) {
    const w = world({ ...s.pair, body: s.body }, undefined, { noReceipt: true, after: s.after, point: s.point })
    const first = await w.tool.execute({ site: s.pair.from, task: '登録する', skill: 'items', items: [s.label] })
    assert.ok(first.includes(`<<読んだ値1>>「${s.label}」`), first)
    assert.ok(!first.includes(s.value) && !first.includes('社外秘'), first)
    const second = w.tool.execute({ site: s.pair.to, task: '番号を入れて登録する', skill: 'items', values: [{ label: '番号', value: '<<読んだ値1>>' }] })
    for (let i = 0; i < 200 && w.cards.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5))
    const card = w.wiring.card('co-1', w.cards[1])
    assert.match(String(card?.ok && card.view.mine?.[0].from?.line), new RegExp(s.value), 'the person sees where it stood before the press')
    await w.wiring.approve('co-1', w.cards[1], `sha256:${'c'.repeat(64)}`)
    await second
    assert.deepEqual(w.typed, [`${s.pair.to} ${s.value}`])
  }
})

test('a number shown once, right after the write, goes on although the operator moved off that page and said it is not there', async () => {
  for (const s of [
    { pair: PAIRS[0], after: [['申請番号は R-2041 です 社外秘']], words: 'R-2041', label: '申請番号' },
    { pair: PAIRS[1], after: [['控え番号', '00417-A']], words: '00417-A', label: '控え番号' },
  ]) {
    const at = (unread: string) => world({ ...s.pair, body: '' }, undefined, {
      noReceipt: true, after: s.after, later: [['一覧']], point: JSON.stringify({ answers: [{ item: 1, line: 1, words: s.words, altered: false }] }),
      // Several looks after it: only the one right after the send is kept, so its page is not crowded out.
      steps: [SAVE, ...Array<string>(4).fill('{"do":"go","path":"/list"}'), DONE.replace('[]', unread)],
    })
    for (const unread of ['[]', '[1]']) {
      const words = await at(unread).tool.execute({ site: s.pair.from, task: '登録する', skill: 'items', items: [s.label] })
      assert.ok(words.includes(`<<読んだ値1>>「${s.label}」`), words)
      assert.ok(!words.includes(W.unread([s.label])) && !words.includes(s.words) && !words.includes('社外秘'), words)
    }
  }
})

test('a number already on the page before the write, or one the answer and the page say differently, goes on nowhere: not to the AI, the card or the next site', async () => {
  for (const s of [
    { pair: PAIRS[0], line: ['申請番号は R-2040 です'], old: 'R-2040' },
    { pair: PAIRS[1], line: ['伝票番号', '00416'], old: '00416' },
  ]) {
    const point = JSON.stringify({ answers: [{ item: 1, line: 1, words: s.old, altered: false }] })
    const label = s.pair.receipt.label
    const stale = world({ ...s.pair, body: '' }, undefined, { noReceipt: true, before: [s.line], after: [s.line, ['登録できませんでした']], later: [['一覧']], point, steps: [SAVE, '{"do":"go","path":"/list"}', DONE.replace('[]', '[1]')] })
    const words = await stale.tool.execute({ site: s.pair.from, task: '登録する', skill: 'items', items: [label] })
    assert.ok(!words.includes('<<読んだ値') && words.includes(W.unread([label])), words)

    const differs = world(s.pair, undefined, { after: [s.line], point })
    const said = await differs.tool.execute({ site: s.pair.from, task: '登録する', skill: 'items', items: [label] })
    assert.ok(!said.includes('<<読んだ値') && !said.includes(s.pair.value) && said.includes(CARRIED_WORDS.missing([label])), said)
    const card = differs.wiring.card('co-1', differs.cards[0])
    assert.ok(card?.ok && !JSON.stringify(card.view.card).includes(s.pair.value), JSON.stringify(card))

    const alike = world(s.pair, undefined, { after: [s.line.map(t => t.replace(s.old, s.pair.value))], point: point.replace(s.old, s.pair.value) })
    const once = await alike.tool.execute({ site: s.pair.from, task: '登録する', skill: 'items', items: [label] })
    assert.ok(once.includes('・<<読んだ値1>>') && !once.includes('・<<読んだ値2>>') && !once.includes(CARRIED_WORDS.missing([label])), once)
  }
})

test('nothing is read for the next site off a page after a write the site refused, or when what was pointed at is not on the page', async () => {
  const after = [['申請番号は R-2041 です']]
  const point = '{"answers":[{"item":1,"line":1,"words":"R-2041","altered":false}]}'
  for (const [w, looked] of [[world(PAIRS[0], { status: 422 }, { noReceipt: true, after, point }), false], [world(PAIRS[0], undefined, { noReceipt: true, after, point: point.replace('R-2041', 'R-9999') }), true]] as const) {
    const words = await w.tool.execute({ site: PAIRS[0].from, task: '登録する', skill: 'items', items: ['申請番号'] })
    assert.ok(!words.includes('<<読んだ値'), words)
    // Looked for and not read: the consultation AI hears which, never what was pointed at.
    assert.equal(words.includes(CARRIED_WORDS.missing(['申請番号'])), looked, words)
    assert.ok(!words.includes('R-9999'), words)
  }
  // The number the site answered under the same heading is that value: nothing is missing.
  const answered = await world(PAIRS[0]).tool.execute({ site: PAIRS[0].from, task: '登録する', skill: 'items', items: [PAIRS[0].receipt.label] })
  assert.ok(answered.includes('<<読んだ値1>>') && !answered.includes(CARRIED_WORDS.missing([PAIRS[0].receipt.label])), answered)
})

// ── Into the company's record, between the two sites ────────────────────────────────────────────────────────────────

/** Two unlike record types: an application that moves on, a parcel's line whose state stays. */
const TYPES = [
  { type: 'request', action: 'accepted', field: 'accepted_no', args: 'accepted_no: text, memo: long_text', to: 'to: paying, ' },
  { type: 'parcel', action: 'numbered', field: 'slip', args: 'slip: text, memo: long_text', to: '' },
]

/** The record tools a consultation is given (the app's real wiring), over a server that keeps what it is sent. */
async function recordTools(t: typeof TYPES[number], carried: ReturnType<typeof createCarriedValues>, who: { userId?: string; companyId?: string; conversationId?: string } = {}, answer: (body: unknown) => unknown = () => ({ record: { id: `${t.type}-abcdef12` } })) {
  const parsed = parseTypeFile(t.type, `---
label: 見本
version: 1
storage: server
fields:
  title: { label: 名前, kind: text, source: file }
  ${t.field}: { label: 番号, kind: text, source: server }
  memo: { label: ひとこと, kind: long_text, source: server }
states: [applying, paying]
initial: applying
final: [paying]
actions:
  ${t.action}: { label: 受け付けられた, from: [applying], ${t.to}who: [ai], args: { ${t.args} }, optional: [${t.field}, memo] }
---
`)
  assert.ok('definition' in parsed && parsed.definition, JSON.stringify(parsed))
  const posted: Array<{ path: string; body: unknown }> = []
  const shownCards: AppCardPart[] = []
  const access = {
    scope: 'act', async close() {},
    async call(method: string, path: string, body?: unknown) {
      if (path === '/types') return { types: [{ definition: parsed.definition }] }
      if (path === '/plugins') return { plugins: [] }
      posted.push({ path: `${method} ${path}`, body })
      return answer(body)
    },
  }
  const deps = {
    records: { openTurnFor: async () => ({ access }) }, history: { get: () => null }, claudeCli: {}, config: { load: () => ({}) }, shellEnv: { env: () => ({}) }, chatHistory: { changed: () => {} },
    browserWorks: { available: () => true, carriedValue: (companyId: string, conversationId: string, n: number) => carried.find({ userId: who.userId ?? 'u-1', companyId, conversationId }, n) },
  } as unknown as ChatServerConfigDeps
  const tools = await createChatServerConfig(deps).createRecordTools!({ companyId: who.companyId ?? 'co-1', conversationId: who.conversationId ?? 'c-1', agent: 'claude-code', actions: true, onAppCard: c => shownCards.push(c) })
  assert.ok(tools && 'execute' in tools, JSON.stringify(tools))
  const act = async (args: Record<string, unknown>) => JSON.parse(await tools.execute(`${t.type}__${t.action}`, { id: `${t.type}-abcdef12`, expectedVersion: 3, ...args })) as { error?: string }
  return { tools, posted, act, shownCards, definition: parsed.definition }
}

test('the number read on the first site is in the record before the second is asked, and the AI only names it', async () => {
  const shown = [
    { after: [['申請番号は R-2041 です']], point: '{"answers":[{"item":1,"line":1,"words":"R-2041","altered":false}]}', value: 'R-2041' },
    { after: [['控え番号', '00417-A']], point: '{"answers":[{"item":1,"line":1,"words":"00417-A","altered":false}]}', value: '00417-A' },
  ]
  for (const [i, pair] of PAIRS.entries()) {
    const w = world({ ...pair, body: '' }, undefined, { noReceipt: true, after: shown[i].after, point: shown[i].point })
    const first = await w.tool.execute({ site: pair.from, task: '登録する', skill: 'items', items: ['番号'] })
    assert.ok(!first.includes(shown[i].value), first)
    const t = TYPES[i]
    const record = await recordTools(t, w.carried)
    await record.act({ [t.field]: '<<読んだ値1>>' })
    // Beside the value: which site, when, and that the app put it in.
    const note = (record.posted[0].body as { note: string }).note
    assert.match(note, /^【アプリが入れた値】番号：\S+ で \d{4}-\d\d-\d\d \d\d:\d\d に読みました$/)
    assert.ok(note.includes(`：${pair.from} で `))
    assert.deepEqual(record.posted, [{ path: `POST /item/${t.type}-abcdef12/actions/${t.action}`, body: { expectedVersion: 3, note, args: { [t.field]: shown[i].value } } }])
    const [card] = record.shownCards.map(c => c.data as unknown as CarriedRecordedCard)
    assert.deepEqual(readCarriedRecordedCard(card), card)
    assert.deepEqual(card.items.map(x => [x.label, x.value, x.site]), [['番号', shown[i].value, pair.from]])
    assert.deepEqual(w.sent, [pair.from], 'the second site is not asked yet')
    // The same number still goes on to the second site.
    const second = w.tool.execute({ site: pair.to, task: '番号を入れて登録する', skill: 'items', values: [{ label: '番号', value: '<<読んだ値1>>' }] })
    for (let n = 0; n < 200 && w.cards.length < 2; n++) await new Promise(resolve => setTimeout(resolve, 5))
    await w.wiring.approve('co-1', w.cards[1], `sha256:${'c'.repeat(64)}`)
    await second
    assert.deepEqual(w.typed, [`${pair.to} ${shown[i].value}`])
  }
})

test('nothing is recorded for a value of another member, company or consultation, or named anywhere but a text argument', async () => {
  for (const t of TYPES) {
    const carried = createCarriedValues({ first: 1 })
    carried.keep({ userId: 'u-1', companyId: 'co-1', conversationId: 'c-1' }, 'a.example.test', ['番号'], [{ value: { kind: 'code', value: 'R-1' }, line: 'R-1' }])
    for (const who of [{ userId: 'u-2' }, { companyId: 'co-2' }, { conversationId: 'c-2' }]) {
      const other = await recordTools(t, carried, who)
      assert.equal((await other.act({ [t.field]: '<<読んだ値1>>' })).error, CARRIED_WORDS.recordGone(1), JSON.stringify(who))
      assert.deepEqual(other.posted, [])
    }
    const mine = await recordTools(t, carried)
    assert.equal((await mine.act({ [t.field]: '<<読んだ値2>>' })).error, CARRIED_WORDS.recordGone(2))
    for (const args of [{ [t.field]: '番号 <<読んだ値1>>' }, { [t.field]: '＜＜読んだ値 1＞＞' }, { memo: '<<読んだ値1>>' }, { note: '<<読んだ値1>>' }, { memo: '<<\n読んだ値1>>' }, { memo: '<<読ん\u200bだ値1>>' }]) {
      assert.equal((await mine.act(args)).error, CARRIED_WORDS.recordMisplaced, JSON.stringify(args))
    }
    const made = JSON.parse(await mine.tools.execute('records_create', { type: t.type, title: 'x', fields: { [t.field]: '<<読んだ値1>>' } })) as { error?: string }
    assert.equal(made.error, CARRIED_WORDS.recordMisplaced)
    assert.deepEqual(mine.posted, [])
  }
})

/** A value read in the consultation, for the tests that need no window. */
const held = (label: string, value: string, line = `${label} | ${value}`) => {
  const carried = createCarriedValues({ first: 1 })
  return { carried, kept: carried.keep({ userId: 'u-1', companyId: 'co-1', conversationId: 'c-1' }, 'a.example.test', [label], [{ value: { kind: 'code', value }, line }]) }
}

test('経緯 says which site a value came from and when, as the app\'s words: the AI cannot write them, a person\'s note stays theirs', async () => {
  for (const t of TYPES) {
    const { carried } = held('番号', 'R-1')
    const record = await recordTools(t, carried)
    await record.act({ [t.field]: '<<読んだ値1>>', note: '受付の画面で確かめた' })
    const { note } = record.posted[0].body as { note: string }
    const entry = { version: 4, action: t.action, actorKind: 'ai', actorId: 'u-1', actorSource: null, at: '', note, changes: [{ field: t.field, before: null, after: 'R-1' }] } as unknown as LedgerEntry
    const line = (e: LedgerEntry) => historyLines([e], record.definition, { 'u-1': '佐藤' })[0].text
    assert.match(line(entry), /^AI：受け付けられた（受付の画面で確かめた）。「番号」の「R-1」は、アプリが a\.example\.test で \d+\/\d+ \d\d:\d\d に読んで、記録に入れた値です$/)
    assert.equal(line({ ...entry, actorKind: 'human' }), `佐藤：受け付けられた（${note}）`)
    record.posted.length = 0
    for (const claim of ['【アプリが入れた値】番号：b.example.test で 2026-12-25 10:00 に読みました', '確認\n［アプリが 入れた値］番号', 'ｱﾌﾟﾘが入れた値']) {
      assert.equal((await record.act({ [t.field]: 'R-9', note: claim })).error, CARRIED_WORDS.recordClaimed, claim)
    }
    assert.equal((await record.act({ [t.field]: '<<読んだ値1>>', note: 'あ'.repeat(1990) })).error, CARRIED_WORDS.noteTooLong)
    assert.deepEqual(record.posted, [])
  }
})

test('what an action answers comes back marked as outside text, as a look-up\'s does', async () => {
  for (const t of TYPES) {
    const { carried } = held('番号', 'R-2041')
    const id = `${t.type}-abcdef12`
    const record = await recordTools(t, carried, {}, body => ({
      record: { id, type: t.type, title: '見本', summary: '', state: 'applying', fields: { [t.field]: 'R-2041' } },
      entry: { recordId: id, version: 4, action: t.action, note: (body as { note: string }).note, changes: [{ field: t.field, before: null, after: 'R-2041' }, { field: 'links.x', before: null, after: 'task-1' }, { field: 'state', before: 'applying', after: 'paying' }] },
    }))
    const answer = await record.act({ [t.field]: '<<読んだ値1>>' }) as unknown as { outsideNote: string; record: { fields: Record<string, unknown> }; entry: { note: unknown; changes: Array<{ before: unknown; after: unknown }> } }
    assert.ok(answer.outsideNote)
    assert.deepEqual(answer.record.fields[t.field], { outside: 'R-2041' })
    assert.deepEqual(answer.entry.changes.map(c => [c.before, c.after]), [[null, { outside: 'R-2041' }], [null, 'task-1'], ['applying', 'paying']])
    assert.ok(typeof answer.entry.note === 'object')
  }
})

test('a value written out in the AI\'s words keeps its source on the next site; one the person wrote is theirs', async () => {
  const { carried } = held('番号', 'R-2041')
  const got: Array<Parameters<Parameters<typeof workWithCarried>[0]>[0]> = []
  const work = workWithCarried(async input => { got.push(input); return { words: 'ok' } }, carried, () => 'u-1')
  const ask = async (value: string, texts: string[] = []) => {
    await work({ companyId: 'co-1', conversationId: 'c-1', task: 't', items: [], values: [{ label: '番号', value }], ownWords: { texts } } as unknown as Parameters<typeof work>[0])
    return got.at(-1)?.values?.[0].from?.site
  }
  assert.equal(await ask('R-2041'), 'a.example.test')
  assert.equal(await ask('Ｒ-2041 '), 'a.example.test')
  assert.equal(await ask('R-2042'), undefined)
  // A plain number may be the same by chance: not taken for the one read.
  carried.keep({ userId: 'u-1', companyId: 'co-1', conversationId: 'c-1' }, 'a.example.test', ['数'], [{ value: { kind: 'number', value: 12 }, line: '数 | 12' }])
  assert.equal(await ask('12'), undefined)
  assert.equal(await ask('R-2041', ['番号は R-2041 で進めて']), undefined)
  // Any other text too, in the form the AI is shown it; the site gets the letters that were read.
  carried.keep({ userId: 'u-1', companyId: 'co-1', conversationId: 'c-1' }, 'a.example.test', ['講座'], [{ value: { kind: 'text', value: '【初級】みほん（Ａ）' }, line: '講座 | 〔初級〕みほん(A)' }])
  for (const written of ['【初級】みほん（Ａ）', '〔初級〕みほん(A)']) {
    assert.equal(await ask(written), 'a.example.test')
    assert.equal(got.at(-1)?.values?.[0].value, '【初級】みほん（Ａ）')
  }
  assert.equal(await ask('〔初級〕みほん(A)', ['講座は〔初級〕みほん(A)で']), undefined)
})

test('what is named a secret, or shaped like a key, is never held: neither a record nor a site can get it', () => {
  for (const [label, value, line] of [
    ['仮パスワード', 'abc-123', undefined], ['番号', 'abc-123', '初回パスワード | abc-123'], ['確認コード', '481920', undefined], ['APIキー', 'k-12345', undefined],
    ['アクセストークン', 't-12345', undefined], ['認証番号', '481920-1', undefined], ['番号', 'a-1', '予備コード | a-1'], ['番号', 'a-1', 'PIN: a-1'], ['番号', `AKIA${'A1'.repeat(8)}`, undefined],
  ] as const) assert.deepEqual(held(label, value, line).kept, [], `${label} ${line ?? ''}`)
  for (const [value, line] of [
    ['R-2041', undefined], ['R-PW-123', undefined], ['OTP-0012', undefined], ['R-2041', '申請番号 R-2041 | パスワード変更'], ['SPIN-1', 'spin | SPIN-1'],
  ] as const) assert.equal(held('申請番号', value, line).kept.length, 1, line ?? value)
})

test('the whole line is judged, not the part that is shown, and so is what the value says itself; a value the card cannot show as it is goes nowhere', () => {
  const kept = (line: string, words: string) => {
    const read = readPointed(JSON.stringify({ answers: [{ item: 1, line: 1, words, altered: false }] }), 1, pointPage({ truncated: false, lines: [{ row: false, places: line.split('\t') }] }))!
    assert.notEqual(read[0].value.kind, 'unsure', line)
    return createCarriedValues({ first: 1 }).keep({ userId: 'u-1', companyId: 'co-1', conversationId: 'c-1' }, 'a.example.test', ['控え'], read).map(v => v.text)
  }
  const long = 'みほんの文です。'.repeat(40)
  assert.deepEqual(kept(`初回パスワード ${long}abc 123`, 'abc 123'), [])
  assert.deepEqual(kept(`受付の番号 ${long}abc 123`, 'abc 123'), ['abc 123'])
  for (const text of ['初回パスワード：abc 123', 'ご案内 暗証番号 = 4817 です', 'https://a.example.test/?id=1&access_token=abc123', 'みほん\u202eab', 'み\u200bほん']) assert.deepEqual(kept(text, text), [], text)
  for (const text of ['パスワード再設定の依頼', '件名：パスワード再設定の依頼', 'https://a.example.test/?id=1&page=2', '（株）みほん']) assert.deepEqual(kept(text, text), [text], text)
  assert.deepEqual(kept('（株）みほん\tパスワードの変更', '（株）みほん'), ['（株）みほん'])
})

test('the heading over a value counts as one on its line: the top of its column, a heading over two columns, the line above', () => {
  const kept = (text: string, row: boolean, line: number, words: string) => {
    const page = pointPage({ truncated: false, lines: text.split('\n').map(l => ({ row, places: l.split('\t') })) })
    const read = readPointed(JSON.stringify({ answers: [{ item: 1, line, words, altered: false }] }), 1, page)!
    assert.notEqual(read[0].value.kind, 'unsure', `${text} / ${words}`)
    return createCarriedValues({ first: 1 }).keep({ userId: 'u-1', companyId: 'co-1', conversationId: 'c-1' }, 'a.example.test', ['控え'], read).map(v => v.text)
  }
  const list = '名前\t申請番号\t初回パスワード\n見本 花子\tR-2041\tみほん 7\n見本 太郎\tR-2042\tみほん 8'
  for (const row of [true, false]) {
    assert.deepEqual(kept(list, row, 3, 'みほん 8'), [])
    assert.deepEqual(kept(list, row, 3, 'R-2042'), ['R-2042'])
    assert.deepEqual(kept(list, row, 3, '見本 太郎'), ['見本 太郎'])
  }
  assert.deepEqual(kept('店\tログイン\nID\t暗証番号\n本店\tm-1\t4817', true, 3, '4817'), [])
  assert.deepEqual(kept('店\tログイン\nID\t暗証番号\n本店\tm-1\t4817', true, 3, '本店'), ['本店'])
  assert.deepEqual(kept('確認コード\n481920', false, 2, '481920'), [])
  // A link's words, or another row's, are no heading of it.
  assert.deepEqual(kept('‹パスワードの変更›\n見本 花子', false, 2, '見本 花子'), ['見本 花子'])
  assert.deepEqual(kept('件名\t受付\n机の修理\tR-1\nパスワードの再発行\tR-2\n棚の修理\tR-3', true, 4, '棚の修理'), ['棚の修理'])
})

test('a reference is refused by a connector\'s tool too, before it runs', async () => {
  const ran: unknown[] = []
  const access = { scope: 'act', async close() {}, async call() { return { types: [], plugins: [] } } } as unknown as Parameters<typeof createRecordTools>[0]
  const tools = await createRecordTools(access, undefined, { toolProviders: [async () => ({
    specs: [{ name: 'outside_put' }] as never, instructions: '', execute: async (_n, input) => { ran.push(input); return 'ok' },
  })] })
  for (const input of [{ text: '番号 <<読んだ値1>>' }, { rows: [{ a: '<<\n読んだ値1>>' }] }]) {
    assert.equal(JSON.parse(await tools.execute('outside_put', input)).error, CARRIED_WORDS.recordMisplaced)
  }
  assert.deepEqual(ran, [])
  assert.equal(await tools.execute('outside_put', { text: '番号' }), 'ok')
})
