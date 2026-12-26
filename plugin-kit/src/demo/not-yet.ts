/**
 * What a demo plays that today's app does not do yet, so an FDE does not promise it to a client.
 *
 * The lists are the app's own (client/shared/run-events-sent.ts, held to what the app writes by its type and a test), never
 * one kept here: what the app starts to send loses its mark by itself. Two things are seen: an event of a kind the app does
 * not send, and anything of the AI's after a send (the app asks for the send only when the AI's turn is over).
 * Pure: the page marks the step it plays (client/tests/plugin-demo), Node says it for `check`.
 */
import { APP_KINDS_AFTER_CONFIRM, APP_RUN_EVENT_KINDS } from '../contract'
import type { RunScript, ScriptItem } from '../run-player'
import type { DemoStep } from './script'

/** The guide's mark, for the client. */
export const NOT_YET_MARK = 'これから使えるようになります'

/** What each kind is, for the FDE; a kind without a word is said by its name. */
const KIND_WORDS: Record<string, string> = {
  said_ai: 'AI の一言（said_ai）', show: 'AI が画面に出す物（show）', milestone: '区切りの見出し（milestone）', deliverable: 'できた物の知らせ（deliverable）',
}
export const AFTER_SEND = '送った後に AI が続きを進めること'

const sent = (kind: string) => (APP_RUN_EVENT_KINDS as readonly string[]).includes(kind)
/** One event of a run: what the app does not do of it yet, or null. `afterSend`: a confirm of this run closed before it. */
export function notYet(kind: string, afterSend: boolean): string | null {
  if (!sent(kind)) return KIND_WORDS[kind] ?? kind
  return afterSend && !(APP_KINDS_AFTER_CONFIRM as readonly string[]).includes(kind) ? AFTER_SEND : null
}

/**
 * The steps' marks as the demo plays: what a press lets out belongs to the step it was made in, however long it takes.
 * `known`: from the export's trial, so a step has its mark from when it is entered, not only once its press was made.
 */
export function createNotYetMarks(known: readonly string[][] = []) {
  const runs = new Map<string, { read: number; acts: number; step: number; sentAt: number | null }>()
  const marks = new Map(known.map((what, step) => [step, new Set(what)]))
  const mark = (step: number, what: string): boolean => {
    const of = marks.get(step) ?? new Set<string>()
    marks.set(step, of)
    return !of.has(what) && !!of.add(what)
  }
  return {
    /** Every run's full record so far, while the guide is at `step`; true when a mark was added. */
    saw(all: ReadonlyArray<{ runId: string; events: ReadonlyArray<{ kind: string }>; acts?: readonly number[] }>, step: number): boolean {
      let added = false
      for (const { runId, events, acts = [] } of all) {
        const at = runs.get(runId) ?? { read: 0, acts: 0, step, sentAt: null }
        runs.set(runId, at)
        events.slice(at.read).forEach(({ kind }, i) => {
          if (kind === 'answered' || kind === 'confirmed' || kind === 'cancelled') at.step = step
          const what = notYet(kind, at.sentAt !== null)
          if (kind === 'confirmed' || kind === 'cancelled') at.sentAt ??= at.read + i + 1
          if (what !== null) added = mark(at.step, what) || added
        })
        // A change to a record leaves no event: after a send, it is the AI going on too.
        for (const before of acts.slice(at.acts)) if (at.sentAt !== null && before >= at.sentAt) added = mark(at.step, AFTER_SEND) || added
        at.read = events.length
        at.acts = acts.length
      }
      return added
    },
    of: (step: number): string[] => [...marks.get(step) ?? []],
  }
}

export interface NotYetAt { run: string; what: string[]; steps: number[] }

/**
 * The same, read from the script without playing it (`check`): each run's stretches between a person's answers, and the
 * steps whose `then` (what their press brings) names a text of that stretch. A stretch no step names has no number (the export's trial has).
 */
export function notYetInScript(runs: readonly RunScript[], steps: readonly DemoStep[]): NotYetAt[] {
  const out: NotYetAt[] = []
  for (const run of runs) {
    const walk = (items: readonly ScriptItem[], afterSend: boolean) => {
      let what = new Set<string>()
      let texts = ''
      let after = afterSend
      const close = () => {
        if (what.size > 0) {
          const at = steps.flatMap((s, i) => (!s.already && s.press && s.then.some(c => texts.includes(c.text)) ? [i + 1] : []))
          const waived = at.length === 0 && steps.some(s => s.already && s.press && s.then.some(c => texts.includes(c.text)))
          if (!waived) out.push({ run: run.step, what: [...what], steps: at })
        }
        what = new Set(); texts = ''
      }
      for (const item of items) {
        if (!('event' in item)) { if (after) what.add(AFTER_SEND); continue }
        const n = notYet(item.event.kind, after)
        if (n) what.add(n)
        // As the screen has it: a text broken over lines in the file is one there, and JSON's own quotes are not in it.
        texts += `\n${textsOf(item.event).join('\n')}`
        if (item.event.kind !== 'ask' && item.event.kind !== 'confirm') continue
        close()
        if (item.event.kind === 'confirm') after = true
        for (const branch of Object.values(item.branches ?? {})) walk(branch, after)
      }
      close()
    }
    walk(run.items, false)
  }
  return out
}

function textsOf(v: unknown): string[] {
  if (typeof v === 'string') return [v]
  return typeof v === 'object' && v !== null ? Object.values(v).flatMap(textsOf) : []
}
