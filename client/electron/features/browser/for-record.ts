// Site work done for the record of a business step (`on_result`): which record a work is for goes with its start, the server
// marks the run for it or not, and after the end the app tells how it ended; the server alone decides whether the record
// moves (server/src/services/plugins/plugin-steps.ts `resultMove`).
//
// What always holds:
// - only the work whose request named a record names one to the server; no other work of the consultation does;
// - the result is the app's own reading of the end (browser-result-of.ts): `done` is never the AI's word. That a thing is not
//   there (`absent`) is what the operator AI said it saw; the server holds it against the writes, and it leads to a person;
// - it is told after the end was, and again while the server has not answered or not heard the end (pending-ends.ts: this
//   app run's memory, until the run's own time, gone at sign-out). Never told: the record waits for the person.
// - a row of a list tells nothing: the whole list does once it is through (one stood still may still go on).
//
// To take it out: this file, client/shared/browser-for-record.ts, `for_record` of the tool, and what names `forRecord`.
import type { BrowserResult } from '../../../../shared/core/browser-result'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import { FOR_RECORD_WORDS as W, markedFor, moveOf, type ForRecord, type RecordLine } from '../../../shared/browser-for-record'
import type { WorkAnswered } from '../../../shared/browser-frame-writes'
import type { ListRun } from '../../../shared/browser-list-run'
import { listResult, writeResult, type WriteEnded } from '../../../shared/browser-result-of'
import type { WorkOutcome, WorkWrite } from '../../../shared/browser-work-outcome'
import type { BrowserFramesApi, BrowserLinesAnswer } from './lines-api'
import type { ListOwner } from './list-store'
import { sendEnd, type PendingEnds } from './pending-ends'
import type { BrowserWorkInput } from './work'

type Start = Parameters<BrowserFramesApi['frameStart']>[1]
type ForStep = { record: string; list?: { id: string; row: number } }

/** What a work asks of the record it is for; `work.ts` and `list-work.ts` hold nothing else of it. */
export interface RunForRecord {
  /** The record named: a stopped card's answer goes on only for the same one. */
  record: string
  /** The run's start with the record named; once more without it where this server does not know the name (nothing began). */
  start(body: Start, send: (body: Start) => Promise<BrowserLinesAnswer>): Promise<BrowserLinesAnswer>
  /** The card's line as it stands now. */
  line(): RecordLine
  /** `counts`: what was decided to go this time, and what may at most. */
  ended(outcome: WorkOutcome<WorkWrite>, counts: Pick<WriteEnded, 'decided' | 'approved'>): void
}

/** The frames run as its start answered: what the result is told of. */
interface Marked { runId: string; until: number }

export interface ForRecordDeps {
  api: Pick<BrowserFramesApi, 'stepResult'>
  pendingEnds?: PendingEnds
  userId(): string | null
  now?: () => number
}

/** How long after the end a card goes on reading whether the record moved; the telling itself goes on until the run's time. */
export const TELLING_SHOWN_MS = 2 * 60_000

/** Not known to this server: refused as a request of no form it has, before anything began. */
const NOT_KNOWN = 'BROWSER_FRAME_BAD_REQUEST'

