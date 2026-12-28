/**
 * What the app's endings of site work are in the shared words (client/shared/browser-result-of.ts). Two rules over every
 * combination: what is not known to be in is never `done` nor counted as in; and where anything may have reached the site,
 * nobody is told that nothing was sent (`failed`, `absent`: trying again would enter it twice). Then every line of the
 * table, so a change of one is seen. Fictional rows.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readBrowserResult, type BrowserResult } from '../../shared/core/browser-result'
import { BROWSER_WORK_CARD_WORDS, afterReadSection } from '../shared/browser-frame-writes'
import { NO_LIST_EDITS, listCountsWords, listProgressWords, listRowCounted, listStopWords, listTableView, listVerb, type ListRowNow, type ListStop, type ListTable } from '../shared/browser-list'
import { editedBy, leftOutBefore, moved, putRight, startList, takeBefore, type ListRun } from '../shared/browser-list-run'
import { listResult, readResult, writeResult, type ReadEnded, type WriteEnded } from '../shared/browser-result-of'
import { WORK_STOP_REASONS, compareAfterRead, workOutcomeOf, type AfterReadResult, type WorkOutcomeInput, type WorkStopReason, type WorkWrite } from '../shared/browser-work-outcome'

type Kind = 'in' | 'other-value' | 'not-read' | 'no-place' | 'no-answer' | 'refused-unchanged' | 'refused-unread' | 'kept-back' | 'not-sent'
const KINDS: readonly Kind[] = ['in', 'other-value', 'not-read', 'no-place', 'no-answer', 'refused-unchanged', 'refused-unread', 'kept-back', 'not-sent']
const OUTCOME: Record<Kind, WorkWrite['outcome']> = { in: 'done', 'other-value': 'done', 'not-read': 'done', 'no-place': 'done', 'no-answer': 'unknown', 'refused-unchanged': 'site-refused', 'refused-unread': 'site-refused', 'kept-back': 'refused', 'not-sent': 'not-sent' }

const ACCOUNT: readonly WorkStopReason[] = ['other-account', 'account-unread']
const ran = (end: 'done' | WorkStopReason): WorkOutcomeInput<WorkWrite>['ran'] => (end === 'done' ? { kind: 'answer', answer: { do: 'done' } } : { kind: 'end', end: { kind: 'stopped', why: end } })
function ended(kinds: readonly Kind[], end: 'done' | WorkStopReason, over: Partial<WriteEnded> & Partial<WorkOutcomeInput<WorkWrite>> = {}, samePlace = false): WriteEnded {
  const path = (i: number) => (samePlace ? '/a' : `/a${i}`)
  const writes = kinds.map((k, i): WorkWrite => ({
    outcome: OUTCOME[k], line: `PUT ${path(i)}`, path: k === 'no-place' ? null : path(i), target: { method: 'PUT', override: null, path: path(i) }, write: i + 1, ...(k === 'refused-unchanged' ? { refusal: 'unchanged' as const } : {}),
  }))
  const placed = kinds.filter(k => OUTCOME[k] === 'done' && k !== 'no-place')
  const reads = placed.map((k, from): AfterReadResult => ({ pattern: '/a', before: [['name', 'x']], after: k === 'not-read' ? null : [['name', k === 'in' ? 'A' : 'B']], sent: { name: 'A' }, from }))
  return { outcome: workOutcomeOf({ writes, ran: ran(end), inDoubt: false, leftUnrecorded: false, landed: false, reads, personButtons: [], ...over }), decided: over.decided ?? null, approved: over.approved === undefined ? [...new Set(writes.map(w => w.line))].map(line => ({ line, max: 1 })) : over.approved, wait: over.wait }
}

describe('one write task', () => {
  it('every combination of up to three writes, every end: never done unless all of it was read back, never "nothing was sent" where something may have been', () => {
    const lists: Kind[][] = [[]]
    for (const a of KINDS) { lists.push([a]); for (const b of KINDS) { lists.push([a, b]); for (const c of KINDS) lists.push([a, b, c]) } }
    let tried = 0
    for (const kinds of lists) for (const end of ['done', ...WORK_STOP_REASONS.filter(r => r !== 'read-back')] as const) for (const leftUnrecorded of [false, true]) {
      const got = writeResult(ended(kinds, end, { leftUnrecorded }))!
      const where = `${kinds.join('+')} ${end} ${leftUnrecorded} → ${JSON.stringify(got)}`
      tried++
      assert.deepEqual(readBrowserResult(got), got, where)
      const mayBeIn = leftUnrecorded || kinds.some(k => OUTCOME[k] === 'done' || k === 'no-answer' || k === 'refused-unread')
      assert.equal(got.result === 'done', end === 'done' && !leftUnrecorded && kinds.length > 0 && kinds.every(k => k === 'in'), where)
      if (mayBeIn) assert.ok(!['failed', 'absent', 'already', 'refused'].includes(got.result), where)
      if (mayBeIn && got.result === 'person') assert.ok(got.wait === 'unknown_write' && kinds.includes('other-value'), where)
      if (leftUnrecorded || kinds.includes('no-answer')) assert.equal(got.result, 'unknown', where)
      if (got.result === 'refused') assert.ok(kinds.includes('refused-unchanged'), where)
    }
    assert.equal(tried, lists.length * 27 * 2)
  })

  it('each stop with nothing sent', () => {
    const table: Record<WorkStopReason, BrowserResult> = {
      'need-login': { result: 'person', wait: 'sign_in' }, 'site-window-login': { result: 'person', wait: 'sign_in' }, 'other-account': { result: 'person', wait: 'sign_in' }, 'account-unread': { result: 'failed' },
      'need-person': { result: 'person', wait: 'missing_fact' },
      refused: { result: 'person', wait: 'permission' }, 'server-refused': { result: 'person', wait: 'permission' }, 'ai-stopped': { result: 'person', wait: 'permission' },
      'earlier-unknown': { result: 'unknown', wait: 'unknown_write' }, 'earlier-done': { result: 'already' }, 'not-found': { result: 'absent' }, 'read-back': { result: 'partial' },
      blocked: { result: 'failed' }, 'not-approved': { result: 'failed' }, 'stop-button': { result: 'failed' }, network: { result: 'failed' }, timeout: { result: 'failed' }, rounds: { result: 'failed' },
      'window-closed': { result: 'failed' }, 'context-changed': { result: 'failed' }, operator: { result: 'failed' }, 'steps-unsealed': { result: 'failed' }, 'steps-too-large': { result: 'failed' },
      'steps-missing': { result: 'failed' }, 'steps-changed': { result: 'failed' }, 'draft-steps-missing': { result: 'failed' }, 'draft-steps-changed': { result: 'failed' },
    }
    for (const why of WORK_STOP_REASONS) assert.deepEqual(writeResult(ended(ACCOUNT.includes(why) ? ['not-sent'] : [], why)), table[why], why)
    // Of an account's stop no record at all is no proof that nothing left.
    for (const why of ACCOUNT) assert.deepEqual(writeResult(ended([], why)), { result: 'unknown', wait: 'unknown_write' }, why)
    // It said it was done, and sent nothing.
    assert.deepEqual(writeResult(ended([], 'done')), { result: 'failed' })
  })

  it('what the AI says it needs a person for; a word it may not say, or none, is a fact it lacks', () => {
    for (const wait of ['person_verification', 'missing_fact', 'ambiguous_target', 'permission'] as const) assert.deepEqual(writeResult(ended([], 'need-person', { wait })), { result: 'person', wait })
    for (const wait of ['sign_in', 'unknown_write', 'toString', '', null, undefined, 3]) assert.deepEqual(writeResult(ended([], 'need-person', { wait })), { result: 'person', wait: 'missing_fact' }, String(wait))
  })

  it('read back in part: in when two of the values it sent stand there together, or its only one; never on one of several, nor beside another value', () => {
    /** One write of these fields, read again as `after`; `more`: what the read says besides, and how the run promised it. */
    const of = (sent: Record<string, string>, after: Record<string, string>, more: Partial<AfterReadResult> = {}) => {
      const read: AfterReadResult = { pattern: '/a', before: null, after: Object.entries(after), sent, from: 0, ...more }
      const e = ended(['in'], 'done', { reads: [read] })
      return [writeResult(e)!.result, compareAfterRead(read).notShown.join()]
    }
    // Two pieces of work that share nothing: a chair in a register, and a room booked.
    for (const [a, b, c] of [['品名', '数量', '金額'], ['部屋', '日にち', '人数']]) {
      const sent = { [a]: 'い', [b]: '3', [c]: '12000' }
      assert.deepEqual(of(sent, { [a]: 'い' }), ['unknown', `${b},${c}`])
      assert.deepEqual(of(sent, { [a]: 'い', [b]: '3' }), ['done', c])
      assert.deepEqual(of(sent, sent), ['done', ''])
      assert.deepEqual(of(sent, { [a]: 'い', [b]: '3', [c]: '9' })[0], 'person')
      // The three shapes: its only field; both of two; one of two.
      assert.deepEqual([of({ [a]: 'い' }, { [a]: 'い' }), of({ [a]: 'い', [b]: '3' }, { [a]: 'い', [b]: '3' }), of({ [a]: 'い', [b]: '3' }, { [a]: 'い' })].map(r => r[0]), ['done', 'done', 'unknown'])
      // A field the procedure sends the same every time is neither asked for nor a second value; where it sends nothing else, it is what was sent.
      const fixed = { fixed: ['種別'] }
      assert.deepEqual(of({ [a]: 'い', 種別: '1' }, { [a]: 'い' }, fixed), ['done', ''])
      assert.deepEqual(of({ [a]: 'い', [b]: '3', 種別: '1' }, { [a]: 'い', 種別: '1' }, fixed), ['unknown', b])
      assert.deepEqual([of({ 種別: '1' }, { 種別: '1' }, fixed)[0], of({ 種別: '1' }, { id: '7' }, fixed)[0], of({ [a]: 'い', 種別: '1' }, { [a]: 'い', 種別: '2' }, fixed)[0]], ['done', 'unknown', 'person'])
      // The only one sent; one more the write carried that cannot be compared makes it one of several.
      assert.deepEqual(of({ [a]: 'い' }, { [a]: 'い', id: '7' }), ['done', ''])
      assert.deepEqual(of({ [a]: 'い' }, { [a]: 'い' }, { sentWhole: false })[0], 'unknown')
      // An empty one that reads empty is no second value; where nothing else was sent, it is the one.
      assert.deepEqual(of({ [a]: 'い', [b]: '3', [c]: '' }, { [a]: 'い', [c]: '' }), ['unknown', b])
      assert.deepEqual(of({ [c]: '' }, { [c]: '' })[0], 'done')
      // What the procedure promised is what counts: all of it, be it one field; never without it, however many others are there.
      assert.deepEqual(of(sent, { [c]: '12000' }, { promised: { [c]: '12000' } }), ['done', `${a},${b}`])
      assert.deepEqual(of(sent, { [a]: 'い', [b]: '3' }, { promised: { [c]: '12000' } })[0], 'unknown')
      assert.deepEqual(of(sent, { [a]: 'い', [b]: '3' }, { promised: { [a]: 'い', [b]: '3', [c]: '12000' } })[0], 'unknown')
      assert.deepEqual(of(sent, { [c]: '9' }, { promised: { [c]: '12000' } })[0], 'person')
      // A procedure that promised no field says nothing of it.
      assert.deepEqual(of(sent, { [a]: 'い' }, { promised: {} })[0], 'unknown')
      // Two places with one value each are not one place with two.
      const at = (after: Record<string, string>): AfterReadResult => ({ pattern: '/a', before: null, after: Object.entries(after), sent, from: 0 })
      assert.equal(writeResult(ended(['in'], 'done', { reads: [at({ [a]: 'い' }), at({ [b]: '3' })] }))!.result, 'unknown')
      assert.equal(writeResult(ended(['in'], 'done', { reads: [at({ [a]: 'い' }), at({ [a]: 'い', [b]: '3' })] }))!.result, 'done')
      // What does not stand there is said with the values, one press away; what does is not.
      const rows = (after: Record<string, string>) => JSON.stringify(afterReadSection(at(after)).section.rows)
      assert.ok(rows({ [a]: 'い', [b]: '3' }).includes(BROWSER_WORK_CARD_WORDS.notShown([c])))
      assert.equal(rows(sent).includes('確かめていません'), false)
      // What the card says of it stays: nothing compared was otherwise.
      assert.deepEqual(ended(['in'], 'done', { reads: [at({ [a]: 'い' })] }).outcome.end, { kind: 'done', business: 'matched' })
    }
  })

  it('some in, some not: what stopped it says whose turn it is', () => {
    assert.deepEqual(writeResult(ended(['in'], 'need-login')), { result: 'partial', wait: 'sign_in' })
    assert.deepEqual(writeResult(ended(['in', 'kept-back'], 'done')), { result: 'partial', wait: 'permission' })
    assert.deepEqual(writeResult(ended(['in', 'refused-unchanged'], 'done')), { result: 'partial' })
    assert.deepEqual(writeResult(ended(['in'], 'timeout')), { result: 'partial' })
    // The next write is one that was sent before, and nobody knows.
    assert.deepEqual(writeResult(ended(['in'], 'earlier-unknown')), { result: 'unknown', wait: 'unknown_write' })
    assert.deepEqual(writeResult(ended(['refused-unchanged'], 'done')), { result: 'refused' })
  })

  it('refused once and then put right at the same place is not left over', () => {
    assert.deepEqual(writeResult(ended(['refused-unchanged', 'in'], 'done', {}, true)), { result: 'done' })
    assert.deepEqual(writeResult(ended(['refused-unchanged', 'in'], 'done')), { result: 'partial' })
    // As one the app itself kept back for its values, sent again with the right ones.
    assert.deepEqual(writeResult(ended(['kept-back', 'in'], 'done', {}, true)), { result: 'done' })
    assert.deepEqual(writeResult(ended(['in', 'kept-back'], 'done', {}, true)), { result: 'partial', wait: 'permission' })
  })

  it('all of it is what was decided this time, never all that the procedure allows; stopped on the way or fewer than decided is a part', () => {
    // Two pieces of work that share nothing: things entered in a register, and rooms booked.
    for (const [add, change] of [['POST /items', 'PUT /items/{n}'], ['POST /bookings', 'POST /bookings/{n}/move']]) {
      /** `n` writes of the first kind that went in; what was decided, what may go at most, and how the run ended. */
      const of = (n: number, over: Partial<WriteEnded>, end: 'done' | WorkStopReason = 'done') => {
        const e = ended(Array.from({ length: n }, () => 'in' as const), end)
        for (const w of e.outcome.done) w.line = add
        return writeResult({ ...e, decided: null, approved: null, ...over })!.result
      }
      const both = { approved: [{ line: add, max: 1 }, { line: change, max: 1 }] }
      const upTo3 = { approved: [{ line: add, max: 3 }] }
      // The procedure has another kind this time has no use for, or allows more of this one: nobody said how many, and the AI is through.
      assert.deepEqual([of(1, both), of(1, upTo3), of(1, {})], ['done', 'done', 'done'])
      // Three were meant and one went: said in numbers, the AI's own word that it is through does not change it.
      const three = { ...upTo3, decided: [{ line: add, times: 3 }] }
      assert.deepEqual([of(1, three), of(2, three), of(3, three)], ['partial', 'partial', 'done'])
      assert.deepEqual([of(1, { ...both, decided: [{ line: add, times: 1 }] }), of(1, { ...both, decided: [{ line: add, times: 1 }, { line: change, times: 1 }] }), of(1, { decided: [{ line: add, times: 1 }, { line: add, times: 1 }] })], ['done', 'partial', 'partial'])
      // Nobody said how many, and it stopped on the way: the AI, a login, the time.
      for (const why of ['need-person', 'need-login', 'timeout', 'rounds', 'stop-button'] as const) assert.deepEqual([of(1, both, why), of(1, upTo3, why)], ['partial', 'partial'], why)
      // Decided, yet no write said: nothing says that it all went.
      assert.equal(of(1, { decided: [] }), 'partial')
    }
  })

  it('more sent than this time was approved for is a person to check, never done nor a mere part', () => {
    /** `n` writes of the same frame that went in, counted against what was decided and what the procedure allows. */
    const of = (n: number, counts: Pick<WriteEnded, 'decided' | 'approved'>, end: 'done' | WorkStopReason = 'done') => {
      const e = ended(Array.from({ length: n }, () => 'in' as const), end)
      for (const w of e.outcome.done) { w.line = 'POST /items'; w.frame = 1 }
      return writeResult({ ...e, ...counts })
    }
    const oneThisTime = {
      decided: [{ line: 'POST /items', frame: 1, times: 1 }],
      approved: [{ line: 'POST /items', frame: 1, max: 2 }],
    }
    assert.deepEqual(of(2, oneThisTime), { result: 'person', wait: 'unknown_write' })
    assert.equal(of(1, oneThisTime)!.result, 'done')
    // One more of another frame the procedure allows, but this time's card did not name, is over what was approved too.
    const e = ended(['in', 'in'], 'done')
    e.outcome.done[0].line = 'POST /items'
    e.outcome.done[0].frame = 1
    e.outcome.done[1].line = 'POST /items'
    e.outcome.done[1].frame = 2
    assert.deepEqual(writeResult({
      ...e,
      decided: [{ line: 'POST /items', frame: 1, times: 1 }],
      approved: [{ line: 'POST /items', frame: 1, max: 1 }, { line: 'POST /items', frame: 2, max: 1 }],
    }), { result: 'person', wait: 'unknown_write' })
  })

  it('two sends of one destination decided apart by their frames: the first twice is not both', () => {
    const e = ended(['in', 'in'], 'done')
    for (const w of e.outcome.done) w.line = 'POST /items'
    e.outcome.done[0].frame = 1
    e.outcome.done[1].frame = 1
    const counts = {
      decided: [{ line: 'POST /items', frame: 1, times: 1 }, { line: 'POST /items', frame: 2, times: 1 }],
      approved: [{ line: 'POST /items', frame: 1, max: 2 }, { line: 'POST /items', frame: 2, max: 1 }],
    }
    assert.equal(writeResult({ ...e, ...counts })!.result, 'person', 'the first twice is more of it than this time approved')
    const one = ended(['in'], 'done')
    one.outcome.done[0].line = 'POST /items'
    one.outcome.done[0].frame = 1
    assert.equal(writeResult({ ...one, ...counts })!.result, 'partial', 'the first once leaves the second missing')
    assert.equal(writeResult({ ...e, decided: [{ line: 'POST /items', times: 1 }, { line: 'POST /items', times: 1 }], approved: [{ line: 'POST /items', max: 2 }, { line: 'POST /items', max: 1 }] })!.result, 'partial', 'with nothing to tell the two apart')
    assert.equal(writeResult({ ...e, decided: [{ line: 'POST /items', times: 1 }], approved: [{ line: 'POST /items', frame: 1, max: 1 }, { line: 'POST /items', frame: 2, max: 1 }] })!.result, 'partial', 'one send said with no frame of two')
    e.outcome.done[1].frame = 2
    assert.equal(writeResult({ ...e, ...counts })!.result, 'done')
  })

  it('an answer lost and the write read back as in: all of it only where nothing else was approved', () => {
    const lost = (more: Array<{ line: string; max: number }>) => writeResult(ended(['in'], 'done', { ran: { kind: 'end', end: { kind: 'unknown' } }, landed: true, approved: [{ line: 'PUT /a0', max: 1 }, ...more] }))
    // The AI never came to say that it was through.
    assert.deepEqual([lost([]), lost([{ line: 'PUT /b', max: 1 }])], [{ result: 'done' }, { result: 'partial' }])
    assert.equal(writeResult(ended(['in'], 'done', { ran: { kind: 'end', end: { kind: 'unknown' } }, landed: true, approved: null }))!.result, 'partial')
  })
})

