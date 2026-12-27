/**
 * How a company runs a business plugin's step (owner decisions 2026-11-06, plan 「仕事から Skill で
 * 成果物まで」; `.claude/rules/plugin-steps.md` "Starting by itself" / "The deliverable folder").
 *
 * - **Start**: a `start: person` step stays a button unless the company chose 「自動で始める」 for
 *   it. Run automatically, the step reads outside text (minutes) with nobody watching, so its
 *   ceiling loses every tool that reaches outside (`automaticStepCeiling`): web research (the
 *   question goes out) and every connector role that sends. The declaration never changes.
 * - **The deliverable folder**: whatever runs the step (the automatic run, or a person's
 *   consultation started from it) writes files only under `<department>/.personal/<folder>/` —
 *   the member's own, never synced. `<folder>` is the company's setting per step, else the step's
 *   label when it is a folder name, else the step's name.
 *
 * Pure (shared/core): the server, the app and the admin console use this one copy.
 */
import { CONNECTOR_ROLES, isConnectorRole } from './connector-roles'
import { asksFirst, type PluginManifest, type PluginStep } from './plugin-declaration'
import { isValidFolderName } from './names'
import { foldAsciiCase } from './paths'

/** The company's choice of how a step starts. */
export type StepStartChoice = 'auto' | 'button'

/** Step tools that reach outside: never in an automatic run of a person's step. */
export const OUTBOUND_STEP_TOOLS: readonly string[] = ['web_research']

/** The personal folder's name (never synced, `[PERSONAL_PATH]`). */
export const PERSONAL_FOLDER = '.personal'

/** At most this many characters in a deliverable folder's name. */
export const DELIVERABLE_FOLDER_MAX = 60

/** Whether a connector role (`mail.read`, bare `meetings`…) only reads: its operation, or every operation of a bare role, is `read`. */
export function connectorRoleOnlyReads(role: string): boolean {
  const [name, op] = role.split('.')
  if (!isConnectorRole(name)) return false
  const ops: readonly string[] = CONNECTOR_ROLES[name].operations
  return op === undefined ? ops.every(o => o === 'read') : op === 'read' && ops.includes(op)
}

/**
 * The ceiling of a step run automatically although it is declared `start: person`: the declared
 * tools without the outbound ones, the declared connector roles that only read. Never wider than
 * the declaration (a filter of it).
 */
export function automaticStepCeiling<S extends { tools: readonly string[]; connectorRoles: readonly string[] }>(step: S): S {
  return {
    ...step,
    tools: step.tools.filter(t => !OUTBOUND_STEP_TOOLS.includes(t)),
    connectorRoles: step.connectorRoles.filter(connectorRoleOnlyReads),
  }
}

/** What a run of a step asks to write (`pluginStepWrite` in ai-turn-routes.ts reads it off the route). */
export type StepRunWrite =
  /** `type`: the record's — read off its id until the server has looked at the record (`recordId`). */
  | { kind: 'action'; type: string | null; action: string; recordId?: string }
  | { kind: 'create'; type: string }
  /** A file linked to a record, or taken off. */
  | { kind: 'files' }
  | { kind: 'mail-draft' }
  /** Decided where it is done (a connector's operation, a connector role). */
  | { kind: 'own-gate' }
  /** Anything else: no step's. */
  | { kind: 'other' }

/**
 * May a run of this step, with no person there, write this: what the step declares (`actions`, `creates`), within its
 * `tools`. One rule for the server, which decides, and the app, which offers the tools. A step that declares nothing
 * keeps what the app offered it: its own type's actions and creates of any type.
 */
export function stepRunMayWrite(step: Pick<PluginStep, 'for' | 'tools' | 'actions' | 'creates'>, write: StepRunWrite): boolean {
  switch (write.kind) {
    case 'action': return step.tools.includes('records') && write.type !== null
      && (step.actions ? step.actions.includes(`${write.type}.${write.action}`) : write.type === step.for?.type)
    case 'create': return step.tools.includes('records') && (!step.creates || step.creates.includes(write.type))
    case 'files': return step.tools.includes('records')
    case 'mail-draft': return step.tools.includes('outbound_draft')
    case 'own-gate': return true
    default: return false
  }
}

/**
 * May the AI of this step ask the plugin's 業務の関数 `name`: only one the step names in `computes`, with the `records`
 * tool (a function reads records). One rule for the server, which decides, and the app and the kit, which offer the tools.
 */
