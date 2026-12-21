/**
 * The run-event contract (design 「業務プラグインの実行の形（Rundown を見本に）」 12/21, 2-5・2-6・6-1 and its 追記):
 * what a run of (record × step) tells the people watching it, as data. ACB decides the shape of each event and who
 * may receive it; how it looks is the screen's own (no visuals here).
 *
 * Two sides conform to this one file:
 * - the kit's demo (plugin-kit: the fake bridge replays a script of these events, the screen reads them as in the app);
 * - the real run engine (stream B: the runner writes the runner's kinds, the server the server's, the app the core's).
 *
 * **Versioned on its own, not by `ui.bridge`.** The bridge's number is taken by whichever release ships first (design
 * 6-1; the approvals stream may take 3 before this does), and a screen must be able to read events without the
 * number of the ops that carry them. So:
 * - `RUN_EVENTS_VERSION` is this contract's number. Each kind has `since`, the version that added it. A reader asks
 *   with the version it knows (`runs.events { version }`) and is sent only kinds of that version or older: a screen
 *   never meets a kind it was not written for. A kind a reader still does not know is "not yet" (`parseRunEvent`),
 *   never a crash; an event that waits for a person is shown by the core whatever the screen does (design 6-1).
 * - The ops that carry events (`RUN_OPS`: `runs.*` and the core-local `ui.confirm`) get a bridge version when the app
 *   ships them (stream B, R8a/R8b). Until then only the kit's fake bridge answers them; the app refuses them
 *   (`UNKNOWN_OP`), so nothing here changes what a released app or server does.
 * - Additive only: a new kind takes a `since` above every released kind's (and the version goes up); an existing
 *   kind may gain optional fields; nothing released is removed, retyped, made required or re-enumerated
 *   (`shared/guardrails/run-events-contract.mjs` compares the released copy, shared/types/run-events-contract.json).
 *
 * Who writes what (design 2-5): the runner only the AI's kinds and only while it holds the run (`heldAt`); the server
 * the facts (a run started, an answer taken, a send or approval confirmed, a deliverable the ledger made, the end);
 * the core app the side consult. Sending and approving are never the screen's: `confirm` asks the core to show its own
 * sheet (`ui.confirm`), and only the send / approval service's settled result closes it (`confirmed` / `cancelled`).
 */

/** This contract's newest version: every kind's `since` is at most this. */
export const RUN_EVENTS_VERSION = 1

export type RunEventWriter = 'runner' | 'server' | 'core'
/** The two waits a screen can see (design 2-3; the third, `wait` for an outside event, is a later kind). */
export type RunWaitKind = 'ask' | 'confirm'

export type FieldSpec =
  | { type: 'string'; required?: true; max: number; pattern?: string; enum?: readonly string[] }
  | { type: 'boolean'; required?: true }
  | { type: 'object'; required?: true; fields: Readonly<Record<string, FieldSpec>> }
  | { type: 'list'; required?: true; max: number; items: FieldSpec }
  /** Plain JSON data (a `show`'s cards): objects, lists, strings, numbers, booleans, null; at most `maxChars` as JSON. */
  | { type: 'json'; required?: true; maxChars: number }

export interface RunEventKindSpec {
  /** The contract version that added the kind. */
  since: number
  /** The one side allowed to write it. */
  writer: RunEventWriter
  /** Whether a plugin screen is sent it (else only the person's core app and the runner). */
  toScreen: boolean
  /** It opens a wait (a person must answer / the core's sheet must settle) with its `waitId`. */
  opens?: RunWaitKind
  /** It closes the open wait of that kind with the same `waitId`. */
  closes?: RunWaitKind
  /** The run is over after it: nothing follows. */
  ends?: true
  /** Not part of a run: the side consult beside the screen (no `runId`, design 2-7). */
  sideConsult?: true
  /** What it is, for whoever writes or reads it. */
  about: string
  fields: Readonly<Record<string, FieldSpec>>
}

const ID = { type: 'string', required: true, max: 64, pattern: '^[A-Za-z0-9_-]{1,64}$' } as const
const LINE = (max: number) => ({ type: 'string', required: true, max } as const)
const NAME = { type: 'string', required: true, max: 40, pattern: '^[a-z][a-z0-9_]{0,39}$' } as const

