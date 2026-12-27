/**
 * What happens to a list on its way, each once: what is done to it, and what must be seen for the stage to count as
 * working (./sample-stages.ts). Judged by the rows the site has, never by the words on the card. They know a list only by
 * `SampleList`, so the same ones run in the app's real window (./sample-through.ts) and without one.
 */
import type { BrowserListAction, BrowserListView } from '../../shared/browser-list-card'
import type { StageRun } from './sample-stages'

export interface SampleList {
  start(): Promise<unknown>
  view(): BrowserListView | null
  act(a: Exclude<BrowserListAction, { do: 'open-site' }>): Promise<unknown>
  /** Presses what the card asks for, until it is through or stands still, or `until` says so. */
  drive(on?: { until?: (v: BrowserListView) => boolean; first?: (v: BrowserListView) => void }): Promise<BrowserListView | null>
  reopen(kept?: string): Promise<void>
  /** The rows the site has, each by what tells it from the others. */
  site(): string[]
  /** How often the member pressed so far. */
  presses(): number
  /** The site's own way on: the connection goes at a row, the login runs out after one, somebody signs in. */
  cutAt(row: number, saved: boolean): void
  signOutAfter(row: number): void
  signIn(as: 'same' | 'other'): void
  /** The site has what it took at an address of its own only this long after; `never`: that row never shows. */
  showsAfter(ms: number, never?: number): void
}

const count = (v: BrowserListView | null, state: string) => Object.values(v?.states ?? {}).filter(s => s.state === state).length
/** Every row of the table is at the site once. */
const eachOnce = (l: SampleList, rows: number) => l.site().length === rows && new Set(l.site()).size === rows
const seen = (l: SampleList, v: BrowserListView | null, more: Record<string, unknown> = {}) =>
  JSON.stringify({ phase: v?.phase, stop: v?.stop?.kind, states: Object.values(v?.states ?? {}).reduce<Record<string, number>>((all, s) => ({ ...all, [s.state]: (all[s.state] ?? 0) + 1 }), {}), site: l.site().length, unlike: new Set(l.site()).size, presses: l.presses(), ...more })
const run = (ok: boolean, l: SampleList, more?: Record<string, unknown>): StageRun => ({ ok, saw: seen(l, l.view(), more) })
/** On to the end by the card's own buttons, as a person does who wants all of it in. */
async function toTheEnd(l: SampleList): Promise<BrowserListView | null> {
  let v = await l.drive()
  for (let i = 0; i < 4 && v && (v.phase === 'stopped' || count(v, 'not-sent') > 0) && v.stop?.kind !== 'unknown'; i++) {
    await l.act({ do: 'go-on' })
    v = await l.drive()
  }
  return v
}

/** The third row: the first two have their own presses, the one press for the rest is given. */
const THIRD = 3
/** How late the slow site shows what it took. */
const SLOW_MS = 2_500

export const SAMPLE_WAYS: Readonly<Record<string, (l: SampleList, rows: number) => Promise<StageRun>>> = {
  '9': async (l, rows) => {
    // Later than the first look and the one a second after it. The last row never shows: it is not known, and not sent again.
    l.showsAfter(SLOW_MS, rows)
    await l.start()
    const end = await l.drive()
    const unseen = Object.entries(end?.states ?? {}).filter(([, s]) => s.unseen).map(([row]) => Number(row) + 1)
    return run(end?.phase === 'finished' && count(end, 'done') === rows && JSON.stringify(unseen) === JSON.stringify([rows]) && eachOnce(l, rows) && l.presses() === 3, l, { unseen })
  },
  '11': async (l, rows) => {
    await l.start()
    await l.drive({ until: v => v.phase === 'running' && count(v, 'done') >= 2 })
    await l.act({ do: 'pause' })
    const stopped = await l.drive()
    const left = l.site().length
    await l.act({ do: 'go-on' })
    const end = await l.drive()
    return run(stopped?.stop?.kind === 'person' && left < rows && end?.phase === 'finished' && eachOnce(l, rows) && l.presses() === 3, l, { left })
  },
  '12': async (l, rows) => {
    await l.start()
    await l.drive({ until: v => v.phase === 'running' && count(v, 'done') >= THIRD })
    await l.reopen()
    const [opened, left] = [l.view(), l.site().length]
    // Nothing by itself: it stands, and nothing comes in while one looks.
    await new Promise(r => setTimeout(r, 1500))
    const still = l.site().length === left && opened?.phase !== 'running'
    if (l.view()?.stop?.kind === 'unknown') return run(false, l, { left, opened: opened?.phase })
    const end = await toTheEnd(l)
    return run(still && left < rows && end?.phase === 'finished' && eachOnce(l, rows), l, { left, opened: opened?.phase, still })
  },
  '13': async (l, rows) => {
    l.cutAt(THIRD, true)
    await l.start()
    const v = await l.drive()
    const at = l.site().length
    if (v?.stop?.kind !== 'unknown') return run(false, l, { at })
    await l.act({ do: 'answer', row: v.stop.row, was: true })
    const end = await toTheEnd(l)
    return run(at === THIRD && end?.phase === 'finished' && eachOnce(l, rows), l, { at })
  },
  '14': async (l, rows) => {
    l.cutAt(THIRD, false)
    await l.start()
    const v = await l.drive()
    const at = l.site().length
    if (v?.stop?.kind !== 'unknown') return run(false, l, { at })
    const presses = l.presses()
    await l.act({ do: 'answer', row: v.stop.row, was: false })
    const end = await toTheEnd(l)
    return run(at === THIRD - 1 && end?.phase === 'finished' && eachOnce(l, rows) && l.presses() === presses + 1, l, { at })
  },
  '15': async (l, rows) => {
    l.signOutAfter(THIRD)
    await l.start()
    const v = await l.drive()
    const at = l.site().length
    if (v?.stop?.kind !== 'login') return run(false, l, { at })
    l.signIn('same')
    await l.act({ do: 'go-on' })
    const end = await l.drive()
    return run(at === THIRD && end?.phase === 'finished' && eachOnce(l, rows) && l.presses() === 3, l, { at })
  },
  '16': async (l) => {
    l.signOutAfter(THIRD)
    await l.start()
    const v = await l.drive()
    if (v?.stop?.kind !== 'login') return run(false, l)
    l.signIn('other')
    await l.act({ do: 'go-on' })
    const end = await l.drive()
    return run(end?.phase === 'stopped' && end.stop?.kind === 'could-not' && end.stop.account === true && l.site().length === THIRD, l)
  },
}

/** The list whole (stages 2, 5a, 7 and 10): entered once, asked for again on the same PC, then on another one. */
export async function throughAndAgain(l: SampleList, table: { rows: number; respelled: number }, otherPc: boolean): Promise<Record<string, StageRun>> {
  let shown = 0
  let respelled = 0
  await l.start()
  const end = await l.drive({ first: (v) => { shown ||= v.table.rows.length; respelled ||= v.respelled?.length ?? 0 } })
  const through = run(end?.phase === 'finished' && eachOnce(l, table.rows) && l.presses() === 3, l)
  const out: Record<string, StageRun> = {
    '2': { ok: shown === table.rows, saw: `${shown}行` },
    '5a': { ok: through.ok && respelled === table.respelled, saw: `${respelled}列` },
    '7': through,
  }
  await l.start()
  await l.drive()
  out['10a'] = run(through.ok && eachOnce(l, table.rows), l)
  if (!otherPc) return out
  await l.reopen('another-pc')
  await l.start()
  await l.drive()
  return { ...out, '10b': run(through.ok && eachOnce(l, table.rows), l) }
}