describe('one reading', () => {
  type Why = NonNullable<ReadEnded['values']>[number]['why']
  const WHYS: readonly Why[] = [null, 'not-there', 'cut-short', 'not-its-own', 'several', 'not-pointed', 'other-words', 'altered']
  const read = (whys: Why[], required = whys.map(() => true)) => readResult({ values: whys.map((why, i) => ({ why, required: required[i] })) })

  it('one value: read, not found, or why a person is needed', () => {
    assert.deepEqual(WHYS.map(w => read([w])), [
      { result: 'done' }, { result: 'absent' }, { result: 'unknown' }, { result: 'unknown' }, { result: 'person', wait: 'ambiguous_target' },
      { result: 'person', wait: 'missing_fact' }, { result: 'person', wait: 'missing_fact' }, { result: 'person', wait: 'missing_fact' },
    ])
  })

  it('every three values, required or not: done only when every required one was read, absent only when nothing of the thing was there', () => {
    for (const a of WHYS) for (const b of WHYS) for (const c of WHYS) for (let bits = 0; bits < 8; bits++) {
      const whys = [a, b, c]
      const required = whys.map((_, i) => (bits >> i & 1) === 1)
      const asked = bits === 0 ? whys : whys.filter((_, i) => required[i])
      const got = read(whys, required)!
      const where = `${whys.join('+')} ${bits} → ${JSON.stringify(got)}`
      assert.deepEqual(readBrowserResult(got), got, where)
      assert.equal(got.result === 'done', asked.every(w => w === null), where)
      assert.equal(got.result === 'partial', asked.some(w => w === null) && asked.some(w => w !== null), where)
      assert.equal(got.result === 'absent', asked.every(w => w === 'not-there'), where)
    }
  })

  it('stopped before the answer, or an answer not in its form: never done, whatever is said of the values', () => {
    const values = [{ required: true, why: null }]
    assert.deepEqual(readResult({ stopped: 'need-login', values }), { result: 'person', wait: 'sign_in' })
    assert.deepEqual(readResult({ stopped: 'not-found', values }), { result: 'absent' })
    assert.deepEqual(readResult({ stopped: 'need-person', values, wait: 'ambiguous_target' }), { result: 'person', wait: 'ambiguous_target' })
    assert.deepEqual(readResult({ stopped: 'timeout', values }), { result: 'failed' })
    assert.deepEqual([readResult({ values: null }), readResult({ values: [] })], [{ result: 'failed' }, { result: 'failed' }])
  })
})

