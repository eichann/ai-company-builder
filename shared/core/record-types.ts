/**
 * Type definitions of the light ontology (stage 4-1, 「型の仕組み」): one file
 * per type at `.acb/types/<name>.md` in the company repository, its
 * definition in the YAML frontmatter (English keys, Japanese `label`s), its
 * body free text for people. One copy for the server's indexer, the push
 * checker (which refuses a definition that removes or renames something) and
 * the app (typed tools, later screens).
 *
 * A definition says only what the state engine may do (owner decision 案 B,
 * ontology §17.7): fields and where each value lives (`source: file` = the
 * record's text, `source: server` = the company map, written only by the
 * engine), links to other records or files, the states, and the actions
 * (from → to, who may — and who may with someone's OK —, whom to notify, files to attach, note rule, history
 * line, decision flag). No expressions, computed fields, cascades, timers or
 * outside sends: there is nothing in the schema to write them with.
 *
 * Versions (ontology 0.18-3): additive changes (a field, link, state, action
 * or interface added; labels, `who`, `notify` changed) need a higher
 * `version`; removing or renaming anything, or changing what a value means
 * (kind, source, target, cardinality, storage), is refused until a migration
 * tool exists (`compareTypeDefinitions`).
 */
import { parseSeenOnSite, seenOnSiteProblems, type SeenOnSite } from './seen-on-site'
import { parseTypeRules, type TypeRule } from './type-rules'
import { parseCreateWho, parseUniqueKeys, type UniqueKey } from './type-create'
import { parseWhoList, sameWhoList, whoWordsAsSubjects, type WhoSubject } from './who-subjects'
import { parseTypeWaits, type TypeWait } from './type-waits'
import { isYamlMap, parseYamlLite, splitFrontmatter, type YamlValue } from './yaml-lite'

/** Type, field, link, state, action and argument names: English, lower case. */
export const ONTOLOGY_NAME_RE = /^[a-z][a-z0-9_]{0,39}$/

export const FIELD_KINDS = ['text', 'long_text', 'number', 'date', 'datetime', 'boolean', 'person', 'choice', 'record', 'tags'] as const
export type FieldKind = typeof FIELD_KINDS[number]
/** Kinds that hold no words of anyone's: one of a declared list, a figure, a day, a person or a record. Any other may hold a sentence. */
const WORDLESS_KINDS: readonly FieldKind[] = ['number', 'date', 'datetime', 'boolean', 'choice', 'person', 'record']
export const holdsWords = (kind: FieldKind | undefined): boolean => kind === undefined || !WORDLESS_KINDS.includes(kind)

/**
 * Kind `tags` (owner decision 2026-11-01, 「何個も値を持てる項目」): a list of
 * short words (タグ), server-sourced only. A value is given as an array of
 * strings; each is NFC-normalized, trimmed, its inner whitespace runs made
 * one space; empty entries and repeats are dropped (first one kept, order
 * kept). Stored — and kept in the ledger — as the JSON text of that array
 * (`["急ぎ","見積"]`; no tags = null), so every record value stays one scalar.
 */
export const TAGS_MAX_COUNT = 20
export const TAG_MAX_LENGTH = 40
// eslint-disable-next-line no-control-regex
const TAG_FORBIDDEN_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

/** One tag as stored, or null when it is not a usable tag (empty, too long, control characters). */
export function normalizeTag(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > TAG_MAX_LENGTH * 4) return null
  if (TAG_FORBIDDEN_RE.test(value.replace(/[\t\n\r]/g, ' '))) return null
  const t = value.normalize('NFC').replace(/\s+/g, ' ').trim()
  if (t === '' || [...t].length > TAG_MAX_LENGTH) return null
  return t
}

/** A tags value as stored (JSON text, or null for none), or an error text (Japanese, for the member). */
export function normalizeTagsValue(value: unknown): string | null | { error: string } {
  if (value === null) return null
  const problem = { error: `タグは ${TAG_MAX_LENGTH} 文字までの言葉を ${TAGS_MAX_COUNT} 個まで、文字の並びで入れてください` }
  if (!Array.isArray(value) || value.length > TAGS_MAX_COUNT * 2) return problem
  const out: string[] = []
  for (const v of value) {
    const t = normalizeTag(v)
    if (t === null) return problem
    if (!out.includes(t)) out.push(t)
  }
  if (out.length > TAGS_MAX_COUNT) return problem
  return out.length === 0 ? null : JSON.stringify(out)
}

/** The tags of a stored value (anything unreadable = none). */
export function parseTagsValue(stored: unknown): string[] {
  if (typeof stored !== 'string') return []
  try {
    const v: unknown = JSON.parse(stored)
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []
  } catch {
    return []
  }
}

/**
 * A value of kind `date`: a day (`2026-11-05`) or a day with a time of day
 * (`2026-11-05T15:00`, the company's own clock, no zone — a due 「15時まで」).
 * Both sort correctly as text (a day before its own times), so existing
 * date-only values stay valid and ordered.
 */
export const DATE_VALUE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):([0-5]\d))?$/

export function isDateValue(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const m = DATE_VALUE_RE.exec(value)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const day = new Date(Date.UTC(y, mo - 1, d))
  return day.getUTCFullYear() === y && day.getUTCMonth() === mo - 1 && day.getUTCDate() === d
}
export type FieldSource = 'file' | 'server'
export type NoteRule = 'none' | 'optional' | 'required'
/** Where a type's records live: always a file, never (server only), or server first and a file once there is content (0.6). */
export type RecordStorage = 'file' | 'server' | 'either'
/** Approval tiers (0.3-4): none (recorded only), undoable later, prior approval. */
export type ApprovalTier = 'none' | 'undoable' | 'prior'

/**
 * Where an action (or a business plugin's operation) may be called from (plan 4b §5-13,
 * `.claude/rules/plugin-frame.md`): `screen` = the core app's own screens and the member's
 * consultation, `plugin` = a plugin's screen through its bridge, `run` = an automated run
 * (S10b) under the member's authority. Approving and sending are never any of these: they
 * stay on the core's cards (their own services).
 */
export const ACTION_VIA = ['screen', 'plugin', 'run'] as const
export type ActionVia = typeof ACTION_VIA[number]
/** Without `via`: the core's screens and automated runs, never a plugin's screen. */
export const DEFAULT_ACTION_VIA: readonly ActionVia[] = ['screen', 'run']
/** Where this action / operation may be called from (`via`, else the default). */
export const viaOf = (a: { via?: ActionVia[] }): readonly ActionVia[] => a.via ?? DEFAULT_ACTION_VIA

/**
 * A call, as the two things a `via` word decides together (design 組み直し 12/20 §3-4): where it comes from
 * (どこから: the core's own screens and the member's consultation, a plugin's screen, an unattended run) and who makes
 * it (a person, or an AI). Entrances are not places: the phone page is the core's, a plugin step's AI or the person's
 * AI over MCP will each be read as a place and a maker here, in one table, never by a new `via` meaning.
 */
export const CALL_PLACES = ['core', 'plugin', 'run'] as const
export type CallPlace = typeof CALL_PLACES[number]
export interface Call { from: CallPlace; by: 'person' | 'ai' }
/** 上限: the most a place lets in — the person only (`person`), or the AI too (`ai`). */
export type CallCeiling = 'person' | 'ai'

/**
 * How each `via` word reads: the place it opens, and that place's ceiling. A reading only — the YAML, the stored
 * definitions and their meaning are unchanged (tests/unit/call-reach.test.ts compares it with the old rule).
 */
export const VIA_READING: { readonly [V in ActionVia]: { readonly from: CallPlace; readonly upto: CallCeiling } } = {
  // The core's screens (a person's session) and the member's own consultation AI.
  screen: { from: 'core', upto: 'ai' },
  // A plugin's screen, through its bridge: the person using it.
  plugin: { from: 'plugin', upto: 'person' },
  // An unattended run (「AI の番」, a plugin step's run, a job): its AI.
  run: { from: 'run', upto: 'ai' },
}

/** The places an action / operation opens (its `via`, else the default), each with its ceiling. */
export function reachOf(a: { via?: ActionVia[] }): ReadonlyMap<CallPlace, CallCeiling> {
  return new Map(viaOf(a).map(v => [VIA_READING[v].from, VIA_READING[v].upto] as const))
}

/** May this call run it: its place is opened, and the maker is within that place's ceiling. */
export function reaches(a: { via?: ActionVia[] }, call: Call): boolean {
  const upto = reachOf(a).get(call.from)
  return upto !== undefined && (call.by === 'person' || upto === 'ai')
}

/**
 * The call an actor makes: through a plugin's screen when the door marked it so, an AI bound to a run from that run,
 * anything else from the core (a person's session, the member's consultation).
 */
export const callOf = (actor: { kind: 'human' | 'ai'; runId?: string | null; via?: unknown }): Call => ({
  from: actor.via ? 'plugin' : actor.kind === 'ai' && actor.runId ? 'run' : 'core',
  by: actor.kind === 'ai' ? 'ai' : 'person',
})

/**
 * Parse a `via` list: a non-empty list of `ACTION_VIA` without repeats. A string is the
 * problem (Japanese, naming `where`).
 */
export function parseVia(v: unknown, where: string): ActionVia[] | string {
  const l = Array.isArray(v) ? v : typeof v === 'string' ? [v] : null
  if (!l || l.length === 0 || !l.every(x => typeof x === 'string' && (ACTION_VIA as readonly string[]).includes(x)) || new Set(l).size !== l.length) {
    return `${where}の via は ${ACTION_VIA.join(' / ')} の並びで書いてください（同じものは1回だけ）`
  }
  return l as ActionVia[]
}

