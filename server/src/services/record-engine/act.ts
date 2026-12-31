/** Running an action of a record's type: the engine's five duties (records.md "The state engine"). */
import { FULL_ACCESS_ROLES } from '../../../shared/core/permissions'
import { isSameOrAncestorPath } from '../../../shared/core/paths'
import { actionWho, asGiven, AI_ASKED_PER_TURN, AI_ASKED_REFUSALS, AI_ONLY_OWNER_FIELDS, aiAskedNeedsSetting, aiOnRequestField, implementsInterface, givesNothing, holdsWords, interfaceDef, isCorrection, isSystemOnly, linkPersonWho, linkWhoName, mayLeaveOut, normalizeRecordTitle, NOTHING_GIVEN, OK_FIELDS, RECORD_TITLE_ARG, setsRecordTitle, callOf, reaches, type ActionDef, type TypeDefinition } from '../../../shared/core/record-types'
import { ROLE_WHO_PREFIX } from '../../../shared/core/plugin-roles'
import { RECORD_TITLE_CHANGE, type LedgerAttachment, type LedgerChange, type LedgerDecision, type LedgerEntry, type LedgerValue } from '../../../shared/core/record-ledger'
import { driveLinkTarget, fileLinkPath, isOwnOnlyLinkTarget, RECORD_ID_RE } from '../../../shared/core/records'
import { DRIVE_VERSION_NOT_FIXED, LOCAL_FILE_NOT_SHARED } from '../../../shared/core/company-folder'
import type { RecordSummary } from '../../../shared/types/records'
import type { RecordLinkRow, RecordRepository, RecordRow } from '../../ports/records'
import type { HeldInWrite } from '../../ports/transactions'
import type { Member } from '../access'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import { sourceFieldsView } from '../source-fields'
import { currentTypes, isCompanyAdded } from '../record-index'
import { RECORD_NOT_FOUND, RECORDS_DISABLED } from '../records'
import { acceptanceOf, argDefaultOf, argDefaultValue, isActorArg, startsAiTurn } from '../../../shared/core/core-types'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../shared/core/calendar'
import { actionRefusedByHistory } from '../../../shared/core/interaction-closure'
import { WriteEffect } from '../../../shared/core/send-outcome'
import { seenOfAnother } from '../../../shared/core/seen-on-site'
import { withFieldValues } from '../../../shared/core/who-subjects'
import { applyAcceptance } from './acceptance'
import { linksNeedAudience } from './audience'
import { followLinkName, followWords, placeWithin, WIDER_THAN_BUNDLE } from './bundle-place'
import { inAudience, linkAllowed, type RecordReader } from '../record-access'
import { OUT_OF_REACH, outOfReach, type EngineContext } from './context'
import { evidenceToWrite, refId } from './evidence'
import { checkReviewedFiles, filePlace, handedFilesOf, okAttachments, withBlob } from './reviewed-files'
import { linkLedgerValue, MAX_LINK_TARGETS, withLinkTargets } from './links'
import { linksShown, scrubLedger } from './personal-links'
import { AI_HANDS_BY_CARD, ASSIGNEE_CANNOT_READ, MATERIAL_NOT_USABLE, OWNER_CANNOT_READ, REVIEWER_CANNOT_READ, bad, conflict, fileLinksUnavailable, OK_BY_CANNOT_READ, featureOffRefusal, runFenceRefusal, serviceStateOnly, STATE_CHANGED_BY_SERVICE, WOULD_LOSE_SIGHT } from './refusals'
import { askersOf } from '../../../shared/core/ok-askers'
import { okWaiverFor, readsRecord, recordWaiverUses, rulesJudged, rulesRefusal, writerOk } from './type-rules'
import { okByLabel, okNeededBy } from '../../../shared/core/type-rules'
import { actorGone, credentialGone, type ActorInput } from './types'
import { checkValue, NOTE_MAX } from '../../../shared/core/record-values'
import { OK_REQUIRED, parseMaterials, parseOkStatement, provenance, REF_RE } from './values'

/**
 * May `member` (acting as `actor`) do an action whose `who` is this, on a record with these values?
 * `holdsRole(name)`: whether `member` holds the business role `role:<name>` on this record (plan C3,
 * services/plugins/plugin-roles.ts); without it a `role:` entry matches no one (fails closed).
 * `existing`: false only for a record not made yet (a plugin's create), where nobody's record is touched.
 * `readsLink(name)`: whether `member` reads the record this record's link `name` points to — the
 * who-entry `link:<name>` (task version 13: 「その会議を読める人」); without it such an entry matches
 * no one (fails closed).
 * `linkedPeople(link, field)`: the members held in person field `field` of the records this record's
 * link `link` points to — the who-entry `link:<link>.<field>` (decision version 6: 「まとまりの責任者」,
 * `link:bundle.owner`); without it such an entry matches no one (fails closed).
 */
export function mayAct(who: string[], member: Member, actor: ActorInput, values: Record<string, LedgerValue>, managesPlace: boolean,
  holdsRole?: (role: string) => boolean, existing = true, readsLink?: (link: string) => boolean,
  linkedPeople?: (link: string, field: string) => readonly string[]): boolean {
  // `who: [system]`: only the server's own services (the service writer) — never through here.
  if (isSystemOnly(who)) return false
  if (actor.kind === 'ai' && !who.includes('ai')) return false
  const people = who.filter(w => w !== 'ai')
  // `ai` alone: the member's AI, on a record that is the member's (assignee / next actor / requester).
  if (people.length === 0) {
    return actor.kind === 'ai' && (!existing || AI_ONLY_OWNER_FIELDS.some(f => values[f] === member.userId))
  }
  return people.some(w =>
    w === 'anyone' ||
    (w === 'admin' && FULL_ACCESS_ROLES.has(member.role)) ||
    (w === 'dept_manager' && managesPlace) ||
    (w.startsWith(ROLE_WHO_PREFIX) && holdsRole?.(w.slice(ROLE_WHO_PREFIX.length)) === true) ||
    (linkWhoName(w) !== null && readsLink?.(linkWhoName(w) as string) === true) ||
    (linkPersonWho(w) !== null && (linkedPeople?.(linkPersonWho(w)!.link, linkPersonWho(w)!.field) ?? []).includes(member.userId)) ||
    values[w] === member.userId)
}

/**
 * The members `who` names on this record itself (its person fields and `link:<link>.<field>`
 * entries), each kept only when they can read the record (`canRead`). Empty = the record has none of
 * its own people for the action, so `who_fallback` applies (decision version 6: no まとまり, a まとまり
 * without a 責任者, or a 責任者 who cannot read it — never widening who reads it). The same answer
 * whoever asks: it never depends on the caller.
 */
export function ownPeopleOf(who: readonly string[], def: TypeDefinition, values: Record<string, LedgerValue>,
  linkedPeople: (link: string, field: string) => readonly string[], canRead: (userId: string) => boolean): { readers: string[]; cannotRead: string[] } {
  const named = new Set<string>()
  for (const w of who) {
    const lp = linkPersonWho(w)
    if (lp) for (const id of linkedPeople(lp.link, lp.field)) named.add(id)
    else if (def.fields[w]?.kind === 'person' && typeof values[w] === 'string' && values[w] !== '') named.add(values[w] as string)
  }
  const readers: string[] = []
  const cannotRead: string[] = []
  for (const id of named) (canRead(id) ? readers : cannotRead).push(id)
  return { readers, cannotRead }
}

