// One application as one operation (shared/core/browser-request.ts; RequestLife.tla Q1–Q9): the admission and page-permit
// rules the server applies and the app asks before it holds a page, each guard on its own.
import { describe, expect, it } from 'vitest'
import {
  browserRequestListStopped,
  BROWSER_REQUEST_HOLD_MS, BROWSER_REQUEST_MOVES, browserRequestAdmitRefusal, browserRequestFinal, browserRequestMoves, browserRequestPartText, browserRequestPermitRefusal,
  type BrowserRequestAdmitInput, type BrowserRequestPermitInput, type BrowserRequestState,
} from '../../../shared/core/browser-request'

const ADMIT: BrowserRequestAdmitInput = { state: 'approved', pressedVersion: 2, version: 2, pressedMonoMs: 1000, pressedBoot: 'boot-1', holdMs: BROWSER_REQUEST_HOLD_MS, nowMonoMs: 2000, bootId: 'boot-1', gateOpen: true, doubtInOrigin: false }
const PERMIT: BrowserRequestPermitInput = {
  state: 'sending', page: 1, pages: ['none', 'none'], expectedPart: 'd1', heldPart: 'd1', readBack: 'none',
  pressedMonoMs: 1000, pressedBoot: 'boot-1', holdMs: BROWSER_REQUEST_HOLD_MS, nowMonoMs: 2000, bootId: 'boot-1', gateOpen: true,
}

describe('admission (MayAdmit): once, on the press of the latest version, within 10 minutes, nothing in doubt', () => {
  it('admits the latest version\'s press in time', () => {
    expect(browserRequestAdmitRefusal(ADMIT)).toBeNull()
  })
  it.each([
    ['not pressed (Q1)', { pressedVersion: null }, 'not-pressed'],
    ['an older version\'s press (Q8)', { pressedVersion: 1 }, 'stale-press'],
    ['10 minutes after the press (Q4)', { nowMonoMs: 1000 + BROWSER_REQUEST_HOLD_MS }, 'press-late'],
    ['a clock that went back', { nowMonoMs: 999 }, 'press-late'],
    ['the server restarted since the press', { bootId: 'boot-2' }, 'restarted'],
    ['the AI stop or a closed gate (Q5)', { gateOpen: false }, 'gate'],
    ['another operation of the same step run in doubt (Q7)', { doubtInOrigin: true }, 'in-doubt'],
    ['already admitted (Q3: once)', { state: 'sending' as BrowserRequestState }, 'not-approved'],
  ])('refuses %s', (_name, over, why) => {
    expect(browserRequestAdmitRefusal({ ...ADMIT, ...over })).toBe(why)
  })
})

describe('a page\'s permit (MayPermit): sending, in order, once, the pressed part, the final page after a matching read-back', () => {
  it('permits the first page with the pressed part, and the final one after the read-back matched', () => {
    expect(browserRequestPermitRefusal(PERMIT)).toBeNull()
    expect(browserRequestPermitRefusal({ ...PERMIT, page: 2, pages: ['done', 'none'], readBack: 'same' })).toBeNull()
    // A one-page application has no draft to read back.
    expect(browserRequestPermitRefusal({ ...PERMIT, pages: ['none'] })).toBeNull()
  })
  it.each([
    ['before admission (Q1)', { state: 'approved' as BrowserRequestState }, 'not-sending'],
    ['another part than the pressed one (Q2)', { heldPart: 'd9' }, 'part'],
    ['a page already permitted (Q3)', { pages: ['permitted', 'none'] as const }, 'written'],
    ['past 10 minutes from the press (Q4)', { nowMonoMs: 1000 + BROWSER_REQUEST_HOLD_MS }, 'late'],
    ['after the stop (Q5)', { gateOpen: false }, 'gate'],
    ['the final page without a matching read-back (Q6)', { page: 2, pages: ['done', 'none'] as const, readBack: 'differ' as const }, 'read-back'],
    ['anything while a page is unknown (Q7)', { page: 2, pages: ['unknown', 'none'] as const }, 'in-doubt'],
    ['a page before the one before it is done (Q9)', { page: 2, pages: ['permitted', 'none'] as const }, 'out-of-order'],
    ['a page that does not exist', { page: 3 }, 'out-of-order'],
    ['the server restarted since the press', { bootId: 'boot-2' }, 'restarted'],
  ])('refuses %s', (_name, over, why) => {
    expect(browserRequestPermitRefusal({ ...PERMIT, ...over })).toBe(why)
  })
})