export interface FieldDef {
  label: string
  kind: FieldKind
  source: FieldSource
  /** kind choice: the allowed values. */
  options?: string[]
  /**
   * kind choice: how an option is shown to people (YAML `option_labels`, e.g.
   * `{ a: A（高）, b: B（中） }`); an option without one is shown as it is.
   * Display only: values are stored, queried and written as the options.
   */
  optionLabels?: Record<string, string>
  /** kind record: the type of the record it names. */
  target?: string
  /**
   * YAML `money: true` (kind number, source server): the field holds money (a
   * deal's 金額). Whoever writes it — any plugin operation, in any step,
   * through any mapping — asks a person first: never `auto`, never `ok_from`,
   * only an approval request (plugins.md "Money"). A type's action cannot set
   * it and a create cannot fill it. Absent = not money (left out, so stored
   * definitions compare equal); removing it is a breaking change.
   */
  money?: true
  /**
   * YAML `on_create: refuse` (source server): the field is never given when a record is made — by a screen, the core's
   * screens, an AI or a direct call — so only what sets it later (a type's action, under its `who`) decides it. What the server fills
   * itself (a まとまり's 責任者, who asked) and what its services copy from an outside system are not calls and stay.
   * Absent = may be given (left out, so stored definitions compare equal); taking it away is a breaking change.
   */
  onCreate?: 'refuse'
  /**
   * YAML `seen_on_site` (kind choice, source server): the field keeps what a site shows of the record's thing, compared by
   * the app with the words written there (seen-on-site.ts). Absent = none (left out, so stored definitions compare equal);
   * changing or dropping it keeps what was recorded and is not breaking.
   */
  seenOnSite?: SeenOnSite
}

/** Whether `field` of the type holds money (`money: true`). */
export const isMoneyField = (def: Pick<TypeDefinition, 'fields'> | undefined, field: string): boolean =>
  def !== undefined && Object.prototype.hasOwnProperty.call(def.fields, field) && def.fields[field].money === true

export interface LinkDef {
  label: string
  /**
   * A type name, or `file` for files of the company folder — or, with
   * `targetIsInterface`, an interface name (YAML `interface: bundle`): any
   * record whose type implements it (owner decision 2026-11-01, 「まとまり」).
   */
  target: string
  /** The target is an interface in `INTERFACES` (absent otherwise, so stored definitions compare equal). */
  targetIsInterface?: true
  cardinality: 'one' | 'many'
  /** The name the other side shows the link under (a label only; nothing is stored twice). */
  inverse?: string
  /**
   * YAML `origin: true` (出どころ, owner decision 2026-11-02): where the record came from — the
   * meeting a task is homework of, the message it answers, what the AI made for it. History, not
   * filing: set when the record is made (or by the action that makes it), never linked or
   * removed afterwards by hand (records.md "Linking records later"). Absent otherwise (so
   * stored definitions compare equal); adding or dropping it is not breaking.
   */
  origin?: true
}

export interface ActionDef {
  label: string
  /** States the action starts from; null = any state. */
  from: string[] | null
  /** The state it moves to; null = the state stays (e.g. reassigning). */
  to: string | null
  /** Who may: person fields of the record, or `ai`, `dept_manager`, `admin`, `anyone`. */
  who: string[]
  /** Whom to tell: person fields or person arguments. */
  notify: string[]
  /** Links (target `file`) whose files are sent first and whose versions are recorded. */
  attach: string[]
  note: NoteRule
  /** Append a line to the record's history (経緯) when done. */
  historyLine: boolean
  /** Keep the ledger entry as a decision (判断の記録, §13.2 案 Y). */
  decision: boolean
  approval: ApprovalTier
  /** Arguments; each names a server field of the same kind, which the action sets. All required, but for `optional`. */
  args: Record<string, FieldKind>
  /**
   * YAML `optional`: arguments a call may leave out. A field left out keeps its value and is in no ledger entry; `null`
   * is refused as for any argument (leaving out is never emptying), and so is a call that gives nothing at all
   * (`givesNothing`). Absent = every argument is required (left out of the definition then).
   */
  optional?: string[]
  /**
   * For a type implementing `work`: the person field or argument whose
   * value becomes `next_actor` (whose turn it is next). A copy, not an expression.
   */
  handTo: string | null
  /**
   * YAML `ok_from`: person fields whose holder may ALSO do this action when
   * they say whose OK it was (owner decision 2026-11-01: the assignee
   * completes a task the boss OK'd). The engine then requires `ok.by` (a
   * member who reads the record, not the actor) or `ok.note` (an OK from
   * outside ACB) and writes them into the type's `ok_by` / `ok_note` fields,
   * which the parser requires. Never the AI. Absent = nobody beyond `who`
   * (left out of the definition then, so existing stored JSON compares equal).
   */
  okFrom?: string[]
  /**
   * YAML `who_unless` (task version 9, 「終わったら：確かめてから」): `who` entries that do NOT
   * qualify while the record's server choice fields hold the given options —
   * `{ assignee: { when_done: check } }`: the assignee completes a task unless it is to be
   * checked first. Every condition of an entry must hold for it to be dropped; an empty value
   * matches no option. The entry is dropped for the person and for their delegate alike; an
   * `ok_from` naming the same field still applies (the OK path). Absent = `who` as written
   * (left out of the definition then, so existing stored JSON compares equal). `actionWho`.
   */
  whoUnless?: Record<string, Record<string, string>>
  /**
   * YAML `who_fallback` (decision version 6, owner decision 2026-11-07): `who` entries that qualify
   * only while the record has none of its own people for the action — none of `who`'s person fields
   * and `link:<name>.<field>` entries names a member who can read the record (no まとまり, a まとまり
   * without a 責任者, or one whose 責任者 cannot read it). Never widens who reads the record; it only
   * says who decides when nobody named does. Absent = none (left out of the definition then).
   */
  whoFallback?: string[]
  /**
   * YAML `ai_on_request` (task version 15, reply_request version 6; owner decision 2026-11-26
   * 「AI に完了を頼めるようにする」): person fields of `who` whose holder may ALSO have their own AI run
   * the action, when they asked for it in a conversation they are in. Never widens who acts: only the
   * member held in that field (never a delegate) and only while that field qualifies in `who` now
   * (`who_unless` applied). The server alone decides the rest at every call — the member's own
   * setting on, a record token of a turn the member started (never one bound to an execution run),
   * at most `AI_ASKED_PER_TURN` a turn (records.md "The AI at the member's request"). Absent = none
   * (left out of the definition then, so existing stored JSON compares equal); an app or server that
   * does not know the key ignores it, so the AI stays refused there.
   */
  aiOnRequest?: string[]
  /**
   * YAML `links`: record links (not file links) the action may set (task
   * version 5: `set_bundle` → `bundle`, `finish_prep` → `prepared`). The body
   * gives `links: { <name>: id | [ids] | null }`; a link left out stays as it
   * is. Each target must be a live record of this company the actor reads,
   * of the link's type (or implementing its interface). Absent = none.
   */
  links?: string[]
  /**
   * YAML `via`: where the action may be called from (`ACTION_VIA`). Absent =
   * `DEFAULT_ACTION_VIA` (left out of the definition then, so existing stored
   * JSON compares equal). `plugin` is refused on an action with `approval: prior`.
   */
  via?: ActionVia[]
}

export interface TypeDefinition {
  name: string
  label: string
  version: number
  implements: string[]
  storage: RecordStorage
  fields: Record<string, FieldDef>
  links: Record<string, LinkDef>
  states: string[]
  /**
   * YAML `state_labels: { <state>: <shown as> }` (owner decision 2026-11-24): how a state is shown
   * to people (「準備中」 for `planning`), like a choice's `option_labels`. Display only: states are
   * stored, queried, compared and written by their names. A state without one is shown by the
   * app's own words for it, else as it is (`stateWord`, client/shared/thing-words.ts). Absent =
   * none (left out of the definition then, so stored definitions compare equal). Adding,
   * changing or dropping one is not breaking (a higher `version`, like any change).
   */
  stateLabels?: Record<string, string>
  initial: string | null
  /** States in which nothing is waiting for anyone (done, cancelled…): not anyone's turn. */
  final: string[]
  /**
   * YAML `create_states`: states a create may start in instead of `initial`
   * (task version 5: `preparing`, the AI's turn before the person's). Absent = only `initial`.
   */
  createStates?: string[]
  /**
   * YAML `proposal_states` (task version 11, owner decision 2026-11-02 「AI のタスクの案」): states
   * where the record is only a proposal (案) — nobody's turn, nobody told on entering it, left out
   * of 「あなたの番」 and the turn lists, until a person takes it up. Not final (it can still
   * become work). Absent = none (so stored definitions compare equal). `noTurnStates`.
   */
  proposalStates?: string[]
  /**
   * YAML `place_follows: <link name>` (owner decision 2026-11-23, step 2a): a record of this type
   * belongs to the record that link points to, and its 見える範囲 follows that parent's — copied
   * when it is made, never wider than the parent. Names a record link of this type with
   * cardinality `one` that is not an origin link (interface or type target); the type is stored on
   * the server (not `storage: file`). Removing it or naming another link is breaking
   * (`compareTypeDefinitions`): what is made next would no longer be held to its parent.
   * The engine applies it (step 2b: server/src/services/record-engine/bundle-place.ts
   * `followLinkName`; the core `task` declares `bundle`). Absent = none (left out of the
   * definition then, so stored definitions of other types compare equal).
   */
  placeFollows?: string
  /**
   * YAML `auto_match: true | false` (design 2026-12-13 §9-5, 「自動でまとめる印」): whether records of this type are
   * matched automatically (名寄せ: the same address / company domain → the same 相手). Only on a type claiming `actor`.
   * Absent = marked (`autoMatchesIdentity`; owner decision 2026-12-14: claiming `actor` under either name keeps
   * matching on) — left out of the definition then, so stored definitions compare equal.
   */
  autoMatch?: boolean
  actions: Record<string, ActionDef>
  /**
   * YAML `rules`: what must hold of a record's values, whichever way they are written (type-rules.ts). Absent = none
   * (left out of the definition then, so stored definitions compare equal). Adding, changing or dropping one is not
   * breaking; the kit's upgrade-test says what it lets through or stops.
   */
  rules?: Record<string, TypeRule>
  /** YAML `create_who`: who may make a record of the type (type-create.ts). Absent = whoever reads it, as before. */
  createWho?: string[]
  /** YAML `unique`: combinations of fields no two records hold alike (type-create.ts). Absent = none. */
  unique?: Record<string, UniqueKey>
  /**
   * YAML `audience` (owner decision 2026-12-23 案B): who reads a record of the type, in the "who" vocabulary
   * (who-subjects.ts) — `- field: <person field>` (whoever it holds now) and `- role: <role of the plugin>` (its holders
   * now). One more condition over every other rule of the record, read in the one read gate
   * (server/src/services/record-access.ts): it only narrows. Owners and admins pass it (never past 「持ち主だけ」
   * 「この人たちだけ」); a department manager only when it names them. A field it names may not be changed by `anyone`.
   * Dropping or changing it is breaking (`compareTypeDefinitions`): what was made would be read wider. Absent = none.
   */
  audience?: WhoSubject[]
  /**
   * YAML `waits`: how long a record may stay in a state before someone is told (type-waits.ts). Absent = none (left out
   * of the definition then, so stored definitions compare equal). Adding, changing or dropping one is not breaking:
   * nothing is stored for a wait.
   */
  waits?: Record<string, TypeWait>
}

