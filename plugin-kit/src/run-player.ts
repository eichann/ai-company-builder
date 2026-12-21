/**
 * The run player: plays a script of run events (shared/core/run-events.ts) the way the real run engine will send them,
 * with no AI and no server — for the kit's fake bridge (preview, test-ui) and the one-file demo.
 *
 * - A run is the person's who started it (design 2-1): only they see, answer or stop it. One run per record and step
 *   at a time; the same request again answers the same run, whenever it comes.
 * - Its events come out one by one, each after its pause (time is the host's `now`, so a test steps it by hand).
 *   Nothing is pushed: whoever reads (`runs.events`, the demo's host) gets what is due by then, like the real
 *   engine's polled list.
 * - At an `ask` it stops until it is answered once (a late or second answer is refused); the answer picks the
 *   script's branch (`then.<choice id>`, or `then.text` for words), then the rest goes on. A sealed run's question is
 *   not the screen's to answer (it never saw it): only the core's (`answer(…, { from: 'core' })`).
 * - At a `confirm` it stops until the host's sheet settles it (`settle`: sent / approved as the action says, or the
 *   draft discarded) — never by the screen: `ui.confirm` only asks the host to show the sheet.
 * - Stopping keeps the open wait and lets nothing more out (going on is the core's, not the screen's).
 * - An `act` item changes the sample company as the AI would (an action whose `who` has `ai`). When it cannot, or
 *   throws, the run fails with the reason, as a real one would.
 * - A run with no end in its script finishes when its events run out.
 */
import { parseRunEvent, runEventForScreen, runEventKindSpec, RUN_EVENTS_VERSION, CONFIRM_ACTIONS, type RunEvent } from './contract'

/** What the script says, without the envelope (seq, at, runId: the player's). */
export type ScriptedEvent = { kind: string } & Record<string, unknown>

/** A recorded AI change to the sample company: `record` absent = the run's own record. */
export interface ScriptedAct { record?: string; action: string; args?: Record<string, string | number | boolean>; note?: string }

/** The core's sheet in the demo: what the person sees before they press (never the screen's to draw). */
export interface SheetContent { to: string; subject?: string; body: string; attachments?: string[] }

export type ScriptItem =
  | { pause: number; event: ScriptedEvent; branches?: Record<string, ScriptItem[]>; sheet?: SheetContent }
  | { pause: number; act: ScriptedAct }
  /** Demo only: a document of the script's `world:` file is made for the run's record (demo/assumed-ops.ts). */
  | { pause: number; make: string }

export interface RunScript {
  /** The step's name (a step of the plugin: `steps.<name>` in plugin.yaml). */
  step: string
  label: string
  /** The run reads a mail thread: a screen gets only the sealed kinds and fields (design 5-3). */
  sealed?: boolean
  items: ScriptItem[]
}

export type RunState = 'running' | 'waiting' | 'stopped' | 'ended'

/** `by`: the person whose run it is — the sheet is theirs to see and press. */
export interface SheetRequest { runId: string; by: string; waitId: string; action: 'send' | 'approve'; title: string; sheet: SheetContent | null }

export interface RunPlayerHost {
  now(): number
  /** Apply an act to the sample company as the AI on `by`'s PC (the run's owner); a sentence when it could not. */
  act(recordId: string, act: ScriptedAct, by: string): Promise<string | null> | string | null
  /** Make a document for the run's record; a sentence when it could not. */
  make?(recordId: string, document: string): string | null
  /** The time on the events (default: the host's `now`; the demo's own clock tells its story's time). */
  stamp?(): string
  /** A confirm was put up: the core opens its sheet (auto, design decision #4) or when the screen asks (`ui.confirm`). */
  openSheet?(request: SheetRequest): void
}

