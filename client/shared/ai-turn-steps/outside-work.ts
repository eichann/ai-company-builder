// An outside work run on its responsible member's PC (server .claude/rules/outside-works.md "The responsible member's PC"):
// an event of the connector started it on the server; this app claims it (`POST /outside-work-claims`), its AI reads the
// work's one thread and leaves one draft through the work's own routes, and nothing else. The server lists, keeps the run
// and checks every call. What the renderer needs is here (ids, the queue's candidate); main's part is outside-work-runs.ts.
import { OUTSIDE_WORK_RUN_STEP } from '../../../shared/core/ai-runs'
import { CALL_INPUT_CHOICES_MAX, CALL_INPUT_CHOICE_LENGTH_MAX, WORK_CONTEXT_MAX } from '../../../shared/core/plugin-declaration'
import type { OutsideWorkContextInput, OutsideWorkContextShape, OutsideWorkWriteInput } from '../../../shared/types/outside-works'
import type { AiTurnCandidate } from './types'

export { OUTSIDE_WORK_RUN_STEP }

/** The runner's candidate id of a work: never a record's (no `-`-less prefix of a type) nor an occurrence's (`occ.`). */
const CANDIDATE_PREFIX = 'ow:'
export const WORK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/** The work's two tools: read its thread, leave its one draft (each reaches only the work the run holds). */
export const OUTSIDE_WORK_READ_TOOL = 'outside_work_read'
export const OUTSIDE_WORK_WRITE_TOOL = 'outside_work_write'
export const OUTSIDE_WORK_TOOLS: readonly string[] = [OUTSIDE_WORK_READ_TOOL, OUTSIDE_WORK_WRITE_TOOL]
/**
 * A read around the work (server outside-works.md "Reads around a work"): one tool per declared name, `outside_work_ctx_<name>`.
 * Which person it reaches is the server's; the tool only names the read.
 */
const CONTEXT_TOOL_PREFIX = 'outside_work_ctx_'
export const outsideWorkContextTool = (name: string): string => `${CONTEXT_TOOL_PREFIX}${name}`

/** The work a consultation's run holds: its write's inputs and its reads around it (each tool reaches only this work). */
export interface HeldOutsideWork {
  companyId: string
  workId: string
  inputs: OutsideWorkWriteInput[]
  context: OutsideWorkContextShape[]
}

/** One work the server says this member's PC may run now (`GET /me/outside-work-turns`). */
export interface QueuedOutsideWork {
  workId: string
  pluginId: string
  /** The kind of work's label (the business plugin's words). */
  label: string
  subject: string
}

export const isOutsideWorkCandidate = (id: string): boolean => id.startsWith(CANDIDATE_PREFIX) && WORK_ID_RE.test(id.slice(CANDIDATE_PREFIX.length))
/** The work's id of a candidate id (null: not a work's). */
export const outsideWorkIdOf = (id: string): string | null => (isOutsideWorkCandidate(id) ? id.slice(CANDIDATE_PREFIX.length) : null)

/** A work in the runner's queue: run like a job (after the records, never at their cost), its step `outside-work`. */
export function outsideWorkCandidate(t: QueuedOutsideWork): AiTurnCandidate {
  return { id: `${CANDIDATE_PREFIX}${t.workId}`, title: t.label, version: 1, state: 'open', job: true, outsideWork: true, notUrgent: true }
}


/** A write input's name: what the server's declarations allow (lower-case letters, digits, `_`). */
const INPUT_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/
const INPUT_KINDS: readonly string[] = ['text', 'number', 'boolean', 'date']
/** A read around a work's name: the core's (`ONTOLOGY_NAME_RE`), so its tool's name stays within 64 characters. */
const CONTEXT_NAME_RE = /^[a-z][a-z0-9_]{0,39}$/
/** More inputs than any draft needs: a longer list is not a write this app builds a tool for. */
export const WRITE_INPUTS_MAX = 100
/** The most of an input's label given to the AI as its description. */
const LABEL_SHOWN_MAX = 200

/**
 * The write's inputs from the claim's answer (`write.inputs`), strictly: anything malformed and the whole shape is
 * unreadable (null) — the app then starts nothing rather than guess the names. An empty list is a write with no inputs
 * of the AI's own.
 */