/**
 * The person fields that make a record the member's for an AI-only action (`who: [ai]`): the one it
 * waits for (`assignee`, `next_actor` — the same rule as 「AI の番」, services/records.ts `aiTurnOf`)
 * or the one who asked for it (`requested_by`: a task the member's consultation made in 準備中 for a
 * colleague). Audit B-M4: never another member's or another department's record.
 */
export const AI_ONLY_OWNER_FIELDS = ['assignee', 'next_actor', 'requested_by'] as const

/**
 * The `who` of an action on a record holding `fields` (its `who_unless` applied): what the engine
 * checks and what a screen offers from. Pure.
 */
export function actionWho(action: Pick<ActionDef, 'who' | 'whoUnless'>, fields: Readonly<Record<string, unknown>>): string[] {
  const unless = action.whoUnless
  if (!unless) return action.who
  return action.who.filter(w => {
    const when = Object.prototype.hasOwnProperty.call(unless, w) ? unless[w] : undefined
    return !when || !Object.entries(when).every(([field, option]) => fields[field] === option)
  })
}

/**
 * `ai_on_request`: the field through which `userId`'s own AI may run the action at their request on a
 * record holding `fields` — one the action lists, holding exactly that member, and still in `who` now
 * (`actionWho`: a 「確かめてから」 task's assignee does not complete it, so neither does their AI). Null
 * otherwise. Only the type's say: the server adds the setting, the turn and the cap. Pure.
 */
export function aiOnRequestField(action: Pick<ActionDef, 'who' | 'whoUnless' | 'aiOnRequest'>, fields: Readonly<Record<string, unknown>>, userId: string): string | null {
  if (!action.aiOnRequest || action.aiOnRequest.length === 0) return null
  const who = actionWho(action, fields)
  return action.aiOnRequest.find(f => who.includes(f) && typeof fields[f] === 'string' && fields[f] === userId) ?? null
}

/**
 * The record's own title as an action argument (task version 16 「件名を直す」, owner decision 2026-11-27): an
 * action's `args: { title: text }` on a type stored on the server names the record's 件名 — what the title of
 * every record is — never a server field (a type's `title` field can only be `source: file`, the heading of a
 * record file). The engine writes it to the record and keeps the change in the ledger as `RECORD_TITLE_CHANGE`
 * (record-ledger.ts).
 */
export const RECORD_TITLE_ARG = 'title'

/** Whether `action` sets the record's own title (`RECORD_TITLE_ARG`) on a record of `def`. Pure. */
export function setsRecordTitle(def: Pick<TypeDefinition, 'storage'>, action: Pick<ActionDef, 'args'>): boolean {
  return Object.prototype.hasOwnProperty.call(action.args, RECORD_TITLE_ARG) && def.storage === 'server'
}

/** The longest title a record may have (a create and 「件名を直す」 alike). */
export const RECORD_TITLE_MAX = 200

/**
 * A record's title as given by a person or an AI — one rule for a create and 「件名を直す」: a string, NFC,
 * trimmed, 1–`RECORD_TITLE_MAX` characters, one line (no control or line-separator characters). The
 * normalized title, or the problem (a fixed sentence: never the value). Pure.
 */
export function normalizeRecordTitle(value: unknown): { title: string } | { error: string } {
  if (typeof value !== 'string') return { error: `title: 1–${RECORD_TITLE_MAX} characters` }
  const title = value.normalize('NFC').trim()
  if (title === '' || title.length > RECORD_TITLE_MAX) return { error: `title: 1–${RECORD_TITLE_MAX} characters` }
  if (TAG_FORBIDDEN_RE.test(title)) return { error: 'title: one line' }
  return { title }
}

/**
 * A title the server's own services take from outside (a calendar event's name, a mail subject) folded onto one line —
 * every run of control or line-separator characters becomes one space — before `normalizeRecordTitle`, so a line
 * break never refuses what a service records. A person's and an AI's title are refused instead. Pure.
 */
export function titleOnOneLine(value: string): string {
  return value.replace(new RegExp(`${TAG_FORBIDDEN_RE.source}+`, 'g'), ' ')
}

/** Whether a call may leave the argument `name` of `action` out (`optional`): the field then stays as it is. */
export function mayLeaveOut(action: Pick<ActionDef, 'optional'>, name: string): boolean {
  return action.optional?.includes(name) ?? false
}

/** The action as one call uses it: without the arguments it left out. What a call does (`isCorrection`) is read from this. */
export function asGiven<A extends Pick<ActionDef, 'args' | 'optional'>>(action: A, given: Readonly<Record<string, unknown>>): A {
  return action.optional ? { ...action, args: Object.fromEntries(Object.entries(action.args).filter(([n]) => !mayLeaveOut(action, n) || given[n] !== undefined)) } : action
}

/** What a call that gives none of the arguments is told, when every one may be left out and the action does nothing else. */
export const NOTHING_GIVEN = { error: '直すものを1つは入れてください', code: 'ARG_REQUIRED' } as const

/** Whether a call of an action that only sets fields gives none of them: every argument may be left out, and all were. */
export function givesNothing(action: Pick<ActionDef, 'to' | 'args' | 'optional'>, given: Readonly<Record<string, unknown>>): boolean {
  const names = Object.keys(action.args)
  return action.to === null && names.length > 0 && names.every(n => mayLeaveOut(action, n) && given[n] === undefined)
}

/** How many actions the AI may run at the member's request in one conversation turn (one record token). */
export const AI_ASKED_PER_TURN = 20

/**
 * **A correction of words** (task version 16: 件名を直す, 目的を直す): an action that only rewrites text — no state
 * change, no record links, at least one argument and every one of them text (the record's title, `text` or
 * `long_text` fields), and nothing else said of it: nobody told (`notify`), no hand-over (`hand_to`), no attached
 * files, no OK statement, no approval, not a decision. Read from what the definition already says, so a company's
 * or a plugin's type gets no new key to learn and anything more than words is never one. Pure.
 */
export function isCorrection(action: Pick<ActionDef, 'to' | 'args' | 'links' | 'notify' | 'handTo' | 'attach' | 'okFrom' | 'approval' | 'decision'>): boolean {
  const kinds = Object.values(action.args)
  return action.to === null && (action.links?.length ?? 0) === 0 && kinds.length > 0 && kinds.every(k => k === 'text' || k === 'long_text')
    && action.notify.length === 0 && action.handTo === null && action.attach.length === 0 && (action.okFrom?.length ?? 0) === 0
    && action.approval === 'none' && !action.decision
}

/** Fields whose value only says something: never who a record is for, what it points at, or a file. */
const SAID_KINDS: readonly FieldKind[] = ['text', 'long_text', 'number', 'date', 'datetime', 'boolean', 'choice', 'tags']

/**
 * What each thing an action's definition can say does when what started it is an answer anyone could write: `free` says
 * only who may, from where or what it is called; the others are refused unless empty. A new key of `ActionDef` does not
 * compile until it is placed here, and a key this build does not know is refused.
 */
const FROM_AN_ANSWER: Record<keyof ActionDef, 'free' | 'args' | 'approval' | 'state' | 'links' | 'more'> = {
  label: 'free', from: 'free', who: 'free', whoUnless: 'free', whoFallback: 'free', aiOnRequest: 'free', via: 'free',
  // A person's OK only, never the AI's; the note is words, held where the record's words are.
  okFrom: 'free', note: 'free', optional: 'free',
  args: 'args', approval: 'approval', to: 'state', links: 'links',
  handTo: 'more', notify: 'more', attach: 'more', decision: 'more', historyLine: 'more',
}

export interface AnswerBreaches {
  state: boolean
  /** Arguments that write something other than what is said: a person, another record, money. */
  fields: string[]
  links: boolean
  /** Anything else it does besides writing fields. */
  more: boolean
}

/**
 * The one rule for what an action may do when what started it is an answer anyone could write (a business plugin's
 * `mail_reply` step): write what was said into the record's own fields, and nothing else. Asked of the package's types
 * when it is checked, and of the definition in force right before such a run writes. Null: it may. Pure.
 */
export function answerBreaches(def: Pick<TypeDefinition, 'fields'>, action: ActionDef): AnswerBreaches | null {
  const found: AnswerBreaches = { state: false, fields: [], links: false, more: false }
  for (const [key, value] of Object.entries(action)) {
    const is = Object.prototype.hasOwnProperty.call(FROM_AN_ANSWER, key) ? FROM_AN_ANSWER[key as keyof ActionDef] : 'more'
    if (is === 'free' || value === undefined || value === null || value === false || (Array.isArray(value) && value.length === 0)) continue
    if (is === 'args') {
      found.fields = Object.entries(action.args).filter(([f, kind]) => !SAID_KINDS.includes(kind)
        || (def.fields[f] !== undefined && !SAID_KINDS.includes(def.fields[f].kind)) || isMoneyField(def, f)).map(([f]) => f)
    } else if (is === 'approval') found.more ||= value === 'prior' || (value !== 'none' && value !== 'undoable')
    else found[is] = true
  }
  return found.state || found.links || found.more || found.fields.length > 0 ? found : null
}

/**
 * Whether the member's own setting 「AI に完了を頼めるようにする」 governs an `ai_on_request` action: every one but a
 * correction of words (`isCorrection`), which needs the turn the member started and nothing else — it ends nothing,
 * is recorded and undone (owner decision 2026-11-27). Pure.
 */
export function aiAskedNeedsSetting(action: Parameters<typeof isCorrection>[0]): boolean {
  return !isCorrection(action)
}

/**
 * The member's own AI taking back one of the member's recent changes at their request (records.md "The AI at the
 * member's request", 「取り消して」): only an entry the member made (themselves or their AI) at most this long ago.
 */
export const AI_UNDO_WINDOW_MS = 24 * 60 * 60_000

