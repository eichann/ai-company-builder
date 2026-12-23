/**
 * A browser flow (`flow.yaml`; design 「送らない試しと何サイトもまたぐ」 12-23 §3-2): company Skills of 「ブラウザ操作」 run
 * one after another — each on its own site, each under its own approval — and the one thing a flow adds: an id a write of an
 * earlier step made (the site's answer, `{made}` of `browser-skill.ts`) carried into a body field of a later step's write.
 *
 * **A flow adds no write.** Each step is an ordinary Skill with its own `browser.yaml`, frames and approval; the flow only
 * says the order and the wiring (`carry`). What is carried is only what the server already recorded as made by that earlier
 * step's write — never a value an AI or a page said — so the consultation AI never handles it (owner decision 12-23).
 *
 * The file's shape (format 1):
 *
 * ```yaml
 * flow: 1
 * steps:
 *   - skill: .claude/skills/apply-request
 *   - skill: .claude/skills/partner-entry
 *     carry:
 *       request_no: { from: 1, made: apply }   # this step's body field ← the id step 1's write target `apply` made
 * ```
 *
 * Pure (shared-core.md); knows no site and no service. Parsed with the core's strict YAML subset, then checked strictly —
 * every object exactly its keys (an unknown key refuses the file: an app or server that does not know it never runs the
 * flow). `browserFlowChildProblem` checks the wiring against the steps' own declarations once they are read.
 */
import { isSensitiveFieldName } from './browser-recording'
import { browserPromiseFieldName, browserSkillDeclarationFrom, BROWSER_SKILL_LIMITS, BROWSER_SKILL_WRITE_ID_RE, parseBrowserSkillPath, type BrowserSkillPlace, type BrowserSkillWrite } from './browser-skill'
import { isYamlMap, parseYamlLite, type YamlValue } from './yaml-lite'

/** The file's name inside the flow's Skill folder (beside its `SKILL.md`). */
export const BROWSER_FLOW_FILE = 'flow.yaml'

/** The only format this build reads. A later format is refused whole (never read in part). */
export const BROWSER_FLOW_FORMAT = 1

export const BROWSER_FLOW_LIMITS = Object.freeze({
  /** The file's size in UTF-8 bytes. */
  bytes: 4 * 1024,
  /** Steps of one flow (at least 2: one step is a Skill, not a flow). */
  steps: 8,
  /** Carried fields of one step. */
  carry: 8,
})

/** Where a carried value comes from: the id the write target `made` (its `id` in that step's `browser.yaml`) made in step `from`. */
export interface BrowserFlowCarry {
  /** The earlier step (1-based). */
  from: number
  /** The write target's `id` in that step's `browser.yaml`. */
  made: string
}

export interface BrowserFlowStep {
  /** The step's Skill by its path (`browserSkillPathOf`). */
  skill: string
  /** This step's body field → where its value comes from. Empty for the first step. */
  carry: Readonly<Record<string, BrowserFlowCarry>>
}

export interface BrowserFlow {
  steps: readonly BrowserFlowStep[]
}

/** Why a flow is refused: fixed words (never a piece of the file). */
export type BrowserFlowProblem =
  | 'too-large'
  | 'not-yaml'
  | 'not-object'
  | 'unknown-key'
  | 'bad-format'
  | 'bad-steps'
  | 'bad-skill'
  | 'skill-elsewhere'
  | 'same-skill'
  | 'bad-carry'
  | 'carry-first'
  | 'carry-later'

export const BROWSER_FLOW_PROBLEM_WORDS: Readonly<Record<BrowserFlowProblem, string>> = Object.freeze({
  'too-large': `flow.yaml が大きすぎます（${BROWSER_FLOW_LIMITS.bytes / 1024}KB まで）。`,
  'not-yaml': 'flow.yaml が読めません（使えない書き方があります）。',
  'not-object': 'flow.yaml は「flow:」と「steps:」の形で書いてください。',
  'unknown-key': 'flow.yaml に、この ACB が知らない項目があります。ACB を新しくするか、項目を消してください。',
  'bad-format': `flow.yaml の「flow:」は ${BROWSER_FLOW_FORMAT} にしてください。`,
  'bad-steps': `流れの手順は 2〜${BROWSER_FLOW_LIMITS.steps} 個にしてください。`,
  'bad-skill': '流れの手順は、Skill の場所（.claude/skills/<名前> など）で書いてください。',
  'skill-elsewhere': '流れに入れられるのは、この流れと同じ場所か全社の Skill だけです。',
  'same-skill': '同じ Skill を流れに2回は入れられません。',
  'bad-carry': `受け渡しの指定（carry）は、欄の名前ごとに「from: 前の手順の番号」と「made: 書き込み先の名前」を書いてください（${BROWSER_FLOW_LIMITS.carry}個まで）。`,
  'carry-first': '最初の手順には、受け渡しの指定（carry）は書けません。',
  'carry-later': '受け渡しの指定（carry）の from は、それより前の手順の番号にしてください。',
})

