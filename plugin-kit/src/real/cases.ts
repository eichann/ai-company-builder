/**
 * Acceptance cases (受け入れのケース): examples and counter-examples a person approved before the work was built,
 * run against the test company (`acb-kit test`). One YAML file per case in the plugin repository's `acceptance/`:
 *
 * ```yaml
 * name: 金額が変わったら、前の承認では送れない
 * kind: counterexample                  # example | counterexample
 * why: 承認した金額と違う金額が外に出ないこと   # optional, for the reader
 * steps:
 *   - { as: u-tamura, operation: update_deal, record: deal-000001, fields: { amount: 1500000 }, save: お願い,
 *       expect: { status: 202, outcome: approval-requested } }
 *   - { outside: { record: deal-000001, set: { amount: "1300000" } } }
 *   - { as: u-ogawa, approve: お願い, expect: { status: 409, code: CHANGED_OUTSIDE } }
 *   - { sink: writes, expect: { writes: 0 } }
 *   # What an operation takes beside a record's fields (商談の記録: its title and time) goes in `input`:
 *   - { as: u-tamura, operation: log_meeting, record: deal-000001, input: { title: 初回, at: "2026-12-01T10:00:00+09:00" } }
 *   # An operation that makes a new record names none (its approval request):
 *   - { as: u-tamura, operation: create_deal, input: { title: 新しい案件 }, fields: { amount: 300000 }, expect: { status: 202 } }
 *   # A plugin in ACB only (no connector) moves its records by its types' actions, as a person does on the app:
 *   - { as: u-aoki, act: fix_hours, record: work_log-000001, args: { hours: 4 }, expect: { status: 200 } }
 *   # A 業務の関数 (compute in plugin.yaml) as that person's screen asks it — the same step is a function test
 *   # without a server (`acb-kit compute`, src/compute-cases.ts):
 *   - { as: u-tamura, compute: discount_approval, input: { discount_rate: 16 }, expect: { answer: { needs_approval: true, approver: 部長 } } }
 *   # A record the case made (a screen's create) is named with `save` and used by that name from then on, as a sample
 *   # record's id is — also as {record:月の行} inside a value:
 *   - { as: u-aoki, screen: { op: records.create, args: { type: work_log, title: 1月, requestId: "case-0001" } }, save: 月の行 }
 *   - { as: u-aoki, act: fix_hours, record: 月の行, args: { hours: 4 } }
 *   # What the record then says, field by field (only the fields named here are compared):
 *   - { as: u-aoki, read: 月の行, expect: { state: open, fields: { hours: 4, member: u-aoki } } }
 * example:                               # optional: the worker's own example this case checks
 *   says: 4時間かかった日を後から直した → 4時間と残る     # their plain sentence, as they said it
 *   story: { id: 作業時間の付け方, version: 3 }      # the 仕事の説明 it came from, and which version of it
 *   start: my-plugin.sample.json         # the sample company it starts from (beside the acceptance folder)
 * approved:                              # who approved these steps (newest last); written by a person
 *   - { by: 山田（FDE）, on: 2026-12-19, fingerprint: "sha256:…" }
 * ```
 *
 * The rule (owner, M2): the AI may add cases (a case without `approved` runs and is reported as 提案), but the steps
 * of an approved case — its examples and expected results — cannot change unless a new `approved` entry records who
 * approved the new steps: the newest entry's fingerprint must be the steps' (`caseFingerprint`), else the case fails
 * as 「承認のあとで変わった」. A case with an `example` is approved together with it: the fingerprint is then of the steps,
 * the sentence, the story's version and what is in the sample company (`startMark`, fixture.ts), so a change of any of
 * them asks for the approval again. A case without one is approved by its steps alone, as before. Against the base branch (`--base`), approved entries are only ever added to, and an
 * approved case is never removed.
 */
import { createHash } from 'node:crypto'
import { RECORD_ID_RE, canonicalJson, parseYamlLite } from '../contract'

/** What a step does: exactly one of these keys. */
export const STEP_ACTIONS = ['operation', 'act', 'approve', 'approval', 'read', 'list', 'count', 'screen', 'reconcile', 'outside', 'fault', 'sink', 'compute'] as const
export type StepAction = (typeof STEP_ACTIONS)[number]

/** Other keys each action takes (besides `expect`, `save`). `as` is required where listed first. */
export const STEP_KEYS: Record<StepAction, { as: boolean; keys: string[] }> = {
  operation: { as: true, keys: ['record', 'fields', 'input', 'note'] },
  act: { as: true, keys: ['record', 'args', 'note'] },
  approve: { as: true, keys: ['reason'] },
  approval: { as: true, keys: [] },
  read: { as: true, keys: [] },
  list: { as: true, keys: ['state'] },
  count: { as: true, keys: ['state'] },
  screen: { as: true, keys: [] },
  reconcile: { as: true, keys: [] },
  outside: { as: false, keys: [] },
  fault: { as: false, keys: [] },
  sink: { as: false, keys: [] },
  compute: { as: true, keys: ['input'] },
}
export const EXPECT_KEYS = ['status', 'code', 'outcome', 'state', 'total', 'writes', 'answer', 'fields'] as const

