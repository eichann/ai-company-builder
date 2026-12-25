/**
 * The line a 業務の関数 that reads records waits in (lib/compute-line.ts, compute-tools.ts):
 * - one company's runs go one at a time while another company's go meanwhile; a free turn goes to the first waiting
 *   run that may go, past one whose company is at its limit;
 * - a person is never told busy, nor kept behind, for what a member's AI asks: the AI has a line of its own, never the last
 *   free turn, and a freed turn goes to a waiting person first;
 * - a run waits its turn at most so long and so many (in all, and of one company); past it, busy, nothing read or run;
 *   a wait that is over is never given a turn afterwards;
 * - a turn is always given back: when the run ends, fails or throws, and when its holder never comes back — and a run
 *   whose turn was taken back does not read again;
 * - nothing is read before the turn, the turn is held while the function runs, and the reading is as the member is
 *   after the wait;
 * - a function reads at most 5,000 records of a type and 10,000 of all its types, each read whole (more or a part:
 *   refused, never run on a part).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMPUTE_LIMITS, type PluginCompute } from '../../shared/core/plugin-compute-declaration'
import type { ComputeSandbox } from '../../src/ports/compute'
import { createComputeLine, type ComputeLineLimits, type ComputeTurn } from '../../src/lib/compute-line'
import { createComputeTools } from '../../src/services/operations/compute-tools'
import type { HandedRecord } from '../../src/services/operations/handed'

const LIMITS: ComputeLineLimits = { running: 2, perCompany: 1, waiting: 3, perCompanyWaiting: 2, waitMs: 5000, holdMs: 60_000 }
afterEach(() => { vi.useRealTimers() })
const flush = () => new Promise(done => setTimeout(done, 0))
const isTurn = (t: unknown) => typeof t === 'object' && t !== null && typeof (t as ComputeTurn).giveBack === 'function'

describe('the line: one company at a time, others meanwhile, never kept waiting forever', () => {
  it('a company\'s second run waits for its first; another company goes meanwhile and past it in the line', async () => {
    const line = createComputeLine(LIMITS)
    const a1 = await line.enter('a')
    const b1 = await line.enter('b')
    let a2: unknown
    let c1: unknown
    void line.enter('a').then(t => { a2 = t })
    void line.enter('c').then(t => { c1 = t })
    await flush()
    expect([a2, c1]).toEqual([undefined, undefined])
    b1!.giveBack()
    await flush()
    // a's turn is still a's: c, behind a in the line, goes.
    expect(a2).toBeUndefined()
    expect(isTurn(c1)).toBe(true)
    a1!.giveBack()
    await flush()
    expect(isTurn(a2)).toBe(true)
  })

  it('however much an AI asks, a person of the company goes at once, waits as before and is never busy for it', async () => {
    const line = createComputeLine(LIMITS)
    const asked = await Promise.all([line.enter('a', 'ai'), ...[1, 2].map(() => Promise.race([line.enter('a', 'ai'), flush().then(() => 'waiting')]))])
    expect([isTurn(asked[0]), asked[1], asked[2]]).toEqual([true, 'waiting', 'waiting'])
    expect(await line.enter('a', 'ai')).toBeNull()
    expect(isTurn(await line.enter('a'))).toBe(true)
    const next = () => Promise.race([line.enter('a'), flush().then(() => 'waiting')])
    expect([await next(), await next()]).toEqual(['waiting', 'waiting'])
  })

  it('AIs of many companies leave a turn free for a person; a freed turn goes to a waiting person before an AI that came first', async () => {
    const line = createComputeLine(LIMITS)
    const ai = await line.enter('a', 'ai')
    let second: unknown
    void line.enter('b', 'ai').then(t => { second = t })
    await flush()
    expect(second).toBeUndefined()
    const c = await line.enter('c')
    expect(isTurn(c)).toBe(true)
    let person: unknown
    void line.enter('d').then(t => { person = t })
    ai!.giveBack()
    await flush()
    expect([isTurn(person), second]).toEqual([true, undefined])
    c!.giveBack(); (person as ComputeTurn).giveBack()
    await flush()
    expect(isTurn(second)).toBe(true)
  })

  it('busy at once past the waiting of one company or of all', async () => {
    const line = createComputeLine({ ...LIMITS, running: 1, waiting: 10 })
    expect(isTurn(await line.enter('a'))).toBe(true)
    void line.enter('b'); void line.enter('b')
    // At once: not after a wait.
    const now = <T>(p: Promise<T>) => Promise.race([p, flush().then(() => 'still waiting')])
    expect(await now(line.enter('b'))).toBeNull()
    expect(await now(line.enter('c'))).toBe('still waiting')
    const small = createComputeLine({ ...LIMITS, running: 1, perCompanyWaiting: 10 })
    await small.enter('a')
    void small.enter('b'); void small.enter('c'); void small.enter('d')
    expect(await now(small.enter('e'))).toBeNull()
  })

  it('a wait that ran out leaves the line: its place is free for the next one', async () => {
    vi.useFakeTimers()
    const line = createComputeLine({ ...LIMITS, running: 1, waiting: 1 })
    await line.enter('a')
    const late = line.enter('b')
    await vi.advanceTimersByTimeAsync(LIMITS.waitMs)
    expect(await late).toBeNull()
    let next: unknown = 'still waiting'
    void line.enter('c').then(t => { next = t })
    await vi.advanceTimersByTimeAsync(1)
    expect(next).toBe('still waiting')
  })

  it('a wait that is over is busy and never given a turn afterwards; giving a turn back twice frees one', async () => {
    vi.useFakeTimers()
    const line = createComputeLine({ ...LIMITS, running: 1 })
    const t = await line.enter('a')
    const late = line.enter('b')
    await vi.advanceTimersByTimeAsync(LIMITS.waitMs)
    expect(await late).toBeNull()
    const c = line.enter('c')
    const d = line.enter('d')
    t!.giveBack(); t!.giveBack()
    expect(isTurn(await c)).toBe(true)
    await vi.advanceTimersByTimeAsync(LIMITS.waitMs)
    expect(await d).toBeNull()
  })

  it('a waiter whose wait is over before the turn comes back (its timer not yet run) is busy, and the next one goes', async () => {
    let now = 0
    const fired: Array<() => void> = []
    const line = createComputeLine({ ...LIMITS, running: 1 }, { set: f => { fired.push(f); return f }, clear: () => {}, now: () => now })
    const t = await line.enter('a')
    const overdue = line.enter('b')
    now = LIMITS.waitMs - 1
    const next = line.enter('c')
    now = LIMITS.waitMs
    t!.giveBack()
    expect(await overdue).toBeNull()
    expect(isTurn(await next)).toBe(true)
  })

  it('a turn whose holder never comes back is given back after holdMs, and no longer holds', async () => {
    vi.useFakeTimers()
    const line = createComputeLine({ ...LIMITS, waitMs: LIMITS.holdMs * 2 })
    const first = await line.enter('a')
    const next = line.enter('a')
    await vi.advanceTimersByTimeAsync(LIMITS.holdMs * 2)
    expect(isTurn(await next)).toBe(true)
    expect(first!.holds()).toBe(false)
  })
})

const FN: PluginCompute = { label: '見込み', input: {}, reads: ['deal', 'customer', 'meeting'], output: { n: { kind: 'number' } }, rule: { kind: 'function', file: 'functions/f.js' } }
const rowsOfSize = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `rec-${i}`, title: '見本', state: 'open', fields: {} }) as unknown as HandedRecord)

function tools(run: ComputeSandbox['run'], o: { sizes?: Record<string, number>; complete?: boolean; holdsNow?: () => unknown } = {}) {
  const line = createComputeLine({ ...LIMITS, running: 1 })
  const member = { companyId: 'a', userId: 'u' }
  const reads: string[] = []
  const t = createComputeTools({ compute: { run }, confirmations: { keep: () => {} }, line, now: () => '2026-12-22T00:00:00.000Z' }, {
    member,
    asker: 'person',
    unattended: false,
    plugin: { id: 'p', version: '1.0.0', compute: { f: FN }, functions: { 'functions/f.js': 'function compute(input, rows) { return { n: rows.deal.length } }' } },
    rowsOf: (type, as) => {
      reads.push(`${type}:${as.userId}`)
      return { ok: true, value: { rows: rowsOfSize(o.sizes?.[type] ?? 1), complete: o.complete ?? true } }
    },
    stillNow: async () => true,
    holdsNow: (o.holdsNow ?? (() => ({ member }))) as never,
    memberNow: () => member,
    versionOf: () => 1,
  })
  return { t, line, reads }
}
const answers = (text: string): ComputeSandbox['run'] => async () => ({ ok: true, text })
const call = (t: ReturnType<typeof tools>['t']) => t.run({ name: 'f', input: {} })

describe('a function run takes its turn before reading and always gives it back', () => {
  it('after an answer, a failed run and a run that throws, the next run of the company goes (not busy)', async () => {
    vi.useFakeTimers()
    for (const run of [answers('{"n":1}'), async () => ({ ok: false, reason: 'timeout', message: '' }) as const, async () => { throw new Error('sandbox lost') }]) {
      const { t, line } = tools(run)
      await call(t).catch(() => null)
      // Not given back: the next one would wait its whole wait and be told busy.
      const next = line.enter('a')
      await vi.advanceTimersByTimeAsync(LIMITS.waitMs)
      expect(isTurn(await next)).toBe(true)
    }
  })

  it('the turn is held while the function runs', async () => {
    let busyMeanwhile: unknown
    const box: { line?: ReturnType<typeof createComputeLine> } = {}
    const made = tools(async () => { busyMeanwhile = await Promise.race([box.line!.enter('a'), new Promise(done => setTimeout(() => done('waiting'), 20))]); return { ok: true, text: '{"n":1}' } })
    box.line = made.line
    expect((await call(made.t)).ok).toBe(true)
    expect(busyMeanwhile).toBe('waiting')
  })

  it('busy: COMPUTE_BUSY saying to try again a little later, nothing read or run', async () => {
    vi.useFakeTimers()
    let ran = 0
    const { t, line, reads } = tools(async () => { ran++; return { ok: true, text: '{"n":1}' } })
    const held = await line.enter('a')
    const r = call(t)
    await vi.advanceTimersByTimeAsync(LIMITS.waitMs)
    expect(await r).toMatchObject({ ok: false, body: { code: 'COMPUTE_BUSY', error: expect.stringMatching(/少し待ってから、もう一度/) } })
    expect([ran, reads]).toEqual([0, []])
    held!.giveBack()
  })

  it('reads as the member is after the wait, and not at all when they are gone', async () => {
    const demoted = { companyId: 'a', userId: 'u-now' }
    const now = tools(answers('{"n":1}'), { holdsNow: () => ({ member: demoted }) })
    await call(now.t)
    expect(now.reads[0]).toBe('deal:u-now')
    const gone = tools(answers('{"n":1}'), { holdsNow: () => null, sizes: { deal: 9999 } })
    expect(await call(gone.t)).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(gone.reads).toEqual([])
  })

  it('a run whose turn was taken back meanwhile does not read again', async () => {
    vi.useFakeTimers()
    const box: { line?: ReturnType<typeof createComputeLine> } = {}
    const made = tools(async () => { await vi.advanceTimersByTimeAsync(LIMITS.holdMs); return { ok: true, text: '{"n":1}' } })
    box.line = made.line
    expect(await call(made.t)).toMatchObject({ ok: false, body: { code: 'COMPUTE_BUSY' } })
    expect(made.reads).toHaveLength(3)
  })

  it('5,000 records of a type and 10,000 in all go; one more, or a part, is refused whole', async () => {
    expect([COMPUTE_LIMITS.rowsPerType, COMPUTE_LIMITS.rowsPerFunction]).toEqual([5000, 10000])
    const run = answers('{"n":1}')
    expect((await call(tools(run, { sizes: { deal: 5000, customer: 5000, meeting: 0 } }).t)).ok).toBe(true)
    for (const o of [{ sizes: { deal: 5001 } }, { sizes: { deal: 4000, customer: 4000, meeting: 2001 } }, { complete: false }]) {
      expect(await call(tools(run, o).t)).toMatchObject({ ok: false, body: { code: 'COMPUTE_TOO_MANY' } })
    }
  })
})
