/**
 * The run-event contract (design 「業務プラグインの実行の形（Rundown を見本に）」 12/21, 2-2・2-3・2-5・2-6・6-1 and its
 * 追記): what a run of (record × step) tells the people watching it, as data. ACB decides the shape of each event and
 * who may receive it; how it looks is the screen's own (no visuals here).
 *
 * Two sides conform to this one file:
 * - the kit's demo (plugin-kit: the fake bridge replays a script of these events, the screen reads them as in the app);
 * - the real run engine (stream B: the runner writes the runner's kinds, the server the server's, the app the core's).
 *
 * **Versioned on its own, not by `ui.bridge`.** The bridge's number is taken by whichever release ships first (design
 * 6-1; the approvals stream may take 3 before this does), and a screen must be able to read events without the
 * number of the ops that carry them. So:
 * - `RUN_EVENTS_VERSION` is this contract's number. Each kind has `since`, the version that added it. A reader asks
 *   with the version it knows (`runs.events { version }`) and is sent only kinds of that version or older — the
 *   server bounds that number by what the screen's checked declaration can read, not by the screen's word alone. A
 *   kind a reader still does not know is "not yet" (`parseRunEvent`), never a crash; an event that waits for a person
 *   is shown by the core whatever the screen does (design 6-1). A later kind never closes a wait an earlier version
 *   opened (an older screen would keep a question open forever): the guard refuses it.
 * - The ops that carry events (`RUN_OPS`: `runs.*` and the core-local `ui.confirm`) get a bridge version when the app
 *   ships them (stream B, R8a/R8b). Until then only the kit's fake bridge answers them; the app refuses them
 *   (`UNKNOWN_OP`), so nothing here changes what a released app or server does.
 * - Additive only: a new kind takes a `since` above every released kind's (and the version goes up); an existing
 *   kind may gain optional fields; nothing released is removed, retyped, made required or re-enumerated
 *   (`shared/guardrails/run-events-contract.mjs` compares the released copy, shared/types/run-events-contract.json).
 *
 * Who writes what (design 2-5): the runner only the AI's kinds and only while it holds the run (`heldAt`) and the run
 * waits for nobody; the server the facts (a run started, an answer taken, a send or approval settled, a deliverable
 * the ledger made, stopping, the end); the core app the side consult. Sending and approving are never the screen's:
 * `confirm` asks the core to show its own sheet (`ui.confirm`), and only the send / approval service's settled result
 * closes it (`confirmed` / `cancelled`); not knowing whether it went out closes nothing (`confirm_unsure`).
 *
 * Two different things are both "a run's events" in ACB (concept audit 12/21, 2-5): `ai_run_events` is the server's
 * internal record of the run (claimed, finished a turn, handed back, reconciled) — its `finished` is also written when a
 * run goes back to waiting; THIS contract is what the people watching a run are shown (実行のできごと・画面向け). They
 * share the run's id and nothing else. So the kinds that say where the run is (`run_started`, `run_stopped`,
 * `run_resumed`, `run_done`, `run_failed`) are written by the server from the run's own state in `ai_runs` after the
 * change (`fromRunState`), never copied from `ai_run_events`, and none of this contract's kinds is named like one there.
 *
 * What a screen gets (design 2-5, decision #1): `runEventForScreen` — only the kinds marked `toScreen`, only their
 * declared fields; of a sealed run (one that reads a mail thread) only the kinds and fields marked `sealed`, so what
 * the AI read never reaches the plugin's screen.
 */
import { RECORD_ID_RE } from './records'
import { ONTOLOGY_NAME_RE } from './record-types'

/**
 * This contract's newest version: every kind's `since` is at most this. 2 (owner 12/21: consulting the AI is ACB's own
 * chat — とまり or the consultation panel — never a plugin's): the consult AI's tool results reach the screen
 * (`consult_show`, `consult_changed`), read with `consult.events`; the screen tells ACB what it shows (`screen.context`).
 */
export const RUN_EVENTS_VERSION = 2

export type RunEventWriter = 'runner' | 'server' | 'core'
/** The two waits a screen can see (design 2-3; the third, `wait` for an outside event, is a later kind). */
export type RunWaitKind = 'ask' | 'confirm'

export type FieldSpec =
  | { type: 'string'; required?: true; max: number; pattern?: string; enum?: readonly string[] }
  | { type: 'boolean'; required?: true }
  | { type: 'integer'; required?: true; min?: number }
  | { type: 'object'; required?: true; fields: Readonly<Record<string, FieldSpec>> }
  | { type: 'list'; required?: true; max: number; items: FieldSpec }
  /** Plain JSON data (a `show`'s cards): objects, lists, strings, finite numbers, booleans, null; at most `maxChars` as JSON. */
  | { type: 'json'; required?: true; maxChars: number }