/**
 * The kinds of event, keyed by name. Add a kind at the end with `since: RUN_EVENTS_VERSION + 1` and raise the version;
 * then write the copy (plugin-kit/tests/run-events-contract.test.ts says how).
 */
export const RUN_EVENT_KINDS = {
  started: {
    since: 1, writer: 'server', toScreen: true,
    about: 'A run of this record and step began (the screen started it, or the AI turn picked it up).',
    fields: {
      record: { type: 'object', required: true, fields: { id: ID, title: { type: 'string', max: 200 } } },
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
    about: 'The AI asks the person and waits (it is not running). Answered once (`runs.answer`), by a choice or, when `freeText`, in words. Only for what can be undone: sending and approving are `confirm`.',
    fields: {
      waitId: ID,
      question: LINE(300),
      choices: { type: 'list', required: true, max: 8, items: { type: 'object', fields: { id: ID, label: LINE(60), hint: { type: 'string', max: 200 } } } },
      freeText: { type: 'boolean', required: true },
    },
  },
  answered: {
    since: 1, writer: 'server', toScreen: true, closes: 'ask',
    about: 'The answer the server took for an `ask` (the first one: a second answer gets the first back).',
    fields: { waitId: ID, choice: { type: 'string', max: 64 }, text: { type: 'string', max: 2000 } },
  },
  deliverable: {
    since: 1, writer: 'server', toScreen: true,
    about: 'Something the run made (a record, a draft, a document), as the ledger settled it. Never a file\'s place; a record by id and handed fields only.',
    fields: {
      id: ID,
      kind: { type: 'string', required: true, max: 20, enum: ['record', 'mail_draft', 'document', 'table'] },
      title: LINE(200),
      preview: { type: 'object', fields: { lines: { type: 'list', max: 40, items: { type: 'string', max: 300 } } } },
      recordId: { type: 'string', max: 64, pattern: '^[A-Za-z0-9_-]{1,64}$' },
    },
  },
  confirm: {
    since: 1, writer: 'runner', toScreen: true, opens: 'confirm',
    about: 'The run waits for the person to send or approve in the core\'s own sheet (never the screen\'s). The screen may ask the core to open it (`ui.confirm`); only the service\'s settled result closes it.',
    fields: {
      waitId: ID,
      action: { type: 'string', required: true, max: 10, enum: ['send', 'approve'] },
      ref: { type: 'object', required: true, fields: { kind: { type: 'string', required: true, max: 20, enum: ['mail_draft', 'approval'] }, id: ID } },
      title: LINE(200),
    },
  },
  confirmed: {
    since: 1, writer: 'server', toScreen: true, closes: 'confirm',
    about: 'The send or approval service settled it: sent, or approved and the operation done.',
    fields: { waitId: ID, outcome: { type: 'string', required: true, max: 10, enum: ['sent', 'approved'] } },
  },
  cancelled: {
    since: 1, writer: 'server', toScreen: true, closes: 'confirm',
    about: 'The service settled it the other way: the draft was dropped, the approval sent back or withdrawn, or the content went stale.',
    fields: { waitId: ID, reason: { type: 'string', required: true, max: 12, enum: ['discarded', 'declined', 'withdrawn', 'stale'] } },
  },
  milestone: {
    since: 1, writer: 'runner', toScreen: true,
    about: 'A divider in the run ("候補が出そろいました").',
    fields: { text: LINE(80) },
  },
  finished: {
    since: 1, writer: 'server', toScreen: true, ends: true,
    about: 'The run is done.',
    fields: { text: { type: 'string', max: 300 } },
  },
  failed: {
    since: 1, writer: 'server', toScreen: true, ends: true,
    about: 'The run stopped on a failure; `text` says what happened and what the person can do, in plain words.',
    fields: { text: LINE(300) },
  },
  stopped: {
    since: 1, writer: 'server', toScreen: true, ends: true,
    about: 'The person stopped the run. What was sent stays sent.',
    fields: { text: { type: 'string', max: 300 } },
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
} as const satisfies Record<string, RunEventKindSpec>

export type RunEventKind = keyof typeof RUN_EVENT_KINDS

/** The envelope every event has. `runId` is absent only on a side consult's. `seq` grows by one per run (or consult). */
export interface RunEventBase { seq: number; at: string; runId?: string }

type Str = string
export type RunEventBody = {
  started: { record: { id: Str; title?: Str }; step: { name: Str; label: Str } }
  activity: { text: Str; icon?: Str; detail?: Str }
  said_ai: { text: Str }
  show: { shape: Str; title?: Str; data: unknown }
  ask: { waitId: Str; question: Str; choices: Array<{ id: Str; label: Str; hint?: Str }>; freeText: boolean }
  answered: { waitId: Str; choice?: Str; text?: Str }
  deliverable: { id: Str; kind: 'record' | 'mail_draft' | 'document' | 'table'; title: Str; preview?: { lines?: Str[] }; recordId?: Str }
  confirm: { waitId: Str; action: 'send' | 'approve'; ref: { kind: 'mail_draft' | 'approval'; id: Str }; title: Str }
  confirmed: { waitId: Str; outcome: 'sent' | 'approved' }
  cancelled: { waitId: Str; reason: 'discarded' | 'declined' | 'withdrawn' | 'stale' }
  milestone: { text: Str }
  finished: { text?: Str }
  failed: { text: Str }
  stopped: { text?: Str }
  consult_asked: { consultId: Str; text: Str }
  consult_answered: { consultId: Str; text: Str }
}
export type RunEvent = { [K in RunEventKind]: RunEventBase & { kind: K } & RunEventBody[K] }[RunEventKind]
export type RunEventOf<K extends RunEventKind> = Extract<RunEvent, { kind: K }>

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

function fieldProblem(spec: FieldSpec, v: unknown, where: string): string | null {
  switch (spec.type) {
    case 'string':
      if (typeof v !== 'string') return `${where} は文字です`
      if (v.length > spec.max) return `${where} は ${spec.max} 文字までです`
      if (spec.pattern && !new RegExp(spec.pattern).test(v)) return `${where} の形が違います（${spec.pattern}）`
      if (spec.enum && !spec.enum.includes(v)) return `${where} は ${spec.enum.join(' / ')} のどれかです`
      return null
    case 'boolean':
      return typeof v === 'boolean' ? null : `${where} は true か false です`
    case 'object':
      return isObj(v) ? fieldsProblem(spec.fields, v, `${where}.`) : `${where} は { … } の形です`
    case 'list':
      if (!Array.isArray(v)) return `${where} は [ … ] の形です`
      if (v.length > spec.max) return `${where} は ${spec.max} 個までです`
      for (let i = 0; i < v.length; i++) { const p = fieldProblem(spec.items, v[i], `${where}[${i}]`); if (p) return p }
      return null
    case 'json': {
      let text: string | undefined
      try { text = JSON.stringify(v) } catch { return `${where} は JSON にできるデータです` }
      if (text === undefined) return `${where} は JSON にできるデータです`
      return text.length > spec.maxChars ? `${where} は JSON で ${spec.maxChars} 文字までです` : null
    }
  }
}

function fieldsProblem(fields: Readonly<Record<string, FieldSpec>>, v: Record<string, unknown>, prefix: string): string | null {
  for (const [name, spec] of Object.entries(fields)) {
    if (!own(v, name) || v[name] === undefined) { if (spec.required) return `${prefix}${name} がありません`; continue }
    const p = fieldProblem(spec, v[name], `${prefix}${name}`)
    if (p) return p
  }
  return null
}

const ENVELOPE = new Set(['seq', 'at', 'runId', 'kind'])
const AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

export type ParsedRunEvent =
  | { ok: true; event: RunEvent }
  /** A kind this reader does not know, or newer than the version it reads: not an error, "not yet". */
  | { ok: false; notYet: true; kind: string }
  | { ok: false; notYet: false; problem: string }

/**
 * One event as a reader of `version` takes it. Keys the kind does not list are dropped (a later optional field is
 * invisible to an older reader, never refused). A kind newer than `version`, or unknown, is "not yet".
 */
export function parseRunEvent(v: unknown, version: number = RUN_EVENTS_VERSION): ParsedRunEvent {
  if (!isObj(v)) return { ok: false, notYet: false, problem: '出来事は { kind, seq, at, … } の形です' }
  const kind = v.kind
  if (typeof kind !== 'string') return { ok: false, notYet: false, problem: '出来事に kind がありません' }
  const spec: RunEventKindSpec | undefined = own(RUN_EVENT_KINDS, kind) ? (RUN_EVENT_KINDS as Record<string, RunEventKindSpec>)[kind] : undefined
  if (!spec || spec.since > version) return { ok: false, notYet: true, kind }
  if (typeof v.seq !== 'number' || !Number.isInteger(v.seq) || v.seq < 1) return { ok: false, notYet: false, problem: `${kind}: seq は 1 からの整数です` }
  if (typeof v.at !== 'string' || !AT_RE.test(v.at)) return { ok: false, notYet: false, problem: `${kind}: at は ISO の時刻（…Z）です` }
  if (spec.sideConsult ? v.runId !== undefined : (typeof v.runId !== 'string' || !new RegExp(ID.pattern).test(v.runId))) {
    return { ok: false, notYet: false, problem: spec.sideConsult ? `${kind}: 横の相談は実行の一部ではありません（runId を書きません）` : `${kind}: runId がありません` }
  }
  const p = fieldsProblem(spec.fields, v, `${kind}: `)
  if (p) return { ok: false, notYet: false, problem: p }
  const event: Record<string, unknown> = {}
  for (const k of Object.keys(v)) if (ENVELOPE.has(k) || own(spec.fields, k)) event[k] = v[k]
  return { ok: true, event: event as unknown as RunEvent }
}

/** The spec of a kind this contract knows (any version), or undefined. */
export const runEventKindSpec = (kind: string): RunEventKindSpec | undefined =>
  own(RUN_EVENT_KINDS, kind) ? (RUN_EVENT_KINDS as Record<string, RunEventKindSpec>)[kind] : undefined

/** The kinds a reader of `version` may be sent, for a screen or for the person's core app. */
export function runEventKindsFor(reader: 'screen' | 'core', version: number = RUN_EVENTS_VERSION): RunEventKind[] {
  return (Object.keys(RUN_EVENT_KINDS) as RunEventKind[]).filter(k => {
    const s: RunEventKindSpec = RUN_EVENT_KINDS[k]
    return s.since <= version && (reader === 'core' || s.toScreen)
  })
}

/**
 * What is wrong with one run's events in order (a run's, or one side consult's), as sentences: `seq` grows by one from 1,
 * a run starts with `started` and nothing follows its end, one wait is open at a time and each `waitId` is used once,
 * an answer closes the open ask with one of its choices (or words when it took them), a send/approval result closes the
 * open confirm, and every event is of `writer` when one is given. The runner's and the kit's scripts both pass it.
 */
export function runEventsProblems(events: readonly RunEvent[], opts: { writer?: RunEventWriter } = {}): string[] {
  const out: string[] = []
  let open: RunEventOf<'ask'> | RunEventOf<'confirm'> | null = null
  const usedWaits = new Set<string>()
  let ended = false
  const asked = new Set<string>()
  events.forEach((e, i) => {
    const where = `${i + 1} 番目（${e.kind}）`
    const spec = runEventKindSpec(e.kind)
    if (!spec) { out.push(`${where}: まだ無い種類です`); return }
    if (e.seq !== i + 1) out.push(`${where}: seq は ${i + 1} のはずです`)
    if (opts.writer && spec.writer !== opts.writer) out.push(`${where}: この種類を書くのは ${spec.writer} です`)
    if (ended) out.push(`${where}: 実行が終わった後です`)
    if (spec.sideConsult) {
      if (e.kind === 'consult_asked') asked.add(e.consultId)
      if (e.kind === 'consult_answered' && !asked.has(e.consultId)) out.push(`${where}: 聞かれていない相談への答えです`)
      return
    }
    if (i === 0 && e.kind !== 'started') out.push(`${where}: 実行は started から始まります`)
    if (i > 0 && e.kind === 'started') out.push(`${where}: started は最初だけです`)
    if (spec.opens) {
      const w = e as RunEventOf<'ask'> | RunEventOf<'confirm'>
      if (open) out.push(`${where}: 前の待ち（${open.waitId}）が閉じていません`)
      if (usedWaits.has(w.waitId)) out.push(`${where}: waitId「${w.waitId}」は使い終わっています`)
      if (w.kind === 'ask' && w.choices.length === 0 && !w.freeText) out.push(`${where}: 選ぶものも書く欄もない問いです`)
      if (w.kind === 'ask' && new Set(w.choices.map(c => c.id)).size !== w.choices.length) out.push(`${where}: 選ぶものの id が重なっています`)
      usedWaits.add(w.waitId)
      open = w
    }
    if (spec.closes) {
      const w = e as RunEventOf<'answered'> | RunEventOf<'confirmed'> | RunEventOf<'cancelled'>
      const current: RunEventOf<'ask'> | RunEventOf<'confirm'> | null = open
      if (!current || current.kind !== spec.closes || current.waitId !== w.waitId) out.push(`${where}: 開いている${spec.closes === 'ask' ? '問い' : '確かめ'}（${w.waitId}）がありません`)
      else if (current.kind === 'ask' && w.kind === 'answered') {
        const byChoice = w.choice !== undefined && current.choices.some(c => c.id === w.choice)
        const byText = w.choice === undefined && current.freeText && typeof w.text === 'string' && w.text.trim() !== ''
        if (!byChoice && !byText) out.push(`${where}: 答えは問いの選ぶもののどれか${current.freeText ? '、または書いた言葉' : ''}です`)
      }
      if (current && current.kind === spec.closes && current.waitId === w.waitId) open = null
    }
    if (spec.ends) {
      ended = true
      if (open) out.push(`${where}: 待ち（${open.waitId}）が開いたまま終わっています`)
    }
  })
  return out
}

/**
 * The ops that carry runs to a screen (design 2-3, 2-6, 4-2). Answered today by the kit's fake bridge only; a bridge
 * version is given to them when the app ships them (stream B), and the server's door then lists them
 * (shared/types/operations-contract.json). Every op returns at once: none waits for the AI.
 */
export const RUN_OPS = {
  /** Start the declared step on a record (one run per record and step at a time: a second start answers the running one). */
  'runs.start': { args: '{ recordId, step, requestId }', answer: '{ runId, reused? }', by: 'screen and core', where: 'server' },
  /** The record's runs, newest first (the screen finds the run to watch after it opens). */
  'runs.list': { args: '{ recordId }', answer: '{ runs: [{ runId, step, state: running | waiting | ended }] }', by: 'screen and core', where: 'server' },
  /** The run's events after `after` (a seq; 0 for all), of `version` or older, those the screen may have only. Polled every 2–3 s. */
  'runs.events': { args: '{ runId, after, version }', answer: '{ events: RunEvent[] }', by: 'screen and core', where: 'server' },
  /** Answer the open `ask` (a choice id, or words when it took them). The first answer counts; a late or stale one is refused. */
  'runs.answer': { args: '{ runId, waitId, choice? , text? }', answer: '{ accepted: true }', by: 'screen and core', where: 'server' },
  /** Stop the run (what was sent stays sent). */
  'runs.stop': { args: '{ runId }', answer: '{ stopped: true }', by: 'screen and core', where: 'server' },
  /** Ask the core to show its own send / approve sheet for the open `confirm`. Answers at once that it was taken; the result comes as an event. */
  'ui.confirm': { args: '{ runId, waitId }', answer: '{ opened: boolean }', by: 'screen', where: 'core app (never the server)' },
} as const
export type RunOp = keyof typeof RUN_OPS

/** The released copy's content (shared/types/run-events-contract.json): the version, every kind's spec and the ops. */
export function runEventsContract() {
  return { version: RUN_EVENTS_VERSION, kinds: RUN_EVENT_KINDS, ops: RUN_OPS }
}