/**
 * What the member's setting 「AI に完了を頼めるようにする」 opens to their AI, in the screens' words: the off sentence below,
 * the AI's instructions and the setting's description in 設定 read this one list (a new `ai_on_request` action that needs
 * the setting adds its words here). A business plugin's actions are one entry together, never named one by one: a
 * company may have any, and the core knows none of them.
 */
export const AI_ASKED_SETTING_WORDS: readonly string[] = [
  '完了にする', '終わりにする', 'もう返した', 'アーカイブ', '済んだ', '引き受ける', '確かめる人', '終わったら', 'プロジェクトの期限', '責任者',
  '業務の画面の操作のうち、AI に頼めるもの',
]

/** The refusals of the AI at the member's request: fixed sentences the AI relays as they are. */
export const AI_ASKED_REFUSALS = {
  /** The member's own setting is off (asked only for an action that ends the record: `aiAskedNeedsSetting`). */
  off: { code: 'AI_ASK_OFF', error: `「AI に完了を頼めるようにする」がオフのため、AI からはできません（${AI_ASKED_SETTING_WORDS.join('・')}）。設定の「AI に任せること」でオンにすると、AI に頼めるようになります（それまではご自身で押してください）。` },
  /** The AI's undo outside a turn the member started (a plain token, a run). */
  undoNotAsked: { code: 'NOT_ALLOWED', error: '取り消しは、メンバー本人がこの会話で頼んだときだけ AI からできます。' },
  /** The AI's undo of someone else's change. */
  undoNotOwn: { code: 'NOT_ALLOWED', error: 'AI が取り消せるのは、メンバー本人（またはその AI）の変更だけです。ほかの人の変更は、その人か管理者が取り消します。' },
  /**
   * The AI's undo of a change whose action the AI may not run itself (`who` without `ai`, and not an `ai_on_request` action
   * the member holds now; a decision's そうです / 違う / 取り消す, やることにする, やり直す, 戻す…), one needing prior approval, or one
   * whose `via` leaves out the member's consultation.
   */
  undoNotAiAction: { code: 'NOT_ALLOWED', error: 'この変更は AI からは取り消せません（AI がしてよい操作ではないため）。取り消すときは、カードの［取り消す］か画面から行ってください。' },
  /** The AI's undo of the inbox's own entry the assignee may take back (受信トレイから外れた, Gmail でアーカイブした). */
  undoMailbox: { code: 'NOT_ALLOWED', error: 'Gmail の受信トレイから外れた・Gmail でもアーカイブした、という変更は、AI からは戻せません。来た連絡のカードや知らせの［元に戻す］から戻してください（Gmail の受信トレイにも戻ります）。' },
  /** The AI's undo of a change older than `AI_UNDO_WINDOW_MS`. */
  undoTooOld: { code: 'UNDO_TOO_OLD', error: 'AI が取り消せるのは、この24時間の変更だけです。それより前の変更は、ご自身で画面から取り消すか、改めて操作してください。' },
  /** More than `AI_ASKED_PER_TURN` in one turn. */
  limit: { code: 'AI_ASK_LIMIT', error: `AI が一度のやりとりで頼まれて変えられるのは ${AI_ASKED_PER_TURN} 件までです。続きは、もう一度頼んでください。` },
} as const

/** The server fields an action with `ok_from` writes (whose OK it was / an OK from outside ACB). */
export const OK_FIELDS = { by: 'ok_by', note: 'ok_note' } as const

/**
 * Who-values that are not field names. `system` (owner decision 2026-11-05): only the server's own
 * services move it (through the service writer) — never a member, an admin, nor anyone's AI; the
 * engine refuses it to everyone, and no screen or AI tool offers it.
 */
export const ACTION_ACTORS = ['ai', 'dept_manager', 'admin', 'anyone', 'system'] as const
export const SYSTEM_WHO = 'system'

/** An action only the server's own services run (`who: [system]`): offered on no screen, as no AI tool. */
export const isSystemOnly = (who: readonly string[]): boolean => who.length > 0 && who.every(w => w === SYSTEM_WHO)

/** `role:<name>` in an action's `who` (plan C3; the same name rule as a plugin's declared roles). */
export const ROLE_REF_RE = /^role:[a-z][a-z0-9_]{0,39}$/

/**
 * `link:<name>` in an action's `who` (task version 13, owner decision 2026-11-06 「出どころの枠」 §10):
 * a member who reads the record this record's link `<name>` points to — 「その会議を読める人」 for a
 * meeting's proposals. The link must be a record link of the type (not a file link). Never the AI
 * unless `who` also lists `ai`; a delegate qualifies only on their own reading.
 */
export const LINK_WHO_RE = /^link:[a-z][a-z0-9_]{0,39}$/
export const LINK_WHO_PREFIX = 'link:'
/** The link a `link:<name>` who-entry names, or null for any other entry. */
export const linkWhoName = (w: string): string | null => (LINK_WHO_RE.test(w) ? w.slice(LINK_WHO_PREFIX.length) : null)

/**
 * `link:<name>.<field>` in an action's `who` (decision version 6, owner decision 2026-11-07
 * 「決めたことを人が確かめる」): the member held in person field `<field>` of the record this record's
 * link `<name>` points to — 「つながっているまとまりの責任者」 (`link:bundle.owner`). The link must be a
 * link to an **interface** and `<field>` a person field that interface requires: the interface is the
 * promise every type implementing it keeps (a 案件's or a プロジェクト's `owner`), so the core never
 * names a business type. Never the AI unless `who` also lists `ai`. Read from the stored value, not
 * from who reads what (a delegate standing in for that person qualifies like for a person field).
 */
export const LINK_PERSON_WHO_RE = /^link:([a-z][a-z0-9_]{0,39})\.([a-z][a-z0-9_]{0,39})$/
/** The link and field a `link:<name>.<field>` who-entry names, or null for any other entry. */
export function linkPersonWho(w: string): { link: string; field: string } | null {
  const m = LINK_PERSON_WHO_RE.exec(w)
  return m ? { link: m[1], field: m[2] } : null
}

/** `link:<name>.<field>` (decision version 6): a person field the linked interface requires. */
function linkPersonKnown(w: string, links: TypeDefinition['links']): boolean {
  const lp = linkPersonWho(w)
  const l = lp && Object.prototype.hasOwnProperty.call(links, lp.link) ? links[lp.link] : undefined
  return !!lp && !!l && l.targetIsInterface === true && interfaceDef(l.target)?.fields[lp.field] === 'person'
}

/** Whether a `who` entry names something a type with these fields and links has (or an actor / role every type may name). Pure. */
export function whoEntryKnown(w: string, def: Pick<TypeDefinition, 'fields' | 'links'>): boolean {
  if ((ACTION_ACTORS as readonly string[]).includes(w) || ROLE_REF_RE.test(w)) return true
  if (Object.prototype.hasOwnProperty.call(def.fields, w) && def.fields[w].kind === 'person') return true
  // `link:<name>` (task version 13): who reads the record that record link points to.
  const link = linkWhoName(w)
  if (link !== null) return Object.prototype.hasOwnProperty.call(def.links, link) && def.links[link].target !== 'file'
  return linkPersonKnown(w, def.links)
}

/**
 * What an interface asks of a type that claims it (`implements`): server
 * fields of these kinds, a choice field offering at least these options, and
 * — `finishes` — final states (whether one is finished must be answerable).
 * Nothing else: an interface is a promise of a few required fields, not a
 * parent type (no inheritance, no shared actions).
 */
export interface InterfaceDef {
  label: string
  fields: Record<string, FieldKind>
  /** Choice fields among `fields`: the options the type must offer (it may offer more). */
  options?: Record<string, readonly string[]>
  /** The type must name final states (「終わったかどうか」). */
  finishes?: true
}

/**
 * Interfaces (4-4): the fixed, small set of kinds of thing the core works
 * with across types. **Only the core defines them** — a plugin or a company's
 * own type may implement one, never add one (the parser refuses an unknown
 * name), so 「型の型」 never becomes a source of ambiguity (owner decision
 * 2026-11-01 night). Core types link to an interface, never to a business
 * plugin's type by name (`shared/core/core-types.ts`).
 *
 * Three were renamed on 2026-12-13 (design 「型の型の入れ替え：Work・Actor・Artifact」 §9) and the old names
 * retired on 2026-12-18 (owner decision 「全部最新の型の型にする」): nothing reads `request` / `counterpart` /
 * `prepared` as an interface any more — the parser refuses them naming the new one (`RETIRED_INTERFACE_NAMES`), and
 * the server rewrote every stored definition once (`migrateRetiredInterfaceNames`).
 *
 * - `work` (was `request`) = 「仕事」, what 「あなたの番」 collects regardless of the type. Its
 *   `requested_by` stays in the promise; it is shown as 「始めた人」 (`fieldLabel`): work may be
 *   started by the member, their AI, the clock or something from outside, not only asked for.
 * - `artifact` (was `prepared`) = 「成果物」, what a person checks and presses (a draft to send, an
 *   approval request). Claiming it grants nothing (approval stays the core's `approval`).
 * - `bundle` = 「まとまり」: what work is gathered under — a core 取り組み, a
 *   business plugin's 案件 or 企画 — with whose it is (`owner`), what for
 *   (`purpose`) and whether it is finished (final states).
 * - `actor` (was `counterpart`) = 「相手（人・法人）」: who the company deals with outside — a 顧客,
 *   a guest, a 受講企業, an applicant. Its display name is the record's title;
 *   `counterpart_kind` (the field keeps its name: design §5-2) says company or person; `domain` / `email` are
 *   the keys later matching (名寄せ) uses (either may be empty).
 * - `outside_event` = 「外で起きたこと」 (owner decision 2026-11-01 「流れを測れる
 *   記録」): a record of something that happened outside ACB — a mail or call
 *   received, a meeting — with `occurred_at`, when it happened there. When ACB
 *   learned of it is the record's first ledger entry (`create`'s `at`), so the
 *   two are always told apart. Core `interaction` and `meeting` implement it; a
 *   business plugin's type of incoming things may too.
 */
