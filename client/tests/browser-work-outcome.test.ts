/**
 * What became of a write task (client/shared/browser-work-outcome.ts), the one judgement the card, the consultation AI's
 * words and the 催促 read. The rule every row here guards: a write that may have been saved is never told as not sent.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BROWSER_RUN_WRITE_OUTCOMES, type BrowserRunWriteOutcome } from '../../shared/core/browser-run-log'
import { doubtNow, workOutcomeOf, type WorkOutcomeInput, type WorkWrite } from '../shared/browser-work-outcome'

const write = (outcome: BrowserRunWriteOutcome, over: Partial<WorkWrite> = {}): WorkWrite =>
  ({ outcome, line: 'POST /a', path: over.target?.path ?? '/a', ...(outcome === 'refused' || outcome === 'not-sent' ? {} : { write: 1, target: at() }), ...over })
/** What a write changed, as the server keys it (`browserWriteTarget`). */
const at = (path = '/a', override: string | null = null, method = 'POST') => ({ method, override, path })
const done = { kind: 'answer', answer: { do: 'done' } } as const
const stop = { kind: 'answer', answer: { do: 'stop', why: 'blocked' } } as const
const of = (writes: WorkWrite[], over: Partial<WorkOutcomeInput<WorkWrite>> = {}) =>
  workOutcomeOf({ writes, ran: done, inDoubt: writes.some(w => w.outcome === 'unknown'), leftUnrecorded: false, landed: false, reads: [], personButtons: [], ...over })

test('however the run ended, a write that may have been saved is in doubt: the result, the 催促 and the onward turn all say so', () => {
  // The standing of each outcome alone; an outcome added to the core has no row here, and does not compile there.
  const STANDING: Record<BrowserRunWriteOutcome, 'done' | 'inDoubt' | 'notDone'> = { done: 'done', unknown: 'inDoubt', 'site-refused': 'inDoubt', refused: 'notDone', 'not-sent': 'notDone' }
  const ends: Array<WorkOutcomeInput<WorkWrite>['ran']> = [done, stop, { kind: 'refused', why: 'network' }, { kind: 'end', end: { kind: 'unknown' } }, { kind: 'end', end: { kind: 'stopped', why: 'stop-button' } }]
  for (const ran of ends) {
    for (const outcome of BROWSER_RUN_WRITE_OUTCOMES) {
      for (const beside of [[], [write('done', { target: at('/b'), line: 'POST /b', write: 2 })]]) {
        const w = write(outcome)
        const o = of([w, ...beside], { ran })
        const where = `${outcome}, ${JSON.stringify(ran)}, ${beside.length} beside`
        assert.deepEqual((['done', 'inDoubt', 'notDone'] as const).filter(k => o[k].includes(w)), [STANDING[outcome]], where)
        if (STANDING[outcome] !== 'inDoubt') continue
        assert.equal(o.reached, true, where)
        assert.equal(o.ask, w, where)
        assert.equal(o.settled, false, where)
        assert.notEqual(o.result, 'succeeded', where)
        assert.deepEqual(o.request, beside.length ? { is: 'taken' } : { is: 'in-doubt', writes: [1] }, where)
        assert.ok(!('nothingWritten' in o.end), where)
        assert.equal(o.standing, 'in-doubt', where)
        if (outcome === 'unknown') { assert.equal(o.end.kind, 'unknown', where); assert.equal(o.result, 'unknown', where) }
      }
    }
  }
})

test('no write is known, and one may have left unseen (the window lost, whatever else is recorded; or the writer stopped in doubt): in doubt, never "nothing was sent"', () => {
  for (const ran of [done, stop]) {
    for (const lost of [{ leftUnrecorded: true }, { inDoubt: true }]) assert.deepEqual([of([], { ran, ...lost }).end, of([], { ran, ...lost }).result], [{ kind: 'unknown' }, 'unknown'])
  }
  assert.deepEqual(of([], { leftUnrecorded: true }).request, { is: 'in-doubt', writes: null }, 'nobody can be asked about it')
  // Another write's record says nothing of the one nobody was told of.
  for (const outcome of BROWSER_RUN_WRITE_OUTCOMES) {
    const o = of([write(outcome)], { ran: stop, leftUnrecorded: true })
    assert.deepEqual([o.end.kind, o.result, o.settled, o.request], ['unknown', 'unknown', false, outcome === 'done' ? { is: 'taken' } : { is: 'in-doubt', writes: null }], outcome)
  }
  for (const writes of [[], [write('done')], [write('not-sent')], [write('site-refused', { refusal: 'unchanged' })]]) {
    for (const ran of [done, stop]) assert.equal(of(writes, { ran, leftUnrecorded: true }).standing, 'in-doubt')
  }
  assert.deepEqual(of([]).request, { is: 'not-taken' })
  // A write nobody heard of is enough by itself, whatever else is told of the writer.
  for (const writes of [[write('unknown')], [write('unknown'), write('site-refused', { target: at('/b'), write: 2 })], [write('done', { write: 2 }), write('unknown')]]) {
    for (const ran of [done, stop]) assert.equal(of(writes, { ran, inDoubt: false }).end.kind, 'unknown')
  }
  assert.deepEqual(of([], { ran: stop }).end, { kind: 'stopped', why: 'blocked', nothingWritten: true })
  assert.deepEqual(of([], { personButtons: ['申請する'] }).end, { kind: 'done', business: 'nothing-sent', notReached: ['申請する'] })
})

