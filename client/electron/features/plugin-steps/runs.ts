// A business plugin's screen follows the AI working on a person's step it started (design 「係 B：AI の動きを画面に」
// 12/22, run contract shared/core/run-events.ts). The run is the person's own consultation, started behind the shown
// one on this PC (features/chat/hidden-starts.ts); this file holds it for the screen:
//   runs.start   the door lets it start (the screen's own plugin's person step, a record it is handed, at its state)
//                → the consultation starts behind the shown one, bound to the step before its first turn
//   runs.list    the person's runs of the record held here, as far as the door still lists them
//   runs.events  what happened, as the contract's events (fixed words for the AI's tools, its question, the end)
//   runs.answer  the person's choice for the open question (the chat's own choice card is the same one question)
//   runs.stop    the person stops it
// Who may: the account that started it (the same sign-in), on its own plugin's screen, while the door still lets that
// screen see the record and lists the run as the person's (asked again before an answer or a stop, and at least every
// RECHECK_MS while events are read). The AI never answers its own question: an answer reaches it only through the
// open choice prompt, which a person's press closes (the chat's card, or `runs.answer` from the screen).
// What the screen reads: the tools' fixed words, never their input or output; the question and its choices are the
// AI's own words (the contract's `ask`), shown only to the run's person, and a step that reads mail is sealed (its
// question stays in the chat). An answer from the screen is the plugin's screen's: it reaches the AI as the chat
// card's would, and the consultation keeps it.
// Nothing of a call is logged but ids and codes.