describe('the state moves forward only; unknown never goes back to sending', () => {
  it('lists every state, and the final ones move nowhere', () => {
    const all = Object.keys(BROWSER_REQUEST_MOVES) as BrowserRequestState[]
    for (const from of all) for (const to of BROWSER_REQUEST_MOVES[from]) expect(all).toContain(to)
    expect(all.filter(browserRequestFinal).sort()).toEqual(['done', 'lapsed', 'not_sent', 'partial'])
  })
  it('unknown and handed reach sending again by no path (Q7: reconciliation only)', () => {
    const reach = (from: BrowserRequestState): Set<BrowserRequestState> => {
      const seen = new Set<BrowserRequestState>()
      const next = [from]
      while (next.length) for (const to of BROWSER_REQUEST_MOVES[next.pop() as BrowserRequestState]) if (!seen.has(to)) { seen.add(to); next.push(to) }
      return seen
    }
    expect(reach('unknown').has('sending')).toBe(false)
    expect(reach('handed').has('sending')).toBe(false)
    expect(browserRequestMoves('sending', 'approved')).toBe(false)
    // A new version goes back to drafted before admission only.
    expect(browserRequestMoves('approved', 'drafted')).toBe(true)
    expect(browserRequestMoves('sending', 'drafted')).toBe(false)
  })
})

describe('a part\'s text: one canonical form, so the same contents give one digest', () => {
  it('does not depend on key order or Unicode form, and keeps several values in order', () => {
    expect(browserRequestPartText({ b: ['2'], a: ['カ\u3099'] })).toBe(browserRequestPartText({ a: ['ガ'], b: ['2'] }))
    expect(browserRequestPartText({ a: ['1', '2'] })).not.toBe(browserRequestPartText({ a: ['2', '1'] }))
    expect(browserRequestPartText({ a: [' x'] })).not.toBe(browserRequestPartText({ a: ['x'] }))
  })
})

describe('a list stops after two refusals in a row', () => {
  const rows = (...ends: string[]) => ends.map((e, i) => ({ state: e === 'done' ? 'done' as const : 'not_sent' as const, endedAt: `2026-12-24T00:00:0${i}.000Z`, endReason: e === 'done' ? null : e }))
  it.each([
    [['refused', 'done', 'refused'], false],
    [['refused', 'refused'], true],
    // A row never sent (its run ended, its time passed) is no refusal, and does not hide two.
    [['run-ended', 'late'], false],
    [['refused', 'run-ended'], false],
    [['refused', 'run-ended', 'refused'], true],
    // One that was on its way and done afterwards does not start the list again.
    [['refused', 'refused', 'done'], true],
  ])('%j: %s', (ends, stopped) => { expect(browserRequestListStopped(rows(...ends).reverse())).toBe(stopped) })
  it('in the order they ended, however the rows come', () => {
    const [first, done, last] = rows('refused', 'done', 'refused')
    expect(browserRequestListStopped([first, last, done])).toBe(false)
  })
  it('a row done in the same millisecond as a refusal does not break the row of refusals (the order is not known)', () => {
    const [first, done, last] = rows('refused', 'done', 'refused')
    expect(browserRequestListStopped([first, { ...done, endedAt: last.endedAt }, last])).toBe(true)
    expect(browserRequestListStopped([first, { ...done, endedAt: first.endedAt }, last])).toBe(true)
  })
})