export const INTERFACES: Record<string, InterfaceDef> = {
  work: {
    label: '仕事',
    fields: { requested_by: 'person', assignee: 'person', next_actor: 'person', waiting_on: 'text', due: 'date' },
  },
  bundle: {
    label: 'まとまり',
    fields: { owner: 'person', purpose: 'text' },
    finishes: true,
  },
  actor: {
    label: '相手（人・法人）',
    fields: { counterpart_kind: 'choice', domain: 'text', email: 'text' },
    options: { counterpart_kind: ['company', 'person'] },
  },
  /**
   * 「成果物」 (stage 2 S2, was 「AI が用意したもの」 `prepared`): what an AI made for a person to
   * check and act on — a draft to send (`outbound_message`), an approval request — that a task
   * links under `prepared`. Who made it and whose it is to act on.
   */
  artifact: {
    label: '成果物',
    fields: { requested_by: 'person', assignee: 'person' },
  },
  outside_event: {
    label: '外で起きたこと',
    fields: { occurred_at: 'datetime' },
  },
}

/**
 * The interface names retired on 2026-12-18 (owner decision 「全部最新の型の型にする」) and the name to write instead.
 * **Nothing reads a definition through this table**: the parser refuses an old name with a sentence naming the new
 * one (`interfaceNameProblem`), and the server's one-time migration of stored definitions
 * (`migrateRetiredInterfaceNames`) rewrote them. An old name never means the new one anywhere.
 */
export const RETIRED_INTERFACE_NAMES: Readonly<Record<string, string>> = Object.freeze({ request: 'work', counterpart: 'actor', prepared: 'artifact' })

/**
 * Why `name` is not an interface a definition may name, or null when it is one: a retired name says what to write
 * instead; anything else lists the interfaces there are. `where` is how the sentence starts.
 */
export function interfaceNameProblem(name: unknown, where = '共通の型'): string | null {
  if (isInterfaceName(name)) return null
  const now = typeof name === 'string' && Object.prototype.hasOwnProperty.call(RETIRED_INTERFACE_NAMES, name) ? RETIRED_INTERFACE_NAMES[name] : null
  if (now !== null) return `${where}「${String(name)}」は名前が「${now}」に変わりました。「${now}」と書いてください`
  return `${where}「${String(name)}」はありません（${interfaceNames().join(' / ')}）`
}

/**
 * Whether a type claims interface `name` — **the one place code asks it** (records.md "Interface
 * inventory"). Every question about an interface goes through here, `interfaceDef`, `isInterfaceName`
 * and `interfaceNames` — never through an `implements` list or `INTERFACES` itself — so a change of the
 * set is a change in one place. The places that call them are listed in
 * `shared/core/interface-inventory.txt` (`server/tests/unit/interface-inventory.test.ts` fails on an
 * unlisted one and on any other read).
 */
export function implementsInterface(def: { readonly implements?: readonly string[] } | null | undefined, name: string): boolean {
  const claimed = def?.implements
  if (claimed === undefined) return false
  return claimed.includes(name)
}

/**
 * Whether records of this type are matched automatically (名寄せ, design 2026-12-13 §9-5): its `auto_match` as
 * written, else true — a type claiming `actor` is matched unless it says
 * `auto_match: false` (owner decision 2026-12-14). A type that is no `actor` never is. Whether two records are put
 * together is then `identity.ts` `autoMatchAllowed` — both sides marked.
 */
export function autoMatchesIdentity(def: Pick<TypeDefinition, 'implements' | 'autoMatch'> | null | undefined): boolean {
  if (!def || !implementsInterface(def, 'actor')) return false
  return def.autoMatch ?? true
}

/** Whether `name` is an interface of `INTERFACES` (the parser's and the plugin declarations' check; a retired name is none). */
export function isInterfaceName(name: unknown): name is string {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(INTERFACES, name)
}

/** Interface `name`'s promise (its label, fields…), or undefined for a name that is none. */
export function interfaceDef(name: string): InterfaceDef | undefined {
  return isInterfaceName(name) ? INTERFACES[name] : undefined
}

/** Every interface's name (the parser's messages). */
export function interfaceNames(): string[] {
  return Object.keys(INTERFACES)
}

/** The legacy wording of a work's `requested_by` (the core task's, version 18 and before) and what it is shown as now. */
const STARTED_BY_LEGACY_LABEL = '依頼した人'
export const STARTED_BY_LABEL = '始めた人'

/**
 * How field `name` of a type is shown to people: its definition's label, except a work's `requested_by` still
 * labelled 「依頼した人」 (the core task's wording before 2026-12-13), shown as 「始めた人」 — work is not always asked
 * for (design 2026-12-13 §9-1-3). Display only: the stored definition keeps its label, so no type's version goes
 * up for this; a label a company or a plugin chose itself is shown as written.
 */
export function fieldLabel(def: Pick<TypeDefinition, 'implements' | 'fields'> | null | undefined, name: string): string {
  const label = def?.fields[name]?.label ?? name
  return name === 'requested_by' && label === STARTED_BY_LEGACY_LABEL && implementsInterface(def, 'work') ? STARTED_BY_LABEL : label
}

/**
 * A promised field written with the interface's own name in front of what follows the field's first word
 * (`actor_kind` for actor's `counterpart_kind`, agy review 2026-12-13 6-4): the hint, or ''. The fields kept their
 * names when the interfaces were renamed (design §5-2).
 */
function misnamedFieldHint(name: string, fname: string, def: Pick<TypeDefinition, 'fields'>): string {
  const cut = fname.indexOf('_')
  if (cut < 0) return ''
  const guessed = `${name}_${fname.slice(cut + 1)}`
  return guessed !== fname && Object.prototype.hasOwnProperty.call(def.fields, guessed) ? `（「${guessed}」ではなく「${fname}」です。共通の型の名前が変わっても、欄の名前は前のままです）` : ''
}

/**
 * Why a definition does not keep the promise of interface `name` (empty =
 * it does): the parser's check of `implements`. `interfaces`: the set to check
 * against — `INTERFACES` (through `interfaceDef`) unless a
 * proposed change is being weighed (`interfaceImpact`, `shared/core/interface-usage.ts`).
 */
export function interfaceProblems(name: string, def: Pick<TypeDefinition, 'fields' | 'final'>, interfaces?: Readonly<Record<string, InterfaceDef>>): string[] {
  const i = interfaces === undefined ? interfaceDef(name) : Object.prototype.hasOwnProperty.call(interfaces, name) ? interfaces[name] : undefined
  if (!i) return [`共通の型「${name}」はありません`]
  const out: string[] = []
  for (const [fname, kind] of Object.entries(i.fields)) {
    const f = def.fields[fname]
    if (!f || f.kind !== kind || f.source !== 'server') {
      out.push(`共通の型「${name}」には欄「${fname}」（kind: ${kind}, source: server）が要ります${f ? '' : misnamedFieldHint(name, fname, def)}`)
      continue
    }
    const need = i.options?.[fname]
    if (need && !need.every(o => f.options?.includes(o))) out.push(`共通の型「${name}」の欄「${fname}」には選択肢 ${need.join(' / ')} が要ります`)
  }
  if (i.finishes && def.final.length === 0) out.push(`共通の型「${name}」には final（終わった状態）が要ります`)
  return out
}

/**
 * The states where no person's turn is waiting: final, the AI's turn, and proposals (案,
 * `proposal_states`). 「あなたの番」, the turn holder and the create's notice use it.
 */
export function noTurnStates(def: TypeDefinition): Set<string> {
  return new Set([...def.final, ...aiTurnStates(def), ...(def.proposalStates ?? [])])
}

/**
 * The states where it is the AI's turn: a state some action only the AI may
 * do (`who` exactly `[ai]`) starts from (from null = every non-final state).
 * 「AI の番」 lists them; 「あなたの番」 leaves them out (the person's turn
 * comes when the AI hands the record over).
 */
export function aiTurnStates(def: TypeDefinition): Set<string> {
  const states = new Set<string>()
  for (const a of Object.values(def.actions)) {
    if (a.who.length !== 1 || a.who[0] !== 'ai') continue
    for (const s of a.from ?? def.states.filter(x => !def.final.includes(x))) states.add(s)
  }
  return states
}

/** The longest name `state_labels` may give a state (as a choice's `option_labels`). */
export const STATE_LABEL_MAX_LENGTH = 40

/** Names a field may not take: the record's own keys and the index columns. */
const RESERVED_FIELD_NAMES = new Set(['id', 'type', 'links', 'state', 'version', 'title', 'summary', 'path'])

/**
 * `rules`: whether the reader knows what to do with a type's `rules`. A reader that does not hold them must not take a
 * type that has them (its company would believe them held), so without this the key is refused like any unknown one.
 */
export interface TypeParseOptions { rules?: boolean }
// `rules`, `create_who`, `unique`, `audience` and `waits` alike: a reader that does not hold them must not take a type that has them.

export type TypeParseResult = { ok: true; definition: TypeDefinition } | { ok: false; errors: string[] }

const isStr = (v: YamlValue | undefined): v is string => typeof v === 'string' && v.trim() !== ''
const list = (v: YamlValue | undefined): YamlValue[] | null => (v === undefined || v === null ? [] : Array.isArray(v) ? v : typeof v === 'string' ? [v] : null)

/** Parse and validate one definition file. `name` is the file name without `.md`. */
export function parseTypeFile(name: string, text: string, opts: TypeParseOptions = {}): TypeParseResult {
  const fm = splitFrontmatter(text)
  if (!fm) return { ok: false, errors: ['先頭に「---」で囲んだ定義がありません'] }
  const yaml = parseYamlLite(fm.yaml, fm.yamlFirstLine)
  if (!yaml.ok) return { ok: false, errors: [`${yaml.line} 行目: ${yaml.error}`] }
  return validateTypeDefinition(name, yaml.value, opts)
}

