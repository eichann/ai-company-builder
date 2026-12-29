/**
 * A business plugin's step started by what happens for one record: one row per happening × step, whose turn is the current
 * assignee's of that record. Nobody is chosen for it and no job is made of it. Its run is an ordinary run
 * (services/ai-runs.ts) of the row. Three kinds: what arrives from outside (`when: { outside: { event, about, match } }`, below),
 * all that belongs to the record being over (`when: { all_settled: … }`: step-settled.ts says what holds), and an answer to a mail
 * its assignee sent (`when: { mail_reply: … }`: step-reply.ts, put down as the inbox takes the message in). Rows, claims,
 * the day's share and the notices are the same; whether it still stands and what its run reaches are the kind's own.
 *
 * What arrives from outside:
 * - **One record or none**: the record is found by the server, by the outside's number the record keeps (`match`), letter for
 *   letter. None: the row waits — the number is often written on the record just after. Several: it never starts, and only
 *   someone who reads all of them is told.
 * - **One question, asked everywhere**: `judgeArrival`, at the list, in the claim's transaction, at every call, inside the
 *   transaction of every write, at every renew. What no longer holds stops there.
 * - What arrived is data: the AI reads it through one door (`signal`), of its own run only; the member's app gets no text.
 * - The kept events are shared with the outside works: their state is never touched here.
 */
import { AI_TURN_BASE_ROUTES, pluginStepWrite } from '../../../shared/core/ai-turn-routes'
import { DEFAULT_COMPANY_TIME_ZONE, companyNow, companyTimeMs } from '../../../shared/core/calendar'
import { jobStepRouteAllowed } from '../../../shared/core/jobs'
import { isOutsideStep, isReplyStep, isSettledStep, type ArrivalStep, type OutsideStep, type PluginManifest, type PluginStep, type PluginStepProcedurePin, type ReplyStep, type SettledStep } from '../../../shared/core/plugins'
import { doneByHand } from '../../../shared/core/record-ledger'
import { answerBreaches, type TypeDefinition } from '../../../shared/core/record-types'
import { STEP_ARRIVAL_WAIT_MS } from '../../../shared/core/triggers'
import type { PluginStepOnRecord } from '../../../shared/types/plugins'
import type { IncomingMessage } from '../../../shared/types/inbox'
import type { StepArrivalClaimed, StepArrivalCount, StepArrivalReply, StepArrivalSignal, StepArrivalTurn } from '../../../shared/types/step-arrivals'
import type { AiRunRow } from '../../ports/ai-runs'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyData, CompanyDataSource } from '../../ports/company-data'
import type { RunSubjects } from '../../ports/run-subjects'
import type { StepArrivalRow, StepSignalSource } from '../../ports/step-arrivals'
import type { Transactions } from '../../ports/transactions'
import { requireFullAccess, type Member } from '../access'
import { notInStep } from '../not-in-step'
import { normalizeEmail } from '../../../shared/core/mail'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import { parsePluginRunStep } from '../plugin-operation-checks'
import { PLUGINS_FORBIDDEN } from './plugin-service-common'
import type { PluginShelf } from './plugin-shelf'
import { REPLY, wordsToOthers, alsoCame, answered, judgeReply, mailRouteAllowed, NOT_FROM_ANSWER, parseReplySource, replySource, wentTo } from './step-reply'
import { belongingTo, enteredAt, judgeSettled, settledSource, type Belonging, type SettledVerdict } from './step-settled'

/** How many of a step's arrivals one person's AI starts in a company day; the rest wait. */
export const STEP_ARRIVALS_PER_DAY = 20
/** How many arrivals of one step one look takes; the next look goes on. */
const TAKEN_PER_LOOK = 500
/** How many records one look for numbers may answer before the numbers are asked in halves. */
const MATCHED_AT_ONCE = 2000
const TURNS_SHOWN = 20
const COUNTED_DAYS = 7

const NOTICE_KIND = 'step_not_started'
/** How much of what the step made for a record before its next run is told of. */
const MADE_SHOWN = 20
const ARRIVALS_LOOKED_BACK = 200

const NOT_FOUND = { error: 'この知らせから始まる仕事はありません', code: 'ARRIVAL_NOT_FOUND' }
/** What such a run's AI is told when it reaches for another record: never whether there is one. */
const NEAR_RECORDS_ONLY = { error: 'この仕事では、はじまりの記録と、それにつながった記録だけを読めます。見つからない事は、推測で埋めずに「見つからなかった」と書いてください', code: 'NOT_IN_STEP' }
const MAIL_NOT_READ = { error: 'いまは返信のメールを読めません。推測で埋めずに、ここで終えてください', code: 'MAIL_NOT_READ' }
const NOT_NOW = { error: 'この知らせから始まる仕事は、いまは進められません', code: 'ARRIVAL_NOT_NOW' }

/** Why an arrival never started, or stopped. Stored: words are added, never changed. */
export type ArrivalReason =
  | 'NO_RECORD' | 'SEVERAL_RECORDS' | 'NO_ASSIGNEE' | 'TOO_LATE' | 'STEP_OFF'
  | 'NEWER' | 'RECORD_CHANGED' | 'ASSIGNEE_CHANGED' | 'RUN_STOPPED' | 'READERS_CHANGED' | 'ANSWERED' | 'TAKEN_UP' | 'TAKEN_BACK'
/** Those whose work is left for its person to look at. */
const LEFT_TO_A_PERSON: readonly string[] = ['TOO_LATE', 'ASSIGNEE_CHANGED', 'RUN_STOPPED', 'READERS_CHANGED']

export interface ArrivalFacts {
  /** The installed, running step still listens to this event of this connection. */
  listens: boolean
  /** The live, open records that hold its number now. */
  matches: readonly string[]
  /** The one record's current assignee. */
  assignee: string | null
  /** The run it started already: on which record, for whom. */
  started: { recordId: string | null; userId: string } | null
  /** A later occurrence for the same record has arrived. */
  newer: boolean
  /** A person did the step's work on the record since it happened. */
  byHand: boolean
  late: boolean
}
export type ArrivalVerdict =
  | { kind: 'turn'; recordId: string; assignee: string }
  | { kind: 'wait'; recordId: string | null }
  | { kind: 'end'; reason: ArrivalReason }
  /** Nothing was begun of it and nothing is kept (step-settled.ts). */
  | { kind: 'drop'; unread: boolean }

/** What an arrival is now: somebody's turn, still waiting, or over. */
export function judgeArrival(f: ArrivalFacts): ArrivalVerdict {
  const end = (reason: ArrivalReason): ArrivalVerdict => ({ kind: 'end', reason })
  if (!f.listens) return f.late ? end('STEP_OFF') : { kind: 'wait', recordId: null }
  if (f.matches.length > 1) return end('SEVERAL_RECORDS')
  const recordId = f.matches[0] ?? null
  if (f.started && f.started.recordId !== recordId) return end('RECORD_CHANGED')
  if (recordId === null) return f.late ? end('NO_RECORD') : { kind: 'wait', recordId }
  if (f.newer) return end('NEWER')
  if (f.byHand) return end('RECORD_CHANGED')
  if (f.started && f.started.userId !== f.assignee) return end('ASSIGNEE_CHANGED')
  if (f.late) return end(f.assignee ? 'TOO_LATE' : 'NO_ASSIGNEE')
  return f.assignee ? { kind: 'turn', recordId, assignee: f.assignee } : { kind: 'wait', recordId }
}

/**
 * What such a run may reach: text from outside may steer it, so of the company's records it reads those
 * `near` its own (what a search finds is kept to them by `recordsWithin`), and it writes on its own alone, as its step's
 * gate decides again.
 */
function reaches(route: string, params: Readonly<Record<string, string | undefined>>, ownRecordId: string, near: () => ReadonlySet<string>, kind: ArrivalStep['when']['kind'], made: () => readonly string[]): boolean {
  if (route === 'GET /item/:recordId' || route === 'GET /item/:recordId/history') return params.recordId !== undefined && (params.recordId === ownRecordId || near().has(params.recordId))
  if (params.recordId !== undefined && params.recordId !== ownRecordId) return false
  if (route === 'POST /query') return true
  // Made of what belongs to the record: written on it alone, nothing made beside it.
  if (kind === 'all_settled') return pluginStepWrite(route, params)?.kind === 'action'
  if (kind === REPLY) return mailRouteAllowed(route, params, made) ?? pluginStepWrite(route, params)?.kind === 'action'
  if (route === 'POST /item') return true
  return ['action', 'create', 'files'].includes(pluginStepWrite(route, params)?.kind ?? '')
}