interface Run {
  runId: string
  recordId: string
  step: string
  label: string
  /** The person who started it: the only one who sees and moves it. */
  by: string
  queue: ScriptItem[]
  /** When the head of the queue is due (ms, host time). */
  dueAt: number
  events: RunEvent[]
  open: { kind: 'ask' | 'confirm'; waitId: string; branches?: Record<string, ScriptItem[]>; sheet: SheetContent | null; action: 'send' | 'approve'; title: string } | null
  ended: boolean
  stopped: boolean
  sealed: boolean
  /** An `act` is being applied: nothing else comes out until it is done. */
  busy: boolean
  waitSeq: number
}

export type RunRefusal = { ok: false; code: 'NOT_FOUND' | 'NOT_WAITING' | 'BAD_ANSWER' | 'NO_SCRIPT' | 'TAKEN' | 'NOT_YOURS' }
const no = (code: RunRefusal['code']): RunRefusal => ({ ok: false, code })
/** The most a reader gets in one answer (RUN_OPS): it asks again from the last seq for the rest. */
export const EVENTS_PER_READ = 500
export const RUNS_PER_LIST = 50

export function createRunPlayer(scripts: readonly RunScript[], host: RunPlayerHost) {
  const byStep = new Map(scripts.map(s => [s.step, s]))
  const runs = new Map<string, Run>()
  /** Every accepted request (person, record, step, request id) → its run, for good. */
  const requests = new Map<string, string>()
  let nextRun = 1
  const iso = () => host.stamp?.() ?? new Date(host.now()).toISOString()

  function emit(run: Run, e: ScriptedEvent) {
    const event = { ...e, seq: run.events.length + 1, at: iso(), runId: run.runId }
    const parsed = parseRunEvent(event)
    // The script was read against the contract; an event that still does not fit is the player's bug, loudly.
    if (!parsed.ok) throw new Error(`run player: ${parsed.notYet ? `not yet: ${parsed.kind}` : parsed.problem}`)
    run.events.push(parsed.event)
    if (runEventKindSpec(e.kind)?.ends) { run.ended = true; run.open = null; run.queue = [] }
  }

  /** Let out what is due by now (stopping at a wait, an act in progress, a stop or the end). */
  async function pump(run: Run) {
    while (!run.ended && !run.stopped && !run.open && !run.busy) {
      const head = run.queue[0]
      if (!head) { emit(run, { kind: 'run_done' }); return }
      if (host.now() < run.dueAt) return
      run.queue.shift()
      if ('act' in head) {
        run.busy = true
        let problem: string | null
        try { problem = await host.act(head.act.record ?? run.recordId, head.act, run.by) } catch (e) { problem = (e as Error).message || 'うまくいきませんでした' } finally { run.busy = false }
        if (problem) { emit(run, { kind: 'run_failed', text: `AI の作業を記録に書けませんでした（${problem}）`.slice(0, 300) }); return }
        // The next pause counts from when the change was written, however long it took.
        run.dueAt = host.now() + (run.queue[0]?.pause ?? 0)
        continue
      }
      if ('make' in head) {
        const problem = host.make ? host.make(run.recordId, head.make) : null
        if (problem) { emit(run, { kind: 'run_failed', text: problem.slice(0, 300) }); return }
        run.dueAt = host.now() + (run.queue[0]?.pause ?? 0)
        continue
      }
      // Pauses add up from when the last one was due, so reading late lets out everything due by now, in order.
      run.dueAt += run.queue[0]?.pause ?? 0
      const spec = runEventKindSpec(head.event.kind)
      if (!spec?.opens) { emit(run, head.event); continue }
      const waitId = `w${++run.waitSeq}`
      emit(run, { ...head.event, waitId })
      run.open = {
        kind: spec.opens, waitId, branches: head.branches, sheet: head.sheet ?? null,
        action: head.event.action === 'approve' ? 'approve' : 'send', title: typeof head.event.title === 'string' ? head.event.title : '',
      }
      // Last: the host may settle it at once (and so resume the run).
      if (spec.opens === 'confirm') openSheet(run)
    }
  }

  function openSheet(run: Run): boolean {
    const o = run.open
    if (!o || o.kind !== 'confirm' || !host.openSheet) return false
    host.openSheet({ runId: run.runId, by: run.by, waitId: o.waitId, action: o.action, title: o.title, sheet: o.sheet })
    return true
  }

  /** After a wait closed: its branch (when the script has one), then the rest. */
  function resume(run: Run, branch: ScriptItem[] | undefined) {
    run.open = null
    run.queue = [...(branch ?? []), ...run.queue]
    run.dueAt = host.now() + (run.queue[0]?.pause ?? 0)
  }

  const stateOf = (run: Run): RunState => (run.ended ? 'ended' : run.stopped ? 'stopped' : run.open ? 'waiting' : 'running')
  /** The run, if it is `by`'s (the core's own calls pass null). */
  const mine = (runId: string, by: string | null): Run | RunRefusal => {
    const run = runs.get(runId)
    if (!run) return no('NOT_FOUND')
    return by !== null && run.by !== by ? no('NOT_YOURS') : run
  }

  return {
    /** Whether the script has a run for this step. */
    has: (step: string) => byStep.has(step),
    /** The run an accepted request made, whatever happened since (the same request always answers it). */
    requested: (by: string, recordId: string, step: string, requestId: string) => requests.get([by, recordId, step, requestId].join('\n')) ?? null,
    async start(recordId: string, step: string, requestId: string, by: string): Promise<{ ok: true; runId: string; reused?: true } | RunRefusal> {
      const script = byStep.get(step)
      if (!script) return no('NO_SCRIPT')
      const key = [by, recordId, step, requestId].join('\n')
      const asked = requests.get(key)
      if (asked) return { ok: true, runId: asked, reused: true }
      // One run per record and step at a time: the person's own going run answers; someone else's refuses.
      const going = [...runs.values()].find(r => r.recordId === recordId && r.step === step && !r.ended)
      if (going) {
        if (going.by !== by) return no('TAKEN')
        requests.set(key, going.runId)
        return { ok: true, runId: going.runId, reused: true }
      }
      const run: Run = {
        runId: `run-${String(nextRun++).padStart(4, '0')}`, recordId, step, label: script.label, by,
        queue: [...script.items], dueAt: 0, events: [], open: null, ended: false, stopped: false, sealed: script.sealed === true, busy: false, waitSeq: 0,
      }
      runs.set(run.runId, run)
      requests.set(key, run.runId)
      emit(run, { kind: 'run_started', record: { id: recordId }, step: { name: step, label: script.label } })
      run.dueAt = host.now() + (run.queue[0]?.pause ?? 0)
      return { ok: true, runId: run.runId }
    },
    /** `by`'s runs of the record, newest first. */
    list(recordId: string, by: string) {
      return [...runs.values()].filter(r => r.recordId === recordId && r.by === by).reverse().slice(0, RUNS_PER_LIST)
        .map(r => ({ runId: r.runId, step: r.step, state: stateOf(r) }))
    },
    /** The run's events after `after`, as a screen of `version` gets them (or the person's core app: `reader: 'core'`). */
    async events(runId: string, by: string | null, after: number, version: number = RUN_EVENTS_VERSION, reader: 'screen' | 'core' = 'screen') {
      const run = mine(runId, by)
      if ('ok' in run) return run
      await pump(run)
      // What this reader may have first, then the limit: hidden events never use up an answer.
      const events = run.events.filter(e => e.seq > after).flatMap(e => {
        if (reader === 'core') return runEventKindSpec(e.kind)!.since <= version ? [e] : []
        const seen = runEventForScreen(e, { version, sealed: run.sealed })
        return seen ? [seen] : []
      }).slice(0, EVENTS_PER_READ)
      return { ok: true as const, events, state: stateOf(run) }
    },
    async answer(runId: string, waitId: string, answer: { choice?: string; text?: string }, opts: { by: string | null; from: 'screen' | 'core' }): Promise<{ ok: true } | RunRefusal> {
      const run = mine(runId, opts.by)
      if ('ok' in run) return run
      await pump(run)
      // Only the open ask; a sealed run's question only from the core (the screen never saw it).
      if (run.stopped || !run.open || run.open.kind !== 'ask' || run.open.waitId !== waitId || (run.sealed && opts.from === 'screen')) return no('NOT_WAITING')
      const ask = [...run.events].reverse().find(e => e.kind === 'ask' && e.waitId === waitId)
      if (!ask || ask.kind !== 'ask') return no('NOT_WAITING')
      const text = typeof answer.text === 'string' ? answer.text.trim() : ''
      const byChoice = answer.choice !== undefined && answer.text === undefined && ask.choices.some(c => c.id === answer.choice)
      const byText = answer.choice === undefined && ask.freeText && text !== ''
      if (!byChoice && !byText) return no('BAD_ANSWER')
      const branches = run.open.branches
      emit(run, byChoice ? { kind: 'answered', waitId, choice: answer.choice } : { kind: 'answered', waitId, text: text.slice(0, 2000) })
      resume(run, byChoice ? branches?.[answer.choice!] : branches?.text)
      return { ok: true }
    },
    /** The host's sheet settled the open confirm: done as its action says (sent / approved), or the draft discarded. */
    async settle(runId: string, waitId: string, outcome: 'sent' | 'approved' | 'discarded'): Promise<{ ok: true } | RunRefusal> {
      const run = runs.get(runId)
      if (!run) return no('NOT_FOUND')
      if (!run.open || run.open.kind !== 'confirm' || run.open.waitId !== waitId) return no('NOT_WAITING')
      if (outcome !== 'discarded' && outcome !== CONFIRM_ACTIONS[run.open.action].outcome) return no('BAD_ANSWER')
      const branches = run.open.branches
      emit(run, outcome === 'discarded' ? { kind: 'cancelled', waitId, reason: 'discarded' } : { kind: 'confirmed', waitId, outcome })
      resume(run, branches?.[outcome])
      return { ok: true }
    },
    /** The screen asks the core to show the sheet again for the open confirm (`ui.confirm`): whether it opened. */
    confirm(runId: string, waitId: string, by: string): { ok: true; opened: boolean } | RunRefusal {
      const run = mine(runId, by)
      if ('ok' in run) return run
      if (!run.open || run.open.kind !== 'confirm' || run.open.waitId !== waitId) return { ok: true, opened: false }
      return { ok: true, opened: openSheet(run) }
    },
    stop(runId: string, by: string): { ok: true; stopped: boolean } | RunRefusal {
      const run = mine(runId, by)
      if ('ok' in run) return run
      if (run.ended || run.stopped) return { ok: true, stopped: run.stopped }
      // An open wait stays open (a confirm still waits for the sheet); nothing else comes out.
      run.stopped = true
      emit(run, { kind: 'run_stopped' })
      return { ok: true, stopped: true }
    },
    /** The person goes on with a stopped run — from the core only (never the screen's). An open wait stays open. */
    resume(runId: string): { ok: true } | RunRefusal {
      const run = runs.get(runId)
      if (!run) return no('NOT_FOUND')
      if (!run.stopped || run.ended) return no('NOT_WAITING')
      run.stopped = false
      emit(run, { kind: 'run_resumed' })
      run.dueAt = host.now() + (run.queue[0]?.pause ?? 0)
      return { ok: true }
    },
    /** Let every run out up to now (the demo's host calls it on a timer, so a confirm's sheet opens without a reader). */
    async pump() { for (const run of runs.values()) await pump(run) },
    /** Every run's full record (the host's view, for the demo and the tests). */
    all: () => [...runs.values()].map(r => ({ runId: r.runId, recordId: r.recordId, step: r.step, by: r.by, state: stateOf(r), events: [...r.events] })),
  }
}

export type RunPlayer = ReturnType<typeof createRunPlayer>