export interface RunEventKindSpec {
  /** The contract version that added the kind. */
  since: number
  /** The one side allowed to write it. */
  writer: RunEventWriter
  /** Whether a plugin screen is sent it (else only the person's core app and the runner). */
  toScreen: boolean
  /** Of a sealed run (one that reads a mail thread), the fields a screen still gets; absent: the screen gets none of this kind. */
  sealed?: readonly string[]
  /** Of a sealed run, required text fields the screen gets in the core's fixed words instead of the run's (so the event still parses). */
  sealedWords?: Readonly<Record<string, string>>
  /** It opens a wait (a person must answer / the core's sheet must settle) with its `waitId`. */
  opens?: RunWaitKind
  /** It closes the open wait of that kind with the same `waitId`. */
  closes?: RunWaitKind
  /** The run is over after it: nothing follows (an open wait closes with it). */
  ends?: true
  /** Not part of a run: the side consult beside the screen (no `runId`, design 2-7). */
  sideConsult?: true
  /**
   * Written by the server from the run's own state in `ai_runs` after the change (concept audit 12/21, 2-5): a run that
   * started, was stopped or went on, is done or failed. Never from `ai_run_events` (the run's internal record, whose
   * `finished` is also written when a run goes back to waiting), so the two cannot be read for each other.
   */
  fromRunState?: true
  /** What it is, for whoever writes or reads it. */
  about: string
  fields: Readonly<Record<string, FieldSpec>>
}

/** A run's, a wait's, a consult's or a deliverable's id: the engine's own. */
const ID = { type: 'string', required: true, max: 64, pattern: '^[A-Za-z0-9_-]{1,64}$' } as const
/** A record's id as records.ts makes it (`<type>-<6–32>`, up to 73 characters). */
const RECORD_ID = { type: 'string', required: true, max: 73, pattern: RECORD_ID_RE.source } as const
const LINE = (max: number) => ({ type: 'string', required: true, max } as const)
/** A plugin's own name for a thing (a step of its plugin.yaml, a `show` shape): the declaration's name rule. */
const NAME = { type: 'string', required: true, max: 40, pattern: ONTOLOGY_NAME_RE.source } as const

/**
 * Every event's envelope. `seq` grows by one in a run's full record (or a consult's); a reader is sent only what it
 * may have and so may see gaps, and asks for what comes after the last `seq` it got. `at` is the server's time.
 * `runId` is absent on a side consult's events only.
 */