export function parseOutsideWorkWriteShape(data: unknown): OutsideWorkWriteInput[] | null {
  const write = typeof data === 'object' && data !== null ? (data as { write?: unknown }).write : undefined
  const inputs = typeof write === 'object' && write !== null ? (write as { inputs?: unknown }).inputs : undefined
  return parseInputs(inputs, INPUT_KINDS) as OutsideWorkWriteInput[] | null
}

/** A short one-line label for the AI (the plugin's words; the declaration bounds it, this app cuts it anyway). */
const oneLine = (label: string, max: number): string => label.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, max)

/**
 * The reads around the work from the claim's answer (`context`), strictly. Absent (an older server, a kind without any,
 * a run not pinned to the installed plugins): none — the run has only its two tools. Present but malformed: unreadable
 * (null) — the app starts nothing rather than guess a tool. A person's read (`whose`, `from`) takes no declared inputs.
 */
export function parseOutsideWorkContextShape(data: unknown): OutsideWorkContextShape[] | null {
  if (typeof data !== 'object' || data === null || !Object.prototype.hasOwnProperty.call(data, 'context')) return []
  const context = (data as { context?: unknown }).context
  if (!Array.isArray(context) || context.length > WORK_CONTEXT_MAX) return null
  const out: OutsideWorkContextShape[] = []
  const seen = new Set<string>()
  for (const raw of context) {
    if (typeof raw !== 'object' || raw === null) return null
    const { name, label, kind, inputs, cursor } = raw as Record<string, unknown>
    if (typeof name !== 'string' || !CONTEXT_NAME_RE.test(name) || seen.has(name)) return null
    if (typeof label !== 'string' || oneLine(label, LABEL_SHOWN_MAX) === '' || typeof cursor !== 'boolean') return null
    if (kind !== 'whose' && kind !== 'from' && kind !== 'free') return null
    const parsed = parseInputs(inputs, CONTEXT_INPUT_KINDS)
    // A person's read takes nothing the AI chooses but `from`'s one id: no inputs, no next page.
    if (parsed === null || (kind !== 'free' && (parsed.length > 0 || cursor))) return null
    seen.add(name)
    out.push({ name, label: oneLine(label, LABEL_SHOWN_MAX), kind, inputs: parsed as OutsideWorkContextInput[], cursor })
  }
  return out
}

const CONTEXT_INPUT_KINDS: readonly string[] = ['id', ...INPUT_KINDS]

/** Declared inputs of the given kinds, strictly: anything malformed and the whole list is unreadable (null). */
function parseInputs(inputs: unknown, kinds: readonly string[]): OutsideWorkContextInput[] | null {
  if (!Array.isArray(inputs) || inputs.length > WRITE_INPUTS_MAX) return null
  const out: OutsideWorkContextInput[] = []
  const seen = new Set<string>()
  for (const raw of inputs) {
    if (typeof raw !== 'object' || raw === null) return null
    const { name, label, kind, required, choices, min, max } = raw as Record<string, unknown>
    if (typeof name !== 'string' || !INPUT_NAME_RE.test(name) || seen.has(name)) return null
    if (label !== null && typeof label !== 'string') return null
    if (typeof kind !== 'string' || !kinds.includes(kind) || typeof required !== 'boolean') return null
    // The label only describes the input to the AI: a long one is cut (the declaration bounds it nowhere), never refused.
    const shown = typeof label === 'string' && label.trim() !== '' ? label.slice(0, LABEL_SHOWN_MAX) : null
    const input: OutsideWorkContextInput = { name, label: shown, kind: kind as OutsideWorkContextInput['kind'], required }
    if (choices !== undefined) {
      if (kind !== 'text' || !Array.isArray(choices) || choices.length === 0 || choices.length > CALL_INPUT_CHOICES_MAX) return null
      if (!choices.every(c => typeof c === 'string' && c.length > 0 && c.length <= CALL_INPUT_CHOICE_LENGTH_MAX)) return null
      input.choices = [...choices as string[]]
    }
    for (const [side, v] of [['min', min], ['max', max]] as const) {
      if (v === undefined) continue
      if (kind !== 'number' || typeof v !== 'number' || !Number.isFinite(v)) return null
      input[side] = v
    }
    if (input.min !== undefined && input.max !== undefined && input.min > input.max) return null
    seen.add(name)
    out.push(input)
  }
  return out
}