test('stopped for the site\'s account: "not sent" only when there is a record, every one was kept back and nothing left unseen; else in doubt', () => {
  const some = [[], ...BROWSER_RUN_WRITE_OUTCOMES.map(a => [a]), ...BROWSER_RUN_WRITE_OUTCOMES.flatMap(a => BROWSER_RUN_WRITE_OUTCOMES.map(b => [a, b]))]
  for (const why of ['other-account', 'account-unread'] as const) {
    for (const outcomes of some) {
      for (const lost of [{}, { inDoubt: true }, { leftUnrecorded: true }]) {
        const o = of(outcomes.map((x, i) => write(x, { path: `/${i}` })), { ran: { kind: 'end', end: { kind: 'stopped', why } }, inDoubt: false, ...lost })
        const proven = outcomes.length > 0 && outcomes.every(x => x === 'refused' || x === 'not-sent') && Object.keys(lost).length === 0
        assert.deepEqual([o.end.kind, o.standing], proven ? ['stopped', 'not-done'] : ['unknown', 'in-doubt'], JSON.stringify([outcomes, lost]))
        if (proven) assert.deepEqual(o.end, { kind: 'stopped', why, nothingWritten: true })
      }
    }
  }
})

test('the site\'s error is settled only by reading it again unchanged, or by a later done write to the very same target, as the server says of it', () => {
  const refused = write('site-refused', { refusal: 'unconfirmed' })
  const standing = (writes: WorkWrite[]) => (of(writes, { ran: stop }).inDoubt.includes(refused) ? 'in doubt' : 'not done')
  assert.equal(standing([refused]), 'in doubt')
  assert.equal(standing([refused, write('done', { write: 2 })]), 'not done')
  assert.equal(standing([write('done', { write: 2 }), refused]), 'in doubt', 'done before it')
  assert.equal(standing([refused, write('done', { target: at('/b'), write: 2 })]), 'in doubt', 'another address')
  assert.equal(standing([refused, write('done', { target: at('/a', null, 'PUT'), write: 2 })]), 'in doubt', 'another method at the address')
  assert.equal(standing([refused, write('done', { target: at('/a', 'DELETE'), write: 2 })]), 'in doubt', 'another kind of change at the address, though the card shows the same line')
  assert.equal(standing([refused, write('done', { line: 'POST /{n}', write: 2 })]), 'not done', 'what the card shows plays no part')
  const nobodyKnows = write('site-refused', { refusal: 'unconfirmed', target: undefined })
  assert.ok(of([nobodyKnows, write('done', { target: undefined, write: 2 })], { ran: stop }).inDoubt.includes(nobodyKnows), 'two targets nobody knows are not the same one')
  assert.equal(standing([refused, write('site-refused', { refusal: 'unchanged', write: 2 })]), 'in doubt')
  const settled = of([write('site-refused', { refusal: 'unchanged' })], { ran: stop })
  assert.deepEqual([settled.request, settled.standing], [{ is: 'not-taken' }, 'not-done'])
  assert.equal(of([refused, write('done', { write: 2 })], { ran: stop }).standing, 'done')
})

test('the 催促 hang on what the person pressed for; one of those without a number can be asked of nobody, so nothing is decided', () => {
  const pressed = { pressed: '申請する' }
  assert.deepEqual(of([write('done', { write: 1 }), write('unknown', { ...pressed, write: 2 })]).request, { is: 'in-doubt', writes: [2] })
  assert.deepEqual(of([write('unknown', { write: 1 }), write('not-sent', pressed)]).request, { is: 'not-taken' })
  assert.deepEqual(of([write('unknown', { ...pressed, write: 1 }), write('unknown', { ...pressed, write: null })]).request, { is: 'in-doubt', writes: null })
  // Asked on the card: the one nobody answered for before the one the site refused; never one without a number.
  const [refused, unknown] = [write('site-refused', { write: 1 }), write('unknown', { write: 2 })]
  assert.equal(of([refused, unknown]).ask, unknown)
  assert.equal(of([refused, write('unknown', { write: null })]).ask, refused)
  assert.deepEqual([of([refused, unknown]), of([refused, write('unknown', { write: null })]), of([refused], { leftUnrecorded: true })].map(o => o.onRecord), [true, false, false])
})

test('a write in doubt is settled by the server\'s copy only on the person\'s answer or a sure one of the site; anything else leaves it in doubt', () => {
  const at = '2027-01-15T10:00:00.000Z'
  assert.deepEqual(doubtNow({ state: 'unknown', confirmed: { answer: 'not_done' } }), { is: 'not_done', by: 'person' })
  assert.deepEqual(doubtNow({ state: 'refused', confirmed: { answer: 'done' } }), { is: 'done', by: 'person' })
  assert.deepEqual(doubtNow({ state: 'done' }), { is: 'done', by: 'site' })
  assert.deepEqual(doubtNow({ state: 'verified' }), { is: 'done', by: 'read-back' })
  assert.deepEqual(doubtNow({ state: 'not_sent' }), { is: 'not_done', by: 'app' })
  assert.deepEqual(doubtNow({ state: 'refused', checked: true }), { is: 'not_done', by: 'site' })
  assert.equal(doubtNow({ state: 'refused' }), null, 'an older server says nothing of it: no proof that it is not there')
  assert.deepEqual(doubtNow({ state: 'refused', confirmableAt: at }), { is: 'open', from: at })
  assert.deepEqual(doubtNow({ state: 'refused', checked: false, confirmableAt: at }), { is: 'open', from: at })
  assert.deepEqual(doubtNow({ state: 'unknown', confirmableAt: at }), { is: 'open', from: at })
  for (const w of [{ state: 'refused', checked: false }, { state: 'unknown', confirmableAt: 'soon' }, { state: 'sending' }, { confirmed: { answer: 'maybe' } }, {}]) assert.equal(doubtNow(w), null)
})