export const RUN_EVENT_ENVELOPE = {
  kind: { type: 'string', required: true, max: 40, pattern: ONTOLOGY_NAME_RE.source },
  seq: { type: 'integer', required: true, min: 1 },
  at: { type: 'string', required: true, max: 24, pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?Z$' },
  runId: { type: 'string', max: 64, pattern: ID.pattern },
} as const satisfies Record<string, FieldSpec>

/**
 * The kinds of event, keyed by name. Add a kind at the end with `since: RUN_EVENTS_VERSION + 1` and raise the version;
 * then write the copy (plugin-kit/tests/run-events-contract.test.ts says how).
 */
export const RUN_EVENT_KINDS = {
  run_started: {
    since: 1, writer: 'server', fromRunState: true, toScreen: true, sealed: ['record', 'step'],
    about: 'A run of this record and step began (the screen started it, or the AI turn picked it up).',
    fields: {
      record: { type: 'object', required: true, fields: { id: RECORD_ID } },
      step: { type: 'object', required: true, fields: { name: NAME, label: LINE(60) } },
    },
  },
  activity: {
    since: 1, writer: 'runner', toScreen: true,
    about: 'A progress line: what the AI is doing now (searching, reading, writing). What and on what only, never the content it read.',
    fields: {
      text: LINE(200),
      // A hint for an icon; a screen shows its own (or none) for a word it does not know. Not an enum: new hints are free.
      icon: { type: 'string', max: 20, pattern: '^[a-z][a-z_]{0,19}$' },
      detail: { type: 'string', max: 300 },
    },
  },
  said_ai: {
    since: 1, writer: 'runner', toScreen: true,
    about: 'A short thing the AI says to the person (one message).',
    fields: { text: LINE(2000) },
  },
  show: {
    since: 1, writer: 'runner', toScreen: true,
    about: 'Data the AI hands the screen to draw as it likes (candidate cards, a table). `shape` is the plugin\'s own name for it; ACB checks size, never looks.',
    fields: { shape: NAME, title: { type: 'string', max: 120 }, data: { type: 'json', required: true, maxChars: 32_000 } },
  },
  ask: {
    since: 1, writer: 'runner', toScreen: true, opens: 'ask',
    about: 'The AI asks the person and waits (it is not running). Answered once (`runs.answer`), by one of the choices or, when `freeText`, in words — never both. Only for what can be undone: sending and approving are `confirm`.',
    fields: {
      waitId: ID,
      question: LINE(300),
      choices: { type: 'list', required: true, max: 8, items: { type: 'object', fields: { id: ID, label: LINE(60), hint: { type: 'string', max: 200 } } } },
      freeText: { type: 'boolean', required: true },
    },
  },
  answered: {
    since: 1, writer: 'server', toScreen: true, closes: 'ask',
    about: 'The answer the server took for an `ask`: the first one (another is refused, RUN_NOT_WAITING). A choice, or words.',
    fields: { waitId: ID, choice: { type: 'string', max: 64, pattern: ID.pattern }, text: { type: 'string', max: 2000 } },
  },
  deliverable: {
    since: 1, writer: 'server', toScreen: true, sealed: ['id', 'form', 'recordId'], sealedWords: { title: 'できました（中身は本体の画面で見られます）' },
    about: 'Something the run made (a record, a mail draft, a document), as the ledger settled it. Never a file\'s place; a record by id and handed fields only. Of a sealed run the screen gets the id and form only (the content is in the core\'s sheet).',
    fields: {
      id: ID,
      form: { type: 'string', required: true, max: 20, enum: ['record', 'mail_draft', 'document', 'table'] },
      title: LINE(200),
      preview: { type: 'object', fields: { lines: { type: 'list', max: 40, items: { type: 'string', max: 300 } } } },
      recordId: { type: 'string', max: 73, pattern: RECORD_ID_RE.source },
    },
  },
  confirm: {
    since: 1, writer: 'runner', toScreen: true, opens: 'confirm', sealed: ['waitId', 'action', 'ref'], sealedWords: { title: '送る前の確かめ（本体の画面で見られます）' },
    about: 'The run waits for the person to send or approve in the core\'s own sheet (never the screen\'s). The screen may ask the core to open it (`ui.confirm`); only the service\'s settled result closes it. `send` goes with a mail draft, `approve` with an approval request.',
    fields: {
      waitId: ID,
      action: { type: 'string', required: true, max: 10, enum: ['send', 'approve'] },
      ref: { type: 'object', required: true, fields: { kind: { type: 'string', required: true, max: 20, enum: ['mail_draft', 'approval'] }, id: ID } },
      title: LINE(200),
    },
  },
  confirm_unsure: {
    since: 1, writer: 'server', toScreen: true, sealed: ['waitId'],
    about: 'The service cannot tell whether it went out (a send\'s `unknown`, an approved operation of unknown outcome). The confirm stays open and the run goes nowhere until it is known (design 2-3, `waiting_reconcile`).',
    fields: { waitId: ID },
  },
  confirmed: {
    since: 1, writer: 'server', toScreen: true, closes: 'confirm', sealed: ['waitId', 'outcome'],
    about: 'The send or approval service settled it: sent (a `send`), or approved and the operation done (an `approve`).',
    fields: { waitId: ID, outcome: { type: 'string', required: true, max: 10, enum: ['sent', 'approved'] } },
  },
  cancelled: {
    since: 1, writer: 'server', toScreen: true, closes: 'confirm', sealed: ['waitId', 'reason'],
    about: 'The service settled it the other way: the draft was dropped, the approval sent back or withdrawn, the content went stale, or sending failed for certain.',
    fields: { waitId: ID, reason: { type: 'string', required: true, max: 12, enum: ['discarded', 'declined', 'withdrawn', 'stale', 'failed'] } },
  },
  milestone: {
    since: 1, writer: 'runner', toScreen: true,
    about: 'A divider in the run ("候補が出そろいました").',
    fields: { text: LINE(80) },
  },
  run_stopped: {
    since: 1, writer: 'server', fromRunState: true, toScreen: true, sealed: [],
    about: 'The person stopped the run: the AI does nothing until they go on (`run_resumed`, from the core only). An open wait stays open (a confirm still waits for its result); what was sent stays sent.',
    fields: { text: { type: 'string', max: 300 } },
  },
  run_resumed: {
    since: 1, writer: 'server', fromRunState: true, toScreen: true, sealed: [],
    about: 'The person went on with a stopped run (from the core; never the screen).',
    fields: {},
  },
  run_done: {
    since: 1, writer: 'server', fromRunState: true, toScreen: true, ends: true, sealed: [],
    about: 'The run is done.',
    fields: { text: { type: 'string', max: 300 } },
  },
  run_failed: {
    since: 1, writer: 'server', fromRunState: true, toScreen: true, ends: true, sealed: [], sealedWords: { text: 'うまくいきませんでした（くわしくは本体の画面で見られます）' },
    about: 'The run ended on a failure; `text` says what happened and what the person can do, in plain words. An open wait closes with it.',
    fields: { text: LINE(300) },
  },
  consult_asked: {
    since: 1, writer: 'core', toScreen: false, sideConsult: true,
    about: 'The person asked the side consult (the core\'s chat beside the screen). Not part of a run; the screen is not told.',
    fields: { consultId: ID, text: LINE(2000) },
  },
  consult_answered: {
    since: 1, writer: 'core', toScreen: false, sideConsult: true,
    about: 'The side consult\'s answer.',
    fields: { consultId: ID, text: LINE(4000) },
  },
  consult_show: {
    since: 2, writer: 'core', toScreen: true, sideConsult: true,
    about: 'A tool the consult AI called while answering hands the screen data to draw as it likes (candidate cards), for the screen open now only (design 2-7: never kept in a run). Its words stay in ACB\'s chat.',
    fields: { consultId: ID, shape: NAME, title: { type: 'string', max: 120 }, data: { type: 'json', required: true, maxChars: 32_000 } },
  },
  consult_changed: {
    since: 2, writer: 'core', toScreen: true, sideConsult: true,
    about: 'The consult AI changed these records through the plugin\'s declared operations: the screen reads them again (it gets no values here).',
    fields: { consultId: ID, recordIds: { type: 'list', required: true, max: 50, items: RECORD_ID } },
  },
} as const satisfies Record<string, RunEventKindSpec>

export type RunEventKind = keyof typeof RUN_EVENT_KINDS

/** The envelope every event has. */
export interface RunEventBase { seq: number; at: string; runId?: string }

type Str = string
export type RunEventBody = {
  run_started: { record: { id: Str }; step: { name: Str; label: Str } }
  activity: { text: Str; icon?: Str; detail?: Str }
  said_ai: { text: Str }
  show: { shape: Str; title?: Str; data: unknown }
  ask: { waitId: Str; question: Str; choices: Array<{ id: Str; label: Str; hint?: Str }>; freeText: boolean }
  answered: { waitId: Str; choice?: Str; text?: Str }
  deliverable: { id: Str; form: 'record' | 'mail_draft' | 'document' | 'table'; title: Str; preview?: { lines?: Str[] }; recordId?: Str }
  confirm: { waitId: Str; action: 'send' | 'approve'; ref: { kind: 'mail_draft' | 'approval'; id: Str }; title: Str }
  confirm_unsure: { waitId: Str }
  confirmed: { waitId: Str; outcome: 'sent' | 'approved' }
  cancelled: { waitId: Str; reason: 'discarded' | 'declined' | 'withdrawn' | 'stale' | 'failed' }
  milestone: { text: Str }
  run_stopped: { text?: Str }
  run_resumed: Record<never, never>
  run_done: { text?: Str }
  run_failed: { text: Str }
  consult_asked: { consultId: Str; text: Str }
  consult_answered: { consultId: Str; text: Str }
  consult_show: { consultId: Str; shape: Str; title?: Str; data: unknown }
  consult_changed: { consultId: Str; recordIds: Str[] }
}
export type RunEvent = { [K in RunEventKind]: RunEventBase & { kind: K } & RunEventBody[K] }[RunEventKind]
export type RunEventOf<K extends RunEventKind> = Extract<RunEvent, { kind: K }>

/** What a `confirm`'s action goes with: the reference it points at and the result that settles it as done. */
export const CONFIRM_ACTIONS = {
  send: { ref: 'mail_draft', outcome: 'sent' },
  approve: { ref: 'approval', outcome: 'approved' },
} as const

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/** Only what JSON keeps as it is: no Infinity / NaN (they would become null), no undefined, functions or class objects. */
function plainJson(v: unknown, depth: number): boolean {
  if (depth > 20) return false
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true
  if (typeof v === 'number') return Number.isFinite(v)
  // A hole in a list would come out as null.
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) if (!(i in v) || !plainJson(v[i], depth + 1)) return false; return true }
  if (isObj(v) && Object.getPrototypeOf(v) === Object.prototype) return Object.values(v).every(x => plainJson(x, depth + 1))
  return false
}