export function createForRecord(deps: ForRecordDeps) {
  const now = deps.now ?? Date.now
  /** The lists of this app run that are for a record, by card: the run the list's end is told of, and how the record stands. */
  const lists = new Map<string, Standing>()

  /** `run`: the marked run; `at`: when its end began to be told. */
  interface Standing { stands: ForRecord; run: Marked | null; at: number }
  const lineOf = ({ stands, at }: Standing): RecordLine =>
    stands.is !== 'telling' ? { line: W.line(stands) } : now() - at < TELLING_SHOWN_MS ? { line: W.line(stands), checking: true } : { line: W.line({ ...stands, is: 'untold' }) }

  /** `heard`: only what a run that began says of its mark; a start refused or not answered leaves what was known. */
  function runFor(forStep: ForStep, heard: (stands: ForRecord, run: Marked | null) => void) {
    return async (body: Start, send: (body: Start) => Promise<BrowserLinesAnswer>): Promise<BrowserLinesAnswer> => {
      const named = await send({ ...body, forStep } as Start)
      const got = named.kind === 'refused' && named.code === NOT_KNOWN ? await send(body) : named
      if (got.kind !== 'ok') return got
      const run = got.value as { runId?: unknown; expiresAt?: unknown } | null
      const marked = markedFor(run, forStep.record)
      const until = Date.parse(String(run?.expiresAt))
      if (marked && typeof run?.runId === 'string') heard(marked, { runId: run.runId, until: Number.isFinite(until) ? until : now() })
      else heard({ is: 'unmarked' }, null)
      return got
    }
  }

  /** Tell the end of a marked run; `heard` once the server said how the record stands. */
  async function tell(of: { userId: string; companyId: string; conversationId: string; title: string }, run: Marked, result: BrowserResult, heard: (stands: ForRecord) => void): Promise<void> {
    const send = async (): Promise<BrowserLinesAnswer> => {
      const a = await deps.api.stepResult(of.companyId, { conversationId: of.conversationId, runId: run.runId, result })
      // The end of the run is still on its way there: as good as no answer.
      if (a.kind === 'ok' && (a.value as { notEnded?: unknown } | null)?.notEnded === true) return { kind: 'no-answer' }
      const move = a.kind === 'ok' ? moveOf(a.value) : a.kind === 'refused' ? null : undefined
      if (move !== undefined) heard(move?.moved ? { is: 'moved', title: of.title, action: move.action } : { is: 'stays', title: of.title })
      return a
    }
    // Its own name beside the run's end: neither takes the other's place.
    await sendEnd(deps.pendingEnds, { runId: `${run.runId}#result`, userId: of.userId, companyId: of.companyId, until: run.until }, send)
  }

  return {
    /** The write task for one record: asked with `record`, its words say what became of it. Without one: the task as it is. */
    work: (work: (input: BrowserWorkInput) => Promise<WorkAnswered>) => async ({ record = null, ...input }: BrowserWorkInput & { record?: string | null }): Promise<WorkAnswered> => {
      const userId = deps.userId()
      const { companyId, conversationId } = input
      if (record === null || input.trial || !userId) return work(input)
      const of: Standing = { stands: { is: 'unmarked' }, run: null, at: 0 }
      let result: BrowserResult | null = null
      const start = conversationId === null || !RECORD_ID_RE.test(record) ? undefined : runFor({ record }, (stands, run) => { Object.assign(of, { stands, run }) })
      const got = await work({ ...input, forRecord: {
        record,
        start: (body, send) => (start ? start(body, send) : send(body)),
        line: () => lineOf(of),
        ended: (outcome, counts) => {
          result = writeResult({ outcome, ...counts })
          // Before the card shows the end, so that it goes on reading.
          if (of.stands.is === 'marked') Object.assign(of, { stands: { ...of.stands, is: 'telling' }, at: now() })
        },
      } })
      if (got.notStarted) return got
      if (of.stands.is === 'telling' && of.run && result && conversationId !== null && deps.userId() === userId) {
        await tell({ userId, companyId, conversationId, title: of.stands.title }, of.run, result, (stands) => { of.stands = stands })
      } else if (of.stands.is !== 'unmarked') of.stands = { is: 'stays', title: of.stands.title }
      const said = W.forAi(of.stands)
      const words = `${got.words}\n${said}`
      return got.again !== undefined || got.onward === undefined ? { ...got, words } : { ...got, words, onward: `${got.onward}\n${said}` }
    },

    /** One row's run of a list for `record`; undefined: the list is for none. */
    row(owner: ListOwner, record: string | undefined, row: number): RunForRecord | undefined {
      if (record === undefined) return undefined
      return {
        record,
        start: runFor({ record, list: { id: owner.cardId, row } }, (stands, run) => {
          // Anew: a late answer about the end before this row says nothing of it.
          lists.set(owner.cardId, { run, stands, at: 0 })
        }),
        line: () => ({ line: '' }), ended: () => {},
      }
    },
    /** The line on a list's card, or undefined: the list is for no record. One that can tell no result says so. */
    lineOfList(cardId: string, record: string | undefined, run: Pick<ListRun, 'phase' | 'ended'>): RecordLine | undefined {
      if (record === undefined) return undefined
      const l = lists.get(cardId)
      if (!l) return { line: run.phase === 'finished' ? W.listOver : W.listAgain }
      if (run.ended && l.stands.is !== 'moved') return { line: W.listTakenOver }
      // Its last row is in and its end is about to be told: the card must not stop reading in between.
      return l.stands.is === 'marked' && run.phase === 'finished' ? { ...lineOf(l), checking: true } : lineOf(l)
    },
    /** The list stands still or is through: told only once it is through, of its last row's run; never of one another list took over. */
    async listEnded(owner: ListOwner, { task, run }: { task: { conversationId: string | null; record?: string }; run: ListRun }): Promise<void> {
      const l = lists.get(owner.cardId)
      if (!l?.run || l.stands.is === 'unmarked' || l.stands.is === 'moved' || run.phase !== 'finished' || run.ended || task.record === undefined || task.conversationId === null || deps.userId() !== owner.userId) return
      const result = listResult(run)
      const { run: marked, stands: { title } } = l
      if (!result) { l.stands = { is: 'stays', title }; return }
      Object.assign(l, { stands: { is: 'telling', title }, at: now() })
      await tell({ userId: owner.userId, companyId: owner.companyId, conversationId: task.conversationId, title }, marked, result, (stands) => { l.stands = stands })
    },
    /** Sign-out: nothing of the previous account stays. */
    clear(): void { lists.clear() },
  }
}
export type BrowserForRecord = ReturnType<typeof createForRecord>