// ── A list ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const names = (n: number): ListTable => ({ columns: ['講座', '会場'], rows: Array.from({ length: n }, (_, i) => [`講座 ${i + 1}`, `第${i + 1}会場`]) })
const list = (states: ListRowNow[], stop: ListStop | null, go: Record<number, boolean> = {}): ListRun =>
  ({ ...startList(names(states.length), () => 'x'), states: { ...states }, edits: { ...NO_LIST_EDITS, go }, phase: stop ? 'stopped' : 'finished', stop })

/** Every way a row stands, and what it is counted as. `out`: left out by the member. */
const ROWS: ReadonlyArray<{ now: ListRowNow; out?: true; is: string; wait?: string; words: string }> = [
  { now: { state: 'done' }, is: 'done', words: '入りました' },
  { now: { state: 'done', unseen: true }, is: 'unknown', words: '送りました（入ったかは未確認）' },
  { now: { state: 'done', unseen: true, read: 'differs' }, is: 'person', wait: 'unknown_write', words: '送りました（値が違って見えます）' },
  { now: { state: 'done', byPerson: true }, is: 'already', words: '入っていました' },
  { now: { state: 'todo', there: { line: '1 | 講座' } }, is: 'already', words: 'もうあります' },
  { now: { state: 'todo', before: true, earlier: 'in' }, out: true, is: 'already', words: '前の一覧で入りました' },
  { now: { state: 'todo', before: true }, out: true, is: 'unknown', words: '前に送りました（入ったかは未確認）' },
  { now: { state: 'todo' }, out: true, is: 'left_out', words: '入れません' },
  // Other values than were seen there, or went before: nothing is known of these, and they were not sent.
  { now: { state: 'todo', there: { line: '1 | 講座', fixed: true } }, out: true, is: 'left_out', words: '入れません' },
  { now: { state: 'todo', before: true, earlier: 'in', other: true }, out: true, is: 'left_out', words: '入れません' },
  { now: { state: 'todo' }, is: 'not_yet', words: 'まだ' },
  { now: { state: 'refused' }, is: 'refused', words: '断られました（入っていません）' },
  { now: { state: 'not-sent' }, is: 'failed', words: '入っていません' },
  { now: { state: 'not-sent', wait: 'sign_in' }, is: 'person', wait: 'sign_in', words: '入っていません' },
  { now: { state: 'unknown' }, is: 'unknown', words: '入ったか分かりません' },
]
const STOPS: readonly (ListStop | null)[] = [null, { kind: 'person' }, { kind: 'login' }, { kind: 'unknown', row: 0 }, { kind: 'each', why: '' }, { kind: 'could-not', why: '' }, { kind: 'could-not', why: '', account: true }, { kind: 'could-not', why: '', wait: 'permission' }, { kind: 'could-not', why: '', wait: 'unknown_write' }]