/** The value as the spec reads it (an object only with its declared fields, at every depth), or a sentence. */
function read(spec: FieldSpec, v: unknown, where: string): { ok: true; value: unknown } | { ok: false; problem: string } {
  const bad = (problem: string) => ({ ok: false as const, problem })
  switch (spec.type) {
    case 'string':
      if (typeof v !== 'string') return bad(`${where} は文字です`)
      if (v.length > spec.max) return bad(`${where} は ${spec.max} 文字までです`)
      if (spec.pattern && !new RegExp(spec.pattern).test(v)) return bad(`${where} の形が違います（${spec.pattern}）`)
      if (spec.enum && !spec.enum.includes(v)) return bad(`${where} は ${spec.enum.join(' / ')} のどれかです`)
      return { ok: true, value: v }
    case 'boolean':
      return typeof v === 'boolean' ? { ok: true, value: v } : bad(`${where} は true か false です`)
    case 'integer':
      return typeof v === 'number' && Number.isSafeInteger(v) && v >= (spec.min ?? -Infinity) ? { ok: true, value: v } : bad(`${where} は${spec.min !== undefined ? ` ${spec.min} からの` : ''}整数です`)
    case 'object':
      return isObj(v) ? readFields(spec.fields, v, `${where}.`) : bad(`${where} は { … } の形です`)
    case 'list': {
      if (!Array.isArray(v)) return bad(`${where} は [ … ] の形です`)
      if (v.length > spec.max) return bad(`${where} は ${spec.max} 個までです`)
      const out: unknown[] = []
      for (let i = 0; i < v.length; i++) { const r = read(spec.items, v[i], `${where}[${i}]`); if (!r.ok) return r; out.push(r.value) }
      return { ok: true, value: out }
    }
    case 'json': {
      if (!plainJson(v, 0)) return bad(`${where} は JSON のデータ（文字・数・true/false・null・[ ]・{ }）だけで、深さは 20 までです`)
      return JSON.stringify(v).length > spec.maxChars ? bad(`${where} は JSON で ${spec.maxChars} 文字までです`) : { ok: true, value: v }
    }
  }
}

