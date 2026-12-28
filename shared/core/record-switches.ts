/**
 * Which kinds of records a member uses (「画面に出す物」, design 「左レールと記録のオンオフ」 2026-12-11 §4, §4-2;
 * `.claude/rules/tasks.md` "Each member's record switches") — one copy of the rule for the server, the app and the
 * admin console.
 *
 * - The company sets what a member who never chose starts with (最初の値); the member's own choice always wins. Neither
 *   set = on, so a company and a member that set nothing see exactly what they see today.
 * - Two answers, never mixed up: whether the kind is **shown** to the member, and whether it **runs by itself** for
 *   them (the intake, the AI acting on its own). 会議 has a third value, `hidden` (裏で読む): not shown, still read, for
 *   the company's business plugins.
 * - **Not a permission**, and apart from the company's 「使う機能」 (`features.ts`): that one says whether the company
 *   *can* use a kind, this one whether the member *sees* it. Nothing here takes a `features` value; a caller asks both.
 *   `taskList` (やることの一覧) is a screen's switch only: a caller never holds `runs` against it.
 *
 * Pure: imports only a sibling core type (server/tests/unit/core-purity.test.ts).
 */
import type { FeatureId } from './features'

/** Closed, additive (the app reads the names): やること, 会議, 来た連絡, 返事のお願い, 決めたこと, プロジェクト. */
export const RECORD_SWITCHES = ['tasks', 'meetings', 'messages', 'replyRequests', 'decisions', 'projects'] as const
export type RecordSwitch = typeof RECORD_SWITCHES[number]

export type RecordSwitchValue = 'on' | 'hidden' | 'off'

/** The names members and admins read (左レールと記録のオンオフ §4). */
export const RECORD_SWITCH_NAMES: Readonly<Record<RecordSwitch, string>> = Object.freeze({
  tasks: 'やること', meetings: '会議', messages: '来た連絡', replyRequests: '返事のお願い', decisions: '決めたこと', projects: 'プロジェクト',
})

/**
 * The company's 「使う機能」 each kind belongs to: the company *can* use the kind only while that feature is on. A map,
 * not a judgement — a caller still asks both (来た連絡 and 返事のお願い are both the inbox's).
 */
export const RECORD_SWITCH_FEATURE: Readonly<Record<RecordSwitch, FeatureId>> = Object.freeze({
  tasks: 'taskList', meetings: 'meetings', messages: 'inbox', replyRequests: 'inbox', decisions: 'decisions', projects: 'projects',
})

/**
 * The kind of record (its core type) each switch is about: the one map from a record to its switch. A type not listed
 * (承認のお願い, 送るもの, a plugin's) has no switch — it is always shown and always made.
 */
export const RECORD_SWITCH_OF_TYPE: Readonly<Record<string, RecordSwitch>> = Object.freeze({
  task: 'tasks', meeting: 'meetings', interaction: 'messages', reply_request: 'replyRequests', decision: 'decisions', project: 'projects',
})

/** A record's core type → its switch, or null (no switch: never left out). */
export const recordSwitchOfType = (type: unknown): RecordSwitch | null =>
  typeof type === 'string' && Object.prototype.hasOwnProperty.call(RECORD_SWITCH_OF_TYPE, type) ? RECORD_SWITCH_OF_TYPE[type] : null

/**
 * The kinds an AI makes by itself (a built-in 「AI の番」 step picks them out): with one of these off, the member's AI makes
 * it only when asked. 会議 and 来た連絡 come from outside (a calendar, a mailbox), so turning them off is not about
 * the AI's making.
 */
export const AI_MADE_RECORD_SWITCHES: readonly RecordSwitch[] = Object.freeze(['tasks', 'replyRequests', 'decisions', 'projects'] as const)

export const isAiMadeRecordSwitch = (which: RecordSwitch): boolean => AI_MADE_RECORD_SWITCHES.includes(which)

export const isRecordSwitch = (v: unknown): v is RecordSwitch => (RECORD_SWITCHES as readonly unknown[]).includes(v)