describe('a list', () => {
  it('each way a row stands: one count, and its words', () => {
    for (const { now, out, is, wait, words } of ROWS) {
      const run = list([now], null, out ? { 0: false } : {})
      const [row] = listTableView(run.table, run.edits, run.states).rows
      assert.deepEqual([row.is, row.wait, listCountsWords([row])], [is, wait, `${words} 1 件`], JSON.stringify(now))
    }
    assert.deepEqual(listRowCounted({ state: 'sending' }, false), { is: 'not_yet' })
  })

  it('a row kept before these facts were is not known to be in', () => {
    assert.equal(listRowCounted({ state: 'done', unseen: true }, false).is, 'unknown')
    const run = leftOutBefore(startList(names(2), () => 'x'), [0, 1], [1])
    assert.deepEqual(listTableView(run.table, run.edits, run.states).rows.map(r => r.is), ['unknown', 'already'])
  })

  it('a list a former version kept says only on the row that it was sent before: chosen again and not sent, still never safe to send anew', () => {
    const now: ListRowNow = { state: 'todo', before: true }
    const kept = list([now], { kind: 'person' }, { 0: true })
    assert.equal('sentBefore' in kept, false)
    assert.deepEqual([listResult(kept)?.result, listResult({ ...kept, edits: { ...kept.edits, cells: { 0: { 1: '別館' } } } })?.result, listResult(list([{ state: 'todo' }], { kind: 'person' }, { 0: true }))?.result], ['unknown', 'failed', 'failed'])
  })

  it('a row sent before and given other values is not in by that; put back, it is again', () => {
    const at = (run: ListRun) => listTableView(run.table, run.edits, run.states).rows.map(r => r.is)
    const sent = leftOutBefore(startList(names(2), () => 'x'), [0, 1], [1])
    const edited = editedBy(sent, { ...sent.edits, cells: { 0: { 1: '別館' }, 1: { 1: '別館' } } }, {})
    assert.deepEqual(at(edited), ['left_out', 'left_out'])
    // Another edit elsewhere changes nothing of it.
    assert.deepEqual(at(editedBy(edited, { ...edited.edits, go: { 0: false, 1: false } }, {})), ['left_out', 'left_out'])
    assert.deepEqual(at(editedBy(edited, { ...edited.edits, cells: { 0: { 1: '第1会場' }, 1: { 1: '第2会場' } } }, {})), ['unknown', 'already'])
  })

  it('every three rows with every stop: the counts are of every row, only rows known to be in are counted in, and "nothing was sent" only when it is so', () => {
    for (const a of ROWS) for (const b of ROWS) for (const c of ROWS) for (const stop of STOPS) {
      const rows = [a, b, c]
      const got = listResult(list(rows.map(r => r.now), stop, Object.fromEntries(rows.flatMap((r, i) => (r.out ? [[i, false]] : [])))))!
      const where = `${JSON.stringify(rows.map(r => r.now))} ${JSON.stringify(stop)} → ${JSON.stringify(got)}`
      assert.deepEqual(readBrowserResult(got), got, where)
      assert.deepEqual([got.counts!.total, got.counts!.done], [3, rows.filter(r => r.is === 'done').length], where)
      const doubt = stop?.kind === 'unknown' || (stop?.kind === 'could-not' && stop.wait === 'unknown_write')
      assert.equal(got.result === 'done', !doubt && rows.every(r => r.is === 'done'), where)
      if (doubt) assert.equal(got.result, 'unknown', where)
      if (rows.some(r => r.is === 'unknown')) assert.equal(got.result, 'unknown', where)
      const sent = rows.some(r => !['not_yet', 'left_out', 'failed'].includes(r.is) && r.wait !== 'sign_in')
      if (sent) assert.ok(got.result !== 'failed' && got.result !== 'absent', where)
      if (sent && got.result === 'person') assert.equal(rows.every(r => r.wait !== undefined), true, where)
    }
  })

  it('at the site or sent by an earlier list, chosen again and stopped before it went: never "nothing was sent"; with other values it is', () => {
    const stop: ListStop = { kind: 'person' }
    const there = list([{ state: 'todo', there: { line: 'x' } }], stop, { 0: true })
    const before = { ...takeBefore({ ...leftOutBefore(startList(names(1), () => 'x'), [0]), phase: 'rest' as const }), phase: 'stopped' as const, stop }
    for (const run of [there, before]) {
      const cells = (text: string) => editedBy(run, { ...run.edits, cells: { 0: { 1: text } } }, putRight({}, run.table, { ...run.table, rows: [['講座 1', text]] }))
      // As it is, and once its attempt came to nothing.
      assert.equal(listResult(run)?.result, 'unknown')
      assert.equal(listResult({ ...run, states: { 0: { ...run.states[0], state: 'not-sent' } } })?.result, 'unknown')
      assert.deepEqual([listResult({ ...run, stop: { kind: 'login' } })?.wait, listResult(cells('第1会場　'))?.result, listResult(cells('別館'))?.result], ['sign_in', 'unknown', 'failed'])
    }
  })

  it('a value written another way is the same value: the row is still the one sent before', () => {
    const table: ListTable = { columns: ['品名', '金額'], rows: [['机', '1,200円']] }
    const run = leftOutBefore(startList(table, () => 'x'), [0], [0])
    const is = (text: string) => { const e = editedBy(run, { ...run.edits, cells: { 0: { 1: text } } }, {}); return listTableView(e.table, e.edits, e.states).rows[0].is }
    assert.deepEqual([is('1200円'), is('1300円')], ['already', 'left_out'])
  })

  it('handed over to another list: that one tells of its rows, and none is counted twice', () => {
    assert.equal(listResult(moved(list([{ state: 'done' }], null))), null)
  })

  it('while it goes, waits for a press or has a row on its way, it is no result', () => {
    for (const phase of ['first', 'rest', 'running', 'each'] as const) assert.equal(listResult({ ...list([{ state: 'done' }], null), phase }), null, phase)
    assert.equal(listResult(list([{ state: 'done' }, { state: 'sending' }], { kind: 'person' })), null)
  })

  const many = (...parts: Array<[number, ListRowNow]>) => parts.flatMap(([n, now]) => Array<ListRowNow>(n).fill(now))
  it('forty-eight rows, as it may go', () => {
    const all = (states: ListRowNow[], stop: ListStop | null = null, go: Record<number, boolean> = {}) => {
      const { counts, ...rest } = listResult(list(states, stop, go))!
      return [rest, Object.fromEntries(Object.entries(counts!).filter(([, n]) => n > 0))]
    }
    assert.deepEqual(all(many([48, { state: 'done' }])), [{ result: 'done' }, { done: 48, total: 48 }])
    assert.deepEqual(all(many([32, { state: 'done' }], [16, { state: 'todo' }]), { kind: 'login' }), [{ result: 'partial', wait: 'sign_in' }, { done: 32, not_yet: 16, total: 48 }])
    assert.deepEqual(all(many([48, { state: 'done', unseen: true }])), [{ result: 'unknown', wait: 'unknown_write' }, { unknown: 48, total: 48 }])
    assert.deepEqual(all(many([48, { state: 'todo', there: { line: 'x' } }])), [{ result: 'already' }, { already: 48, total: 48 }])
    assert.deepEqual(all(many([47, { state: 'done' }], [1, { state: 'todo' }]), null, { 47: false }), [{ result: 'partial' }, { done: 47, left_out: 1, total: 48 }])
    assert.deepEqual(all(many([48, { state: 'todo' }]), { kind: 'login' }), [{ result: 'person', wait: 'sign_in' }, { not_yet: 48, total: 48 }])
    assert.deepEqual(all(many([48, { state: 'todo' }]), { kind: 'person' }), [{ result: 'failed' }, { not_yet: 48, total: 48 }])
  })

  it('stopped: how many of how many are in, those nobody knows of beside, and what it needs', () => {
    const said = (states: ListRowNow[], stop: ListStop, verb?: string) => {
      const run = list(states, stop)
      return listStopWords(stop, r => `${r + 1}行目`, listProgressWords(listTableView(run.table, run.edits, run.states).rows, listVerb(verb), stop)).headline
    }
    assert.equal(said(many([32, { state: 'done' }], [18, { state: 'todo' }]), { kind: 'login' }), '50件中32件入れて、止まりました。ログインが要ります')
    assert.equal(said(many([29, { state: 'done' }], [3, { state: 'done', unseen: true }], [18, { state: 'todo' }]), { kind: 'could-not', why: 'x' }, '登録する'), '50件中29件登録して、止まりました（ほか3件は、入ったか未確認）')
    assert.equal(said(many([5, { state: 'todo' }]), { kind: 'could-not', why: 'x', wait: 'permission' }), 'まだ1件も入れていません。ここで止まりました。許しが要ります')
    assert.equal(said(many([2, { state: 'done' }], [1, { state: 'unknown' }]), { kind: 'unknown', row: 2 }), '3件中2件入れて、止まりました。3行目が入ったか分かりません')
    assert.equal(said(many([1, { state: 'done' }], [1, { state: 'done', unseen: true }], [1, { state: 'unknown' }]), { kind: 'unknown', row: 2 }), '3件中1件入れて、止まりました（ほか1件は、入ったか未確認）。3行目が入ったか分かりません')
    assert.equal(said(many([2, { state: 'done' }], [1, { state: 'todo' }]), { kind: 'person' }), '3件中2件入れて、止めました')
    // One the member saw in was put in by this list; an earlier write in doubt is said as that.
    assert.equal(said([{ state: 'done', byPerson: true }, { state: 'todo' }], { kind: 'login' }), '2件中1件入れて、止まりました。ログインが要ります')
    assert.equal(said([{ state: 'todo' }], { kind: 'could-not', why: 'x', wait: 'unknown_write' }), 'まだ1件も入れていません。ここで止まりました。前に送った分が、入ったか分かりません')
  })
})