/** An installed, switched-on step that starts on arrivals. */
export interface InstalledArrivalStep<S extends ArrivalStep = ArrivalStep> {
  pluginId: string; name: string; step: S; about: TypeDefinition; manifest: PluginManifest
  /** The type of what belongs to the record (`all_settled`'s `of`); null for the other kind. */
  child: TypeDefinition | null
}
const onOutside = (s: InstalledArrivalStep): s is InstalledArrivalStep<OutsideStep> => isOutsideStep(s.step)
type InstalledSettledStep = InstalledArrivalStep<SettledStep> & { child: TypeDefinition }
const onSettled = (s: InstalledArrivalStep): s is InstalledSettledStep => isSettledStep(s.step) && s.child !== null

const onReply = (s: InstalledArrivalStep): s is InstalledArrivalStep<ReplyStep> => isReplyStep(s.step)

const OUTSIDE = 'outside'
const SETTLED = 'all_settled'
/** Never stored: nothing is kept of what was not begun. */
const UNREAD = 'UNREAD'
/** What a row is now, and the records it is about: only who reads all of them hears of it. */
interface RowNow { verdict: ArrivalVerdict; matches: readonly string[] }
const withRecord = (v: SettledVerdict, recordId: string | null): ArrivalVerdict =>
  v.kind === 'turn' ? (recordId ? { ...v, recordId } : { kind: 'drop', unread: false }) : v.kind === 'wait' ? { ...v, recordId } : v

/**
 * Whom to tell that a step did not start. What arrived from outside: once a company day per step and `why`, naming no
 * record. What is about one record that came to wait (`of`, the row's `sourceId`): once for that time.
 */
interface ArrivalNotStarted { userId: string; pluginId: string; step: string; why: 'several' | 'unbegun' | 'left' | 'unread' | 'unassigned'; of: string | null }

export interface StepArrivalDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  transactions: Transactions
  shelf: Pick<PluginShelf, 'find' | 'isStopped'>
  /** plugin-steps.ts, which builds this: the steps installed and on, a claim's pin, and the step as it is on a record. */
  arrivalSteps: (companyId: string) => InstalledArrivalStep[]
  /** The record as the member may read it now; null when not (or removed). */
  readable: (member: Member, recordId: string) => { row: { type: string; title: string }; state: string } | null
  /** The same of many at once: whether the member may read every one. */
  readsAll: (member: Member, recordIds: readonly string[]) => boolean
  pinForRun: (member: Member, recordId: string, runStep: string) => Promise<Outcome<PluginStepProcedurePin>>
  /** Why the step does not go on with that record now, as for a record's own turn (its Skill taken over, its meeting put elsewhere); null: it does. */
  claimRefusal: (member: Member, recordId: string, runStep: string) => Refusal | null
  stepToCorrect: (member: Member, recordId: string, runStep: string) => PluginStepOnRecord | null
  memberOf: (companyId: string, userId: string) => Member | null
  membersOf: (companyId: string) => Member[]
  /** The company and the member let the AI go on by itself, this step included. */
  runsByItself: (companyId: string, userId: string, runStep: string) => boolean
  /** The record and those one step from it, as the member is shown them, the record fields of `types` counted (services/records.ts `oneStepFrom`). */
  oneStepFrom: (member: Member, recordId: string, types: readonly string[]) => ReadonlySet<string>
  /** Of these records, the ones everyone who reads the first reads too, for several asked in one breath (services/records.ts). */
  readByAllReaders: (companyId: string) => (recordId: string, others: readonly string[]) => string[]
  /** Everyone who reads the record now (services/records.ts). */
  readersOf: (companyId: string, recordId: string) => string[]
  /** services/ai-runs.ts `claimArrival`. */
  claimRun: (member: Member, asked: { arrivalId: string; step: string; deviceId: unknown; conversationId: unknown; continues: boolean }, appBuild: string | null) => Promise<Outcome<Pick<StepArrivalClaimed, 'run' | 'created' | 'continues' | 'questionsLeft'>>>
  /** What a run of a row goes on from (services/run-waits.ts); null: nothing. */
  goesOnFrom: (companyId: string, subject: { kind: 'step-arrival'; id: string }, runStep: string) => string | null
  /** The row a run was started by is over: what it asked a person is waited for no more. */
  questionOver: (companyId: string, runId: string) => void
  /** The number ACB gives a mail it sends (services/mail/sent-numbers.ts). */
  ourNumber: (sendId: string, from: string) => string
  /** One message of the member's own mailbox, read now, by where the inbox said it is. */
  readMail: (companyId: string, userId: string, sourceRef: string) => Promise<{ ok: true; value: ReadReply } | { ok: false }>
  /** The words of a mail ACB sent, while they are kept. */
  sentWords: (companyId: string, messageId: string, version: number) => string | null
  /** The member's app takes a turn an answer started (its build, as last seen). */
  appTakesReplies: (companyId: string, userId: string) => boolean
  /** A draft answers this message: it and its 返事のお願い are the member's to look at now (services/mail/inbox-triage.ts). */
  drafted: (member: Member, interactionId: string, draftId: string) => void
  /** The notices (services/notifications.ts), each under its key: `noticeText` says what one says. */
  tell: (companyId: string, notices: Array<{ userId: string; key: string }>) => void
}

/** What of an answer its run is given (ports/mail.ts `MailMessage`). */
export interface ReadReply { from: { email: string; name: string } | null; receivedAt: string | null; messageIdHeader: string | null; text: string; truncated: boolean }
/** What a draft of a run started by an answer is held to: the message it answers and who may get it. */
export interface ReplyBound { interactionId: string; bundleId: string; messageId: string; only: ReadonlySet<string> }

const sameWhen = (a: PluginStep['when'], b: SettledStep['when']) => a?.kind === b.kind && a.of === b.of && a.by === b.by && a.about === b.about && a.state === b.state
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const fieldsOf = (raw: string | undefined): Record<string, unknown> => { try { return raw ? JSON.parse(raw) as Record<string, unknown> : {} } catch { return {} } }
const subjectOf = (row: Pick<StepArrivalRow, 'id'>) => ({ kind: 'step-arrival' as const, id: row.id })
const runStepOf = (row: Pick<StepArrivalRow, 'pluginId' | 'step'>) => `${row.pluginId}__${row.step}`