export interface Step {
  action: StepAction
  raw: Record<string, unknown>
}
export interface Approval { by: string; on: string; fingerprint: string }
/** The worker's example a case checks: their sentence, the story version it came from, the sample company's file. */
export interface CaseExample { says: string; story: { id: string; version: number }; start: string }
/** The mark of what is in a sample company's file; null when it cannot be read (`startsBeside`, fixture.ts). */
export type StartOf = (sample: string) => string | null
export interface AcceptanceCase {
  file: string
  name: string
  kind: 'example' | 'counterexample'
  steps: Step[]
  approved: Approval[]
  example: CaseExample | null
  /** What the example's sample company holds now; null without an example, or when nobody looked (`parseCase`). */
  start: string | null
  /** The fingerprint now of what an approval is of: the steps, and the example with its start when there is one. */
  fingerprint: string
  /** approved: the newest approval is of this fingerprint; changed: approved, but it differs; proposed: never approved. */
  approval: 'approved' | 'changed' | 'proposed'
}

const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * What an approval is of: the steps exactly as written (sorted keys), and with an example also the example and what its
 * sample company holds. Name, kind, why and approvals are not part.
 */
export function caseFingerprint(steps: unknown, tied?: { example: CaseExample; start: string | null }): string {
  return `sha256:${createHash('sha256').update(canonicalJson(tied ? { steps, ...tied } : steps), 'utf8').digest('hex')}`
}

function readExample(v: unknown, problems: string[]): CaseExample | null {
  const story = isMap(v) ? v.story : null
  const text = (x: unknown): x is string => typeof x === 'string' && x.trim() !== ''
  const only = (m: Record<string, unknown>, keys: string[]) => Object.keys(m).every(k => keys.includes(k))
  if (isMap(v) && only(v, ['says', 'story', 'start']) && text(v.says) && isMap(story) && only(story, ['id', 'version']) && text(story.id)
    && Number.isSafeInteger(story.version) && (story.version as number) >= 1 && typeof v.start === 'string' && /^[^./\\][^/\\]*\.sample\.json$/.test(v.start)) {
    return { says: v.says, story: { id: story.id, version: story.version as number }, start: v.start }
  }
  problems.push('example は { says: 本人の言葉の例, story: { id: 仕事の説明, version: 版の数字 }, start: 見本の会社のファイル名（<id>.sample.json） } です')
  return null
}

/** The records a step's values name as {record:…}. */
export function recordNamesIn(v: unknown): string[] {
  if (typeof v === 'string') return [...v.matchAll(/\{record:([^}]+)\}/g)].map(m => m[1])
  return Array.isArray(v) ? v.flatMap(recordNamesIn) : isMap(v) ? Object.values(v).flatMap(recordNamesIn) : []
}

/**
 * `startOf` reads the sample company an example starts from (`startsBeside`, fixture.ts). Without it a case with an example
 * is never `approved`: nobody looked whether its start is still the one approved.
 */