/** Validate a parsed definition (also used for the core types shipped with the server). */
export function validateTypeDefinition(name: string, raw: YamlValue, opts: TypeParseOptions = {}): TypeParseResult {
  const errors: string[] = []
  const err = (m: string) => { if (errors.length < 50) errors.push(m) }
  if (!ONTOLOGY_NAME_RE.test(name)) err(`型の名前「${name}」は英小文字・数字・_ で書いてください`)
  if (!isYamlMap(raw)) return { ok: false, errors: ['定義は「項目名: 値」の形で書いてください'] }
  const known = new Set(['label', 'version', 'implements', 'storage', 'fields', 'links', 'states', 'initial', 'final', 'create_states', 'proposal_states', 'place_follows', 'state_labels', 'auto_match', 'actions', 'description', ...(opts.rules ? ['rules', 'create_who', 'unique', 'audience', 'waits'] : [])])
  for (const k of Object.keys(raw)) if (!known.has(k)) err(`知らない項目「${k}」があります`)

  if (!isStr(raw.label)) err('label（画面に出す名前）を書いてください')
  const version = raw.version
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > 100000) err('version は 1 以上の整数で書いてください')
  const storage = raw.storage ?? 'file'
  if (storage !== 'file' && storage !== 'server' && storage !== 'either') err('storage は file / server / either のどれかです')

  const fields: Record<string, FieldDef> = {}
  const rawFields = raw.fields ?? {}
  if (!isYamlMap(rawFields)) err('fields は「名前: { … }」の形で書いてください')
  else {
    for (const [fname, f] of Object.entries(rawFields)) {
      if (!ONTOLOGY_NAME_RE.test(fname)) { err(`欄の名前「${fname}」は英小文字・数字・_ で書いてください`); continue }
      if (RESERVED_FIELD_NAMES.has(fname) && fname !== 'title' && fname !== 'summary') { err(`「${fname}」は欄の名前に使えません`); continue }
      if (!isYamlMap(f)) { err(`欄「${fname}」は { label, kind, source } の形で書いてください`); continue }
      for (const k of Object.keys(f)) if (!['label', 'kind', 'source', 'options', 'option_labels', 'target', 'money', 'on_create', 'seen_on_site'].includes(k)) err(`欄「${fname}」に知らない項目「${k}」があります`)
      const kind = f.kind
      if (!FIELD_KINDS.includes(kind as FieldKind)) { err(`欄「${fname}」の kind は ${FIELD_KINDS.join(' / ')} のどれかです`); continue }
      const source = f.source ?? 'server'
      if (source !== 'file' && source !== 'server') { err(`欄「${fname}」の source は file か server です`); continue }
      if ((fname === 'title' || fname === 'summary') && source !== 'file') err(`欄「${fname}」は source: file です（記録の文章から読みます）`)
      if (kind === 'tags' && source !== 'server') err(`欄「${fname}」の kind: tags は source: server だけです（記録のファイルには書きません）`)
      if (!isStr(f.label)) err(`欄「${fname}」に label を書いてください`)
      const def: FieldDef = { label: isStr(f.label) ? f.label : fname, kind: kind as FieldKind, source }
      if (kind === 'choice') {
        const opts = list(f.options)
        if (!opts || opts.length === 0 || !opts.every(o => typeof o === 'string' && ONTOLOGY_NAME_RE.test(o))) err(`欄「${fname}」の options は英小文字の値の並びで書いてください`)
        else def.options = opts as string[]
      } else if (f.options !== undefined) err(`欄「${fname}」の options は kind: choice のときだけ書けます`)
      if (f.option_labels !== undefined) {
        const labels = f.option_labels
        if (kind !== 'choice') err(`欄「${fname}」の option_labels は kind: choice のときだけ書けます`)
        else if (!isYamlMap(labels) || Object.entries(labels).some(([o, l]) => !def.options?.includes(o) || !isStr(l) || l.length > 40)) {
          err(`欄「${fname}」の option_labels は「選択肢: 表示名（40 文字まで）」の形で、options にある値だけを書いてください`)
        } else if (Object.keys(labels).length > 0) def.optionLabels = { ...(labels as Record<string, string>) }
      }
      if (kind === 'record') {
        if (!isStr(f.target) || !ONTOLOGY_NAME_RE.test(f.target)) err(`欄「${fname}」の target に型の名前を書いてください`)
        else def.target = f.target
      } else if (f.target !== undefined) err(`欄「${fname}」の target は kind: record のときだけ書けます`)
      if (f.money !== undefined) {
        if (typeof f.money !== 'boolean') err(`欄「${fname}」の money は true か false です`)
        else if (f.money && (kind !== 'number' || source !== 'server')) err(`欄「${fname}」の money: true は kind: number, source: server の欄だけに書けます`)
        else if (f.money) def.money = true
      }
      if (f.on_create !== undefined) {
        if (f.on_create !== 'refuse') err(`欄「${fname}」の on_create は refuse だけです（作る時に入れられない欄にします。書かなければ入れられます）`)
        else if (source !== 'server') err(`欄「${fname}」の on_create は source: server の欄だけに書けます`)
        else def.onCreate = 'refuse'
      }
      const seen = parseSeenOnSite(fname, f.seen_on_site, def, err)
      if (seen) def.seenOnSite = seen
      fields[fname] = def
    }
  }

  const links: Record<string, LinkDef> = {}
  const rawLinks = raw.links ?? {}
  if (!isYamlMap(rawLinks)) err('links は「名前: { … }」の形で書いてください')
  else {
    for (const [lname, l] of Object.entries(rawLinks)) {
      if (!ONTOLOGY_NAME_RE.test(lname)) { err(`つながりの名前「${lname}」は英小文字・数字・_ で書いてください`); continue }
      if (!isYamlMap(l)) { err(`つながり「${lname}」は { label, target, cardinality } の形で書いてください`); continue }
      for (const k of Object.keys(l)) if (!['label', 'target', 'interface', 'cardinality', 'inverse', 'origin'].includes(k)) err(`つながり「${lname}」に知らない項目「${k}」があります`)
      if (!isStr(l.label)) err(`つながり「${lname}」に label を書いてください`)
      let target: string
      let toInterface = false
      if (l.interface !== undefined) {
        // An interface target: any type implementing it. Named explicitly, so an unknown one is an error (a type target is only a label).
        if (l.target !== undefined) { err(`つながり「${lname}」には target か interface のどちらか一方を書いてください`); continue }
        if (!isInterfaceName(l.interface)) { err(interfaceNameProblem(l.interface, `つながり「${lname}」の interface の共通の型`) ?? ''); continue }
        target = l.interface
        toInterface = true
      } else {
        if (!isStr(l.target) || !ONTOLOGY_NAME_RE.test(l.target)) { err(`つながり「${lname}」の target に型の名前か file を書いてください`); continue }
        target = l.target
      }
      const cardinality = l.cardinality ?? 'many'
      if (cardinality !== 'one' && cardinality !== 'many') { err(`つながり「${lname}」の cardinality は one か many です`); continue }
      if (l.inverse !== undefined && (!isStr(l.inverse) || !ONTOLOGY_NAME_RE.test(l.inverse))) err(`つながり「${lname}」の inverse は英小文字の名前で書いてください`)
      if (l.origin !== undefined && typeof l.origin !== 'boolean') err(`つながり「${lname}」の origin は true か false です`)
      links[lname] = {
        label: isStr(l.label) ? l.label : lname, target, cardinality, ...(toInterface ? { targetIsInterface: true as const } : {}), ...(isStr(l.inverse) ? { inverse: l.inverse } : {}),
        ...(l.origin === true ? { origin: true as const } : {}),
      }
    }
  }

  let placeFollows: string | undefined
  if (raw.place_follows !== undefined && raw.place_follows !== null) {
    const pf = raw.place_follows
    const link = typeof pf === 'string' && Object.prototype.hasOwnProperty.call(links, pf) ? links[pf] : undefined
    if (typeof pf !== 'string' || !ONTOLOGY_NAME_RE.test(pf)) err('place_follows には、見える範囲をそろえる相手のつながりの名前を書いてください')
    else if (!link) err(`place_follows の「${pf}」という つながり がありません（links に書いたつながりの名前を書いてください）`)
    else if (link.target === 'file') err(`place_follows の「${pf}」はファイルへのつながりです。記録へのつながり（cardinality: one）を書いてください`)
    else if (link.cardinality !== 'one') err(`place_follows の「${pf}」は cardinality: one のつながりにしてください（相手が1つに決まらないと、見える範囲をそろえられません）`)
    else if (link.origin) err(`place_follows の「${pf}」は出どころ（origin: true）のつながりです。所属する相手へのつながりを書いてください`)
    else if (storage === 'file') err('place_follows は storage: server か either の型だけに書けます（ファイルの記録の見える範囲は、ファイルの置き場所で決まります）')
    else placeFollows = pf
  }

  const statesRaw = list(raw.states)
  const states: string[] = []
  if (!statesRaw) err('states は状態の名前の並びで書いてください')
  else {
    for (const s of statesRaw) {
      if (typeof s !== 'string' || !ONTOLOGY_NAME_RE.test(s)) err(`状態「${String(s)}」は英小文字・数字・_ で書いてください`)
      else if (states.includes(s)) err(`状態「${s}」が2回書かれています`)
      else states.push(s)
    }
  }
  let stateLabels: Record<string, string> | undefined
  if (raw.state_labels !== undefined && raw.state_labels !== null) {
    const labels = raw.state_labels
    if (!isYamlMap(labels)) err('state_labels は「状態: 画面に出す名前」の形で書いてください')
    else {
      const seen = new Map<string, string>()
      for (const [s, l] of Object.entries(labels)) {
        if (!states.includes(s)) { err(`state_labels の「${s}」は states にありません`); continue }
        if (!isStr(l) || l.length > STATE_LABEL_MAX_LENGTH || TAG_FORBIDDEN_RE.test(l)) {
          err(`state_labels の「${s}」は ${STATE_LABEL_MAX_LENGTH} 文字までの名前で書いてください（改行は使えません）`)
          continue
        }
        const shown = l.trim()
        const other = seen.get(shown)
        if (other !== undefined) { err(`state_labels で「${other}」と「${s}」が同じ名前「${shown}」です（見分けがつかなくなります）`); continue }
        seen.set(shown, s)
      }
      if (seen.size > 0) stateLabels = Object.fromEntries([...seen].map(([shown, s]) => [s, shown]))
    }
  }
  let initial: string | null = states[0] ?? null
  if (raw.initial !== undefined) {
    if (typeof raw.initial !== 'string' || !states.includes(raw.initial)) err('initial は states のどれかです')
    else initial = raw.initial
  }

  const finalRaw = list(raw.final)
  const final: string[] = []
  if (!finalRaw || !finalRaw.every(f => typeof f === 'string' && states.includes(f))) err('final は states の名前の並びで書いてください')
  else final.push(...(finalRaw as string[]))

  let createStates: string[] | undefined
  if (raw.create_states !== undefined && raw.create_states !== null) {
    const c = list(raw.create_states)
    if (!c || !c.every(s => typeof s === 'string' && states.includes(s) && !final.includes(s))) err('create_states は states のうち final でない状態の名前の並びで書いてください')
    else if (c.length > 0) createStates = [...new Set(c as string[])]
  }
  let proposalStates: string[] | undefined
  if (raw.proposal_states !== undefined && raw.proposal_states !== null) {
    const c = list(raw.proposal_states)
    if (!c || !c.every(s => typeof s === 'string' && states.includes(s) && !final.includes(s))) err('proposal_states は states のうち final でない状態の名前の並びで書いてください')
    else if (c.length > 0) proposalStates = [...new Set(c as string[])]
  }

  const implementsRaw = list(raw.implements)
  const implementsList: string[] = []
  if (!implementsRaw) err('implements は共通の型の名前の並びで書いてください')
  else {
    for (const i of implementsRaw) {
      if (!isInterfaceName(i)) { err(interfaceNameProblem(i) ?? ''); continue }
      implementsList.push(i)
      for (const problem of interfaceProblems(i, { fields, final })) err(problem)
    }
  }

  let autoMatch: boolean | undefined
  // Present means said: an empty `auto_match:` is no answer (it would read as the default).
  if (raw.auto_match !== undefined) {
    if (typeof raw.auto_match !== 'boolean') err('auto_match は true か false で書いてください')
    else if (!implementsInterface({ implements: implementsList }, 'actor')) err('auto_match（自動でまとめる印）は、共通の型 actor を持つ型だけに書けます')
    else autoMatch = raw.auto_match
  }

  const personFields = new Set(Object.entries(fields).filter(([, f]) => f.kind === 'person').map(([n]) => n))
  const actions: Record<string, ActionDef> = {}
  const rawActions = raw.actions ?? {}
  if (!isYamlMap(rawActions)) err('actions は「名前: { … }」の形で書いてください')
  else {
    for (const [aname, a] of Object.entries(rawActions)) {
      if (!ONTOLOGY_NAME_RE.test(aname)) { err(`操作の名前「${aname}」は英小文字・数字・_ で書いてください`); continue }
      if (!isYamlMap(a)) { err(`操作「${aname}」は { label, from, to, who } の形で書いてください`); continue }
      const allowed = ['label', 'from', 'to', 'who', 'who_fallback', 'notify', 'attach', 'note', 'history_line', 'decision', 'approval', 'args', 'hand_to', 'ok_from', 'who_unless', 'links', 'via', 'ai_on_request', 'optional']
      for (const k of Object.keys(a)) if (!allowed.includes(k)) err(`操作「${aname}」に知らない項目「${k}」があります（式・連鎖・自動実行は書けません）`)
      if (!isStr(a.label)) err(`操作「${aname}」に label を書いてください`)
      let from: string[] | null = null
      if (a.from !== undefined && a.from !== null) {
        const f = list(a.from)
        if (!f || !f.every(s => typeof s === 'string' && states.includes(s))) err(`操作「${aname}」の from は states の名前で書いてください`)
        else from = f as string[]
      }
      let to: string | null = null
      if (a.to !== undefined && a.to !== null) {
        if (typeof a.to !== 'string' || !states.includes(a.to)) err(`操作「${aname}」の to は states のどれかです`)
        else to = a.to
      }
      const args: Record<string, FieldKind> = {}
      const rawArgs = a.args ?? {}
      if (!isYamlMap(rawArgs)) err(`操作「${aname}」の args は「名前: 種類」の形で書いてください`)
      else {
        for (const [arg, kind] of Object.entries(rawArgs)) {
          const field = fields[arg]
          // The record's own title (件名), on a type stored on the server: `title: text` (task version 16).
          if (arg === RECORD_TITLE_ARG) {
            if (kind !== 'text') { err(`操作「${aname}」の引数「${arg}」（記録の件名）の種類は text です`); continue }
            if (storage !== 'server') { err(`操作「${aname}」の引数「${arg}」（記録の件名）は storage: server の型だけに書けます（ファイルの記録の件名は、ファイルの見出しです）`); continue }
            if (field && field.kind !== 'text') { err(`操作「${aname}」の引数「${arg}」（記録の件名）を決めるなら、欄「${arg}」の種類は text です`); continue }
            args[arg] = 'text'
            continue
          }
          if (!field || field.source !== 'server') { err(`操作「${aname}」の引数「${arg}」は、同じ名前の欄（source: server）を決めるものです`); continue }
          if (kind !== field.kind) { err(`操作「${aname}」の引数「${arg}」の種類は欄と同じ ${field.kind} です`); continue }
          // Money is written only through an approval request (plugins.md "Money"): never by an action, so never through `ok_from`.
          if (field.money) { err(`操作「${aname}」の引数「${arg}」はお金の欄（money: true）です。お金の欄は承認のお願いを通してだけ書けます`); continue }
          args[arg] = field.kind
        }
      }
      const who = list(a.who)
      // `role:<name>` (plan C3): a business role, held by whom the company assigns (plugin-roles.ts);
      // a plugin package may name only roles it declares (validatePluginPackage).
      const linkPersonOk = (w: string) => linkPersonKnown(w, links)
      const entryOk = (w: unknown) => typeof w === 'string' && whoEntryKnown(w, { fields, links })
      const whoOk = !!who && who.length > 0 && who.every(entryOk)
      if (!whoOk) err(`操作「${aname}」の who は人の欄の名前か ${ACTION_ACTORS.join(' / ')} か role:<役割の名前> か link:<記録へのつながりの名前> か link:<共通の型へのつながり>.<その人の欄> で書いてください`)
      // `who_fallback` (decision version 6): who may act only while none of `who`'s own people — its
      // person fields and `link:<name>.<field>` entries — names a member who reads the record.
      let whoFallback: string[] | undefined
      if (a.who_fallback !== undefined && a.who_fallback !== null) {
        const f = list(a.who_fallback)
        const ownPeople = (who ?? []).some(w => typeof w === 'string' && (personFields.has(w) || linkPersonOk(w)))
        if (!f || f.length === 0 || !f.every(entryOk) || !ownPeople) err(`操作「${aname}」の who_fallback は who と同じ書き方の並びです。who に人の欄か link:<つながり>.<人の欄> があるときだけ書けます`)
        else whoFallback = [...new Set(f as string[])]
      }
      const notify = list(a.notify)
      const notifyOk = !!notify && notify.every(n => typeof n === 'string' && (personFields.has(n) || args[n] === 'person'))
      if (!notifyOk) err(`操作「${aname}」の notify は人の欄か人の引数の名前で書いてください`)
      const attach = list(a.attach)
      const attachOk = !!attach && attach.every(n => typeof n === 'string' && links[n]?.target === 'file')
      if (!attachOk) err(`操作「${aname}」の attach はファイルへのつながりの名前で書いてください`)
      const note = a.note ?? 'none'
      if (note !== 'none' && note !== 'optional' && note !== 'required') err(`操作「${aname}」の note は none / optional / required です`)
      const approval = a.approval ?? 'none'
      if (approval !== 'none' && approval !== 'undoable' && approval !== 'prior') err(`操作「${aname}」の approval は none / undoable / prior です`)
      for (const flag of ['history_line', 'decision'] as const) {
        if (a[flag] !== undefined && typeof a[flag] !== 'boolean') err(`操作「${aname}」の ${flag} は true か false です`)
      }
      let handTo: string | null = null
      if (a.hand_to !== undefined && a.hand_to !== null) {
        if (!implementsInterface({ implements: implementsList }, 'work')) err(`操作「${aname}」の hand_to は共通の型 work を持つ型だけに書けます`)
        else if (typeof a.hand_to !== 'string' || !(personFields.has(a.hand_to) || args[a.hand_to] === 'person')) err(`操作「${aname}」の hand_to は人の欄か人の引数の名前で書いてください`)
        else handTo = a.hand_to
      }
      let optional: string[] | undefined
      if (a.optional !== undefined && a.optional !== null) {
        const o = Array.isArray(a.optional) ? a.optional : null
        if (!o || o.length === 0 || !o.every(n => typeof n === 'string' && Object.prototype.hasOwnProperty.call(args, n))) err(`操作「${aname}」の optional は、省いてよい引数の名前の並びです（args に書いた名前から選びます）`)
        // Left out, the work would be handed to (or the notice sent to) whoever was in the field before.
        else if (o.some(n => n === a.hand_to || (notifyOk && notify.includes(n)))) err(`操作「${aname}」の optional に、hand_to・notify に使う引数は書けません（省くと、前からいる人に渡ったり知らせたりするため）`)
        // `hand_to` writes the next person itself: left out, it would change all the same.
        else if (a.hand_to && o.includes('next_actor')) err(`操作「${aname}」に hand_to があるときは、optional に next_actor は書けません（hand_to が次の人を決めるため、省いても変わります）`)
        else optional = [...new Set(o as string[])]
      }
      let okFrom: string[] | undefined
      if (a.ok_from !== undefined && a.ok_from !== null) {
        const o = list(a.ok_from)
        if (!o || o.length === 0 || !o.every(w => typeof w === 'string' && personFields.has(w))) err(`操作「${aname}」の ok_from は人の欄の名前で書いてください`)
        else if (fields[OK_FIELDS.by]?.kind !== 'person' || fields[OK_FIELDS.by]?.source !== 'server' || fields[OK_FIELDS.note]?.kind !== 'text' || fields[OK_FIELDS.note]?.source !== 'server') {
          err(`操作「${aname}」に ok_from を書くときは、欄「${OK_FIELDS.by}」（kind: person, source: server）と「${OK_FIELDS.note}」（kind: text, source: server）が要ります`)
        } else okFrom = o as string[]
      }
      // `ai_on_request` (task 15, reply_request 6): person fields already in `who` whose own AI may run it when asked.
      let aiOnRequest: string[] | undefined
      if (a.ai_on_request !== undefined && a.ai_on_request !== null) {
        const r = list(a.ai_on_request)
        if (!r || r.length === 0 || !r.every(w => typeof w === 'string' && personFields.has(w) && (who ?? []).includes(w)) || isSystemOnly((who ?? []) as string[])) {
          err(`操作「${aname}」の ai_on_request は、who に書いた人の欄の名前で書いてください`)
        } else aiOnRequest = [...new Set(r as string[])]
      }
      let whoUnless: Record<string, Record<string, string>> | undefined
      if (a.who_unless !== undefined && a.who_unless !== null) {
        const wu = a.who_unless
        const bad = () => err(`操作「${aname}」の who_unless は「who の名前: { 選択の欄（source: server）: その選択肢 }」の形で書いてください`)
        if (!isYamlMap(wu) || Object.keys(wu).length === 0) bad()
        else {
          const parsed: Record<string, Record<string, string>> = {}
          let fine = true
          for (const [w, cond] of Object.entries(wu)) {
            if (!(who ?? []).includes(w) || !isYamlMap(cond) || Object.keys(cond).length === 0) { fine = false; continue }
            const c: Record<string, string> = {}
            for (const [field, option] of Object.entries(cond)) {
              const fd = fields[field]
              if (!fd || fd.kind !== 'choice' || fd.source !== 'server' || typeof option !== 'string' || !(fd.options ?? []).includes(option)) { fine = false; continue }
              c[field] = option
            }
            parsed[w] = c
          }
          if (!fine) bad()
          else whoUnless = parsed
        }
      }
      let actionLinks: string[] | undefined
      if (a.links !== undefined && a.links !== null) {
        const l = list(a.links)
        if (!l || l.length === 0 || !l.every(n => typeof n === 'string' && links[n] !== undefined && links[n].target !== 'file')) err(`操作「${aname}」の links は記録へのつながり（file でないもの）の名前で書いてください`)
        else actionLinks = [...new Set(l as string[])]
      }
      let via: ActionVia[] | undefined
      if (a.via !== undefined && a.via !== null) {
        const v = parseVia(a.via, `操作「${aname}」`)
        if (typeof v === 'string') err(v)
        // A plugin's screen can only ask (an approval request); an action that needs prior approval is the core's.
        else if (v.includes('plugin') && approval === 'prior') err(`操作「${aname}」は承認が要る（approval: prior）ため、via に plugin は書けません。承認は本体の画面だけです`)
        else via = v
      }
      if (to === null && Object.keys(args).length === 0 && !actionLinks) err(`操作「${aname}」は状態を変える（to）か欄を決める（args）かつながりを決める（links）かのどれかが要ります`)
      actions[aname] = {
        label: isStr(a.label) ? a.label : aname,
        from,
        to,
        who: whoOk ? (who as string[]) : [],
        notify: notifyOk ? (notify as string[]) : [],
        attach: attachOk ? (attach as string[]) : [],
        note: note as NoteRule,
        historyLine: a.history_line === true,
        decision: a.decision === true,
        approval: approval as ApprovalTier,
        args,
        handTo,
        ...(optional ? { optional } : {}),
        ...(okFrom ? { okFrom } : {}),
        ...(whoUnless ? { whoUnless } : {}),
        ...(whoFallback ? { whoFallback } : {}),
        ...(aiOnRequest ? { aiOnRequest } : {}),
        ...(actionLinks ? { links: actionLinks } : {}),
        ...(via ? { via } : {}),
      }
    }
  }
  if (Object.keys(actions).length > 0 && states.length === 0) err('操作があるときは states を書いてください')
  for (const [f, d] of Object.entries(fields)) {
    if (!d.seenOnSite) continue
    seenOnSiteProblems(f, d.seenOnSite, fields, actions).forEach(err)
    const who = Object.prototype.hasOwnProperty.call(actions, d.seenOnSite.action) ? actions[d.seenOnSite.action].who : []
    // Otherwise every look would be refused, and what was seen never kept.
    if (who.length > 0 && who.every(w => w === 'ai') && !AI_ONLY_OWNER_FIELDS.some(o => fields[o]?.kind === 'person')) {
      err(`操作「${d.seenOnSite.action}」の who が ai だけだと、担当（${AI_ONLY_OWNER_FIELDS.join('・')} の欄の人）の記録にしか残せません。この型にはその欄がないので、見に行ける人も書いてください（who: [anyone, ai] など）`)
    }
  }

  const rules = opts.rules ? parseTypeRules(raw.rules, fields, isDateValue, err) : undefined
  const createWho = opts.rules ? parseCreateWho(raw.create_who, err) : undefined
  const unique = opts.rules ? parseUniqueKeys(raw.unique, fields, err) : undefined
  const audience = opts.rules ? parseWhoList(raw.audience, ['field', 'role'], 'audience', err) : undefined
  for (const s of audience ?? []) {
    const f = s.type === 'field' && Object.prototype.hasOwnProperty.call(fields, s.id) ? fields[s.id] : undefined
    if (s.type === 'field' && (!f || f.kind !== 'person' || f.source !== 'server')) err(`audience の欄「${s.id}」は、この型の人の欄（kind: person, source: server）です`)
  }
  const waits = opts.rules ? parseTypeWaits(raw.waits, { fields, states, final, stateLabels, proposalStates }, err) : undefined
  // Whoever may change a field that decides who reads may show the record to anyone: never `anyone` (said in the same words).
  const feeding = new Set((audience ?? []).filter(s => s.type === 'field').map(s => s.id))
  for (const [aname, a] of Object.entries(actions)) {
    const sets = Object.keys(a.args).filter(f => feeding.has(f))
    if (sets.length > 0 && whoWordsAsSubjects([...a.who, ...(a.whoFallback ?? [])], personFields).some(s => s.type === 'everyone')) {
      err(`操作「${aname}」は、見られる人を決める欄（${sets.join('・')}）を変えます。who に anyone は書けません（だれでも見られる人を変えられてしまいます）`)
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    definition: {
      name,
      label: raw.label as string,
      version: version as number,
      implements: implementsList,
      storage: storage as RecordStorage,
      fields,
      links,
      states,
      ...(stateLabels ? { stateLabels } : {}),
      initial,
      final,
      ...(createStates ? { createStates } : {}),
      ...(proposalStates ? { proposalStates } : {}),
      ...(placeFollows ? { placeFollows } : {}),
      ...(autoMatch !== undefined ? { autoMatch } : {}),
      actions,
      ...(rules ? { rules } : {}),
      ...(createWho ? { createWho } : {}),
      ...(unique ? { unique } : {}),
      ...(audience ? { audience } : {}),
      ...(waits ? { waits } : {}),
    },
  }
}