export function createStepArrivals(deps: StepArrivalDeps) {
  const { companyData, clock, transactions } = deps
  const iso = (ms: number) => new Date(ms).toISOString()
  const dayStart = () => iso(companyTimeMs(`${companyNow(clock.nowMs(), DEFAULT_COMPANY_TIME_ZONE).slice(0, 10)}T00:00`, DEFAULT_COMPANY_TIME_ZONE))
  /** A day from when it happened; one said to have happened later than it came counts from when it came. */
  const isLate = (r: StepArrivalRow) => clock.nowMs() >= Math.min(Date.parse(r.occurredAt), Date.parse(r.receivedAt)) + STEP_ARRIVAL_WAIT_MS

  /** The connection whose events a step hears now; null while its connector is off or gone. */
  function sourceOf(handle: CompanyData, s: InstalledArrivalStep<OutsideStep>): StepSignalSource | null {
    const connectorId = s.manifest.uses?.connector.id
    const connector = connectorId ? handle.plugins.install(connectorId) : null
    return connector?.enabled ? { connectorId: connector.pluginId, connectionId: connector.connectionId, event: s.step.when.event } : null
  }
  const stepOf = (installed: readonly InstalledArrivalStep[], at: { pluginId: string; step: string }) => installed.find(x => x.pluginId === at.pluginId && x.name === at.step)
  /** What a waiting row is decided by: its step as installed now, and the number its event carries. */
  function listening(handle: CompanyData, installed: readonly InstalledArrivalStep[], row: StepArrivalRow, signal: (StepSignalSource & { fields: Record<string, unknown> }) | undefined) {
    const s = stepOf(installed, row)
    if (!s || !onOutside(s) || row.kind !== s.step.when.kind) return null
    const from = sourceOf(handle, s)
    if (!from || !signal || from.connectorId !== signal.connectorId || from.connectionId !== signal.connectionId || from.event !== signal.event) return null
    const value = signal.fields[s.step.when.match]
    return typeof value === 'string' && value !== '' ? { match: s.step.when.match, about: s.about, value } : null
  }

  /** The live, open records of `about` by the number they hold, for these numbers. One pass over the type, however many. */
  function recordsHolding(handle: CompanyData, { match, about }: { match: string; about: TypeDefinition }, values: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>()
    const look = (some: readonly string[]): void => {
      if (some.length === 0) return
      const rows = handle.records.candidates({ types: [about.name], states: about.states.filter(s => !about.final.includes(s)), fields: [{ name: match, values: [...some] }] }, MATCHED_AT_ONCE)
      // Too many to be sure none was left out: ask in halves, down to one number (whose count is all that matters).
      if (rows.length === MATCHED_AT_ONCE && some.length > 1) {
        const half = Math.ceil(some.length / 2)
        look(some.slice(0, half)); look(some.slice(half))
        return
      }
      for (const s of handle.records.states(rows.map(r => r.id))) {
        const value = fieldsOf(s.fields)[match]
        if (typeof value === 'string') out.set(value, [...(out.get(value) ?? []), s.recordId])
      }
    }
    look([...new Set(values)])
    return out
  }

  const newestRun = (handle: CompanyData, row: Pick<StepArrivalRow, 'id'>): AiRunRow | null => handle.aiRuns.newestRunsOf(subjectOf(row), 1)[0] ?? null
  /** Its own run brought the record to an end: that is the work done, not a record taken away from under it. */
  const closedByIt = (handle: CompanyData, recordId: string, runId: string): boolean =>
    handle.records.ledger(recordId).filter(e => e.fromState !== e.toState).at(-1)?.runId === runId
  /** Whether a person did one of the step's actions on the record since this happened — it may come in later than it happened, and they may have known. */
  function doneSince(handle: CompanyData, row: StepArrivalRow, recordId: string, s: InstalledArrivalStep | undefined): boolean {
    const from = row.occurredAt < row.receivedAt ? row.occurredAt : row.receivedAt
    const ledger = handle.records.ledger(recordId)
    return doneByHand(ledger, Math.max(0, ...ledger.filter(e => e.at < from).map(e => e.version)), s?.step.actions ?? [])
  }
  /** Its day is over — but one that asked a person goes on when the answer comes, whenever that is. */
  const tooLate = (handle: CompanyData, row: StepArrivalRow, run: { id: string } | null): boolean => isLate(row) && !(run && handle.runWaits.ofRun(run.id).length > 0)
  function outsideVerdict(handle: CompanyData, row: StepArrivalRow, s: InstalledArrivalStep | undefined, listens: boolean, open: readonly string[]): ArrivalVerdict {
    const run = newestRun(handle, row)
    const matches = open.length === 0 && run && row.recordId && closedByIt(handle, row.recordId, run.id) ? [row.recordId] : open
    const recordId = matches.length === 1 ? matches[0] : null
    const assignee = recordId ? fieldsOf(handle.records.states([recordId])[0]?.fields).assignee : null
    return judgeArrival({
      listens, matches, late: listens ? tooLate(handle, row, run) : isLate(row), newer: recordId !== null && handle.stepArrivals.newerExists(row, recordId),
      byHand: recordId !== null && doneSince(handle, row, recordId, s),
      assignee: typeof assignee === 'string' && assignee !== '' ? assignee : null, started: run ? { recordId: row.recordId, userId: run.userId } : null,
    })
  }
  /** Whether each of one step's rows is still listened for, and the records holding its number now: looked up once for all of them. */
  function lookOutside(handle: CompanyData, installed: readonly InstalledArrivalStep[], rows: readonly StepArrivalRow[]): (row: StepArrivalRow) => { listens: boolean; matches: readonly string[] } {
    const signals = handle.stepArrivals.signals(rows)
    const heard = new Map(rows.map(r => [r.id, listening(handle, installed, r, signals.get(r.id))]))
    const values = [...heard.values()].flatMap(h => (h ? [h.value] : []))
    const by = [...heard.values()].find(h => h !== null)
    const found = by ? recordsHolding(handle, by, values) : new Map<string, string[]>()
    return row => { const h = heard.get(row.id); return { listens: !!h, matches: h ? found.get(h.value) ?? [] : [] } }
  }

  /** Whether all that belongs to the row's record is over, by the same entry, and whom that concerns; `own`: what belongs to it, looked up with the others'. */
  function settledNow(handle: CompanyData, s: InstalledArrivalStep | undefined, row: Pick<StepArrivalRow, 'id' | 'sourceId' | 'recordId'>, own?: Belonging, readByAll = deps.readByAllReaders(handle.companyId)): RowNow {
    const recordId = row.recordId
    const run = newestRun(handle, row)
    const started = (movedOn: boolean, removed: boolean) => run && { userId: run.userId, movedOn, removed }
    if (!s || !onSettled(s) || !recordId) return { verdict: withRecord(judgeSettled({ listens: false, inEntry: false, settled: false, byHand: false, allRead: false, assignee: null, started: started(false, false) }), recordId), matches: [] }
    const when = s.step.when
    const state = handle.records.byIds([recordId]).length > 0 ? handle.records.states([recordId])[0] : undefined
    const ledger = state ? handle.records.ledger(recordId) : []
    const entry = state?.state === when.state ? enteredAt(ledger, when.state) : null
    const byHand = doneByHand(ledger, Number(row.sourceId.slice(recordId.length + 1)), s.step.actions ?? [])
    const inEntry = entry !== null && settledSource(recordId, entry) === row.sourceId
    // Begun: more may come. Not begun: what is not over is not asked who reads them all.
    const settled = run !== null || (inEntry && own?.settled === true)
    const children = settled ? (own ? own.ids : []) : []
    const assignee = fieldsOf(state?.fields).assignee
    const verdict = judgeSettled({
      listens: true, inEntry, settled, byHand, allRead: settled && children !== null && readByAll(recordId, children).length === children.length,
      assignee: typeof assignee === 'string' && assignee !== '' ? assignee : null,
      started: run && started(!inEntry && state !== undefined && closedByIt(handle, recordId, run.id), handle.records.removedFrom({ of: when.of, by: when.by, id: recordId, since: run.createdAt })),
    })
    return { verdict: withRecord(verdict, recordId), matches: children ? [recordId, ...children] : [] }
  }

  /** The message of the inbox an answer is, and what there is to answer there. */
  const messageOf = (handle: CompanyData, row: Pick<StepArrivalRow, 'sourceId'>): string | null => {
    const source = parseReplySource(row.sourceId)
    return source ? handle.inbox.message('email', source.messageId)?.interactionId ?? null : null
  }
  const requestsOf = (handle: CompanyData, interactionId: string): string[] => handle.records.candidates({ types: ['reply_request'], link: { name: 'interaction', id: interactionId } }, 20).map(r => r.id)
  /** Whether a person or the member's own AI did something about the message since the answer came. */
  function takenUp(handle: CompanyData, interactionId: string, since: string): boolean {
    return [interactionId, ...requestsOf(handle, interactionId)].some(id =>
      handle.records.ledger(id).some(e => e.at >= since && (e.actorKind === 'human' || e.actorKind === 'ai')) || handle.aiRuns.newestRunsOf({ kind: 'record', id }, 1).some(r => r.createdAt >= since || r.state === 'running'))
  }
  /** Whether another mail of the exchange waits besides this answer (`alsoCame`). */
  function newerThan(handle: CompanyData, row: StepArrivalRow, interactionId: string): boolean {
    const source = parseReplySource(row.sourceId)
    const send = source && handle.outbound.send(source.sendId)
    const others = source && send ? alsoCame(handle.inbox.messagesOf(interactionId), source.messageId, send.startedAt) : []
    if (others.length === 0 || !row.recordId) return others.length > 0
    const done = handle.stepArrivals.ofRecord(row, row.recordId, ARRIVALS_LOOKED_BACK).flatMap((id) => {
      const other = handle.stepArrivals.byId(id)
      return other?.kind === REPLY && other.state === 'done' ? parseReplySource(other.sourceId)?.messageId ?? [] : []
    })
    return others.some(id => !done.includes(id))
  }
  function replyNow(handle: CompanyData, s: InstalledArrivalStep | undefined, row: StepArrivalRow): RowNow {
    const source = parseReplySource(row.sourceId)
    const { recordId } = row
    const run = newestRun(handle, row)
    const send = source && handle.outbound.send(source.sendId)
    const interactionId = messageOf(handle, row)
    const at = recordId ? handle.records.byIds([recordId])[0] : undefined
    const state = at && at.removedAt === null ? handle.records.states([at.id])[0] : undefined
    const assignee = fieldsOf(state?.fields).assignee
    const ledger = state ? handle.records.ledger(state.recordId) : []
    // The mailbox is read now and then: its person may have read the answer there, and acted on it, before ACB did.
    const cameAt = row.occurredAt < row.receivedAt ? row.occurredAt : row.receivedAt
    const v = judgeReply({
      listens: !!s && onReply(s) && at?.type === s.about.name,
      sent: send?.outcome === 'sent' && interactionId !== null && handle.outbound.mail(send.messageId)?.bundleId === recordId,
      open: !!s && !!state && (!s.about.final.includes(state.state ?? '') || (run !== null && closedByIt(handle, state.recordId, run.id))),
      assignee: typeof assignee === 'string' && assignee !== '' ? assignee : null, sentBy: send?.by ?? null,
      answered: interactionId !== null && handle.inbox.messagesOf(interactionId).some(m => m.direction === 'out' && m.occurredAt > row.occurredAt),
      newer: interactionId !== null && newerThan(handle, row, interactionId),
      takenUp: run === null && interactionId !== null && takenUp(handle, interactionId, row.receivedAt),
      byHand: doneByHand(ledger, Math.max(0, ...ledger.filter(e => e.at < cameAt).map(e => e.version)), s?.step.actions ?? []),
      started: run && { userId: run.userId }, late: tooLate(handle, row, run),
    })
    return { verdict: v.kind === 'turn' ? { ...v, recordId: recordId as string } : v, matches: [] }
  }

  /** What each of one step's rows is now, by its kind's own rule; what can be is looked up once for all of them. */
  function look(handle: CompanyData, installed: readonly InstalledArrivalStep[], rows: readonly StepArrivalRow[]): (row: StepArrivalRow) => RowNow {
    const outside = rows.filter(r => r.kind === OUTSIDE)
    const seen = lookOutside(handle, installed, outside)
    const settled = rows.filter(r => r.kind === SETTLED && r.recordId !== null)
    const s = settled.length > 0 ? stepOf(installed, settled[0]) : undefined
    const own = s && onSettled(s) ? belongingTo(handle, s.step.when, s.child, settled.map(r => r.recordId as string)) : new Map<string, Belonging>()
    const readByAll = settled.length > 0 ? deps.readByAllReaders(handle.companyId) : undefined
    return row => {
      if (row.kind === SETTLED) return settledNow(handle, stepOf(installed, row), row, own.get(row.recordId ?? ''), readByAll)
      if (row.kind === REPLY) return replyNow(handle, stepOf(installed, row), row)
      const { listens, matches } = seen(row)
      return { verdict: outsideVerdict(handle, row, stepOf(installed, row), listens, matches), matches }
    }
  }
  /** One row as everything stands now (reads only). */
  const now = (companyId: string, row: StepArrivalRow): RowNow => look(companyData.forCompany(companyId), deps.arrivalSteps(companyId), [row])(row)

  const reads = (member: Member, recordIds: readonly string[]): boolean => deps.readsAll(member, recordIds)
  const noticeKey = (n: Omit<ArrivalNotStarted, 'userId'>) => `${NOTICE_KIND}:${n.why}:${n.pluginId}:${n.step}:${n.of ?? companyNow(clock.nowMs(), DEFAULT_COMPANY_TIME_ZONE).slice(0, 10)}`
  const tell = (companyId: string, told: readonly ArrivalNotStarted[]) => { if (told.length > 0) deps.tell(companyId, told.map(n => ({ userId: n.userId, key: noticeKey(n) }))) }
  /** Of these people, those to tell: not told yet, and reading every record it could be about. */
  function readingAll(companyId: string, n: Omit<ArrivalNotStarted, 'userId'>, matches: readonly string[], people: readonly string[]): ArrivalNotStarted[] {
    const had = new Set(companyData.forCompany(companyId).notifications.usersWithKey(noticeKey(n)))
    return [...new Set(people)].filter(u => { const m = had.has(u) ? null : deps.memberOf(companyId, u); return m !== null && reads(m, matches) }).map(userId => ({ ...n, userId }))
  }
  /** Who looks at what did not start: the assignee of the record it is about, or of each it could be about. */
  function toTell(companyId: string, row: Pick<StepArrivalRow, 'id' | 'pluginId' | 'step' | 'kind' | 'sourceId' | 'recordId'>, reason: string, matches: readonly string[]): ArrivalNotStarted[] {
    const begun = () => newestRun(companyData.forCompany(companyId), row) !== null
    // An answer to a mail has no `matches`: it is an ordinary message of the inbox again, so nobody is told.
    const why = reason === UNREAD ? 'unread' as const : reason === 'SEVERAL_RECORDS' ? 'several' as const : !LEFT_TO_A_PERSON.includes(reason) ? null : begun() ? 'left' as const : 'unbegun' as const
    // As many as are looked up at once: there may be more, so nobody is known to read them all.
    if (!why || matches.length === 0 || (row.kind !== SETTLED && matches.length >= MATCHED_AT_ONCE)) return []
    // What belongs to a record is other people's work: only the record's own person goes on with it.
    const about = row.kind === SETTLED ? [row.recordId as string] : [...matches]
    const assignees = companyData.forCompany(companyId).records.states(about).map(s => fieldsOf(s.fields).assignee).filter((u): u is string => typeof u === 'string' && u !== '')
    return readingAll(companyId, { pluginId: row.pluginId, step: row.step, why, of: row.kind === SETTLED ? row.sourceId : null }, matches, assignees)
  }
  /** Writes what a verdict says of a waiting row; answers whom to tell once it is over. */
  function settle(companyId: string, row: StepArrivalRow, v: ArrivalVerdict, matches: readonly string[]): ArrivalNotStarted[] {
    const store = companyData.forCompany(companyId).stepArrivals
    if (v.kind === 'drop') { store.untake(row.id); return v.unread ? toTell(companyId, row, UNREAD, matches) : [] }
    if (v.kind !== 'end') { if (v.recordId !== row.recordId) store.about(row.id, v.recordId); return [] }
    if (!store.end(row.id, { state: 'stopped', reason: v.reason }, clock.now())) return []
    const run = newestRun(companyData.forCompany(companyId), row)
    if (run) deps.questionOver(companyId, run.id)
    return toTell(companyId, row, v.reason, matches)
  }
  function settleNow(companyId: string, row: StepArrivalRow): RowNow {
    const { n, told } = transactions.run(() => { const n = now(companyId, row); return { n, told: settle(companyId, row, n.verdict, n.matches) } })
    tell(companyId, told)
    return n
  }

  /**
   * Since when the company has had this step starting by this: what happened before is never begun — nobody had put
   * the business in, or it was off. A version that had the step already does not count as a new beginning.
   */
  function since(companyId: string, s: InstalledArrivalStep): string {
    const same = (had: PluginStep | undefined) => had !== undefined && (isOutsideStep(s.step) ? isOutsideStep(had) && had.when.event === s.step.when.event : isReplyStep(s.step) ? isReplyStep(had) && had.when.about === s.step.when.about : isSettledStep(s.step) && sameWhen(had.when, s.step.when))
    let at = clock.now()
    for (const h of companyData.forCompany(companyId).plugins.history(s.pluginId, 500)) {
      if (!['install', 'enable', 'disable', 'change'].includes(h.action)) continue
      at = h.at
      if (h.action !== 'change') break
      const before = (JSON.parse(h.change) as { version?: { before?: string } }).version?.before
      const steps = before ? deps.shelf.find(companyId, s.pluginId, before)?.pkg.manifest.steps : undefined
      const had = steps && Object.prototype.hasOwnProperty.call(steps, s.name) ? steps[s.name] : undefined
      if (!same(had)) break
    }
    return at
  }

  /** The records that were in the state before the company had the step, or came to it by no action: never begun by itself. */
  function enteredBefore(companyId: string, s: InstalledArrivalStep<SettledStep>): Array<{ recordId: string; assignee: string }> {
    const { records } = companyData.forCompany(companyId)
    const from = since(companyId, s)
    const states: ReturnType<typeof records.states> = []
    for (let after: string | null = null, full = true; full;) {
      const page: Array<{ id: string }> = records.candidatePage({ types: [s.step.when.about], states: [s.step.when.state] }, after, MATCHED_AT_ONCE)
      states.push(...records.states(page.map(r => r.id)))
      after = page.at(-1)?.id ?? null
      full = page.length === MATCHED_AT_ONCE
    }
    return states.flatMap(x => {
      const { assignee } = fieldsOf(x.fields)
      if (typeof assignee !== 'string' || assignee === '') return []
      const ledger = records.ledger(x.recordId)
      const entry = enteredAt(ledger, s.step.when.state)
      return (!entry || entry.at < from) && !doneByHand(ledger, entry?.version ?? 0, s.step.actions ?? []) ? [{ recordId: x.recordId, assignee }] : []
    })
  }
  /** Takes the step's records all of whose own are over, once for each entry, when they may begin; answers how many. */
  function takeSettled(companyId: string, s: InstalledSettledStep, told: ArrivalNotStarted[]): number {
    const handle = companyData.forCompany(companyId)
    const at = { pluginId: s.pluginId, step: s.name, kind: SETTLED }
    const from = since(companyId, s)
    const readByAll = deps.readByAllReaders(companyId)
    let taken = 0
    for (const [recordId, own] of belongingTo(handle, s.step.when, s.child)) {
      if (!own.settled) continue
      const entry = enteredAt(handle.records.ledger(recordId), s.step.when.state)
      if (!entry || entry.at < from) continue
      const source = { ...at, sourceId: settledSource(recordId, entry) }
      if (handle.stepArrivals.taken(source) && !handle.stepArrivals.forgetUnknown(source)) continue
      const row = { id: deps.ids.newId(), ...source, recordId, occurredAt: entry.at, receivedAt: clock.now() }
      const { verdict: v, matches } = settledNow(handle, s, row, own, readByAll)
      if (v.kind === 'drop') { if (v.unread) told.push(...toTell(companyId, row, UNREAD, matches)); continue }
      transactions.run(() => { if (handle.stepArrivals.take(row)) { handle.stepArrivals.about(row.id, recordId); taken++ } })
    }
    // Every record in the state is read for it, so once a day and as the step is put in, not at every look.
    const [key, asked] = [`${companyId}:${s.pluginId}:${s.name}`, `${from}:${dayStart()}`]
    if (askedBefore.get(key) === asked) return taken
    askedBefore.set(key, asked)
    const before = [...new Set(enteredBefore(companyId, s).map(x => x.assignee))]
    if (before.length > 0) deps.tell(companyId, before.map(userId => ({ userId, key: `${NOTICE_KIND}:before:${s.pluginId}:${s.name}:${Date.parse(from)}` })))
    return taken
  }
  /** When each step's records from before it were last looked for. Lost at a restart: looked for again, told once all the same. */
  const askedBefore = new Map<string, string>()

  /** Whom to tell of one that waits still, a day after it could have begun: its assignee, or, with none, those who may give it one. */
  function waitsLong(companyId: string, row: StepArrivalRow, n: RowNow): ArrivalNotStarted[] {
    if (row.kind !== SETTLED || n.matches.length === 0 || (n.verdict.kind !== 'turn' && n.verdict.kind !== 'wait')
      || Date.parse(row.receivedAt) + STEP_ARRIVAL_WAIT_MS > clock.nowMs() || newestRun(companyData.forCompany(companyId), row)) return []
    const assigned = n.verdict.kind === 'turn' && deps.memberOf(companyId, n.verdict.assignee) !== null
    return readingAll(companyId, { pluginId: row.pluginId, step: row.step, why: assigned ? 'unbegun' : 'unassigned', of: row.sourceId }, n.matches,
      n.verdict.kind === 'turn' && assigned ? [n.verdict.assignee] : deps.membersOf(companyId).filter(m => requireFullAccess(m, PLUGINS_FORBIDDEN).ok).map(m => m.userId))
  }

  /** What belongs to a step's records, for the notices of one list, read in one breath: looked up once, gone before anything else runs. */
  const lookedUp = new Map<string, Map<string, Belonging>>()
  function noticed(handle: CompanyData, s: InstalledSettledStep): Map<string, Belonging> {
    const key = `${handle.companyId}:${s.pluginId}:${s.name}`
    const had = lookedUp.get(key)
    if (had) return had
    const own = belongingTo(handle, s.step.when, s.child)
    lookedUp.set(key, own)
    queueMicrotask(() => { lookedUp.clear() })
    return own
  }

  /** What a notice about one record says to the member now; null once there is nothing left of it for them to do. */
  function settledText(member: Member, s: InstalledSettledStep, why: string, sourceId: string): string | null {
    const handle = companyData.forCompany(member.companyId)
    const { when } = s.step
    const recordId = sourceId.split(':')[0]
    const at = deps.readable(member, recordId)
    if (!at || at.row.type !== when.about) return null
    const { assignee } = fieldsOf(handle.records.states([recordId])[0]?.fields)
    const [mine, name] = [assignee === member.userId, `「${s.about.label}：${at.row.title}」`]
    const ledger = handle.records.ledger(recordId)
    const entry = at.state === when.state ? enteredAt(ledger, when.state) : null
    if (!entry || settledSource(recordId, entry) !== sourceId || doneByHand(ledger, entry.version, s.step.actions ?? [])) return null
    if (why === 'left') return mine ? `${name}の「${s.step.label}」を、AI が終えられませんでした。その仕事を開いて、続きを進めてください` : null
    const own = noticed(handle, s).get(recordId)
    if (!own?.settled || !own.ids || !reads(member, own.ids)) return null
    if (why === 'unread') {
      return !mine || deps.readByAllReaders(handle.companyId)(recordId, own.ids).length === own.ids.length ? null
        : `${name}は登録した分が全部済みましたが、「${s.child.label}」を見られない人がいるため、AI は「${s.step.label}」を始めていません。その仕事を開いて、ご自分でまとめてください`
    }
    const waits = handle.stepArrivals.ofRecord({ pluginId: s.pluginId, step: s.name }, recordId, ARRIVALS_LOOKED_BACK)
      .some(id => { const r = handle.stepArrivals.byId(id); return r?.sourceId === sourceId && r.state === 'waiting' && newestRun(handle, r) === null })
    if (!waits) return null
    const not = `${name}は登録した分が全部済みましたが、「${s.step.label}」はまだ始まっていません。`
    if (why === 'unbegun') return mine ? `${not}その仕事を開いて、ご自分で進められます` : null
    const someone = typeof assignee === 'string' && assignee !== '' && deps.memberOf(member.companyId, assignee) !== null
    return someone || !requireFullAccess(member, PLUGINS_FORBIDDEN).ok ? null : `${not}担当がいないためです。その仕事を開いて、担当を決めてください`
  }

  const missing = () => refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
  const notNow = () => refuse('conflict', NOT_NOW.error, { code: NOT_NOW.code })
  const rowOf = (companyId: string, id: unknown): StepArrivalRow | null => (typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? companyData.forCompany(companyId).stepArrivals.byId(id) : null)
  /** The row is this member's to run by that verdict. */
  const isTheirs = (member: Member, row: StepArrivalRow, v: ArrivalVerdict): boolean =>
    row.state === 'waiting' && v.kind === 'turn' && v.assignee === member.userId && reads(member, [v.recordId]) && deps.runsByItself(member.companyId, member.userId, runStepOf(row))
  /** Whether today's share of the step is not used up for the member. */
  const roomToday = (member: Member, runStep: string): boolean =>
    companyData.forCompany(member.companyId).aiRuns.madeByCount(member.userId, 'step-arrival', runStep, dayStart()) < STEP_ARRIVALS_PER_DAY
  /** A run of it may begin: none yet and today's share not used up, or one left (its lease over, its retry time come, what it waited for there). */
  function mayBegin(member: Member, row: StepArrivalRow, room = () => roomToday(member, runStepOf(row))): boolean {
    const run = newestRun(companyData.forCompany(member.companyId), row)
    if (!run) return room()
    const over = (t: string | null) => t === null || Date.parse(t) <= clock.nowMs()
    return run.state === 'running' ? over(run.claimExpiresAt) : run.state === 'open' || (run.state === 'retry_later' && over(run.retryAt))
  }
  /** Asked of a live run: what no longer holds ends the row (its next call, renew or write finds nothing to go on with). */
  function runStands(member: Member, run: { subject: { id: string } }, ends: boolean): { row: StepArrivalRow; matches: readonly string[] } | null {
    const row = rowOf(member.companyId, run.subject.id)
    if (!row || row.state !== 'waiting') return null
    const n = ends ? settleNow(member.companyId, row) : now(member.companyId, row)
    return isTheirs(member, row, n.verdict) ? { row, matches: n.matches } : null
  }

  /** The mails this step's runs drafted for the record, sent or not. */
  function draftsFor(member: Member, row: StepArrivalRow, recordId: string, runs?: readonly string[]): string[] {
    const handle = companyData.forCompany(member.companyId)
    const ids = handle.records.madeByRuns(runs ?? handle.aiRuns.idsOn('step-arrival', handle.stepArrivals.ofRecord(row, recordId, ARRIVALS_LOOKED_BACK)), MADE_SHOWN)
    return ids.filter(id => handle.outbound.mail(id)?.authorId === member.userId)
  }
  /** What this step made for the record before, as the member reads it now — and everyone who reads the record, on which the run writes. */
  function madeFor(member: Member, row: StepArrivalRow, recordId: string): StepArrivalSignal['made'] {
    const handle = companyData.forCompany(member.companyId)
    const runs = handle.aiRuns.idsOn('step-arrival', handle.stepArrivals.ofRecord(row, recordId, ARRIVALS_LOOKED_BACK))
    return deps.readByAllReaders(member.companyId)(recordId, handle.records.madeByRuns(runs, MADE_SHOWN)).flatMap(id => {
      const seen = deps.readable(member, id)
      return seen ? [{ id, type: seen.row.type, title: seen.row.title, state: seen.state }] : []
    })
  }

  /**
   * What such a run reads. Started from outside: its record, those one step from it (the fields of its business's own types counted), and what this
   * step made for the record before, so that a second arrival does not make it again.
   */
  function near(member: Member, row: StepArrivalRow, recordId: string, matches = row.kind === SETTLED ? now(member.companyId, row).matches : []): ReadonlySet<string> {
    // The record and what belongs to it, nothing else: that everyone who reads the record reads them is asked of the row at every call.
    if (row.kind === SETTLED) return new Set(matches)
    const at = stepOf(deps.arrivalSteps(member.companyId), row)
    // The answer is its own work, whatever it is linked to: the member's own, and named by no record.
    const message = row.kind === REPLY ? messageOf(companyData.forCompany(member.companyId), row) : null
    return new Set(at ? [...(message ? [message] : []), ...deps.oneStepFrom(member, recordId, at.manifest.types), ...madeFor(member, row, recordId).map(m => m.id)] : [])
  }

  /**
   * What the door has just found to belong to a run's record, for the narrowing it asks in the same breath (routes/record-ai-auth.ts):
   * gone before anything else runs, so what is asked again after an await is always looked up anew.
   */
  let found: { rowId: string; matches: readonly string[] } | null = null

  /** A row just ended: an answer its runs drafted a reply to waits for its person now — the member's own AI would write another. */
  function leaveDraft(member: Member, row: StepArrivalRow): void {
    const handle = companyData.forCompany(member.companyId)
    const interactionId = row.kind === REPLY ? messageOf(handle, row) : null
    const draft = interactionId && row.recordId ? draftsFor(member, row, row.recordId, handle.aiRuns.idsOn('step-arrival', [row.id])).find(id => handle.records.states([id])[0]?.state === 'draft') : undefined
    if (interactionId && draft) deps.drafted(member, interactionId, draft)
  }

  const runSubjects: RunSubjects<Refusal> = {
    async resolve(member, subject, step) {
      const row = rowOf(member.companyId, subject.id)
      if (!row || step !== runStepOf(row) || row.state !== 'waiting') return missing()
      const v = settleNow(member.companyId, row).verdict
      // Not theirs: the same answer as none.
      if (!isTheirs(member as Member, row, v) || v.kind !== 'turn') return missing()
      if (!mayBegin(member as Member, row)) return notNow()
      const held = deps.claimRefusal(member as Member, v.recordId, step)
      if (held) return held
      const pin = await deps.pinForRun(member as Member, v.recordId, step)
      return pin.ok ? ok({ pin: pin.value }) : pin
    },
    // Asked again in the claim's transaction: the pin was awaited meanwhile.
    claiming(member, subject) {
      const row = rowOf(member.companyId, subject.id)
      const v = row ? now(member.companyId, row).verdict : null
      return row && v?.kind === 'turn' && isTheirs(member as Member, row, v) && mayBegin(member as Member, row) ? deps.claimRefusal(member as Member, v.recordId, runStepOf(row)) : notNow()
    },
    finishing(member, run) {
      const handle = companyData.forCompany(member.companyId)
      const row = run.state === 'retry_later' ? null : handle.stepArrivals.byId(run.subject.id)
      if (!row) return null
      // Another mail came while it was at work: it did not read all they say, so the exchange is the member's own AI's.
      const answer = row.kind === REPLY ? messageOf(handle, row) : null
      const newer = answer !== null && newerThan(handle, row, answer)
      const as = run.state !== 'done' ? { state: 'stopped' as const, reason: 'RUN_STOPPED' } : newer ? { state: 'stopped' as const, reason: 'NEWER' } : { state: 'done' as const, reason: null }
      if (!handle.stepArrivals.end(row.id, as, clock.now())) return null
      if (!newer) leaveDraft(member as Member, row)
      return null
    },
    routeRefusal(member, run, route, params) {
      const stands = runStands(member as Member, run, true)
      if (!stands) return notInStep()
      const { row, matches } = stands
      found = { rowId: row.id, matches }
      queueMicrotask(() => { found = null })
      if ((AI_TURN_BASE_ROUTES as readonly string[]).includes(route) || (route === 'GET /arrival' && row.kind !== SETTLED)) return null
      const step = row.recordId ? deps.stepToCorrect(member as Member, row.recordId, run.step) : null
      if (!step || !row.recordId || !jobStepRouteAllowed(step, route)) return notInStep()
      const recordId = row.recordId
      return reaches(route, params, recordId, () => near(member as Member, row, recordId, matches), row.kind === SETTLED || row.kind === REPLY ? row.kind : OUTSIDE,
        // An answer's draft is the reply to that answer: the one an earlier answer had is not this run's to change.
        () => draftsFor(member as Member, row, recordId, row.kind === REPLY ? companyData.forCompany(member.companyId).aiRuns.idsOn('step-arrival', [row.id]) : undefined)) ? null : refuse('forbidden', NEAR_RECORDS_ONLY.error, { code: NEAR_RECORDS_ONLY.code })
    },
    recordsWithin(member, run) {
      const row = rowOf(member.companyId, run.subject.id)
      return row?.recordId ? near(member as Member, row, row.recordId, found?.rowId === row.id ? found.matches : undefined) : new Set()
    },
    writeRefusal(member, run, writing) {
      const stands = runStands(member as Member, run, false)
      if (!stands) return notInStep('write')
      if (stands.row.kind !== REPLY || !writing) return null
      // The package was checked against its own types; the definition in force may do more.
      if (answerBreaches(writing.type, writing.action)) return refuse('forbidden', NOT_FROM_ANSWER.error, { code: NOT_FROM_ANSWER.code })
      // The answer came to its person alone: what it says in words goes on no record another reads.
      if (writing.words.length === 0) return null
      const readers = deps.readersOf(member.companyId, writing.recordId)
      return readers.length === 1 && readers[0] === member.userId ? null : refuse('forbidden', wordsToOthers(writing.words), { code: 'WORDS_TO_OTHERS' })
    },
    renewRefusal: (member, run) => (runStands(member as Member, run, true) ? null : notNow()),
    hides(member, run) {
      const row = rowOf(member.companyId, run.subject.id)
      return !row || row.recordId === null || !reads(member as Member, [row.recordId])
    },
    bindsTokens: run => run.subject.kind === 'step-arrival' && parsePluginRunStep(run.step) !== null,
    afterDone() { /* the row ended with the finish */ },
    afterFailed(member, run) {
      const row = rowOf(member.companyId, run.subject.id)
      if (row?.reason !== 'RUN_STOPPED' || !row.recordId) return
      const told = toTell(member.companyId, row, row.reason, [row.recordId])
      tell(member.companyId, told)
    },
  }

  /** The answer the run was started by, and the mail it answers: read from its reader's own mailbox now, and still that very answer. */
  async function readReply(member: Member, row: StepArrivalRow): Promise<Outcome<StepArrivalReply>> {
    const handle = companyData.forCompany(member.companyId)
    const source = parseReplySource(row.sourceId)
    const send = source && handle.outbound.send(source.sendId)
    if (!source || !send || !row.recordId) return missing()
    const read = await deps.readMail(member.companyId, member.userId, source.sourceRef)
    if (!read.ok) return refuse('conflict', MAIL_NOT_READ.error, { code: MAIL_NOT_READ.code })
    const from = normalizeEmail(read.value.from?.email)
    if (read.value.messageIdHeader !== source.messageId || !from || !wentTo(handle, send).has(from)) return missing()
    // The mailbox was waited for: what stopped meanwhile is told nothing.
    const now = rowOf(member.companyId, row.id)
    if (!now || !isTheirs(member, now, replyNow(handle, stepOf(deps.arrivalSteps(member.companyId), now), now).verdict)) return missing()
    return ok({
      recordId: row.recordId, occurredAt: row.occurredAt, sent: { text: deps.sentWords(member.companyId, send.messageId, send.version) },
      reply: { from: read.value.from?.name || from, text: read.value.text, truncated: read.value.truncated }, made: madeFor(member, row, row.recordId),
    })
  }

  /** The answers to the member's mails that wait for their PC or are being worked on, with the message each is. */
  const repliesOf = (handle: CompanyData, installed: readonly InstalledArrivalStep[]): StepArrivalRow[] =>
    installed.filter(onReply).flatMap(s => handle.stepArrivals.waitingOf(s.pluginId, s.name)).filter(r => r.kind === REPLY)

  return {
    runSubjects,

    /**
     * The inbox took a message in: when it answers a mail its reader sent about a record some step starts from, the step's
     * row is put down in the same stretch — before the member's own AI could take the message up.
     */
    replyCame(companyId: string, reporterId: string, msg: IncomingMessage): void {
      const steps = deps.arrivalSteps(companyId).filter(onReply)
      if (steps.length === 0) return
      const handle = companyData.forCompany(companyId)
      const found = answered(handle, reporterId, msg, deps.ourNumber)
      const type = found && handle.records.byIds([found.recordId])[0]?.type
      const s = steps.find(x => x.about.name === type)
      // Sent before the business had the step: what the send screen said of it was not said then.
      if (!found || !s || found.send.startedAt < since(companyId, s)) return
      const row = { id: deps.ids.newId(), pluginId: s.pluginId, step: s.name, kind: REPLY, sourceId: replySource({ sendId: found.send.id, sourceRef: msg.sourceRef, messageId: msg.messageId }), occurredAt: msg.occurredAt, receivedAt: clock.now() }
      if (isLate({ ...row, recordId: null, state: 'waiting', reason: null, endedAt: null })) return
      transactions.run(() => {
        // The same answer again under another name of the mailbox (forwarded to itself, delivered twice): once by its
        // send and Message-ID, however many arrivals of the record came meanwhile.
        if (handle.stepArrivals.takeReply(row, { sendId: found.send.id, messageId: msg.messageId })) handle.stepArrivals.about(row.id, found.recordId)
      })
    },

    /**
     * Whether a message (or its 返事のお願い) is left to a step by the member's own AI: while its run is at work, or it may
     * begin on their PC now. A step that cannot begin holds nothing back.
     */
    holds(member: Member, record: { id: string; type: string }): boolean {
      if (record.type !== 'interaction' && record.type !== 'reply_request') return false
      const handle = companyData.forCompany(member.companyId)
      const installed = deps.arrivalSteps(member.companyId)
      const rows = repliesOf(handle, installed)
      if (rows.length === 0) return false
      const about = record.type === 'interaction' ? record.id : handle.records.linksFrom([record.id]).find(l => l.name === 'interaction')?.targetId
      return rows.some(r => messageOf(handle, r) === about && isTheirs(member, r, replyNow(handle, stepOf(installed, r), r).verdict)
        && (newestRun(handle, r) !== null || (deps.appTakesReplies(member.companyId, member.userId) && mayBegin(member, r) && !deps.claimRefusal(member, r.recordId as string, runStepOf(r)))))
    },

    /** Whether the answer to a mail the member sends about this record starts a step of theirs: said before it is sent. */
    readsAnswers(member: Member, recordId: string): boolean {
      const { records } = companyData.forCompany(member.companyId)
      const type = records.byIds([recordId])[0]?.type
      const s = deps.arrivalSteps(member.companyId).find(x => onReply(x) && x.about.name === type)
      const state = s && records.states([recordId])[0]
      return !!s && !!state && !s.about.final.includes(state.state ?? '') && fieldsOf(state.fields).assignee === member.userId
        && deps.appTakesReplies(member.companyId, member.userId) && deps.runsByItself(member.companyId, member.userId, runStepOf({ pluginId: s.pluginId, step: s.name }))
    },

    /** A record changed: a row whose run waits for a person's answer about it is looked at now, so that nobody is asked what no longer matters. */
    recordChanged(companyId: string, recordId: string): void {
      const handle = companyData.forCompany(companyId)
      const wait = handle.runWaits.waitingOn(recordId)
      const run = wait && handle.aiRuns.byId(wait.runId)
      const row = run?.subject.kind === 'step-arrival' ? rowOf(companyId, run.subject.id) : null
      if (row?.state === 'waiting') settleNow(companyId, row)
    },

    /** Its person takes back what the run waited for: the rest is theirs, and nothing starts again. false: no run of a row. */
    givenUp(companyId: string, runId: string): boolean {
      const handle = companyData.forCompany(companyId)
      const run = handle.aiRuns.byId(runId)
      const row = run?.subject.kind === 'step-arrival' ? rowOf(companyId, run.subject.id) : null
      if (!run || !row || !handle.stepArrivals.end(row.id, { state: 'stopped', reason: 'TAKEN_BACK' }, clock.now())) return false
      const member = deps.memberOf(companyId, run.userId)
      if (member) leaveDraft(member, row)
      return true
    },

    /** What started the run, if a row did (services/run-questions.ts `startedByHappening`). */
    startedByHappening(companyId: string, runId: string): 'mail' | 'other' | null {
      const run = companyData.forCompany(companyId).aiRuns.byId(runId)
      if (run?.subject.kind !== 'step-arrival') return null
      return rowOf(companyId, run.subject.id)?.kind === REPLY ? 'mail' : 'other'
    },

    /** What the draft of this run answers and may go to; null: no run an answer started. */
    replyBound(member: Pick<Member, 'companyId' | 'userId'>, runId: string): ReplyBound | null {
      const handle = companyData.forCompany(member.companyId)
      const run = handle.aiRuns.byId(runId)
      const row = run?.subject.kind === 'step-arrival' && run.userId === member.userId ? rowOf(member.companyId, run.subject.id) : null
      const source = row?.kind === REPLY ? parseReplySource(row.sourceId) : null
      const send = source && handle.outbound.send(source.sendId)
      const interactionId = row && messageOf(handle, row)
      return row?.recordId && source && send && interactionId ? { interactionId, bundleId: row.recordId, messageId: source.messageId, only: wentTo(handle, send) } : null
    },

    /** What such a notice says to this member now, from its key: a record is named only to who reads it now. Null once the step is gone, or nothing is left to say. */
    noticeText(member: Member, dedupeKey: string | null): string | null {
      const [kind, why, pluginId, name, ...of] = dedupeKey?.split(':') ?? []
      const s = kind === NOTICE_KIND ? stepOf(deps.arrivalSteps(member.companyId), { pluginId, step: name }) : undefined
      if (!s) return null
      if (onReply(s)) return null
      if (onSettled(s)) {
        if (why === 'before') {
          const count = enteredBefore(member.companyId, s).filter(x => x.assignee === member.userId && reads(member, [x.recordId])).length
          return count === 0 ? null : `「${s.step.label}」は、使い始める前から待っていた「${s.about.label}」では自動で始まりません（あなたの担当に ${count} 件あります）。そろったら、担当している「${s.about.label}」を開いて進めてください`
        }
        return settledText(member, s, why, of.join(':'))
      }
      return why === 'several'
        ? `外のサービスから知らせが届きましたが、同じ番号の記録が2つ以上あるため、「${s.step.label}」を始めていません。記録の番号を確かめてください`
        : why === 'unbegun'
          ? `外のサービスから知らせが届きましたが、AI は「${s.step.label}」を始められませんでした。担当している仕事を開いて、進めてください`
          : `外のサービスから届いた知らせの「${s.step.label}」を、AI が終えられませんでした。担当している仕事を開いて、続きを進めてください`
    },

    /** The business plugins with such a step: their connectors' events lists are read by the clock. */
    pluginsListening: (companyId: string): string[] => [...new Set(deps.arrivalSteps(companyId).filter(onOutside).map(s => s.pluginId))],

    /**
     * The clock's look: takes what arrived for each step, once, and decides what waits. Answers how many were taken. A
     * company with no such step and nothing waiting is asked two small questions and nothing more.
     */
    sweep(companyId: string): number {
      const handle = companyData.forCompany(companyId)
      const installed = deps.arrivalSteps(companyId)
      const store = handle.stepArrivals
      let taken = 0
      const told: ArrivalNotStarted[] = []
      for (const s of installed) {
        if (onSettled(s)) { taken += takeSettled(companyId, s, told); continue }
        if (!onOutside(s)) continue
        const from = sourceOf(handle, s)
        if (!from) continue
        const at = { pluginId: s.pluginId, step: s.name }
        for (const e of store.untaken(at, from, { received: iso(clock.nowMs() - STEP_ARRIVAL_WAIT_MS), occurred: since(companyId, s) }, TAKEN_PER_LOOK)) {
          if (store.take({ id: deps.ids.newId(), ...at, kind: 'outside', sourceId: e.id, occurredAt: e.occurredAt, receivedAt: e.receivedAt })) taken++
        }
      }
      for (const at of store.waitingSteps()) {
        const rows = store.waitingOf(at.pluginId, at.step)
        const seen = look(handle, installed, rows)
        // First which record each is about: whether a later one arrived for the same record is asked of all of them.
        for (const r of rows) { if (r.kind !== OUTSIDE || r.recordId !== null) continue; const m = seen(r).matches; if (m.length === 1) store.about(r.id, m[0]) }
        for (const r of rows) {
          if (r.kind === OUTSIDE && r.recordId === null && !isLate(r) && seen(r).matches.length === 0) continue
          told.push(...transactions.run(() => {
            const row = store.byId(r.id)
            if (row?.state !== 'waiting') return []
            const n = row.kind === REPLY ? now(companyId, row) : seen(row)
            return [...settle(companyId, row, n.verdict, n.matches), ...waitsLong(companyId, row, n)]
          }))
        }
      }
      tell(companyId, told)
      return taken
    },

    /** GET /me/plugin-step-turns `arrivals`, `settled` and `replies`: what the member's PC may take now, each kind under its own key (an app that does not know one never takes it). */
    async turns(member: Member): Promise<{ arrivals: StepArrivalTurn[]; settled: StepArrivalTurn[]; replies: StepArrivalTurn[] }> {
      const handle = companyData.forCompany(member.companyId)
      const turns = { arrivals: [] as StepArrivalTurn[], settled: [] as StepArrivalTurn[], replies: [] as StepArrivalTurn[] }
      const into = (r: StepArrivalRow) => (r.kind === SETTLED ? turns.settled : r.kind === REPLY ? turns.replies : turns.arrivals)
      const waiting = handle.stepArrivals.waitingSteps()
      if (waiting.length === 0) return turns
      const installed = deps.arrivalSteps(member.companyId)
      for (const at of waiting) {
        const s = stepOf(installed, at)
        const install = handle.plugins.install(at.pluginId)
        if (!s || !install || !deps.runsByItself(member.companyId, member.userId, runStepOf(at)) || await deps.shelf.isStopped(at.pluginId, install.version)) continue
        const rows = handle.stepArrivals.waitingOf(at.pluginId, at.step).filter(r => r.recordId !== null)
        const mine = new Set(handle.records.states([...new Set(rows.map(r => r.recordId as string))]).filter(x => fieldsOf(x.fields).assignee === member.userId).map(x => x.recordId))
        // The records are searched last and once for the whole step: every member's app asks this each minute.
        const room = roomToday(member, runStepOf(at))
        const free = rows.filter(r => mine.has(r.recordId as string) && mayBegin(member, r, () => room))
        if (free.length === 0) continue
        const seen = look(handle, installed, free)
        for (const r of free) {
          // Its own share each: an app that leaves one kind alone is still given the other.
          if (into(r).length >= TURNS_SHOWN) continue
          const v = seen(r).verdict
          if (v.kind === 'turn' && isTheirs(member, r, v) && !deps.claimRefusal(member, v.recordId, runStepOf(r))) {
            into(r).push({ arrivalId: r.id, pluginId: r.pluginId, step: r.step, label: s.step.label, recordId: v.recordId, occurredAt: r.occurredAt, goesOnFrom: deps.goesOnFrom(member.companyId, subjectOf(r), runStepOf(r)) })
          }
        }
      }
      return turns
    },

    /** POST /step-arrival-claims: the assignee's app takes one; answered with the step it runs, on its record. */
    async claim(member: Member, body: unknown, appBuild: string | null): Promise<Outcome<StepArrivalClaimed>> {
      if (!isObj(body) || !Object.keys(body).every(k => ['arrivalId', 'deviceId', 'conversationId', 'continues'].includes(k))) return refuse('bad-request', 'Body is { arrivalId, deviceId, conversationId, continues? }')
      const row = rowOf(member.companyId, body.arrivalId)
      if (!row) return missing()
      const claimed = await deps.claimRun(member, { arrivalId: row.id, step: runStepOf(row), deviceId: body.deviceId, conversationId: body.conversationId, continues: body.continues === true }, appBuild)
      if (!claimed.ok) return claimed
      const recordId = rowOf(member.companyId, row.id)?.recordId ?? null
      const step = recordId ? deps.stepToCorrect(member, recordId, runStepOf(row)) : null
      return recordId && step ? ok({ ...claimed.value, recordId, step }) : notNow()
    },

    /** GET /api/records-ai/arrival: what arrived, for the run it started. */
    async signal(member: Member, runId: string | null): Promise<Outcome<StepArrivalSignal | StepArrivalReply>> {
      const handle = companyData.forCompany(member.companyId)
      const run = runId ? handle.aiRuns.byId(runId) : null
      const row = run?.subject.kind === 'step-arrival' && run.userId === member.userId ? rowOf(member.companyId, run.subject.id) : null
      if (row?.kind === REPLY) return readReply(member, row)
      const said = row ? handle.stepArrivals.signals([row]).get(row.id) : undefined
      return row?.recordId && said ? ok({ event: said.event, occurredAt: row.occurredAt, recordId: row.recordId, fields: said.fields, made: madeFor(member, row, row.recordId) }) : missing()
    },

    /** GET /plugins/:pluginId/step-arrivals (owner / admin): how many of the last days' never started, and why. Numbers only. */
    counts(member: Member, pluginId: string): Outcome<{ days: number; stopped: StepArrivalCount[] }> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      const store = companyData.forCompany(member.companyId).stepArrivals
      const stopped = new Map<string, StepArrivalCount>()
      for (const c of store.stoppedCounts(pluginId, iso(clock.nowMs() - COUNTED_DAYS * 86_400_000))) {
        // That someone may not read one of a record's own is not said: it counts as a run that stopped.
        const reason = c.reason === 'READERS_CHANGED' ? 'RUN_STOPPED' : c.reason
        const key = `${c.step}:${reason}`
        stopped.set(key, { step: c.step, reason, count: (stopped.get(key)?.count ?? 0) + c.count })
      }
      return ok({ days: COUNTED_DAYS, stopped: [...stopped.values()] })
    },
  }
}

export type StepArrivalService = ReturnType<typeof createStepArrivals>