export function parseCase(file: string, text: string, startOf?: StartOf): { ok: true; value: AcceptanceCase } | { ok: false; problems: string[] } {
  const y = parseYamlLite(text)
  if (!y.ok) return { ok: false, problems: [`${y.line} 行目: ${y.error}`] }
  const doc = y.value
  const problems: string[] = []
  if (!isMap(doc)) return { ok: false, problems: ['name, kind, steps を書いてください'] }
  for (const k of Object.keys(doc)) if (!['name', 'kind', 'why', 'steps', 'example', 'approved'].includes(k)) problems.push(`知らない欄「${k}」`)
  if (typeof doc.name !== 'string' || !doc.name.trim()) problems.push('name（何を確かめるか、一文で）が要ります')
  if (doc.kind !== 'example' && doc.kind !== 'counterexample') problems.push('kind は example（こうなる）か counterexample（こうならない）です')
  if (!Array.isArray(doc.steps) || doc.steps.length === 0) problems.push('steps が要ります')
  const steps: Step[] = []
  const saved = new Set<string>()
  for (const [n, raw] of (Array.isArray(doc.steps) ? doc.steps : []).entries()) {
    const at = `steps[${n + 1}]`
    if (!isMap(raw)) { problems.push(`${at}: { … } で書いてください`); continue }
    const actions = STEP_ACTIONS.filter(a => a in raw)
    if (actions.length !== 1) { problems.push(`${at}: することを1つだけ書いてください（${STEP_ACTIONS.join(' / ')}）`); continue }
    const action = actions[0]
    const rule = STEP_KEYS[action]
    for (const k of Object.keys(raw)) {
      if (k !== action && k !== 'as' && k !== 'expect' && k !== 'save' && !rule.keys.includes(k)) problems.push(`${at}: ${action} に「${k}」は書けません`)
    }
    if (rule.as && typeof raw.as !== 'string') problems.push(`${at}: as（だれとして）が要ります`)
    if (!rule.as && 'as' in raw) problems.push(`${at}: ${action} は人として行いません（as は書けません）`)
    if ((action === 'act' || (action === 'operation' && 'record' in raw)) && typeof raw.record !== 'string') problems.push(`${at}: ${action} には record が要ります`)
    if ((action === 'approve' || action === 'approval' || action === 'reconcile') && !saved.has(String(raw[action]))) {
      problems.push(`${at}: 「${String(raw[action])}」は前の手順の save にありません`)
    }
    if (action === 'compute' && typeof raw.compute !== 'string') problems.push(`${at}: compute には業務の関数の名前を書きます`)
    // A record named before it exists is told here, without a server (a sample id's own existence is the run's to see).
    const record = action === 'read' ? raw.read : 'record' in raw ? raw.record : null
    const named = [...(typeof record === 'string' ? [record] : []), ...recordNamesIn(raw)]
    for (const id of new Set(named)) if (!RECORD_ID_RE.test(id) && !saved.has(id)) problems.push(`${at}: 記録「${id}」は、見本の id でも、前の手順の save の名前でもありません`)
    if ('input' in raw && !isMap(raw.input)) problems.push(`${at}: input は { 名前: 値 } です`)
    if (action === 'compute' && isMap(raw.expect)) {
      for (const k of Object.keys(raw.expect)) if (!['status', 'code', 'answer'].includes(k)) problems.push(`${at}: compute の expect に書けるのは status・code・answer です（「${k}」は書けません）`)
    }
    if ('save' in raw && action === 'compute') problems.push(`${at}: compute の答えは save できません（expect の answer で確かめます）`)
    if (action === 'sink' && raw.sink !== 'writes') problems.push(`${at}: sink: writes と書きます（届いた書き込みを数える）`)
    if ('expect' in raw) {
      if (!isMap(raw.expect)) problems.push(`${at}: expect は { … } です`)
      else if ('fields' in raw.expect && (action !== 'read' || !isMap(raw.expect.fields) || Object.keys(raw.expect.fields).length === 0)) problems.push(`${at}: expect の fields は、read の手順に { 欄: 値 } で書きます（1つ以上）`)
      else for (const k of Object.keys(raw.expect)) if (!(EXPECT_KEYS as readonly string[]).includes(k)) problems.push(`${at}: expect に「${k}」は書けません（${EXPECT_KEYS.join(' / ')}）`)
    }
    if (action === 'sink' && !(isMap(raw.expect) && 'writes' in raw.expect)) problems.push(`${at}: sink には expect: { writes: 数 } が要ります`)
    if ('save' in raw && (action === 'outside' || action === 'fault' || action === 'sink')) problems.push(`${at}: ${action} の答えは save できません`)
    if ('save' in raw) {
      if (typeof raw.save !== 'string' || !raw.save) problems.push(`${at}: save は名前です`)
      else if (RECORD_ID_RE.test(raw.save)) problems.push(`${at}: save の名前「${raw.save}」は見本の id と同じ形です（見分けられる名前にしてください。例: 月の行）`)
      else saved.add(raw.save)
    }
    steps.push({ action, raw })
  }
  const example = doc.example === undefined ? null : readExample(doc.example, problems)
  const start = example && startOf ? startOf(example.start) : null
  if (example && startOf && start === null) problems.push(`example.start の見本の会社「${example.start}」を読めません（ケースのフォルダの隣に置きます）`)
  const approved: Approval[] = []
  if (doc.approved !== undefined) {
    if (!Array.isArray(doc.approved)) problems.push('approved は [{ by, on, fingerprint }, …] です')
    else for (const [n, a] of doc.approved.entries()) {
      if (!isMap(a) || typeof a.by !== 'string' || !a.by.trim() || typeof a.on !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.on) || typeof a.fingerprint !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(a.fingerprint)) {
        problems.push(`approved[${n + 1}]: { by: 承認した人, on: YYYY-MM-DD, fingerprint: "sha256:…" } で書いてください`)
      } else approved.push({ by: a.by, on: a.on, fingerprint: a.fingerprint })
    }
  }
  if (problems.length) return { ok: false, problems }
  const fingerprint = caseFingerprint(doc.steps, example ? { example, start } : undefined)
  const newest = approved.at(-1)
  const approval = !newest ? 'proposed' : newest.fingerprint === fingerprint && (!example || start !== null) ? 'approved' : 'changed'
  return { ok: true, value: { file, name: doc.name as string, kind: doc.kind as AcceptanceCase['kind'], steps, approved, example, start, fingerprint, approval } }
}

/**
 * What the base branch's copy says about this one: approvals are only added (the base's are the first ones, unchanged),
 * and an approved case is not removed. `base` null: the file did not exist there.
 */
export function baseProblems(base: AcceptanceCase | null, now: AcceptanceCase | null): string[] {
  if (!base || base.approved.length === 0) return []
  if (!now) return ['承認済みのケースが消えています（消すのも承認した人の判断です。残してください）']
  const kept = base.approved.every((a, i) => now.approved[i] && a.by === now.approved[i].by && a.on === now.approved[i].on && a.fingerprint === now.approved[i].fingerprint)
  return kept ? [] : ['これまでの承認（approved）が書き換えられています。承認は足すだけです']
}