import { randomUUID } from 'crypto'
import type { AgentInteraction, AgentInteractionResponse } from '../../../shared/agent-interaction'
import { CLAUDE_CHOICE_TOOL, CODEX_CHOICE_TOOL, type ChoiceAnswer } from '../../../shared/choice-prompt'
import { toolLineOf } from '../../../shared/tool-display'
import { BRIDGE_ERROR, type PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import { parseProcedurePin, pluginStepConsultationTitle, pluginStepPersonMessage, stepDeliverableFolder, type PluginStepProcedurePin } from '../../../shared/ai-turn-steps/plugin'
import { PLUGIN_BRIDGE_REFUSED } from '../../../../shared/types/plugin-bridge'
import { RUN_EVENTS_VERSION, RUN_OPS, parseRunOpArgs, runEventForScreen, type RunEvent, type RunOp } from '../../../../shared/core/run-events'
import { safeLog, logCode, logId, type SafeLog } from '../../app-log'
import type { HiddenStartOwner } from '../chat/hidden-starts'

export type RunState = 'running' | 'waiting' | 'stopped' | 'ended'
type Plugin = { id: string; version: string }
/** Who is signed in now: a run is theirs only while the same sign-in lasts. */
export interface RunAccount { userId: string; generation: number }

/** Fixed words a screen reads (never the AI's or a tool's content). */
export const RUN_WORDS = {
  done: '終わりました。くわしくは相談の画面で見られます',
  failed: 'うまくいきませんでした。相談の画面で、何が起きたか見られます',
  notStarted: '相談を始められませんでした。少し待ってから、もう一度ためしてください',
  closed: '相談が閉じられたので、止まりました',
  stopped: '止めました。続きは相談の画面で話せます',
  unanswered: '質問に答えがないまま終わったので、止めました。続きは相談の画面で話せます',
  askInChat: 'AI が相談の画面で質問しています。そちらで答えてください',
  noProcedure: 'この手順の手順書がまだこの PC にありません。同期してから、もう一度ためしてください',
  notWaiting: 'この質問には、もう答えられません',
  badAnswer: '答えは、選ぶもののどれか1つか、短い文です',
} as const

/** A question the screen shows: one question of one pick, at most this many choices (the contract's `ask` takes 8). */
const MAX_SCREEN_CHOICES = 8
/** A run's activity lines kept; its question, answer, stop and end are always kept (the contract answers up to 500 at once). */
const MAX_ACTIVITY = 400
const MAX_EVENTS_ANSWERED = 500
/** A turn's end is "done" only after this, so a failure the tab reports just after the turn ends is said instead. */
export const DONE_GRACE_MS = 3_000
/** Runs kept on this PC (the oldest ended ones go first). */
const MAX_RUNS = 30
/** Events are read every 2–3 s; the door is asked again at most this often for them (always before an answer or a stop). */
export const RECHECK_MS = 30_000
/** A consultation that never begins (no main window took it) fails after this. */
export const CLAIM_WAIT_MS = 20_000
const RETRY_AFTER_MS = 2_000
const CHOICE_TOOLS = new Set<string>([CLAUDE_CHOICE_TOOL, CODEX_CHOICE_TOOL])

interface Wait { waitId: string; labels: Map<string, string> }
interface Run {
  runId: string
  companyId: string
  account: RunAccount
  plugin: Plugin
  recordId: string
  step: string
  requestId: string
  sealed: boolean
  startId: string | null
  conversationId: string | null
  state: RunState
  events: RunEvent[]
  wait: Wait | null
  checkedAt: number
}

export interface PluginRunsDeps {
  /** One call to the server's door for the screen's plugin (the bridge's relay, with the session). */
  door: (companyId: string, plugin: Plugin, op: 'runs.start' | 'runs.list', args: Record<string, unknown>) => Promise<PluginBridgeAnswer>
  /** The pinned procedure's text on this PC (features/ai-turns/procedures.ts), or null. */
  readProcedure: (companyId: string, pin: PluginStepProcedurePin, file: string) => Promise<string | null>
  /** Bind the consultation to the step for good (`POST /me/plugin-steps/consultations`), before its first turn. */
  bind: (companyId: string, conversationId: string, step: { recordId: string; pluginId: string; step: string }) => Promise<boolean>
  /** Start a consultation behind the shown one (features/chat/hidden-starts.ts). */
  hidden: { start(owner: HiddenStartOwner): string | null; cancel(startId: string): void }
  /** Stop the consultation's running turn (its open questions are cancelled with it). */
  stopTurn: (conversationId: string) => void
  /** Close the consultation's open choice prompt with this answer, as a person's press on its card does; false when not taken. */
  answerChoices: (conversationId: string, answers: ChoiceAnswer[]) => boolean
  account: () => RunAccount | null
  now?: () => number
  newId?: () => string
  later?: (ms: number, fn: () => void) => void
  log?: Pick<SafeLog, 'warn' | 'info'>
}

const fail = (code: string, message: string): PluginBridgeAnswer => ({ ok: false, error: { code, message } })
const refused = (): PluginBridgeAnswer => fail(PLUGIN_BRIDGE_REFUSED.code, PLUGIN_BRIDGE_REFUSED.error)
const answer = (data: unknown): PluginBridgeAnswer => ({ ok: true, data })
const isRunOp = (op: string): op is RunOp => Object.prototype.hasOwnProperty.call(RUN_OPS, op) && RUN_OPS[op as RunOp].where === 'server'
/** A step that reads mail: the screen gets only the start, the end and stopping (the contract's sealed run). */
const readsMail = (roles: readonly unknown[]) => roles.some(r => typeof r === 'string' && r.startsWith('mail.'))

export function createPluginRuns(deps: PluginRunsDeps) {
  const now = deps.now ?? Date.now
  const newId = deps.newId ?? (() => randomUUID().replace(/-/g, ''))
  const later = deps.later ?? ((ms, fn) => { setTimeout(fn, ms).unref?.() })
  const log = deps.log ?? safeLog
  const runs = new Map<string, Run>()

  const sameAccount = (a: RunAccount, b: RunAccount | null) => b !== null && a.userId === b.userId && a.generation === b.generation
  const going = (run: Run) => run.state === 'running' || run.state === 'waiting'
  /** The run, when it is this sign-in's, this company's and this plugin's; else null (the one refusal). */
  const ownRun = (companyId: string, plugin: Plugin, runId: unknown): Run | null => {
    const run = typeof runId === 'string' ? runs.get(runId) : undefined
    return run && run.companyId === companyId && run.plugin.id === plugin.id && sameAccount(run.account, deps.account()) ? run : null
  }
  const byConversation = (conversationId: string | undefined): Run | null => {
    if (!conversationId) return null
    for (const run of runs.values()) if (run.conversationId === conversationId) return run
    return null
  }

  function write(run: Run, event: { kind: RunEvent['kind'] } & Record<string, unknown>): void {
    if (event.kind === 'activity' && run.events.filter(e => e.kind === 'activity').length >= MAX_ACTIVITY) return
    run.events.push({ ...event, seq: run.events.length + 1, at: new Date(now()).toISOString(), runId: run.runId } as RunEvent)
  }
  function end(run: Run, kind: 'run_done' | 'run_failed', text: string): void {
    if (run.state === 'ended') return
    run.state = 'ended'
    run.wait = null
    write(run, { kind, text })
  }
  function keepFew(): void {
    for (const [id, run] of runs) {
      if (runs.size <= MAX_RUNS) return
      if (!going(run)) runs.delete(id)
    }
  }

  /** The door still lets this screen see the record, and lists the run as the person's (once its consultation began). */
  async function stillSeen(run: Run, force: boolean): Promise<boolean> {
    if (!force && now() - run.checkedAt < RECHECK_MS) return true
    const r = await deps.door(run.companyId, run.plugin, 'runs.list', { recordId: run.recordId })
    const listed = r.ok ? (r.data as { runs?: Array<{ conversationId?: unknown }> } | null)?.runs : undefined
    const ok = Array.isArray(listed) && (run.conversationId === null || listed.some(x => x.conversationId === run.conversationId))
    if (ok) run.checkedAt = now()
    return ok
  }
  /** The run of the call, asked again of the door (forced, or when due): null is the one refusal. */
  async function seenRun(companyId: string, plugin: Plugin, runId: unknown, force: boolean): Promise<Run | null> {
    const run = ownRun(companyId, plugin, runId)
    if (!run || !(await stillSeen(run, force))) return null
    // Signed out or another account meanwhile.
    return ownRun(companyId, plugin, runId) === run ? run : null
  }

  async function start(companyId: string, plugin: Plugin, a: Record<string, unknown>): Promise<PluginBridgeAnswer> {
    const account = deps.account()
    if (!account) return refused()
    const recordId = a.recordId as string
    const step = a.step as string
    const requestId = a.requestId as string
    // The same press again, or this record's step still going: that run (decided before any await, so two presses
    // at once make one run).
    const mine = [...runs.values()].filter(r => r.companyId === companyId && r.plugin.id === plugin.id && sameAccount(r.account, account))
    const same = mine.find(r => r.requestId === requestId) ?? mine.find(r => r.recordId === recordId && r.step === step && going(r))
    if (same) return answer({ runId: same.runId, reused: true })
    const run: Run = {
      runId: newId(), companyId, account, plugin, recordId, step, requestId, sealed: true, startId: null, conversationId: null,
      state: 'running', events: [], wait: null, checkedAt: now(),
    }
    runs.set(run.runId, run)
    const forget = (r: PluginBridgeAnswer) => { runs.delete(run.runId); return r }

    const started = await deps.door(companyId, plugin, 'runs.start', { recordId, step, requestId })
    if (!started.ok) return forget(started)
    const data = started.data as { step?: { name?: unknown; label?: unknown; procedure?: unknown; connectorRoles?: unknown; deliverableFolder?: unknown }; pin?: unknown } | null
    const pin = parseProcedurePin(data?.pin)
    const s = data?.step
    if (!pin || !s || s.name !== step || typeof s.label !== 'string' || typeof s.procedure !== 'string' || !Array.isArray(s.connectorRoles)) return forget(refused())
    const label = s.label
    const text = await deps.readProcedure(companyId, pin, s.procedure).catch(() => null)
    if (text === null) return forget(fail(BRIDGE_ERROR.notAvailable, RUN_WORDS.noProcedure))
    if (!sameAccount(account, deps.account()) || runs.get(run.runId) !== run) return forget(refused())
    // Stopped from the screen while the door was asked: nothing is opened.
    if (run.state !== 'running') return answer({ runId: run.runId, reused: false })
    run.sealed = readsMail(s.connectorRoles)
    const message = pluginStepPersonMessage({ label, recordId, procedure: text, source: pin.source, deliverableFolder: stepDeliverableFolder({ step, label, deliverableFolder: s.deliverableFolder }) })
    write(run, { kind: 'run_started', record: { id: recordId }, step: { name: step, label: label.slice(0, 60) } })

    run.startId = deps.hidden.start({
      companyId,
      title: pluginStepConsultationTitle(label),
      topicRecordId: recordId,
      claim: async conversationId => {
        if (runs.get(run.runId) !== run || run.state !== 'running' || run.conversationId !== null) return null
        const bound = await deps.bind(companyId, conversationId, { recordId, pluginId: plugin.id, step }).catch(() => false)
        if (!bound) {
          log.warn('[plugin-runs] the consultation could not be bound to its step', { run: logId(run.runId) })
          end(run, 'run_failed', RUN_WORDS.notStarted)
          return null
        }
        // Stopped, ended or signed out while it was bound: nothing is sent.
        if (runs.get(run.runId) !== run || run.state !== 'running' || !sameAccount(run.account, deps.account())) return null
        run.conversationId = conversationId
        run.checkedAt = now()
        return message
      },
      status: status => { if (status.state === 'failed' && run.conversationId !== null) end(run, 'run_failed', RUN_WORDS.failed) },
      closed: () => { if (going(run)) end(run, 'run_failed', run.conversationId === null ? RUN_WORDS.notStarted : RUN_WORDS.closed) },
    })
    if (run.startId === null) end(run, 'run_failed', RUN_WORDS.notStarted)
    else {
      later(CLAIM_WAIT_MS, () => {
        if (run.conversationId !== null || run.state !== 'running') return
        if (run.startId) deps.hidden.cancel(run.startId)
        end(run, 'run_failed', RUN_WORDS.notStarted)
      })
    }
    keepFew()
    log.info('[plugin-runs] started', { run: logId(run.runId) })
    return answer({ runId: run.runId, reused: false })
  }

  async function list(companyId: string, plugin: Plugin, a: Record<string, unknown>): Promise<PluginBridgeAnswer> {
    const account = deps.account()
    if (!account) return refused()
    const r = await deps.door(companyId, plugin, 'runs.list', { recordId: a.recordId })
    if (!r.ok) return r
    const listed = (r.data as { runs?: Array<{ conversationId?: unknown }> } | null)?.runs
    if (!Array.isArray(listed) || !sameAccount(account, deps.account())) return refused()
    const bound = new Set(listed.map(x => x.conversationId).filter((x): x is string => typeof x === 'string'))
    const held = [...runs.values()]
      .filter(run => run.companyId === companyId && run.plugin.id === plugin.id && run.recordId === a.recordId && sameAccount(run.account, account)
        && (run.conversationId === null ? going(run) : bound.has(run.conversationId)))
      .reverse()
      .slice(0, 50)
    for (const run of held) run.checkedAt = now()
    return answer({ runs: held.map(run => ({ runId: run.runId, step: run.step, state: run.state })) })
  }

  async function events(companyId: string, plugin: Plugin, a: Record<string, unknown>): Promise<PluginBridgeAnswer> {
    const run = await seenRun(companyId, plugin, a.runId, false)
    if (!run) return refused()
    const version = Math.min(a.version as number, RUN_EVENTS_VERSION)
    const out = run.events.filter(e => e.seq > (a.after as number))
      .map(e => runEventForScreen(e, { version, sealed: run.sealed }))
      .filter((e): e is RunEvent => e !== null)
      .slice(0, MAX_EVENTS_ANSWERED)
    return answer({ events: out, state: run.state, retryAfterMs: RETRY_AFTER_MS })
  }

  async function answerAsk(companyId: string, plugin: Plugin, a: Record<string, unknown>): Promise<PluginBridgeAnswer> {
    const run = await seenRun(companyId, plugin, a.runId, true)
    if (!run) return refused()
    const wait = run.wait
    // A sealed run's question is not the screen's to see, so not its to answer either.
    if (run.sealed || run.state !== 'waiting' || !wait || wait.waitId !== a.waitId || !run.conversationId) return fail('RUN_NOT_WAITING', RUN_WORDS.notWaiting)
    let picked: ChoiceAnswer
    if (typeof a.choice === 'string') {
      const label = wait.labels.get(a.choice)
      if (label === undefined) return fail(BRIDGE_ERROR.badRequest, RUN_WORDS.badAnswer)
      picked = { selected: [label] }
    } else {
      picked = { selected: [], other: String(a.text) }
    }
    // The open prompt decides: the first answer (this one, or the chat card's) closes it, and `interaction` writes
    // `answered` from what closed it.
    if (deps.answerChoices(run.conversationId, [picked])) return answer({ accepted: true })
    return run.wait === wait ? fail(BRIDGE_ERROR.badRequest, RUN_WORDS.badAnswer) : fail('RUN_NOT_WAITING', RUN_WORDS.notWaiting)
  }

  async function stop(companyId: string, plugin: Plugin, a: Record<string, unknown>): Promise<PluginBridgeAnswer> {
    const run = await seenRun(companyId, plugin, a.runId, true)
    if (!run) return refused()
    if (!going(run)) return answer({ stopped: false })
    run.state = 'stopped'
    run.wait = null
    write(run, { kind: 'run_stopped', text: RUN_WORDS.stopped })
    if (run.conversationId) deps.stopTurn(run.conversationId)
    else if (run.startId) deps.hidden.cancel(run.startId)
    log.info('[plugin-runs] stopped by the person', { run: logId(run.runId) })
    return answer({ stopped: true })
  }

  return {
    /** A screen's run call (the bridge's run handlers); null for an op that is not one. Its arguments read as the contract says. */
    handle(companyId: string, plugin: Plugin, op: string, args: unknown): Promise<PluginBridgeAnswer> | null {
      if (!isRunOp(op)) return null
      const a = parseRunOpArgs(op, args)
      if (!a) return Promise.resolve(fail(BRIDGE_ERROR.badRequest, 'args'))
      switch (op) {
        case 'runs.start': return start(companyId, plugin, a)
        case 'runs.list': return list(companyId, plugin, a)
        case 'runs.events': return events(companyId, plugin, a)
        case 'runs.answer': return answerAsk(companyId, plugin, a)
        case 'runs.stop': return stop(companyId, plugin, a)
        default: return null
      }
    },

    /** One of the AI's tool calls ended (the action log's event): what it did, in the tool's fixed words, for its run. */
    toolEvent(event: { conversationId?: string; tool: string; decision?: string }): void {
      const run = byConversation(event.conversationId)
      if (!run || run.state !== 'running' || CHOICE_TOOLS.has(event.tool) || (event.decision !== undefined && (event.decision.endsWith('denied') || event.decision === 'stopped'))) return
      write(run, { kind: 'activity', text: toolLineOf(event.tool, {}).label.slice(0, 200) })
    },

    /**
     * The AI asks the person (the chat's choice prompt) in a run's consultation: shown on the screen too when it is one
     * question of one pick; the first answer (the screen's or the chat card's) goes to the AI. Not answered (timed out,
     * cancelled): the turn is stopped before the AI hears it, so it never goes on without the person.
     */
    async interaction(request: AgentInteraction, conversationId: string, signal: AbortSignal, ask: (signal: AbortSignal) => Promise<AgentInteractionResponse>): Promise<AgentInteractionResponse> {
      const run = byConversation(conversationId)
      if (!run || run.state !== 'running' || request.kind !== 'choices') return ask(signal)
      const only = request.questions.length === 1 ? request.questions[0] : null
      const q = only && !only.multiSelect && only.options.length <= MAX_SCREEN_CHOICES ? only : null
      const wait: Wait = { waitId: newId(), labels: new Map() }
      run.state = 'waiting'
      run.wait = wait
      if (q) {
        const choices = q.options.map((o, i) => {
          const id = `c${i + 1}`
          wait.labels.set(id, o.label)
          return { id, label: o.label.slice(0, 60), ...(o.description ? { hint: o.description.slice(0, 200) } : {}) }
        })
        write(run, { kind: 'ask', waitId: wait.waitId, question: q.question.slice(0, 300), choices, freeText: true })
      } else {
        write(run, { kind: 'activity', text: RUN_WORDS.askInChat })
      }
      const response = await ask(signal)
      if (run.wait !== wait) return response
      run.wait = null
      if ('choices' in response) {
        run.state = 'running'
        if (q) {
          const first = response.choices[0]
          const id = [...wait.labels].find(([, label]) => first?.selected[0] === label)?.[0]
          write(run, { kind: 'answered', waitId: wait.waitId, ...(id ? { choice: id } : { text: (first?.other ?? '').slice(0, 2000) }) })
        }
        return response
      }
      // Not answered: stopped here, before the AI hears it.
      run.state = 'stopped'
      write(run, { kind: 'run_stopped', text: RUN_WORDS.unanswered })
      const reason = 'cancelled' in response ? response.reason ?? 'cancelled' : 'other'
      log.info('[plugin-runs] a question went unanswered', { run: logId(run.runId), reason: logCode(reason) })
      // Its turn stopped already (from the chat, or quitting): nothing more to stop.
      if (reason !== 'aborted') deps.stopTurn(conversationId)
      return response
    },

    /** A turn of a consultation ended: a run still going there is done (unless its tab says it failed just after). */
    turnEnded(conversationId: string): void {
      const run = byConversation(conversationId)
      if (!run || run.state !== 'running') return
      later(DONE_GRACE_MS, () => { if (run.state === 'running') end(run, 'run_done', RUN_WORDS.done) })
    },
  }
}

export type PluginRuns = ReturnType<typeof createPluginRuns>