function readFields(fields: Readonly<Record<string, FieldSpec>>, v: Record<string, unknown>, prefix: string): { ok: true; value: Record<string, unknown> } | { ok: false; problem: string } {
  const out: Record<string, unknown> = {}
  for (const [name, spec] of Object.entries(fields)) {
    if (!own(v, name) || v[name] === undefined) { if (spec.required) return { ok: false, problem: `${prefix}${name} がありません` }; continue }
    const r = read(spec, v[name], `${prefix}${name}`)
    if (!r.ok) return r
    out[name] = r.value
  }
  return { ok: true, value: out }
}

/** A real instant in the envelope's form (not 2026-02-31). */
const isAt = (v: unknown): boolean => {
  if (typeof v !== 'string' || !new RegExp(RUN_EVENT_ENVELOPE.at.pattern).test(v)) return false
  const t = Date.parse(v)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 19) === v.slice(0, 19)
}

export type ParsedRunEvent =
  | { ok: true; event: RunEvent }
  /** A kind this reader does not know, or newer than the version it reads: not an error, "not yet". */
  | { ok: false; notYet: true; kind: string }
  | { ok: false; notYet: false; problem: string }

/** The spec of a kind this contract knows (any version), or undefined. */
export const runEventKindSpec = (kind: string): RunEventKindSpec | undefined =>
  own(RUN_EVENT_KINDS, kind) ? (RUN_EVENT_KINDS as Record<string, RunEventKindSpec>)[kind] : undefined

/**
 * One event as a reader of `version` takes it, with only its declared fields at every depth (a later optional field
 * is invisible to an older reader, never refused). A kind newer than `version`, or unknown, is "not yet".
 */
export function parseRunEvent(v: unknown, version: number = RUN_EVENTS_VERSION): ParsedRunEvent {
  const bad = (problem: string): ParsedRunEvent => ({ ok: false, notYet: false, problem })
  if (!isObj(v)) return bad('出来事は { kind, seq, at, … } の形です')
  const kind = v.kind
  if (typeof kind !== 'string') return bad('出来事に kind がありません')
  const spec = runEventKindSpec(kind)
  if (!spec || spec.since > version) return { ok: false, notYet: true, kind }
  const seq = read(RUN_EVENT_ENVELOPE.seq, v.seq, `${kind}: seq`)
  if (!seq.ok) return bad(seq.problem)
  if (!isAt(v.at)) return bad(`${kind}: at は ISO の時刻（…Z）です`)
  if (spec.sideConsult ? v.runId !== undefined : !read({ ...RUN_EVENT_ENVELOPE.runId, required: true }, v.runId, 'runId').ok) {
    return bad(spec.sideConsult ? `${kind}: 横の相談は実行の一部ではありません（runId を書きません）` : `${kind}: runId がありません`)
  }
  const body = readFields(spec.fields, v, `${kind}: `)
  if (!body.ok) return bad(body.problem)
  const b = body.value
  if (kind === 'confirm' && CONFIRM_ACTIONS[b.action as 'send' | 'approve'].ref !== (b.ref as { kind: string }).kind) return bad(`${kind}: ${String(b.action)} は ${CONFIRM_ACTIONS[b.action as 'send' | 'approve'].ref} と組みます`)
  if (kind === 'answered' && (b.choice === undefined) === (b.text === undefined)) return bad(`${kind}: 答えは choice か text のどちらか1つです`)
  return { ok: true, event: { kind, seq: v.seq, at: v.at, ...(spec.sideConsult ? {} : { runId: v.runId }), ...b } as unknown as RunEvent }
}

/** The kinds a reader of `version` may be sent, for a screen or for the person's core app. */
export function runEventKindsFor(reader: 'screen' | 'core', version: number = RUN_EVENTS_VERSION): RunEventKind[] {
  return (Object.keys(RUN_EVENT_KINDS) as RunEventKind[]).filter(k => {
    const s: RunEventKindSpec = RUN_EVENT_KINDS[k]
    return s.since <= version && (reader === 'core' || s.toScreen)
  })
}

/**
 * What a plugin screen of `version` is sent of one (parsed) event, or null: only `toScreen` kinds of that version; of a
 * sealed run (it reads a mail thread, design 5-3) only the `sealed` kinds with only their `sealed` fields. The one
 * projection the fake bridge and the server use.
 */
