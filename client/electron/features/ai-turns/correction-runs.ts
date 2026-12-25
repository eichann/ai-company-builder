// ［AI に直してもらう］ on this PC (server services/prepared-press.ts `startCorrection`): main's part, with claims.ts's hold
// and finish. The run is the same hidden consultation in the main window (useAiTurnRunner), under the step it corrects.
//   - claim: the server's correction run (one per set; an open one goes on), then the step it runs from the server's answer
//     and its procedure at that run's own pin. Anything not readable here: nothing starts, and the member is told why;
//   - while it runs: the step's tools with the automatic ceiling (nobody is watching), and `correction_report`;
//   - it is finished only by that report, and only when the server took it: a turn that merely ended is one left halfway;
//   - ［直すのをやめる］: the server ends it, then its AI stops here.
// Everything is asked of the exact hold of a consultation: a report or a stop of an earlier one touches nothing of a newer.
import { z } from 'zod'
import { CORRECTION_LEFT_LINE_MAX, CORRECTION_LEFT_MAX, parseCorrectionLines } from '../../../../shared/core/run-correction'
import { CORRECTION_REPORT_TOOL, CORRECTION_WORDS_MAX, correctedRunOf, correctionFirstMessage, type CorrectionItem } from '../../../shared/ai-turn-steps/correction'
import { isPluginRunStep, parsePluginStepsOn, parseProcedurePin, pluginRunStep, pluginStepToolAccess, stepDeliverableFolder, type PluginStepProcedurePin, type PluginStepToolAccess } from '../../../shared/ai-turn-steps/plugin'
import type { AiTurnClaimResult, AiTurnSettleResult, StopCorrectionResult } from '../../../shared/ai-turns'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'
import type { ExtraRecordTools, RecordToolDescriptor } from '../../records/tools'
import type { HoldHandle } from './job-runs'

type Answer = { status: number; data: unknown; code?: string; error?: string } | null
type Failure = { class: 'temporary' | 'bad-input' | 'permission' | 'unknown-result'; code: string }

export interface CorrectionRunDeps {
  session: (companyId: string, method: 'GET' | 'POST', path: string, body?: unknown) => Promise<Answer>
  hold: (companyId: string, key: string, conversationId: string, run: { id: string; generation: number }, onLost: () => void) => HoldHandle
  holds: (companyId: string, key: string, handle: HoldHandle) => boolean
  release: (companyId: string, key: string) => unknown
  finishRun: (companyId: string, key: string, failure: Failure | null, extra?: { left: string[] }) => Promise<Answer>
  recordOf: (companyId: string, recordId: string) => Promise<{ version: number; type: string | null } | null>
  readProcedure: (companyId: string, pin: PluginStepProcedurePin, file: string, companyRoot: string | null) => Promise<string | null>
  deviceId: string
  /** Stops the consultation's AI turn. */
  stopTurn: (conversationId: string) => void
}

const OFFLINE = 'サーバーにつながりませんでした。少し待ってから、もう一度押してください。'
const NOT_HERE = 'この手順が、この PC にまだ届いていません。同期してから、もう一度頼んでください。'
const UNREADABLE = '前の内容をいま読めませんでした。少し待ってから、もう一度頼んでください。'
const REFUSED = 'いまは直しを始められませんでした。少し待ってから、もう一度頼んでください。'

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? v as Record<string, unknown> : {})

/** What the set holds now, for the AI to look at; null when the answer is not a set. */
function itemsOf(data: unknown): CorrectionItem[] | null {
  const slots = obj(obj(data).prepared).slots
  if (!Array.isArray(slots)) return null
  return slots.map(obj).flatMap(s => (typeof s.id === 'string' && (s.kind === 'mail' || s.kind === 'operation') ? [{ kind: s.kind, id: s.id }] : []))
}

interface Held {
  companyId: string
  key: string
  runId: string
  step: string
  hold: HoldHandle
  access: PluginStepToolAccess | null
  folder: string | null
}