/** `who` with `who_fallback` added when the record has none of its own people who read it (`ownPeopleOf`). */
export function whoWithFallback(action: ActionDef, who: string[], own: { readers: string[] }): string[] {
  return action.whoFallback && own.readers.length === 0 ? [...who, ...action.whoFallback.filter(w => !who.includes(w))] : who
}

/**
 * The person field `field` of the live records this record's link `name` points to and may follow
 * (`linkAllowed`): the members a `link:<name>.<field>` who-entry names. Read from stored values, never
 * through the caller's reader — whether the 責任者 exists is the same answer for everyone.
 */
/** A record named as evidence (material, precedent, supersedes) that is missing, unreadable or out of reach: one answer. */
const RECORD_MATERIAL_REFUSED = 'materials: a record you can read, at a version it has had'

export function linkedPeopleOf(records: RecordRepository, row: RecordRow, name: string, field: string): string[] {
  const targets = records.linksFrom([row.id]).filter(l => l.name === name && l.targetId !== null).map(l => l.targetId as string)
  if (targets.length === 0) return []
  const live = records.byIds(targets).filter(r => r.removedAt === null && linkAllowed(row, r))
  const out: string[] = []
  for (const s of records.states(live.map(r => r.id))) {
    try {
      const v = (JSON.parse(s.fields) as Record<string, LedgerValue>)[field]
      if (typeof v === 'string' && v !== '') out.push(v)
    } catch { /* no value */ }
  }
  return [...new Set(out)]
}

/** The company's `YYYY-MM-DDTHH:MM` when the engine was built without `companyDay` (the default zone). */
function japanNow(ms: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: DEFAULT_COMPANY_TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

/**
 * The record's own title written inside an action's or an undo's transaction, after its compare-and-set on the
 * version won: the row is read again there, so nothing read before the awaits is written back (task version 16).
 */
export function writeTitle(records: RecordRepository, recordId: string, title: string, at: string): void {
  const fresh = records.byIds([recordId])[0]
  if (!fresh || fresh.path !== null) throw new Error('a server record to retitle')
  records.upsert({ ...fresh, title, updatedAt: at })
}

/** The per-turn cap reached inside the write's transaction: thrown to roll the write back (records.md "The AI at the member's request"). */
export class AskedLimitReached extends Error {}

/** What an action answers: the record as it is now and the entry written (none for a correction that changed nothing). */
export type ActAnswer = { record: RecordSummary; entry: LedgerEntry | null }

/** A change checked and computed, not written yet (an action's `prepare`, an undo's). */
export interface PreparedWrite<T> {
  /** Nothing to write (a correction that changes nothing): the answer as it is. */
  unchanged: T | null
  /** Duty 3, inside the caller's transaction: true written, false the compare-and-set lost, or a refusal. May throw `AskedLimitReached`. */
  write(): true | false | Refusal
}

/** What an action would write, as `prepare` decided it: for an OK request (the values its type's rules are asked on). */
export interface PlannedAct {
  type: string
  /** The record's version the action was prepared on (its write is a compare-and-set on it). */
  version: number
  typeVersion: number | null
  /** The absent member the one asking stands in for (they may do it only as that member's delegate). */
  onBehalfOf: string | null
  before: Record<string, LedgerValue>
  after: Record<string, LedgerValue>
  changes: LedgerChange[]
  /** Whether it waits on something outside the write (files attached or checked, a decision, an OK statement): never an OK request's. */
  waits: boolean
  /** The rules of its type whose OK (`ok_by`) this write needs. */
  okNeeded: Array<{ rule: string; by: string; label: string; say: string }>
  /** What else it breaks, even with those OKs given: the refusal the write would get (null: none). */
  rest: Refusal | null
}

/** An approved OK request's write (services/approvals.ts, the one caller): the rules whose OK it carries. */
export interface ApprovedWrite {
  okGiven: ReadonlySet<string>
  /** The changes the approver saw: the write must make exactly these (a default worked out again, a value moved). */
  changes: ReadonlyArray<{ field: string; before: unknown; after: unknown }>
}

const changesKey = (cs: ReadonlyArray<{ field: string; before: unknown; after: unknown }>) =>
  JSON.stringify(cs.map(c => [c.field, c.before ?? null, c.after ?? null]))
const sameChanges = (a: ReadonlyArray<{ field: string; before: unknown; after: unknown }>, b: ReadonlyArray<{ field: string; before: unknown; after: unknown }>) =>
  changesKey(a) === changesKey(b)

/** The labels of what an entry writes in free words (`RunWriting`): emptied is not written; its state and links say nothing. */
const wordsIn = (def: TypeDefinition, entry: Pick<LedgerEntry, 'changes' | 'note'>): string[] => [
  ...entry.changes.flatMap(({ field, after }) => (after === null || after === '' || field === 'state' || field.startsWith('links.') ? []
    : field === RECORD_TITLE_CHANGE ? ['件名'] : holdsWords(def.fields[field]?.kind) ? [def.fields[field]?.label ?? field] : [])),
  ...(entry.note ? ['メモ'] : []),
]

interface PreparedAct extends PreparedWrite<ActAnswer> {
  /** What it would write (`rest` asked only by `planAct`: it reads the type's unique keys). */
  planned: (Omit<PlannedAct, 'rest'> & { rest(): Refusal | null }) | null
  /**
   * After the commit: duties 4 and 5, the follow-ups, the answer — null when, after those awaits, the member no longer
   * reads the record (the write stands; the caller gets the ordinary missing answer, `goneAfterWrite`).
   */
  finish(): Promise<ActAnswer | null>
}

/** Written, then no longer readable by whoever wrote it: the missing-record answer; the write is the run key's (`effect`). */
const goneAfterWrite = (recordId: string): Refusal => ({
  ...refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code }), effect: WriteEffect.madeHere({ kind: 'record', id: recordId }),
})

/** At most this many changes written together (`actTogether`, `undoTogether`). */
export const ACT_TOGETHER_MAX = 5

/** One of several writes refused inside one transaction: thrown to roll every one back. */
class WriteTogetherFailed extends Error {}

/**
 * Every prepared write in one transaction, all or none: the first that is refused or loses its compare-and-set rolls
 * every one back (also on `AskedLimitReached`, which is thrown on). Null when all were written.
 */
export function writeAllOrNone(transactions: EngineContext['transactions'], prepared: ReadonlyArray<PreparedWrite<unknown>>): { step: number; result: false | Refusal } | null {
  let lost: { step: number; result: false | Refusal } | null = null
  try {
    transactions.run(() => {
      for (const [step, p] of prepared.entries()) {
        if (p.unchanged) continue
        const w = p.write()
        if (w !== true) {
          lost = { step, result: w }
          throw new WriteTogetherFailed()
        }
      }
    })
  } catch (error) {
    if (!(error instanceof WriteTogetherFailed)) throw error
  }
  return lost
}

/** A refusal about the `step`-th of several changes (`actTogether`, `undoTogether`). */
export function withStep(r: Refusal, step: number): Refusal {
  return { ...r, body: { ...r.body, step } }
}

export const VERSION_CONFLICT_TEXT = 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください'