export function runEventForScreen(event: RunEvent, opts: { version: number; sealed: boolean }): RunEvent | null {
  const spec = runEventKindSpec(event.kind)
  if (!spec || !spec.toScreen || spec.since > opts.version) return null
  if (!opts.sealed) {
    // Only the declared fields, at every depth: whatever else the writer's object carries never reaches a screen.
    const body = readFields(spec.fields, event as unknown as Record<string, unknown>, '')
    if (!body.ok) return null
    return { kind: event.kind, seq: event.seq, at: event.at, ...(event.runId !== undefined ? { runId: event.runId } : {}), ...body.value } as unknown as RunEvent
  }
  if (!spec.sealed) return null
  const out: Record<string, unknown> = { kind: event.kind, seq: event.seq, at: event.at, runId: event.runId }
  for (const f of spec.sealed) if (own(event, f)) out[f] = (event as unknown as Record<string, unknown>)[f]
  for (const [f, words] of Object.entries(spec.sealedWords ?? {})) out[f] = words
  return out as unknown as RunEvent
}

/** Whether `writer` may write `kind` (design 2-5): the server refuses the rest, the kit's scripts too. */
export const mayWrite = (writer: RunEventWriter, kind: string): boolean => runEventKindSpec(kind)?.writer === writer

/**
 * What is wrong with one stream's full record in order — a run's, or a side consult's questions in turn (never mixed with a run's) — as sentences:
 * one `runId` throughout, `seq` grows by one from 1, a run starts with `started` once and nothing follows its end,
 * one wait open at a time with each `waitId` used once, the AI says nothing while a wait is open or the run is
 * stopped, an answer is one of the ask's choices or words it took, a confirm's result matches its action, and
 * stopping keeps the wait. The kit's scripts and the run engine's tests both pass it.
 */
export function runEventsProblems(events: readonly RunEvent[]): string[] {
  const out: string[] = []
  if (events.length === 0) return out
  const consult = runEventKindSpec(events[0].kind)?.sideConsult === true
  const runId = events[0].runId
  let open: RunEventOf<'ask'> | RunEventOf<'confirm'> | null = null
  let stopped = false
  let ended = false
  const usedWaits = new Set<string>()
  /** The confirm whose result is not known: nothing may end the run before it is (design 2-3). */
  let unsure: string | null = null
  /** The side consult's open question (one at a time). */
  let asking: string | null = null
  const usedConsults = new Set<string>()
  events.forEach((e, i) => {
    const where = `${i + 1} 番目（${e.kind}）`
    const spec = runEventKindSpec(e.kind)
    if (!spec) { out.push(`${where}: まだ無い種類です`); return }
    if (e.seq !== i + 1) out.push(`${where}: seq は ${i + 1} のはずです`)
    if (ended) out.push(`${where}: 実行が終わった後です`)
    if ((spec.sideConsult === true) !== consult || e.runId !== runId) { out.push(`${where}: ほかの実行・相談の出来事が混ざっています`); return }
    if (spec.sideConsult) {
      if (e.kind === 'consult_asked') {
        if (usedConsults.has(e.consultId)) out.push(`${where}: consultId「${e.consultId}」は使い終わっています`)
        if (asking) out.push(`${where}: 前の相談（${asking}）にまだ答えていません`)
        usedConsults.add(e.consultId)
        asking = e.consultId
      }
      if (e.kind === 'consult_answered') { if (asking !== e.consultId) out.push(`${where}: 聞かれていない相談への答えです`); else asking = null }
      // A tool's result comes while its question is being answered, never after.
      if ((e.kind === 'consult_show' || e.kind === 'consult_changed') && asking !== e.consultId) out.push(`${where}: 答えている相談（${e.consultId}）の道具の結果ではありません`)
      return
    }
    if (i === 0 && e.kind !== 'run_started') out.push(`${where}: 実行は run_started から始まります`)
    if (i > 0 && e.kind === 'run_started') out.push(`${where}: run_started は最初だけです`)
    if (spec.writer === 'runner' && open) out.push(`${where}: 待ち（${open.waitId}）の間、AI は動いていません`)
    if (spec.writer === 'runner' && stopped) out.push(`${where}: 止めている間、AI は動いていません`)
    if (e.kind === 'run_stopped') { if (stopped) out.push(`${where}: もう止まっています`); stopped = true }
    if (e.kind === 'run_resumed') { if (!stopped) out.push(`${where}: 止まっていません`); stopped = false }
    if (spec.opens) {
      const w = e as RunEventOf<'ask'> | RunEventOf<'confirm'>
      if (open) out.push(`${where}: 前の待ち（${open.waitId}）が閉じていません`)
      if (usedWaits.has(w.waitId)) out.push(`${where}: waitId「${w.waitId}」は使い終わっています`)
      if (w.kind === 'ask' && w.choices.length === 0 && !w.freeText) out.push(`${where}: 選ぶものも書く欄もない問いです`)
      if (w.kind === 'ask' && new Set(w.choices.map(c => c.id)).size !== w.choices.length) out.push(`${where}: 選ぶものの id が重なっています`)
      usedWaits.add(w.waitId)
      open = w
    }
    if (e.kind === 'confirm_unsure') {
      const current: RunEventOf<'ask'> | RunEventOf<'confirm'> | null = open
      if (!current || current.kind !== 'confirm' || current.waitId !== e.waitId) out.push(`${where}: 開いている確かめ（${e.waitId}）がありません`)
      else unsure = e.waitId
    }
    if (spec.closes) {
      const w = e as RunEventOf<'answered'> | RunEventOf<'confirmed'> | RunEventOf<'cancelled'>
      const current: RunEventOf<'ask'> | RunEventOf<'confirm'> | null = open
      if (!current || current.kind !== spec.closes || current.waitId !== w.waitId) out.push(`${where}: 開いている${spec.closes === 'ask' ? '問い' : '確かめ'}（${w.waitId}）がありません`)
      else {
        if (current.kind === 'ask' && w.kind === 'answered') {
          const byChoice = w.choice !== undefined && w.text === undefined && current.choices.some(c => c.id === w.choice)
          const byText = w.choice === undefined && current.freeText && typeof w.text === 'string' && w.text.trim() !== ''
          if (!byChoice && !byText) out.push(`${where}: 答えは問いの選ぶもののどれか${current.freeText ? '、または書いた言葉' : ''}の1つです`)
        }
        if (current.kind === 'confirm' && w.kind === 'confirmed' && CONFIRM_ACTIONS[current.action].outcome !== w.outcome) out.push(`${where}: ${current.action} の結果は ${CONFIRM_ACTIONS[current.action].outcome} です`)
        open = null
        unsure = null
      }
    }
    if (spec.ends) {
      ended = true
      if (unsure) out.push(`${where}: 送ったか分からないまま（${unsure}）終わっています。結果が分かるまで止まります`)
      else if (open && e.kind === 'run_done') out.push(`${where}: 待ち（${open.waitId}）が開いたまま終わっています`)
    }
  })
  return out
}