export function createCorrectionRuns(deps: CorrectionRunDeps) {
  /** The consultations this app holds a correction for. */
  const byConversation = new Map<string, Held>()
  /** Claims on their way (`company\nkey`), from before anything is asked: ［直すのをやめる］ meanwhile ends what they answer, and waits for that. */
  const claiming = new Map<string, { stopped: boolean; ended: Promise<StopCorrectionResult>; end: (r: StopCorrectionResult) => void }>()
  /** Corrections the server took as finished (`company\nkey`), until the runner settles them. */
  const finished = new Set<string>()
  const at = (companyId: string, key: string) => `${companyId}\n${key}`

  const live = (conversationId: string): Held | null => {
    const h = byConversation.get(conversationId)
    return h && deps.holds(h.companyId, h.key, h.hold) ? h : null
  }
  const heldBy = (companyId: string, key: string): [string, Held] | null => {
    for (const [c, h] of byConversation) if (h.companyId === companyId && h.key === key && live(c) === h) return [c, h]
    return null
  }
  const refused = (said: string): AiTurnClaimResult => ({ claimed: false, reason: 'taken', said })
  const correct = (companyId: string, of: string, conversationId: string) =>
    deps.session(companyId, 'POST', `/ai-runs/${encodeURIComponent(of)}/correct`, { deviceId: deps.deviceId, conversationId })
  const stopOnServer = async (companyId: string, runId: string): Promise<StopCorrectionResult> => {
    const r = await deps.session(companyId, 'POST', `/ai-runs/${encodeURIComponent(runId)}/stop-correcting`, {})
    if (!r) return { ok: false, error: OFFLINE }
    // Ended already (finished meanwhile): the card reads what there is now.
    return r.status < 300 || r.code === 'RUN_DONE' ? { ok: true } : { ok: false, error: r.error ?? OFFLINE }
  }

  /** `mayStart`: the checks of any run nobody watches, asked once this claim can already be stopped. */
  async function claim(companyId: string, key: string, conversationId: string, companyRoot: string | null, ask: { words: string; run: string | null }, mayStart: () => Promise<boolean>): Promise<AiTurnClaimResult> {
    const of = correctedRunOf(key)
    const words = ask.words.trim()
    if (!of || words === '' || words.length > CORRECTION_WORDS_MAX || claiming.has(at(companyId, key))) return { claimed: false, reason: 'not-allowed' }
    let end: (r: StopCorrectionResult) => void = () => {}
    const ended = new Promise<StopCorrectionResult>(resolve => { end = resolve })
    const mine = { stopped: false, ended, end }
    claiming.set(at(companyId, key), mine)
    try {
      if (!(await mayStart())) return { claimed: false, reason: 'not-allowed' }
      if (mine.stopped) return refused(REFUSED)
      let r = await correct(companyId, of, conversationId)
      // One left halfway waits for its person's 「もう一度」 (or for its time): this press is it.
      if (r?.code === 'RUN_WAITING' && ask.run && !mine.stopped) {
        const again = await deps.session(companyId, 'POST', `/ai-runs/${encodeURIComponent(ask.run)}/retry`, {})
        if (again && again.status < 300) r = await correct(companyId, of, conversationId)
      }
      if (!r || r.status >= 500) return { claimed: false, reason: 'unavailable' }
      const run = obj(obj(r.data).run)
      if (r.status >= 300 || typeof run.id !== 'string' || typeof run.generation !== 'number' || typeof run.step !== 'string' || typeof run.recordId !== 'string') return refused(r.error ?? REFUSED)
      const runId = run.id
      const recordId = run.recordId
      if (mine.stopped) {
        const stopped = await stopOnServer(companyId, runId)
        mine.end(stopped)
        return refused(stopped.ok ? REFUSED : stopped.error)
      }
      finished.delete(at(companyId, key))
      const held: Held = { companyId, key, runId, step: run.step, hold: null as unknown as HoldHandle, access: null, folder: null }
      held.hold = deps.hold(companyId, key, conversationId, { id: runId, generation: run.generation }, () => {
        // Taken away (stopped elsewhere, another PC): its AI stops here.
        if (byConversation.get(conversationId) === held) { byConversation.delete(conversationId); deps.stopTurn(conversationId) }
      })
      byConversation.set(conversationId, held)
      const giveBack = async (code: string, said: string) => {
        if (byConversation.get(conversationId) === held) byConversation.delete(conversationId)
        if (deps.holds(companyId, key, held.hold)) await deps.finishRun(companyId, key, { class: 'temporary', code })
        return refused(said)
      }
      const pin = parseProcedurePin(obj(run.procedure).pin)
      const step = parsePluginStepsOn({ steps: [obj(r.data).step] })?.[0]
      const [record, set] = await Promise.all([deps.recordOf(companyId, recordId), deps.session(companyId, 'GET', `/ai-runs/${encodeURIComponent(runId)}/prepared`)])
      const items = set?.status === 200 ? itemsOf(set.data) : null
      if (!pin || !step || !isPluginRunStep(run.step) || pluginRunStep(step.pluginId, step.step) !== run.step || !record?.type || !items) return await giveBack('SET_NOT_READABLE', UNREADABLE)
      const procedure = await deps.readProcedure(companyId, pin, step.procedure, companyRoot).catch(() => null)
      if (procedure === null) return await giveBack('PROCEDURE_NOT_HERE', NOT_HERE)
      // Stopped or taken away while it was read: nothing starts.
      if (live(conversationId) !== held) return refused(REFUSED)
      held.folder = stepDeliverableFolder(step)
      held.access = pluginStepToolAccess(step, record.type, { automatic: true })
      return {
        claimed: true, version: record.version,
        message: correctionFirstMessage({ label: step.label, words, recordId, version: record.version, items, procedure, step: run.step, deliverableFolder: held.folder }),
      }
    } finally {
      claiming.delete(at(companyId, key))
      // Nothing of it is left on the server to end (else it was answered above).
      mine.end({ ok: true })
    }
  }

  /** The AI's one report: the run is done when the server took it (null), else why not. */
  async function report(conversationId: string, held: Held, input: unknown): Promise<string | null> {
    const left = parseCorrectionLines(input)
    if (left === null) return `left は ${CORRECTION_LEFT_MAX} 行まで、1行 ${CORRECTION_LEFT_LINE_MAX} 文字までの、改行のない文にしてください。`
    if (live(conversationId) !== held) return 'この直しは、もう終わっています。'
    byConversation.delete(conversationId)
    const r = await deps.finishRun(held.companyId, held.key, null, { left })
    // Taken, yet something it wrote is still to be made sure of: the server keeps the run open, so it is not done.
    if (!r || r.status >= 300 || obj(obj(r.data).run).state !== 'done') return '直しが終わったことを、サーバーに伝えられませんでした。これで終えてください（人がもう一度頼みます）。'
    finished.add(at(held.companyId, held.key))
    return null
  }

  return {
    claim,

    /** The tools of a correction's consultation, asked with the step it runs; null for any other. */
    toolsOf(conversationId: string, step: string): PluginStepToolAccess | null {
      const h = live(conversationId)
      if (!h?.access || h.step !== step) return null
      const { access } = h
      return { ...access, allowsRecordTool: name => name === CORRECTION_REPORT_TOOL || access.allowsRecordTool(name) }
    },

    writeAreaOf: (conversationId: string): string | null => live(conversationId)?.folder ?? null,

    /** `correction_report` for the consultation's own correction; null for any other. */
    reportTools(conversationId: string): ExtraRecordTools | null {
      const h = live(conversationId)
      return h ? createCorrectionReportTools(lines => report(conversationId, h, lines)) : null
    },

    /** After the turn: done only when the server took the report. Else left halfway, for the member to go on with or stop. */
    async settle(companyId: string, key: string): Promise<AiTurnSettleResult> {
      if (finished.delete(at(companyId, key))) return { outcome: 'done' }
      const mine = heldBy(companyId, key)
      if (!mine) return { outcome: 'unknown' }
      byConversation.delete(mine[0])
      await deps.finishRun(companyId, key, { class: 'temporary', code: 'UNFINISHED' })
      return { outcome: 'put-back' }
    },

    /** ［直すのをやめる］: `runId` is the open correction as the card read it (null: none yet). */
    async stop(companyId: string, key: string, runId: string | null): Promise<StopCorrectionResult> {
      const mine = heldBy(companyId, key)
      const underWay = claiming.get(at(companyId, key))
      if (underWay && !mine) {
        underWay.stopped = true
        const r = await underWay.ended
        // A correction open before it (one left halfway) is still to be ended.
        if (!r.ok || !runId) return r
      }
      const id = mine?.[1].runId ?? runId
      // Not started yet: nothing of it is on the server.
      if (!id) return { ok: true }
      const r = await stopOnServer(companyId, id)
      if (!r.ok) return r
      if (mine && byConversation.get(mine[0]) === mine[1]) {
        byConversation.delete(mine[0])
        if (deps.holds(companyId, key, mine[1].hold)) deps.release(companyId, key)
        deps.stopTurn(mine[0])
      }
      return { ok: true }
    },
  }
}