export type BrowserFlowParse = { ok: true; flow: BrowserFlow } | { ok: false; problem: BrowserFlowProblem }

const isMap = (v: unknown): v is Record<string, YamlValue> => isYamlMap(v as YamlValue | undefined)
const onlyKeys = (o: Record<string, unknown>, allowed: readonly string[]) => Object.keys(o).every(k => allowed.includes(k))
const utf8Length = (text: string): number => new TextEncoder().encode(text).length
/** A carried field: a body field name a promise may name, never a login / CSRF / session one (it holds a value). */
const carryFieldName = (k: unknown): k is string => browserPromiseFieldName(k) && !isSensitiveFieldName(k)

/**
 * The parsed value checked strictly, for the flow standing at `flowPath` (its own Skill folder). A step's Skill stands at the
 * flow's own place or the company's: a department's flow may use the company's Skills, the company's flow only the
 * company's (a member who may read the flow may read every step's Skill).
 */
export function browserFlowFrom(value: unknown, flowPath: string): BrowserFlowParse {
  const place = parseBrowserSkillPath(flowPath)
  if (!place) return { ok: false, problem: 'bad-skill' }
  if (!isMap(value)) return { ok: false, problem: 'not-object' }
  if (!onlyKeys(value, ['flow', 'steps'])) return { ok: false, problem: 'unknown-key' }
  if (value.flow !== BROWSER_FLOW_FORMAT) return { ok: false, problem: 'bad-format' }
  const raw = value.steps
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > BROWSER_FLOW_LIMITS.steps) return { ok: false, problem: 'bad-steps' }
  const steps: BrowserFlowStep[] = []
  const seen = new Set<string>([place.path])
  for (const [i, s] of raw.entries()) {
    if (!isMap(s)) return { ok: false, problem: 'bad-steps' }
    if (!onlyKeys(s, ['skill', 'carry'])) return { ok: false, problem: 'unknown-key' }
    const skill = typeof s.skill === 'string' ? parseBrowserSkillPath(s.skill) : null
    if (!skill) return { ok: false, problem: 'bad-skill' }
    if (!standsWithin(skill, place)) return { ok: false, problem: 'skill-elsewhere' }
    if (seen.has(skill.path)) return { ok: false, problem: 'same-skill' }
    seen.add(skill.path)
    const carry = carryOf(s.carry, i + 1)
    if (typeof carry === 'string') return { ok: false, problem: carry }
    steps.push(Object.freeze({ skill: skill.path, carry }))
  }
  return { ok: true, flow: Object.freeze({ steps: Object.freeze(steps) }) }
}

/** The file's text → the flow (size first, then the strict YAML subset, then the strict shape). */
export function parseBrowserFlow(text: string, flowPath: string): BrowserFlowParse {
  if (utf8Length(text) > BROWSER_FLOW_LIMITS.bytes) return { ok: false, problem: 'too-large' }
  const parsed = parseYamlLite(text)
  if (!parsed.ok) return { ok: false, problem: 'not-yaml' }
  return browserFlowFrom(parsed.value, flowPath)
}

/** A step's Skill at the flow's own place (its department, or the company's) or the company's. */
function standsWithin(skill: BrowserSkillPlace, flow: BrowserSkillPlace): boolean {
  return skill.department === null || skill.department === flow.department
}

