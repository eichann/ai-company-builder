/**
 * The consult channel: the kit's stand-in for ACB's own consultation (とまり, the consultation panel) as a plugin screen
 * meets it (run-event contract version 2, shared/core/run-events.ts). Owner 12/21: consulting the AI is ACB's chat,
 * never a panel the plugin draws — the screen only
 * - tells ACB what it shows now (`screen.context`: the record, handed field names, selected records; never values), and
 * - receives the consult AI's tool results (`consult_show`, `consult_changed` through `consult.events`).
 * The question and the answer (`consult_asked`, `consult_answered`) are kept here for the core's panel and never go to
 * the screen. The demo host (client/tests/plugin-demo, the real chat with a scripted turn) writes into it; the fake bridge answers the screen from it.
 */
import { MARKS_SHAPE, parseRunEvent, readMarkInput, runEventForScreen, type RunEvent } from './contract'

export interface ScreenContext { recordId?: string; fields?: string[]; selected?: string[] }

export function createConsultChannel(host: { now(): number }) {
  /** The consult's full record (the core's view). */
  const events: RunEvent[] = []
  /** Whose consultation each event is of (by its place in `events`): a consult is its person's alone. */
  const owners: string[] = []
  /** Events up to here belong to a screen shown before: results are for the screen open now, never replayed. */
  let shownBefore = 0
  let context: ScreenContext | null = null
  const listeners: Array<(c: ScreenContext | null) => void> = []

  return {
    /** The screen's latest word about what it shows (the fake bridge checked it against what the plugin hands). */
    setContext(c: ScreenContext) { context = c; for (const l of listeners) l(c) },
    get context() { return context },
    onContext(l: (c: ScreenContext | null) => void) { listeners.push(l) },
    /** The core writes one consult event of `by` (asked, a tool's result, answered); the contract checks it. */
    emit(e: { kind: string } & Record<string, unknown>, by: string): RunEvent {
      const parsed = parseRunEvent({ ...e, seq: events.length + 1, at: new Date(host.now()).toISOString() })
      if (!parsed.ok) throw new Error(`consult channel: ${parsed.notYet ? `not yet: ${parsed.kind}` : parsed.problem}`)
      // The app hands a screen only its own marks on fields (client/shared/screen-events.ts `readScreenEvent`): any
      // other shape never reaches a screen there, so it is not made here either.
      if (parsed.event.kind === 'consult_show' && (parsed.event.shape !== MARKS_SHAPE || readMarkInput(parsed.event.data) === null)) {
        throw new Error(`consult channel: a consult_show is ${MARKS_SHAPE} with { recordId, fields, mark } only`)
      }
      events.push(parsed.event)
      owners.push(by)
      return parsed.event
    },
    /** What the open screen of `viewer`, reading `version`, gets after `after`: the tool results of their own consult only. */
    read(after: number, version: number, viewer: string): RunEvent[] {
      return events.filter((e, i) => e.seq > after && e.seq > shownBefore && owners[i] === viewer).flatMap(e => { const s = runEventForScreen(e, { version, sealed: false }); return s ? [s] : [] }).slice(0, 500)
    },
    all: () => [...events],
    /** Another screen (or the same one again) is opened: it starts with nothing shown and nothing told. */
    openScreen() { shownBefore = events.length; context = null },
  }
}

export type ConsultChannel = ReturnType<typeof createConsultChannel>