function createCorrectionReportTools(report: (left: unknown) => Promise<string | null>): ExtraRecordTools {
  const spec: RecordToolDescriptor = {
    name: CORRECTION_REPORT_TOOL, readOnly: false,
    display: recordToolDisplay(CORRECTION_REPORT_TOOL),
    schema: z.object({
      left: z.array(z.string().min(1).max(CORRECTION_LEFT_LINE_MAX)).max(CORRECTION_LEFT_MAX)
        .describe('頼まれたのに直せなかった所（1つ1行、人が読む短い文）。全部直せたら空の配列'),
    }).strict(),
    description: '直しの最後に必ず1回だけ呼ぶ：直しを終えて、直せなかった所を渡す（人が送る前に、いちばん上に出る）。何が変わったかはアプリが比べて出すので書かない。\n' +
      'Call exactly once at the end of a correction: finishes it and hands over what could not be corrected ([] when all was).',
  }
  return {
    specs: [spec],
    instructions: `\n直しは、最後に ${CORRECTION_REPORT_TOOL} を1回呼んで終える。`,
    async execute(name, input) {
      if (name !== spec.name) return JSON.stringify({ error: 'この道具はありません。' })
      const parsed = spec.schema.safeParse(input ?? {})
      if (!parsed.success) return JSON.stringify({ error: 'left は、直せなかった所の短い文の一覧にしてください（なければ空）。' })
      const error = await report((parsed.data as { left: string[] }).left)
      return JSON.stringify(error ? { error } : { ok: true, note: '直しを終えました。これで終えてください。' })
    },
  }
}