/** A string argument of an op (the shapes the server checks; the screen's call has exactly these keys). */
const ARG = (max: number, required = true, pattern?: string): FieldSpec => ({ type: 'string', ...(required ? { required: true as const } : {}), max, ...(pattern ? { pattern } : {}) })

/**
 * The ops that carry runs to a screen (design 2-3, 2-6, 4-2). Answered today by the kit's fake bridge only; a bridge
 * version is given to them when the app ships them (stream B), and the server's door then lists them
 * (shared/types/operations-contract.json). Every op returns at once: none waits for the AI. `by`: who may call it
 * (`runs.say` and `runs.resume` are the core's only and so not here: a screen's call is no proof of the person's will).
 *
 * Where a run is held decides who answers (係 B 12/22): a run the server holds (an automatic run, `ai_runs`) is answered
 * by the server; a person's step started from a screen runs as the person's consultation on their own PC, and their
 * app holds it — it answers `runs.events` / `runs.answer` / `runs.stop` from what it holds, and writes the "server"
 * kinds (run_started, answered, run_stopped, the end) from the consultation's own state. Either way `runs.start` and
 * `runs.list` go through the server's door (the screen's own plugin's step, a record it is handed and the person reads
 * now, the person's own runs), and the app asks the door again before it hands a run's events or takes an answer.
 * `where` names the side for a run the server holds.
 * Refusals (`refusals`): the bridge's one `PLUGIN_BRIDGE_REFUSED` for anything out of reach (a record the person does
 * not read, a step not declared for the record's type and state, a run that is not theirs, arguments not of this
 * shape), `RUN_NOT_WAITING` for an answer to a wait that is closed or not the open one, `BAD_REQUEST` for an answer
 * that is not one of the choices.
 */
