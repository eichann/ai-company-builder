/**
 * Whether what the server holds of a step's works on a site bears a reported result out (`on_result`; plugin-steps.ts
 * `resultMove`). Pure: every work here is marked for the same record and step (`browser_frame_run_steps`), whoever did it.
 */
import type { BrowserResult } from '../../../shared/core/browser-result'
import type { FrameRunStepWork } from '../../ports/browser-frames'

type Write = FrameRunStepWork['writes'][number]
/** In: done, read back, or the person said it was. */
const isIn = (w: Write) => w.state === 'done' || w.state === 'verified' || w.confirmed === 'done'
/** Known not to be in. */
const isOut = (w: Write) => !isIn(w) && (w.state === 'refused' || w.state === 'not_sent' || w.confirmed === 'not_done')
const sameItem = (a: FrameRunStepWork, b: FrameRunStepWork) => a.list?.id === b.list?.id && a.list?.row === b.list?.row
/** It ended before anything left, for a reason that says nothing of the site: tried again, it is no second answer. */
const cameToNothing = (w: FrameRunStepWork) => w.writes.length === 0 && (w.result === 'failed' || w.result === 'person')

/**
 * `works`: every marked work of the record and step; `inDoubt`: works with a write nobody knows the end of. Two works of one
 * wait that came to different results, or one still going, are a person's to look at.
 */
export function siteResultBearsOut(works: readonly FrameRunStepWork[], work: FrameRunStepWork, r: BrowserResult, inDoubt: ReadonlySet<string>): boolean {
  if (works.some(w => inDoubt.has(w.runId))) return false
  const now = works.filter(w => w.arrival === work.arrival)
  if (now.some(w => !w.ended)) return false
  const others = now.filter(w => w.runId !== work.runId && (work.list === null || w.list?.id !== work.list.id))
  // Sure of what it did, a work goes on from tries that were stopped, turned down or not known: what they sent is judged by
  // its writes below. One that says it was there before, or not there at all, says otherwise of the very thing.
  const otherwise = (w: FrameRunStepWork) => r.result === 'done' ? w.result === 'already' || w.result === 'absent' || w.result === 'other' : !cameToNothing(w)
  if (others.some(w => w.result !== null && w.result !== r.result && otherwise(w))) return false
  // One row's work never speaks for its list: the result is the whole list's, with every row counted.
  if (work.list !== null && !r.counts) return false
  if (r.result !== 'done') return true
  const writes = now.flatMap(of => of.writes.map(w => ({ of, w })))
  // What did not go in, and never did since for that very item, on that account.
  const left = writes.some((x, i) => isOut(x.w) && !writes.slice(i + 1).some(y => isIn(y.w) && sameItem(x.of, y.of) && y.w.target === x.w.target && y.w.account === x.w.account))
  if (left) return false
  if (r.counts && (r.counts.total === 0 || r.counts.done !== r.counts.total)) return false
  if (work.list === null) return work.writes.some(isIn)
  const rows = new Set(now.filter(w => w.list?.id === work.list?.id && w.writes.some(isIn)).map(w => w.list?.row))
  return rows.size === r.counts?.total
}

export function siteWorksBearOut(works: readonly FrameRunStepWork[], work: FrameRunStepWork, r: BrowserResult, inDoubt: ReadonlySet<string>): boolean {
  if (!siteResultBearsOut(works, work, r, inDoubt)) return false
  if (r.result !== 'done') return true
  const now = works.filter(w => w.arrival === work.arrival)
  // A list that did not come through, and then other work done: the rest of the list may still be to do.
  const throughs = new Set(now.flatMap(w => (w.list && w.result === 'done' ? [w.list.id] : [])))
  if (work.list !== null) throughs.add(work.list.id)
  return now.every(w => w.list === null || throughs.has(w.list.id))
}