/** A stable JSON form (sorted keys) for comparing and storing definitions. */
export function canonicalTypeJson(def: TypeDefinition): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort)
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sort((v as Record<string, unknown>)[k])]))
    return v
  }
  return JSON.stringify(sort(def))
}

export interface TypeChange {
  /** Anything differs apart from the version number. */
  changed: boolean
  /** Removals / renames / changed meaning: refused until a migration tool exists. */
  breaking: string[]
  /** The version number does not go up although the definition changed (or goes down). */
  versionProblem: string | null
}

/** How `next` differs from the definition in force (`prev`). */
export function compareTypeDefinitions(prev: TypeDefinition, next: TypeDefinition): TypeChange {
  const breaking: string[] = []
  for (const [n, f] of Object.entries(prev.fields)) {
    const g = next.fields[n]
    if (!g) breaking.push(`欄「${n}」を消す（名前を変える）`)
    else if (g.kind !== f.kind || g.source !== f.source || g.target !== f.target) breaking.push(`欄「${n}」の種類・置き場所を変える`)
    else if (f.options && !f.options.every(o => g.options?.includes(o))) breaking.push(`欄「${n}」の選択肢を消す`)
    else if (f.money && !g.money) breaking.push(`欄「${n}」のお金の印（money: true）を外す`)
    else if (f.onCreate && !g.onCreate) breaking.push(`欄「${n}」の作る時に入れられない印（on_create: refuse）を外す`)
  }
  for (const [n, l] of Object.entries(prev.links)) {
    const m = next.links[n]
    if (!m) breaking.push(`つながり「${n}」を消す（名前を変える）`)
    else if (m.target !== l.target || !!m.targetIsInterface !== !!l.targetIsInterface || m.cardinality !== l.cardinality) breaking.push(`つながり「${n}」の相手・数を変える`)
  }
  for (const s of prev.states) if (!next.states.includes(s)) breaking.push(`状態「${s}」を消す（名前を変える）`)
  for (const a of Object.keys(prev.actions)) if (!(a in next.actions)) breaking.push(`操作「${a}」を消す（名前を変える）`)
  // The version before, gone back to, still calls it with the argument left out (the type keeps the later definition).
  for (const [n, a] of Object.entries(prev.actions)) for (const arg of a.optional ?? []) {
    const now = next.actions[n]
    if (now && arg in now.args && !mayLeaveOut(now, arg)) breaking.push(`操作「${n}」の省いてよい引数「${arg}」を必須にする`)
  }
  for (const i of prev.implements) if (!implementsInterface(next, i)) breaking.push(`共通の型「${i}」をやめる`)
  if (prev.storage !== next.storage) breaking.push('記録の置き場所（storage）を変える')
  // Adding it only narrows what is made next (a version bump, like any change); dropping it or
  // pointing it at another link would let what is made next be wider than its parent.
  if (prev.placeFollows && prev.placeFollows !== next.placeFollows) {
    breaking.push(next.placeFollows ? `見える範囲をそろえる相手（place_follows）を「${prev.placeFollows}」から「${next.placeFollows}」に変える` : `見える範囲をそろえる相手（place_follows: ${prev.placeFollows}）をやめる`)
  }

  // Adding it only narrows; dropping or changing it would let records already made be read by others.
  if (prev.audience && !(next.audience && sameWhoList(prev.audience, next.audience))) {
    breaking.push(next.audience ? '見られる人（audience）を変える' : '見られる人（audience）をやめる')
  }

  const strip = (d: TypeDefinition) => canonicalTypeJson({ ...d, version: 0 })
  const changed = strip(prev) !== strip(next)
  let versionProblem: string | null = null
  if (next.version < prev.version) versionProblem = `版の番号が下がっています（${prev.version} → ${next.version}）`
  else if (changed && next.version === prev.version) versionProblem = `定義を変えたときは version を上げてください（今は ${prev.version}）`
  return { changed, breaking, versionProblem }
}

/**
 * A stored definition read back (JSON of an older build may lack keys added
 * since: they get their defaults).
 */
export function storedTypeDefinition(json: string): TypeDefinition {
  const d = JSON.parse(json) as TypeDefinition
  return {
    ...d,
    final: d.final ?? [],
    actions: Object.fromEntries(Object.entries(d.actions ?? {}).map(([n, a]) => [n, { ...a, handTo: a.handTo ?? null }])),
  }
}

/** `.acb/types/<name>.md` → name; null for any other path (only direct children count). */
export function typeNameOfPath(path: string): string | null {
  const m = /^\.acb\/types\/([^/]+)\.md$/.exec(path)
  return m ? m[1] : null
}