export const RUN_OPS = {
  'runs.start': {
    about: 'Start the declared step on a record (one run per record and step at a time: a second start answers the running one; the same requestId answers the same run).',
    by: ['screen', 'core'], where: 'server',
    args: { recordId: ARG(73, true, RECORD_ID_RE.source), step: ARG(40, true, ONTOLOGY_NAME_RE.source), requestId: ARG(64, true, '^[A-Za-z0-9_-]{8,64}$') },
    answer: { runId: ID, reused: { type: 'boolean' } },
    refusals: ['PLUGIN_BRIDGE_REFUSED'],
  },
  'runs.list': {
    about: 'The record\'s runs the person may see, newest first (the screen finds the run to watch after it opens).',
    by: ['screen', 'core'], where: 'server',
    args: { recordId: ARG(73, true, RECORD_ID_RE.source) },
    answer: { runs: { type: 'list', required: true, max: 50, items: { type: 'object', fields: { runId: ID, step: NAME, state: { type: 'string', required: true, max: 10, enum: ['running', 'waiting', 'stopped', 'ended'] } } } } },
    refusals: ['PLUGIN_BRIDGE_REFUSED'],
  },
  'runs.events': {
    about: 'The run\'s events after `after` (a seq; 0 for all) that a screen of `version` may have (runEventForScreen). Read again after `retryAfterMs` (the app: 2–3 s).',
    by: ['screen', 'core'], where: 'server',
    args: { runId: ARG(64), after: { type: 'integer', required: true, min: 0 }, version: { type: 'integer', required: true, min: 1 } },
    answer: {
      events: { type: 'list', required: true, max: 500, items: { type: 'json', maxChars: 40_000 } },
      state: { type: 'string', required: true, max: 10, enum: ['running', 'waiting', 'stopped', 'ended'] },
      retryAfterMs: { type: 'integer', required: true, min: 0 },
    },
    refusals: ['PLUGIN_BRIDGE_REFUSED'],
  },
  'runs.answer': {
    about: 'Answer the open `ask`: a choice id, or words when it took them (exactly one; else BAD_REQUEST). The first answer counts; another, or one to a wait that is not open, is RUN_NOT_WAITING. Never closes a `confirm`.',
    by: ['screen', 'core'], where: 'server',
    args: { runId: ARG(64), waitId: ARG(64), choice: ARG(64, false), text: ARG(2000, false) },
    answer: { accepted: { type: 'boolean', required: true } },
    refusals: ['PLUGIN_BRIDGE_REFUSED', 'RUN_NOT_WAITING', 'BAD_REQUEST'],
  },
  'runs.stop': {
    about: 'Stop the run: the AI does nothing more until the person goes on from the core. What was sent stays sent.',
    by: ['screen', 'core'], where: 'server',
    args: { runId: ARG(64) },
    answer: { stopped: { type: 'boolean', required: true } },
    refusals: ['PLUGIN_BRIDGE_REFUSED'],
  },
  'screen.context': {
    about: 'The screen tells ACB\'s consultation (とまり, the consultation panel) what it shows now: the record, the names of the handed fields on view, the records selected. Never values: the consult AI reads them again with the person\'s rights. A newer call replaces the older. The app reads its shape (`parseScreenContext`) and keeps only a record the person reads, field names the plugin hands for it and selected records they read, dropping the rest without telling the screen (the answer is the same).',
    by: ['screen'], where: 'core',
    args: { recordId: { ...RECORD_ID, required: undefined }, fields: { type: 'list', max: 40, items: NAME }, selected: { type: 'list', max: 50, items: RECORD_ID } },
    answer: { accepted: { type: 'boolean', required: true } },
    refusals: ['PLUGIN_BRIDGE_REFUSED'],
  },
  'consult.events': {
    about: 'The consult AI\'s tool results for the screen open now (`consult_show`, `consult_changed`; version 2 or later), after `after`. Never the question or the answer: those are ACB\'s chat.',
    by: ['screen'], where: 'core',
    args: { after: { type: 'integer', required: true, min: 0 }, version: { type: 'integer', required: true, min: 1 } },
    answer: { events: { type: 'list', required: true, max: 500, items: { type: 'json', maxChars: 40_000 } }, retryAfterMs: { type: 'integer', required: true, min: 0 } },
    refusals: ['PLUGIN_BRIDGE_REFUSED'],
  },
  'runs.open': {
    about: 'Open the run\'s own consultation in ACB\'s chat (the AI waits on the person there: a permission, a review, a question the screen does not hold; or to read the rest). Only the person\'s own run, asked of the server again first. Answers whether it opened; the consultation is never named to the screen. An app without it answers UNKNOWN_OP: the screen then says where to look instead.',
    by: ['screen'], where: 'core',
    args: { runId: ARG(64) },
    answer: { opened: { type: 'boolean', required: true } },
    refusals: ['PLUGIN_BRIDGE_REFUSED'],
  },
  'ui.confirm': {
    about: 'Ask the core to show its own send / approve sheet for the open `confirm` (the core re-reads everything before it opens). Answers at once whether it opened; the result comes as an event.',
    by: ['screen'], where: 'core',
    args: { runId: ARG(64), waitId: ARG(64) },
    answer: { opened: { type: 'boolean', required: true } },
    refusals: ['PLUGIN_BRIDGE_REFUSED'],
  },
} as const satisfies Record<string, { about: string; by: readonly string[]; where: 'server' | 'core'; args: Record<string, FieldSpec>; answer: Record<string, FieldSpec>; refusals: readonly string[] }>
export type RunOp = keyof typeof RUN_OPS

/**
 * A run op's arguments as the one who answers it takes them (the server's door, the app's bridge, the kit's fake bridge):
 * exactly the declared keys, each of its declared shape, the required ones present; `runs.answer` with exactly one of
 * choice / text. Null when they are not (the bridge's one refusal: the screen's call alone shows it).
 */
export function parseRunOpArgs(op: RunOp, args: unknown): Record<string, unknown> | null {
  if (!isObj(args)) return null
  const spec: Readonly<Record<string, FieldSpec>> = RUN_OPS[op].args
  if (Object.keys(args).some(k => !own(spec, k))) return null
  const r = readFields(spec, args, '')
  if (!r.ok) return null
  if (op === 'runs.answer' && (r.value.choice === undefined) === (r.value.text === undefined)) return null
  // Words that say nothing are no answer.
  if (op === 'runs.answer' && typeof r.value.text === 'string' && r.value.text.trim() === '') return null
  return r.value
}

/** The released copy's content (shared/types/run-events-contract.json): the version, the envelope, every kind's spec and the ops. */
export function runEventsContract() {
  return { version: RUN_EVENTS_VERSION, envelope: RUN_EVENT_ENVELOPE, kinds: RUN_EVENT_KINDS, ops: RUN_OPS }
}