export function stepMayCompute(step: Pick<PluginStep, 'tools' | 'computes'>, name: string): boolean {
  return step.tools.includes('records') && (step.computes ?? []).includes(name)
}

/** May a step call this operation of its own plugin: the plugin declared it, the step has `plugin_operations` (and `approvals` when it asks first). */
export function stepAllowsOperation(step: Pick<PluginStep, 'tools'>, manifest: Pick<PluginManifest, 'operations'>, operation: string): boolean {
  const op = Object.prototype.hasOwnProperty.call(manifest.operations, operation) ? manifest.operations[operation] : undefined
  if (!op || !step.tools.includes('plugin_operations')) return false
  return !asksFirst(op) || step.tools.includes('approvals')
}

/**
 * May a step read through this contract-3 call: only a step a person started
 * (`start: person`, "AI 単独では読めません"), with `plugin_operations`, and a call its
 * plugin declared. The gate and the tool list both ask this.
 */
export function stepAllowsCall(step: Pick<PluginStep, 'tools' | 'start'>, manifest: Pick<PluginManifest, 'calls'>, call: string): boolean {
  return step.start === 'person' && step.tools.includes('plugin_operations') && Object.prototype.hasOwnProperty.call(manifest.calls ?? {}, call)
}

/** May a step use a connector role (`mail.send`): declared as is, or the bare role (`mail`) for all its operations. */
export function stepAllowsConnectorRole(step: Pick<PluginStep, 'connectorRoles'>, role: string): boolean {
  const bare = role.split('.')[0]
  return step.connectorRoles.some(r => r === role || r === bare)
}

/** Why a deliverable folder's name cannot be used (Japanese), or null. One folder name: no `/`, never hidden. */
export function deliverableFolderProblem(name: unknown): string | null {
  if (typeof name !== 'string' || name.length === 0) return '置き場所のフォルダ名を入れてください'
  if (name !== name.normalize('NFC')) return 'フォルダ名の文字の形が正しくありません'
  if (name.length > DELIVERABLE_FOLDER_MAX) return `フォルダ名は${DELIVERABLE_FOLDER_MAX}文字までにしてください`
  if (!isValidFolderName(name)) return 'フォルダ名は1つの名前で、記号は . _ - だけにしてください（/ や空白は使えません。. で始めることもできません）'
  return null
}

/** The step's deliverable folder: the company's setting, else its label when that is a folder name, else its name. */
export function deliverableFolderOf(stepName: string, label: string, chosen: string | null | undefined): string {
  if (chosen && deliverableFolderProblem(chosen) === null) return chosen
  const fromLabel = label.normalize('NFC')
  return deliverableFolderProblem(fromLabel) === null ? fromLabel : stepName
}

const key = (s: string) => foldAsciiCase(s.normalize('NFC'))

/**
 * Whether a path relative to the company folder ('/'-separated) is inside a step's deliverable
 * folder: `<department>/.personal/<folder>/<something>`. The department is a visible top folder;
 * `.` / `..` / empty segments anywhere refuse (judge the resolved path, never a spelling).
 * NFC and A–Z folded, as the disk folds them.
 */
export function insideDeliverableFolder(relativePath: string, folder: string): boolean {
  return insideDeliverableAt(relativePath, null, folder)
}

/**
 * The same at a named place (a scheduled job's grant, `jobs.md`: `<place>/.personal/<folder>/<something>`),
 * the place's segments compared as the disk folds them; `place` null = any visible top folder (a step's).
 */
export function insideDeliverableAt(relativePath: string, place: string | null, folder: string): boolean {
  if (deliverableFolderProblem(folder) !== null) return false
  const segments = relativePath.replace(/\\/g, '/').split('/')
  if (segments.some(s => s === '' || s === '.' || s === '..')) return false
  const head = place === null ? 1 : place.split('/').length
  if (place !== null) {
    const want = place.split('/')
    if (want.some(s => s === '' || s === '.' || s === '..') || want.some((s, i) => key(s) !== key(segments[i] ?? ''))) return false
  }
  if (segments.length < head + 3) return false
  const department = segments[0]
  return !department.startsWith('.') && key(segments[head]) === PERSONAL_FOLDER && key(segments[head + 1]) === key(folder)
}