/** The values a switch takes. `hidden` is 会議's alone: mail and Slack are read only when the member lets ACB read them. */
export function recordSwitchValues(which: RecordSwitch): readonly RecordSwitchValue[] {
  return which === 'meetings' ? ['on', 'hidden', 'off'] : ['on', 'off']
}

export const isRecordSwitchValue = (which: RecordSwitch, v: unknown): v is RecordSwitchValue =>
  (recordSwitchValues(which) as readonly unknown[]).includes(v)

/** Values somebody set (the company's 最初の値, or a member's choices); a switch left out was never set. */
export type RecordSwitchSet = Partial<Record<RecordSwitch, RecordSwitchValue>>

/** A stored document → the known switches with a value they take; anything else is "never set". */
export function parseRecordSwitchSet(raw: unknown): RecordSwitchSet {
  const out: RecordSwitchSet = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const s of RECORD_SWITCHES) {
    const v = (raw as Record<string, unknown>)[s]
    if (isRecordSwitchValue(s, v)) out[s] = v
  }
  return out
}

/** What a member who never chose starts with. */
export const companyDefaultOf = (company: RecordSwitchSet, which: RecordSwitch): RecordSwitchValue => company[which] ?? 'on'

/** The one judgement: is this kind shown to the member, and does it run by itself for them? */
export function recordSwitchAnswer(company: RecordSwitchSet, member: RecordSwitchSet, which: RecordSwitch): { value: RecordSwitchValue; show: boolean; runs: boolean } {
  const value = member[which] ?? companyDefaultOf(company, which)
  return { value, show: value === 'on', runs: value !== 'off' }
}

/** A change's body (`{ switch, value }`), for the member's own and the company's alike. */
export function parseRecordSwitchChange(body: unknown): { which: RecordSwitch; value: RecordSwitchValue } | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Body must be { switch, value }' }
  const { switch: which, value } = body as Record<string, unknown>
  if (!isRecordSwitch(which)) return { error: `switch must be one of ${RECORD_SWITCHES.join(', ')}` }
  if (!isRecordSwitchValue(which, value)) return { error: `value must be one of ${recordSwitchValues(which).join(', ')}` }
  return { which, value }
}

/**
 * Automatic work for a member and their switches (owner decision 2026-12-17, F20): when a member turns a kind off, the
 * automatic work that would make or act on that kind **for them** stops too — a built-in 「AI の番」, a business plugin's
 * step run by itself, a scheduled job — unless the company marked that work as required (必須). Work the company can mark:
 * a scheduled job and a business plugin's step (`REQUIRED_WORK_KINDS`); a built-in step never (it is the member's own AI).
 * What is for somebody else is never stopped by this member's switch (the caller decides whose work it is).
 */
export const REQUIRED_WORK_KINDS = ['job', 'plugin-step'] as const
export type RequiredWorkKind = typeof REQUIRED_WORK_KINDS[number]
export const isRequiredWorkKind = (v: unknown): v is RequiredWorkKind => (REQUIRED_WORK_KINDS as readonly unknown[]).includes(v)

/** The automatic work asked about: a built-in step (never required), or a job / a plugin step (`<pluginId>__<step>`) by its id. */
export type AutomaticWork = { kind: 'built-in' } | { kind: RequiredWorkKind; id: string }

/** `runs`: the kind runs for the member; `required`: off, but the company requires this work; `stopped`: it does not run. */
export type AutomaticWorkAnswer = 'runs' | 'required' | 'stopped'

/** The one rule (pure): the member's answer for the kind, and whether the company marked this work as required. */
export function automaticWorkAnswer(kindRuns: boolean, work: AutomaticWork, required: boolean): AutomaticWorkAnswer {
  if (kindRuns) return 'runs'
  return work.kind !== 'built-in' && required ? 'required' : 'stopped'
}

/** Said next to a switch that is off while required work still runs for the member. */
export const REQUIRED_WORK_NOTE = '会社が必須にしている仕事なので、オフでも動いています'