/** One step's `carry` (`at`: its 1-based place); absent → none. */
function carryOf(v: unknown, at: number): Readonly<Record<string, BrowserFlowCarry>> | BrowserFlowProblem {
  if (v === undefined) return Object.freeze({})
  if (at === 1) return 'carry-first'
  if (!isMap(v)) return 'bad-carry'
  const keys = Object.keys(v)
  if (keys.length === 0 || keys.length > BROWSER_FLOW_LIMITS.carry) return 'bad-carry'
  const out: Record<string, BrowserFlowCarry> = {}
  for (const field of keys) {
    const c = v[field]
    if (!carryFieldName(field) || !isMap(c) || !onlyKeys(c, ['from', 'made'])) return 'bad-carry'
    if (typeof c.from !== 'number' || !Number.isSafeInteger(c.from) || c.from < 1) return 'bad-carry'
    if (c.from >= at) return 'carry-later'
    if (typeof c.made !== 'string' || !BROWSER_SKILL_WRITE_ID_RE.test(c.made)) return 'bad-carry'
    out[field] = Object.freeze({ from: c.from, made: c.made })
  }
  return Object.freeze(out)
}

/**
 * A step's Skill as the wiring needs it, from its approved `browser.yaml`: its write targets and the `id` of each target that
 * names one (id → 1-based place).
 */
export interface BrowserFlowChild {
  writes: ReadonlyArray<Pick<BrowserSkillWrite, 'fields' | 'body' | 'bind' | 'show' | 'confirm'>>
  writeIds: ReadonlyMap<string, number>
}

/**
 * A step's Skill as the wiring needs it, from its `browser.yaml` text — read by the one declaration rule
 * (`browserSkillDeclarationFrom`, which drops the targets' ids once it has placed them), then each target's `id` taken from the
 * same checked value by its place. Null when the declaration is refused (a step whose Skill cannot be read fits no wiring).
 */
export function browserFlowChildOf(text: string): BrowserFlowChild | null {
  if (utf8Length(text) > BROWSER_SKILL_LIMITS.bytes) return null
  const parsed = parseYamlLite(text)
  if (!parsed.ok) return null
  const declared = browserSkillDeclarationFrom(parsed.value)
  if (!declared.ok || !isMap(parsed.value) || !Array.isArray(parsed.value.writes)) return null
  const writeIds = new Map<string, number>()
  for (const [i, w] of parsed.value.writes.entries()) {
    if (isMap(w) && typeof w.id === 'string') writeIds.set(w.id, i + 1)
  }
  return { writes: declared.declaration.writes, writeIds }
}

/** Why a flow's wiring does not fit its steps' Skills (checked once every step's declaration is read). */
export type BrowserFlowChildProblem = 'steps-mismatch' | 'no-made' | 'no-field' | 'field-taken' | 'not-shown'

export const BROWSER_FLOW_CHILD_PROBLEM_WORDS: Readonly<Record<BrowserFlowChildProblem, string>> = Object.freeze({
  'steps-mismatch': '流れの手順の数と、読めた Skill の数が合いません。',
  'no-made': '受け渡しの made に書いた名前の書き込み先が、その手順の Skill にありません。',
  'no-field': '受け渡し先の欄が、その手順の Skill の書き込み先の body にありません。',
  'field-taken': '受け渡し先の欄は、決まった値（fields）や本人の値（bind）の欄にはできません。',
  'not-shown': '送る前に本人が確かめる書き込み先では、受け渡し先の欄を show で見せてください。',
})

/**
 * Null when every `carry` fits the steps' Skills (`children[i]` is step i + 1's): the `made` target is one the earlier step
 * declares, and the field is a free body field of at least one write target of this step — listed in its `body`, never fixed
 * (`fields`) or bound to the person's value (`bind`) in any target, and shown to the person (`show`) on every
 * `confirm: person` target that lists it (what they press for, they see). A field no target lists could never be sent.
 */
export function browserFlowChildProblem(flow: BrowserFlow, children: readonly BrowserFlowChild[]): BrowserFlowChildProblem | null {
  if (children.length !== flow.steps.length) return 'steps-mismatch'
  const has = (o: Readonly<Record<string, string>> | undefined, k: string) => o !== undefined && Object.prototype.hasOwnProperty.call(o, k)
  for (const [i, step] of flow.steps.entries()) {
    const child = children[i]
    for (const [field, c] of Object.entries(step.carry)) {
      if (!children[c.from - 1].writeIds.has(c.made)) return 'no-made'
      if (child.writes.some(w => has(w.fields, field) || has(w.bind, field))) return 'field-taken'
      const listing = child.writes.filter(w => w.body?.includes(field) === true)
      if (listing.length === 0) return 'no-field'
      if (listing.some(w => w.confirm === 'person' && !has(w.show, field))) return 'not-shown'
    }
  }
  return null
}