/** An action called from where its type's `via` does not list (records.md "Where an action may be called from"). */
export const NOT_VIA = { error: 'この操作はここからはできません。本体の画面から行ってください', code: 'NOT_VIA' } as const

export function acting(ctx: EngineContext) {
  const { deps, companyData, transactions, clock, open, canRead, stateOf, historyLine, tell, summaryOf } = ctx

  /**
   * Duty 2 (who), shared by `act` and `whoMay`: whether `member` may run `action` on `row` now, as
   * themselves or as the delegate of an absent member (`onBehalfOf`), and the record's own people for
   * it (`own`: who `who` names on the record itself, split by whether they can read it).
   */
  function decideWho(member: Member, actor: ActorInput, records: RecordRepository, reader: RecordReader, row: RecordRow, def: TypeDefinition,
    action: ActionDef, fields: Record<string, LedgerValue>): { byWho: boolean; onBehalfOf: string | null; own: { readers: string[]; cannotRead: string[] } } {
    const place = row.path ?? row.folder ?? ''
    // `link:<name>.<field>` (decision version 6): the person a linked record names (a まとまり's 責任者).
    const linkedPeople = (name: string, field: string) => linkedPeopleOf(records, row, name, field)
    // `who_unless` (task version 9: the assignee does not complete a task to be checked first).
    const written = actionWho(action, fields)
    // `who_fallback` (decision version 6): only while the record has none of its own people who read it.
    const own = ownPeopleOf(written, def, fields, linkedPeople, id => canRead(member.companyId, id, row))
    const who = whoWithFallback(action, written, own)
    const manages = (userId: string) => who.includes('dept_manager') && deps.managedFolders(member.companyId, userId).some(f => isSameOrAncestorPath(f, place))
    // `role:<name>` (plan C3): held on this record (its plugin, its まとまり), by the one resolution.
    const holds = (userId: string) => (role: string) => ctx.roles()?.holdsOnRecord(member.companyId, row.type, row.id, role, userId) === true
    // `link:<name>` (task version 13): the member reads the record that link points to (their own
    // reader; a public → private link is never followed). Only asked when `who` names one.
    const readsLink = (name: string) => {
      if (!who.some(w => linkWhoName(w) === name)) return false
      const targets = records.linksFrom([row.id]).filter(l => l.name === name && l.targetId !== null).map(l => l.targetId as string)
      return targets.length > 0 && records.byIds(targets).some(r => r.removedAt === null && reader.record(r) && linkAllowed(row, r))
    }
    if (mayAct(who, member, actor, fields, manages(member.userId), holds(member.userId), true, readsLink, linkedPeople)) return { byWho: true, onBehalfOf: null, own }
    // …or as the delegate of an absent member (records.md "Absence and the delegate"): the turn
    // or department they stand in for — never the absentee's role (no admin powers), and every
    // read check above and below stays the delegate's own.
    for (const absentee of deps.actsFor?.(member.companyId, member.userId) ?? []) {
      if (mayAct(who, { ...member, userId: absentee, role: 'member' }, actor, fields, manages(absentee), holds(absentee), true, undefined, linkedPeople)) {
        return { byWho: true, onBehalfOf: absentee, own }
      }
    }
    return { byWho: false, onBehalfOf: null, own }
  }

  return {
    /**
     * Which of `actions` the member (a person, by hand) may run on the record now, from its current
     * state — the engine's own answer (duties 1 and 2), for a screen to show only buttons that work —
     * and the record's own people for those actions (`responsible`: who `who` names on the record
     * itself, e.g. a decision's まとまりの責任者; `cannotRead`: those of them who cannot read it). Null
     * when the record is not one the member reads (the same as missing).
     */
    whoMay(member: Member, recordId: string, actions: readonly string[]): { may: Record<string, boolean>; responsible: string[]; cannotRead: string[] } | null {
      const opened = open(member)
      if (!opened) return null
      const { records, reader } = opened
      const row = RECORD_ID_RE.test(recordId) ? records.byIds([recordId]).find(r => reader.record(r)) : undefined
      if (!row || serviceStateOnly(row.type)) return null
      // 「見るだけ」 (its feature is off): nothing to press.
      if (ctx.deps.featureOff?.(member.companyId, row.type)) return null
      const def = currentTypes(records).get(row.type)?.definition
      if (!def) return null
      const current = stateOf(records, row, def)
      const may: Record<string, boolean> = {}
      const responsible = new Set<string>()
      const cannotRead = new Set<string>()
      for (const name of actions) {
        const action = Object.prototype.hasOwnProperty.call(def.actions, name) ? def.actions[name] : undefined
        if (!action) { may[name] = false; continue }
        const decided = decideWho(member, { kind: 'human' }, records, reader, row, def, action, current.fields)
        decided.own.readers.forEach(id => responsible.add(id))
        decided.own.cannotRead.forEach(id => cannotRead.add(id))
        may[name] = decided.byWho && (!action.from || (current.state !== null && action.from.includes(current.state))) && reaches(action, { from: 'core', by: 'person' })
      }
      return { may, responsible: [...responsible], cannotRead: [...cannotRead] }
    },

    /** Run an action of the record's type. */
    async act(member: Member, actor: ActorInput, recordId: string, actionName: string, body: unknown, held?: HeldInWrite<Refusal>, approved?: ApprovedWrite): Promise<Outcome<ActAnswer>> {
      const prepared = await prepare(member, actor, recordId, actionName, body, approved)
      if (!prepared.ok) return prepared
      const p = prepared.value
      // An approved write is exactly what was asked: one that changes nothing, or waits on files, is no longer that.
      if (approved && (p.unchanged || !p.planned || p.planned.waits || !sameChanges(p.planned.changes, approved.changes))) return conflict(VERSION_CONFLICT_TEXT, 'APPROVAL_STALE')
      // Nothing changes: nothing is written, so nothing is held either.
      if (p.unchanged) return ok(p.unchanged)
      let written: boolean | Refusal
      try {
        written = transactions.run(() => {
          const refused = held?.check()
          if (refused) return refused
          const w = p.write()
          if (w === true) held?.keep(recordId)
          return w
        })
      } catch (error) {
        if (error instanceof AskedLimitReached) return refuse('conflict', AI_ASKED_REFUSALS.limit.error, { code: AI_ASKED_REFUSALS.limit.code })
        throw error
      }
      if (written !== true && written !== false) return written
      if (!written) return conflict(VERSION_CONFLICT_TEXT, 'VERSION_CONFLICT')
      const answer = await p.finish()
      return answer ? ok(answer) : goneAfterWrite(recordId)
    },

    /**
     * What an action would write, with every check `act` makes before writing, and nothing written: the values its type's
     * rules are asked on, for an OK request (services/approvals.ts `requestAction`). Its refusal is the one `act` gives.
     */
    async planAct(member: Member, actor: ActorInput, recordId: string, actionName: string, body: unknown): Promise<Outcome<PlannedAct>> {
      const prepared = await prepare(member, actor, recordId, actionName, body)
      if (!prepared.ok) return prepared
      const p = prepared.value
      if (p.unchanged || !p.planned) return conflict('この操作では何も変わりません', 'NOTHING_CHANGES')
      return ok({ ...p.planned, rest: p.planned.rest() })
    },

    /**
     * Several actions, each on its own record, **all or none** (inbox.md "One contact"): every action is checked by
     * exactly the rules `act` applies (from, who, ai_on_request, the version the caller saw…) before anything is
     * written; then every state and ledger entry is written in one transaction, each with its own compare-and-set, so
     * one refused or lost write leaves every record as it was. Only after the commit does each tell whom it names and
     * run its follow-ups, in the order given. A refusal carries `step`: the index of the action it is about.
     */
    async actTogether(member: Member, actor: ActorInput, steps: ReadonlyArray<{ recordId: string; action: string; body: unknown }>): Promise<Outcome<ActAnswer[]>> {
      if (steps.length === 0 || steps.length > ACT_TOGETHER_MAX) return bad(`steps: 1 to ${ACT_TOGETHER_MAX}`)
      if (new Set(steps.map(s => s.recordId)).size !== steps.length) return bad('steps: each on another record')
      const prepared: PreparedAct[] = []
      for (const [i, s] of steps.entries()) {
        const r = await prepare(member, actor, s.recordId, s.action, s.body)
        if (!r.ok) return withStep(r, i)
        prepared.push(r.value)
      }
      let lost: ReturnType<typeof writeAllOrNone>
      try {
        lost = writeAllOrNone(transactions, prepared)
      } catch (error) {
        if (error instanceof AskedLimitReached) return refuse('conflict', AI_ASKED_REFUSALS.limit.error, { code: AI_ASKED_REFUSALS.limit.code })
        throw error
      }
      if (lost) return withStep(lost.result === false ? conflict(VERSION_CONFLICT_TEXT, 'VERSION_CONFLICT') : lost.result, lost.step)
      // Every one's follow-ups run even when an earlier one's throws (all are written by now); the first error is then
      // thrown on, as a single action's would be.
      const answers: Array<ActAnswer | null> = []
      let failure: { error: unknown } | null = null
      for (const p of prepared) {
        try {
          answers.push(p.unchanged ?? await p.finish())
        } catch (error) {
          failure ??= { error }
        }
      }
      if (failure) throw failure.error
      // One of them no longer the member's to read after the follow-ups: the missing answer for that step (all are written).
      const gone = answers.findIndex(a => a === null)
      if (gone >= 0) return withStep(goneAfterWrite(steps[gone].recordId), gone)
      return ok(answers as ActAnswer[])
    },
  }

  /**
   * Duties 1 and 2 and every check of an action, with the entry it would write: nothing is written here. `write` is
   * duty 3 (synchronous, inside the caller's transaction); `finish` duties 4 and 5 and the follow-ups after the commit.
   */
  async function prepare(member: Member, actor: ActorInput, recordId: string, actionName: string, body: unknown, approved?: ApprovedWrite): Promise<Outcome<PreparedAct>> {
      const opened = open(member)
      if (!opened) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const { records, reader } = opened
      const row = RECORD_ID_RE.test(recordId) ? records.byIds([recordId]).find(r => reader.record(r)) : undefined
      if (!row) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      // Approving / sending run through their services only (a company's definition adding an action changes nothing).
      if (serviceStateOnly(row.type)) return refuse('forbidden', STATE_CHANGED_BY_SERVICE.error, { code: STATE_CHANGED_BY_SERVICE.code })
      const off = featureOffRefusal(ctx.deps, member.companyId, row.type)
      if (off) return off
      const type = currentTypes(records).get(row.type)
      const def = type?.definition
      // Its own fields and nothing else (shared/core/core-type-extension.ts): no acceptance, and nobody's turn to tell of.
      const companyAdded = isCompanyAdded(type, actionName)
      if (!def) return conflict('この記録の型の定義がありません', 'TYPE_UNKNOWN')
      const action: ActionDef | undefined = Object.prototype.hasOwnProperty.call(def.actions, actionName) ? def.actions[actionName] : undefined
      if (!action) return refuse('not-found', 'この操作はありません', { code: 'ACTION_NOT_FOUND' })
      // Where it may be called from (`via`, plan 4b §5-13): a plugin's screen only where the type says so,
      // and never an action needing prior approval (approving is the core's card, whatever the definition says).
      const call = callOf(actor)
      if (!reaches(action, call) || (call.from === 'plugin' && action.approval === 'prior')) {
        return refuse('forbidden', NOT_VIA.error, { code: NOT_VIA.code })
      }

      const b = body as Record<string, unknown> | null
      if (typeof b !== 'object' || b === null || Array.isArray(b)) return bad('The body must be an object')
      if (!Number.isInteger(b.expectedVersion) || (b.expectedVersion as number) < 0) return bad('expectedVersion: the version you saw', 'VERSION_REQUIRED')
      const note = b.note === undefined ? '' : b.note
      if (typeof note !== 'string' || note.length > NOTE_MAX) return bad(`note: up to ${NOTE_MAX} characters`)

      const current = stateOf(records, row, def)
      // Duty 1: from the current state?
      // …and what the core says of the record's history (interaction-closure.ts: the AI never ends a person's 「返事が要る」
      // in its first 準備中) — answered as a wrong state. Not asked in `whoMay`: the one rule is about an AI-only action.
      if ((action.from && (current.state === null || !action.from.includes(current.state)))
        || actionRefusedByHistory(row.type, actionName, current.state, () => records.ledger(row.id))) {
        return conflict('いまの状態ではこの操作はできません', 'ACTION_NOT_ALLOWED_IN_STATE', { state: current.state })
      }
      // Duty 2: who?
      const { byWho, onBehalfOf } = decideWho(member, actor, records, reader, row, def, action, current.fields)
      // …or, for a person `ok_from` names (never the AI), with a statement of whose OK it was.
      const withOk = !byWho && actor.kind === 'human' && (action.okFrom ?? []).some(w => current.fields[w] === member.userId)
      // …or, for the member's own AI, at their request (`ai_on_request`; records.md "The AI at the member's request"):
      // the record's field (never a delegate's) names the member and qualifies in `who` now, the token is a turn the
      // member started (never a run's), and — for an action that ends the record (`aiAskedNeedsSetting`) — their own
      // setting is on. The cap is counted in the write's transaction.
      const askedField = !byWho && actor.kind === 'ai' ? aiOnRequestField(action, current.fields, member.userId) : null
      const askedTurn = askedField && actor.askedTurn && !actor.runId ? actor.askedTurn : null
      const askedNeedsSetting = askedTurn !== null && aiAskedNeedsSetting(action)
      if (askedNeedsSetting && deps.aiAskedOn?.(member.companyId, member.userId) !== true) {
        return refuse('forbidden', AI_ASKED_REFUSALS.off.error, { code: AI_ASKED_REFUSALS.off.code })
      }
      if (!byWho && !withOk && !askedTurn) {
        return refuse('forbidden', actor.kind === 'ai' && !action.who.includes('ai')
          ? 'この操作は AI からはできません。本人が画面から行ってください'
          : 'この操作をする権限がありません', { code: 'NOT_ALLOWED' })
      }
      // The member's AI never hands a record to another member (owner decision 2026-12-01, the U4 follow-up; records.md
      // "Where the AI puts a request"): a person argument holding someone else — 担当を替える, 見てもらう, 確かめる人・責任者を
      // 決める, also at the member's request — is the member's own press on the 「渡す案」 card. Checked after who may act, before
      // anything is read from the body's values or written; the member themself stays allowed; an argument the engine fills with the
      // person acting (`isActorArg`) keeps its own answer below (BAD_VALUE), not this one.
      if (actor.kind === 'ai' && typeof b.args === 'object' && b.args !== null && !Array.isArray(b.args)) {
        const said = b.args as Record<string, unknown>
        const handsOn = Object.entries(action.args).some(([name, kind]) => kind === 'person' && !isActorArg(row.type, actionName, name)
          && typeof said[name] === 'string' && said[name] !== member.userId)
        if (handsOn) return refuse('forbidden', AI_HANDS_BY_CARD.error, { code: AI_HANDS_BY_CARD.code })
      }
      if (action.note === 'required' && note.trim() === '') return bad('この操作にはひとことのメモが要ります', 'NOTE_REQUIRED')
      let okStatement: { by: string | null; note: string | null } | null = null
      if (withOk) {
        const parsed = parseOkStatement(b.ok)
        if (typeof parsed === 'string') return bad(parsed, parsed === OK_REQUIRED ? 'OK_REQUIRED' : 'BAD_OK')
        if (parsed.by !== null) {
          if (parsed.by === member.userId) return bad('自分の OK では完了にできません。OK をくれた人を選ぶか、OK のいきさつを書いてください', 'OK_BY_SELF')
          // Someone who cannot read the record and anyone who is not a member here (another
          // company's id: `canRead` finds no role) get the same answer.
          if (!canRead(member.companyId, parsed.by, row)) return bad(OK_BY_CANNOT_READ.error, OK_BY_CANNOT_READ.code)
        }
        okStatement = parsed
      } else if (b.ok !== undefined && b.ok !== null) {
        // Only the path that needs it carries an OK statement (the ledger would claim an OK that decided nothing).
        return bad('この操作に OK した人の記入は要りません', 'OK_NOT_EXPECTED')
      }

      const isMember = (id: string) => deps.isMember(member.companyId, id)
      // 「件名を直す」 (task version 16): the record's own title, by the one rule a create follows; never a field.
      const titleArg = setsRecordTitle(def, action)
      if (titleArg && row.path !== null) return bad('この記録の件名はファイルに書かれています。ファイルを直してください', 'FILE_RECORD')
      let nextTitle: string | null = null
      const rawArgs = (b.args ?? {}) as Record<string, unknown>
      if (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs)) return bad('args must be an object')
      for (const k of Object.keys(rawArgs)) if (!(k in action.args)) return bad(`Unknown argument ${k}`)
      const args: Record<string, LedgerValue> = {}
      for (const [name, kind] of Object.entries(action.args)) {
        // The person acting (ACTOR_ARGS, interaction 6's settled_by): never someone else.
        if (isActorArg(row.type, actionName, name)) {
          if (rawArgs[name] !== undefined && rawArgs[name] !== null && rawArgs[name] !== member.userId) return bad(`${name}: only the person acting`, 'BAD_VALUE')
          args[name] = member.userId
          continue
        }
        // A core default (task version 12: 返事待ち's 見込み, 3 business days) for an app or an AI that gave none.
        const byDefault = rawArgs[name] === undefined || rawArgs[name] === null ? argDefaultOf(row.type, actionName, name) : undefined
        if (byDefault) {
          const day = deps.companyDay?.(member.companyId) ?? { now: japanNow(clock.nowMs()), holidays: [] }
          args[name] = argDefaultValue(byDefault, current.fields[name], day.now, day.holidays)
          continue
        }
        if (rawArgs[name] === undefined && mayLeaveOut(action, name)) continue
        if (rawArgs[name] === undefined || rawArgs[name] === null) return bad(`${name} is required`, 'ARG_REQUIRED')
        if (titleArg && name === RECORD_TITLE_ARG) {
          const t = normalizeRecordTitle(rawArgs[name])
          if ('error' in t) return bad(t.error, 'BAD_VALUE')
          nextTitle = t.title
          continue
        }
        const v = checkValue({ ...def.fields[name], kind }, rawArgs[name], isMember)
        if (v !== null && typeof v === 'object') return bad(`${name}: ${v.error}`, 'BAD_VALUE')
        if (kind === 'record' && outOfReach(member, v)) return bad(`${name}: ${OUT_OF_REACH}`, 'BAD_VALUE')
        args[name] = v
      }

      if (typeof args.assignee === 'string' && !canRead(member.companyId, args.assignee, row)) {
        return bad(ASSIGNEE_CANNOT_READ, 'ASSIGNEE_CANNOT_READ')
      }
      // 確かめる人 (set_reviewer, request_review): never someone whose turn would be a record they cannot open.
      if (typeof args.reviewer === 'string' && !canRead(member.companyId, args.reviewer, row)) {
        return bad(REVIEWER_CANNOT_READ, 'REVIEWER_CANNOT_READ')
      }
      // A まとまり's 責任者 (責任者を替える): never someone who cannot open what they are responsible for.
      if (implementsInterface(def, 'bundle') && typeof args.owner === 'string' && !canRead(member.companyId, args.owner, row)) {
        return bad(OWNER_CANNOT_READ, 'OWNER_CANNOT_READ')
      }

      // Record links the action sets (`links` in its definition): readable live records of the link's type or interface.
      const linkChanges: Array<{ name: string; targets: string[] }> = []
      if (b.links !== undefined && b.links !== null) {
        if (typeof b.links !== 'object' || Array.isArray(b.links)) return bad('links must be an object')
        const types = currentTypes(records)
        for (const [name, value] of Object.entries(b.links as Record<string, unknown>)) {
          if (!(action.links ?? []).includes(name)) return bad(`This action does not set the link ${name}`, 'BAD_LINK')
          const l = def.links[name]
          const targets = value === null ? [] : Array.isArray(value) ? value : [value]
          if (l.cardinality === 'one' && targets.length > 1) return bad(`${name}: one record`, 'BAD_LINK')
          if (targets.length > MAX_LINK_TARGETS || !targets.every(t => typeof t === 'string' && RECORD_ID_RE.test(t))) return bad(`${name}: record ids`, 'BAD_LINK')
          const ids = [...new Set(targets as string[])]
          const fit = new Set(records.byIds(ids)
            .filter(r => (l.targetIsInterface ? implementsInterface(types.get(r.type)?.definition, l.target) : r.type === l.target) && reader.record(r))
            .map(r => r.id))
          if (ids.some(t => !fit.has(t))) {
            // One answer for another type, an unreadable record, another company's and a missing id.
            const label = l.targetIsInterface ? (interfaceDef(l.target)?.label ?? l.target) : (types.get(l.target)?.definition.label ?? l.target)
            return refuse('bad-request', `つながり「${l.label}」には、あなたが見られる「${label}」の記録だけをつなげます`, { code: 'BAD_LINK', link: name })
          }
          // A record never seen by more people than the parent it follows (`place_follows`; records.md "Following the
          // parent's 見える範囲", a task's まとまり: set_bundle): the action only links; narrowing is the person's, on the
          // card (record-links' `narrow`).
          if (name === followLinkName(def) && ids.length > 0) {
            const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
            const wider = records.byIds(ids).some(t => !placeWithin(member.companyId, scopes, id => deps.roleOf(member.companyId, id), row, t))
            // …nor to one whose type names its own readers, unless they are the same roles (as every other way to link).
            if (wider || linksNeedAudience(records, def, ids.map(targetId => ({ name, targetId })), row)) {
              const r = followWords(row.type, WIDER_THAN_BUNDLE)
              return bad(r.error, r.code)
            }
          }
          linkChanges.push({ name, targets: ids })
        }
      }
      if (action.to === null && Object.keys(action.args).length === 0 && linkChanges.length === 0) return bad('links: the records to link', 'LINKS_REQUIRED')
      if (givesNothing(action, rawArgs) && linkChanges.length === 0) return bad(NOTHING_GIVEN.error, NOTHING_GIVEN.code)

      // Attached files (0.18-1): the versions handed over, checked to exist.
      const attachments: LedgerAttachment[] = []
      if (b.attachments !== undefined) {
        if (!Array.isArray(b.attachments) || b.attachments.length > 20) return bad('attachments: up to 20')
        if (action.attach.length === 0) return bad('This action attaches no files')
        const noFolder = fileLinksUnavailable(deps.hasCompanyFolder, member.companyId)
        const linked = records.linksFrom([row.id]).filter(l => l.targetPath !== null && action.attach.includes(l.name))
        for (const a of b.attachments as Array<Record<string, unknown>>) {
          // A Drive file the record links (any company, owner decision 2026-11-13), at the revision and
          // fingerprint kept when it was linked; a file of one PC never (records.md "Drive and PC file links").
          if (a?.target !== undefined) {
            const t = a.target as Record<string, unknown> | null
            if (t?.kind === 'local') return bad(LOCAL_FILE_NOT_SHARED.error, LOCAL_FILE_NOT_SHARED.code)
            const target = t?.kind === 'drive' ? driveLinkTarget(t.fileId) : null
            const link = target ? linked.find(l => l.name === a.link && l.targetPath === target) : undefined
            if (!link) return bad('attachments: { link, target: { kind: drive, fileId } } of Drive files this record links', 'BAD_ATTACHMENT')
            if (!link.drive?.revisionId || !link.drive.sha256) return bad(DRIVE_VERSION_NOT_FIXED.error, DRIVE_VERSION_NOT_FIXED.code)
            // The version as it is now, read with the member's own permission the way an OK will read it (a Google document
            // put as HTML is fingerprinted by its text export then, never by the bytes uploaded); else the link's facts.
            const now = await deps.handedFiles?.driveNow(member, t!.fileId as string)
            const fixed = now?.kind === 'opened' && now.revisionId && now.sha256 ? { revisionId: now.revisionId, sha256: now.sha256 } : { revisionId: link.drive.revisionId, sha256: link.drive.sha256 }
            attachments.push({ link: link.name, kind: 'drive', fileId: t!.fileId as string, ...fixed })
            continue
          }
          if (noFolder) return noFolder
          const link = linked.find(l => l.name === a?.link && l.targetPath === (typeof a?.path === 'string' ? fileLinkPath(a.path) : null))
          if (!link || typeof a.commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(a.commit)) return bad('attachments: { link, path, commit } of files this record links', 'BAD_ATTACHMENT')
          const path = link.targetPath as string
          const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
          // The version handed over is shown to every reader of the record: never a file inside a private
          // folder from a record outside it (a link stored before that rule), one answer with an unreadable file.
          if (!evidenceToWrite(reader, scopes, records, row).file(path)) return bad('attachments: { link, path, commit } of files this record links', 'BAD_ATTACHMENT')
          const place = filePlace(scopes)(path)
          if (!await deps.files.fileAtCommit(member.companyId, place.repo, place.path, a.commit)) {
            return conflict('添えたファイルの版がサーバーにありません。同期してからもう一度お試しください', 'ATTACHMENT_NOT_SYNCED')
          }
          // Its blob beside the commit: what an OK of this hand-over compares (reviewed-files.ts).
          attachments.push(await withBlob(deps.handedFiles, member.companyId, { link: link.name, path, commit: a.commit }, place))
        }
      }

      // The OK of 「見てもらう」 (reviewed-files.ts): every file handed over still the version handed over, the approver able
      // to open it; those versions copied into the OK's entry. Asked right before the write (after every other await).
      const handed = handedFilesOf(row.type, actionName, def, current.state, () => records.ledger(row.id))
      const checksFiles = handed !== null && handed.length > 0
      if (checksFiles) {
        // The OK names exactly the versions checked: files of its own beside them would read as checked too.
        if (attachments.length > 0) return bad('この OK には、見てもらったファイルの版が付きます。ほかのファイルは添えられません', 'ATTACHMENTS_WITH_REVIEWED_OK')
        const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
        const evidence = evidenceToWrite(reader, scopes, records, row)
        // A company file the approver does not read now (a private folder they are not in, someone's own .personal/) is one
        // they could not have looked at.
        const reads = (path: string) => !isOwnOnlyLinkTarget(path) && evidence.file(path)
        const reviewed = await checkReviewedFiles(deps.handedFiles, member, handed, filePlace(scopes), reads)
        if (!reviewed.ok) return reviewed
        attachments.push(...okAttachments(reviewed.value))
      }

      // Decision fields (§13.2 案 Y): only on actions marked as decisions.
      let decision: LedgerDecision | null = null
      if (b.decision !== undefined && b.decision !== null) {
        if (!action.decision) return bad('This action is not a decision')
        const d = b.decision as Record<string, unknown>
        // A file only on one member's PC is never what a decision rests on: nobody else could check it.
        if (Array.isArray(d.materials) && d.materials.some(m => (m as Record<string, unknown> | null)?.kind === 'local')) {
          return bad(LOCAL_FILE_NOT_SHARED.error, LOCAL_FILE_NOT_SHARED.code)
        }
        const materials = parseMaterials(d.materials)
        if (typeof materials === 'string') return bad(materials)
        const linksNow = materials.some(m => m.kind === 'drive') ? records.linksFrom([row.id]) : []
        // Materials are shown to every reader of the record (経緯): the link rule applies (records.md "Evidence").
        const evidence = evidenceToWrite(reader, companyData.forCompany(member.companyId).scopes.listWithRules(), records, row)
        for (const m of materials) {
          if (m.kind === 'record') {
            const r = evidence.record(m.id) ? records.byIds([m.id])[0] : undefined
            const v = r ? (records.states([r.id])[0]?.version ?? 0) : 0
            if (!r || m.version > v) return bad(RECORD_MATERIAL_REFUSED, 'BAD_MATERIAL')
          } else if (m.kind === 'drive') {
            // A Drive file the record links (any company, owner decision 2026-11-13), fixed at the
            // revision and fingerprint kept when it was linked.
            const link = linksNow.find(l => l.targetPath !== null && l.targetPath === driveLinkTarget(m.fileId))
            if (!link) return bad('materials: a Drive file this record links', 'BAD_MATERIAL')
            if (!link.drive?.revisionId || !link.drive.sha256) return bad(DRIVE_VERSION_NOT_FIXED.error, DRIVE_VERSION_NOT_FIXED.code)
            m.revisionId = link.drive.revisionId
            m.sha256 = link.drive.sha256
          } else {
            const noFolder = fileLinksUnavailable(deps.hasCompanyFolder, member.companyId)
            if (noFolder) return noFolder
            // A file the member cannot read and one inside a private folder for a record outside it: one answer, no place named.
            if (!evidence.file(m.path)) return bad(MATERIAL_NOT_USABLE.error, MATERIAL_NOT_USABLE.code)
          }
        }
        const precedents = d.precedents === undefined ? [] : d.precedents
        if (!Array.isArray(precedents) || precedents.length > 20 || !precedents.every(p => typeof p === 'string' && REF_RE.test(p))) return bad('precedents: up to 20 `<record id>@<version>`')
        if (d.supersedes !== undefined && d.supersedes !== null && (typeof d.supersedes !== 'string' || !REF_RE.test(d.supersedes))) return bad('supersedes: `<record id>@<version>`')
        // Precedents and the decision replaced are records named in 経緯 too: the same rule as record materials,
        // the same answer for a missing, unreadable or unreachable one (records.md "Evidence").
        if ([...precedents as string[], ...(typeof d.supersedes === 'string' ? [d.supersedes] : [])].some(p => !evidence.record(refId(p)))) {
          return bad(RECORD_MATERIAL_REFUSED, 'BAD_MATERIAL')
        }
        if (d.policyVersion !== undefined && d.policyVersion !== null && (typeof d.policyVersion !== 'string' || d.policyVersion.length > 100)) return bad('policyVersion: up to 100 characters')
        decision = {
          reason: note, materials, policyVersion: (d.policyVersion as string | undefined) ?? null,
          precedents: precedents as string[], supersedes: (d.supersedes as string | undefined) ?? null,
        }
      }

      // The new values: the target state, the arguments copied into their fields, hand_to into next_actor.
      const nextFields: Record<string, LedgerValue> = { ...current.fields, ...args }
      if (action.handTo && implementsInterface(def, 'work')) {
        nextFields.next_actor = nextFields[action.handTo] ?? null
        // The other way a record reaches another member, with no person argument to see above: `hand_to` a field that holds
        // someone else. At the member's request too, it is their own press (`ai_on_request` says who may ask, not whose turn
        // comes next). An action whose `who` lists `ai` stays the type's own decision (用意ができた → its 担当).
        if (askedTurn && nextFields.next_actor !== null && nextFields.next_actor !== member.userId) {
          return refuse('forbidden', AI_HANDS_BY_CARD.error, { code: AI_HANDS_BY_CARD.code })
        }
      }
      let nextState = action.to ?? current.state
      // Acceptance (records.md "Acceptance"): a new assignee — or the AI handing work over — may
      // leave it 引き受け待ち; the assignee acting (「引き受ける」) accepts. A correction of words (件名・目的を直す,
      // `isCorrection`) is no part of it, whoever runs it (owner decision 2026-11-28): the state, `accepted_by` and
      // `next_actor` stay as they are, so nobody is told 「引き受けました」. Nor is an action the company added to a core type.
      const correction = isCorrection(asGiven(action, rawArgs))
      const acceptance = correction || companyAdded ? null : acceptanceOf(row.type)
      if (acceptance) {
        const originChange = linkChanges.find(l => l.name === acceptance.origin)
        nextState = applyAcceptance(deps, {
          companyId: member.companyId, type: row.type, typeVersion: row.typeVersion ?? 0, personal: row.personalOwner !== null,
          state: nextState, fromState: current.state, fields: nextFields,
          assigneeChanged: typeof args.assignee === 'string' && args.assignee !== (current.fields.assignee ?? null),
          memberId: member.userId, actorKind: actor.kind, onBehalfOf,
          // The member's own AI at their request moving the state (引き受ける, 完了) acts as them.
          askedByMember: askedTurn !== null && action.to !== null,
          originIds: originChange ? originChange.targets : records.linksFrom([row.id]).filter(l => l.name === acceptance.origin && l.targetId !== null).map(l => l.targetId as string),
          records,
        })
      }
      // An OK statement belongs to the state change it was given for: written by that action,
      // cleared by any other state change (a reopen) so it never vouches for a later one.
      if (okStatement) {
        nextFields[OK_FIELDS.by] = okStatement.by
        nextFields[OK_FIELDS.note] = okStatement.note
      } else if (nextState !== current.state && Object.values(def.actions).some(a => a.okFrom)) {
        for (const f of Object.values(OK_FIELDS)) if ((nextFields[f] ?? null) !== null) nextFields[f] = null
      }
      // What a site showed was of the number and the page the record had.
      for (const f of seenOfAnother(def.fields, current.fields, nextFields)) if ((nextFields[f] ?? null) !== null) nextFields[f] = null
      const changes: LedgerChange[] = []
      if (nextState !== current.state) changes.push({ field: 'state', before: current.state, after: nextState })
      const retitled = nextTitle !== null && nextTitle !== row.title
      if (retitled) changes.push({ field: RECORD_TITLE_CHANGE, before: row.title, after: nextTitle })
      for (const [field, after] of Object.entries(nextFields)) {
        const before = current.fields[field] ?? null
        if (before !== after) changes.push({ field, before, after })
      }
      let nextLinks: RecordLinkRow[] | null = null
      if (linkChanges.length > 0) {
        const currentLinks = records.linksFrom([row.id])
        nextLinks = currentLinks
        for (const lc of linkChanges) {
          const target = def.links[lc.name].target
          const before = linkLedgerValue(target, currentLinks.filter(x => x.name === lc.name))
          nextLinks = withLinkTargets(row.id, nextLinks, lc.name, target, lc.targets, member.userId)
          const after = linkLedgerValue(target, nextLinks.filter(x => x.name === lc.name))
          if (before !== after) changes.push({ field: `links.${lc.name}`, before, after })
        }
      }
      const at = clock.now()
      const entry: LedgerEntry = {
        recordId: row.id, version: current.version + 1, action: actionName, fromState: current.state, toState: nextState,
        actorId: member.userId, actorKind: actor.kind, actorSource: actor.source ?? null, at, note, changes, attachments,
        decision, isDecision: action.decision, typeVersion: row.typeVersion, reversesVersion: null, ...provenance(actor),
        ...(onBehalfOf ? { onBehalfOf } : {}),
        ...(call.from === 'plugin' && actor.via ? { via: { plugin: actor.via.plugin, version: actor.via.version } } : {}),
        ...(askedTurn || (actor.kind === 'ai' && actor.afterPress) ? { askedBy: member.userId } : {}),
        ...(actor.kind === 'human' && actor.siteRunId ? { siteRunId: actor.siteRunId } : {}),
      }
      // A change that takes the member out of who reads it (the type's audience by its fields): asked once, by them only
      // (an approved request's write was asked when it was requested, and is not asked again). The row was read through
      // `reader.record` above; the write moves only the type's audience, so that part alone is asked again.
      if (row.typeAudience != null && !approved) {
        if (!inAudience({ subjects: withFieldValues(row.typeAudience, nextFields) }, member)) {
          const fed = row.typeAudience.filter(s => s.type === 'field' && current.fields[s.id] !== nextFields[s.id]).map(s => def.fields[s.id]?.label ?? s.id)
          const labels = fed.join('・') || '見られる人'
          if (actor.kind === 'ai') return refuse('conflict', WOULD_LOSE_SIGHT.ai(labels), { code: WOULD_LOSE_SIGHT.code })
          if (b.loseSight !== true) return refuse('conflict', WOULD_LOSE_SIGHT.error(labels), { code: WOULD_LOSE_SIGHT.code })
        }
      }
      // Duty 3: state and ledger together, only if nobody changed the record since `expectedVersion`.
      const expected = b.expectedVersion as number
      if (expected !== current.version) return conflict(VERSION_CONFLICT_TEXT, 'VERSION_CONFLICT', { version: current.version })
      // A correction that changes nothing (the same 件名, the same 目的): no entry, no new version, not one of the turn's.
      if (correction && changes.length === 0) {
        const unchanged = { record: summaryOf(records, row.id, reader), entry: null }
        return ok({ unchanged, planned: null, write: () => true, finish: async () => unchanged })
      }
      /** The member as they are now (their role and reader read again): null when they no longer read the record. */
      const readsNow = () => {
        const role = deps.roleOf(member.companyId, member.userId)
        const now = role === null ? null : open({ ...member, role })
        const rowNow = now?.records.byIds([row.id])[0]
        return now && rowNow && rowNow.removedAt === null && now.reader.record(rowNow) ? now : null
      }
      // 「OK を省く」: a waiver in force lets the write skip a rule's OK (judged in the write itself; `planned` asks the same).
      const waivers = ctx.companyData.forCompany(member.companyId).okWaivers
      const waiverFor = okWaiverFor(ctx, records, waivers, member.companyId, row, nextState !== current.state)
      const writing = { recordId: row.id, words: wordsIn(def, entry), type: def, action }
      return ok({
        unchanged: null,
        planned: (() => {
          const roleLabel = (r: string) => ctx.roles()?.labelOnType(member.companyId, row.type, r) ?? null
          // An OK a waiver lets this write skip is not asked (records.ok_needed answers without it; the write goes through).
          const okNeeded = okNeededBy(def, current.fields, nextFields).filter(o => !waiverFor?.(o.rule, o.by, nextFields))
            .map(o => ({ ...o, label: okByLabel(o.by, roleLabel), say: def.rules?.[o.rule]?.say ?? '' }))
          return {
            type: row.type, version: current.version, typeVersion: row.typeVersion ?? null, onBehalfOf, before: current.fields, after: nextFields, changes, okNeeded,
            waits: attachments.length > 0 || checksFiles || decision !== null || okStatement !== null,
            // The OKs asked count as given and the waived ones as skipped: what remains is what the write breaks besides.
            rest: () => rulesRefusal(records, { type: row.type, before: current.fields, after: nextFields, by: actor, gives: f => Object.prototype.hasOwnProperty.call(action.args, f),
              roleLabel, okGiven: new Set(okNeeded.map(o => o.rule)), waiverFor, recordId: row.id, readable: readsRecord(records, reader) }),
          }
        })(),
        write: () => {
          // The run's fence again, after the awaits above (attached files): a stop or a re-claim meanwhile writes nothing.
          const fenced = runFenceRefusal(deps, member, actor, writing)
          if (fenced) return fenced
          // The AI's token too, a consultation's included (authorization review follow-up round 3, Codex round 1).
          if (actorGone(actor)) return credentialGone()
          // After the OK's file checks (seconds with Google): still a member who reads the record, else nothing is written.
          if (checksFiles && !readsNow()) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
          // The member's setting again, after those awaits: turned off meanwhile, nothing is written.
          if (askedNeedsSetting && deps.aiAskedOn?.(member.companyId, member.userId) !== true) return refuse('forbidden', AI_ASKED_REFUSALS.off.error, { code: AI_ASKED_REFUSALS.off.code })
          // An approved OK request's write needs no second `who` here: `approveAction` reads the requester's role and calls
          // `act`, and `prepare` decides `who` with it, with no await between that and this write (an OK request has no
          // files to fetch: `waits` refuses it), so nothing can change in between (ok-requests.test.ts).
          const judged = rulesJudged(records, { type: row.type, before: current.fields, after: nextFields, by: actor, gives: f => Object.prototype.hasOwnProperty.call(action.args, f), roleLabel: r => ctx.roles()?.labelOnType(member.companyId, row.type, r) ?? null,
            okGiven: approved?.okGiven,
            writerOks: writerOk(ctx, member, actor, onBehalfOf, { type: row.type, id: row.id, place: row.path ?? row.folder ?? '', askers: () => askersOf(() => records.ledger(row.id), { after: nextFields, moves: nextState !== current.state, askedBy: [] }) }), waiverFor, recordId: row.id, readable: readsRecord(records, reader) })
          if (judged.refusal) return judged.refusal
          if (!records.writeState({ recordId: row.id, state: nextState, fields: JSON.stringify(nextFields), version: entry.version, updatedAt: at }, expected)) return false
          // One of the turn's `AI_ASKED_PER_TURN`, taken with the write (a write refused gives it back).
          if (askedTurn && !records.takeAskedAction(member.userId, askedTurn.tokenId, AI_ASKED_PER_TURN)) throw new AskedLimitReached()
          if (nextLinks) records.replaceLinks(row.id, nextLinks)
          if (retitled) writeTitle(records, row.id, nextTitle as string, at)
          records.appendLedger(entry)
          // The OKs a waiver let it skip, with the write (its version): the giver's daily count and what they are told.
          recordWaiverUses(waivers, { type: row.type, recordId: row.id, version: entry.version, at }, judged.skipped)
          return true
        },
        finish: async () => {
          // Duty 4: tell whom the action names (and whose turn it now is).
          // Into a proposal (案): nobody's turn, so only whom the action names.
          const intoProposal = nextState !== null && (def.proposalStates ?? []).includes(nextState)
          // An AI moving it into the AI's own turn: its assignee hears the AI started (`ai_started`, the notices decide).
          const aiStarts = actor.kind === 'ai' && startsAiTurn(def, current.state, nextState)
          tell(member, [...action.notify.map(n => nextFields[n]), ...(intoProposal || companyAdded ? [] : [nextFields.next_actor]), ...(aiStarts ? [nextFields.assignee] : [])], { type: row.type, entry, fields: nextFields })
          try { deps.afterAct?.(member.companyId, { type: row.type, entry, fields: nextFields }) } catch { /* the follow-up is the service's; the action stands */ }
          // Duty 5: the milestone line.
          if (action.historyLine) historyLine(member, row, action.label, actor, note, at)
          // A lane's reaction to the action (plan C5), after it was written.
          await ctx.afterAction(member, actor, { recordId: row.id, type: row.type, action: actionName, toState: nextState })
          // The answer is read for the member as they are now, after those awaits (second authorization review, Codex
          // round 1): their role and the reader again; the record no longer theirs to read → null (`goneAfterWrite`).
          const now = readsNow()
          if (!now) return null
          // The answer's entry as this member may see it: a changed link's other targets they do not read now left
          // out (records.md "Links in 経緯 and versions"; what was written is unchanged).
          // A source's value in the entry by the source's readers now, as 経緯 shows it (source-fields.ts; Codex round 2).
          const sources = sourceFieldsView(now.records, now.reader)
          if (!nextLinks) return { record: summaryOf(now.records, row.id, now.reader), entry: sources.entry(row, entry) }
          const shown = linksShown(member.userId, row, [entry], nextLinks, now.reader, now.records)
          return { record: summaryOf(now.records, row.id, now.reader), entry: sources.entry(row, scrubLedger([entry], shown)[0] ?? { ...entry, changes: [] }) }
        },
      })
  }
}
