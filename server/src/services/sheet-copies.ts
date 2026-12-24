/**
 * Copying a record into ACB's own tab of a company spreadsheet (表への写し; design 「係数表のセルを書く op」 12/22 §9,
 * owner decisions 12/23). A person's sheet (係数表) refers to that tab by formula; ACB never writes a person's tab.
 *
 * What always holds, and what guards it:
 * - **A cell holds only the record's current value** of a field the plugin declared (`sheets`): no value is taken from
 *   any caller — `copyRecord` takes a record id, never cells.
 * - **Only a record every member of the company reads now** is copied (not owner-only, members-only, in a private
 *   folder, with an audience or in a folder some cannot read): the file is opened more widely than such a record.
 *   Asked before anything is read outside and again right before the write leaves.
 *   One exception, off until an admin chooses it for that place (owner decision 12/24): a record narrowed only by the
 *   business's own viewers (見られる人) goes in too, while the approval is in force and the file is not open to the whole
 *   company (`mayBeIn`, the one rule). Who opens such a file is also looked at by every sweep (`watchOpeners`).
 * - **Only into a destination an admin approved**, for this declaration's shape; the file is asked who can open it
 *   on every copy (fresh): someone outside the company's domain, a link anyone can open, a group the admin did not
 *   see, or a list that cannot be read ends the approval with its reason (the admin approves again). This lowers the
 *   chance of a leak; it is no promise — the file's sharing can change after the check.
 * - **Only ACB's own tab, found by its own id**, whose header row is ACB's; each row found by the record's id (two
 *   rows of one record → refused). One write per copy, all cells in one call.
 * - **One open copy per destination and record** (DB index); a write whose answer was lost stays `unknown` and
 *   blocks the next copy of that record until a person checks — never re-sent blindly. In this process, copies into
 *   one destination run one at a time.
 * - **With the actor's own Google permission** (a person, or the owner of an AI's run), through the one Google client;
 *   an AI's copy stops with its member's emergency stop (the sheet cells ask it, before each call and right before the write).
 *
 * The control record (控え) is `sheet_copies`: the cells sent live only there, never in a log.
 *
 * When it runs (`follow`, after every ledger entry; owner decisions 12/23): a change made by a person (their own press,
 * or a plugin's screen they used) or by an AI (in a consultation, or a run under its owner's authority) is copied right
 * after, as that actor — a correction and its undo included, so the tab is always the record's current values and no
 * operation reverts the tab by itself. A change seen outside (an import) or made by the server's clock is not copied:
 * the tab keeps the last copy, and the next person's or AI's change brings it up to date.
 */
import type { TypeDefinition } from '../../shared/core/record-types'
import { SHEET_KEY_HEADER, SHEET_TEXT_MAX, SHEET_TITLE_HEADER, sheetCell, sheetColumns, sheetShape, type PluginSheet, type SheetCell } from '../../shared/core/plugin-sheets-declaration'
import type { Clock, IdGenerator } from '../ports/clock'
import { VAULT_UNAVAILABLE } from '../ports/secret-cipher'
import type { CompanyDataSource } from '../ports/company-data'
import { MAX_SHEET_TAB_ID, type SheetCallFailure, type SheetCaller, type SheetCells, type SheetValue } from '../ports/spreadsheet-cells'
import { SHEET_LEFT_COUNTED, type PluginSheetsView, type SheetDestinationView, type SheetOpenersView } from '../../shared/types/plugins'
import type { SheetCopyRepository, SheetCopyRow, SheetCopyState, SheetDestinationRow } from '../ports/sheet-copies'
import { logCode, logId, logInfo, logWarn } from '../lib/error-log'
import type { MembershipRepository } from '../ports/memberships'
import type { Role } from '../../shared/core/roles'
import { readsRecordNow, recordReaders } from './record-access'
import { mayHaveLeft, sendOutcomeOf } from '../../shared/core/send-outcome'
import { ledgerCause, type LedgerEntry } from '../../shared/core/record-ledger'

/**
 * Who the copy is for: a person's own change, or their AI's (its owner's permission; for a run, while the run is still
 * the one that made the change — `runAllowsCopy`).
 */
export type SheetCopyActor =
  | { kind: 'human'; userId: string }
  | { kind: 'ai'; userId: string; run: { id: string; generation: number } | null }

/**
 * A run's change may still be copied as it: the run is the member's, at the generation that made the change (not
 * re-claimed since), and either still held or finished (`done`) — its last change is copied too. A run given back,
 * waiting for a person or re-claimed is not. The AI emergency stop is asked by the sheet cells themselves.
 */
function runAllowsCopy(row: { userId: string; generation: number; state: string; claimExpiresAt: string | null } | null, userId: string, generation: number, nowMs: number): boolean {
  if (!row || row.userId !== userId || row.generation !== generation) return false
  return row.state === 'done' || (row.state === 'running' && row.claimExpiresAt !== null && Date.parse(row.claimExpiresAt) > nowMs)
}

/**
 * The actor a ledger entry's change is copied as, or null when it is not copied (outside or the server's clock): by
 * its cause (`ledgerCause`), never by what a caller says.
 */
export function sheetCopyActorOf(entry: Pick<LedgerEntry, 'actorKind' | 'actorId' | 'runId' | 'via'>, runGeneration: (runId: string) => number | null): SheetCopyActor | null {
  switch (ledgerCause(entry)) {
    case 'person':
    case 'plugin': return { kind: 'human', userId: entry.actorId }
    case 'ai': return { kind: 'ai', userId: entry.actorId, run: null }
    case 'run': {
      // Read right after the entry was written under the run's fence: the generation that made the change.
      const generation = runGeneration(entry.runId!)
      return generation === null ? null : { kind: 'ai', userId: entry.actorId, run: { id: entry.runId!, generation } }
    }
    default: return null
  }
}

/** A sheet as a plugin's package declares it. */
export interface PackageSheet {
  pluginId: string
  name: string
  sheet: PluginSheet
  /** The package's type: the sheet's shape and headings, which an approval is bound to. */
  def: TypeDefinition
}
/** One records are copied for now, in the company's words. */
export interface DeclaredSheet extends PackageSheet {
  /** The same type with the choices' words in force in the company now: what a cell says. */
  words: TypeDefinition
}

export interface SheetCopyDeps {
  companyData: CompanyDataSource
  cells: SheetCells
  clock: Clock
  ids: IdGenerator
  /** The sheets declared for records of `type` by the business plugin that owns it, while it is on (its own package). */
  sheetsFor(companyId: string, type: string): DeclaredSheet[]
  /** Every member of the company reads the record now (as their memberships are now). */
  everyoneReads(companyId: string, recordId: string): boolean
  /** Only the plugin's own viewers (見られる人) narrow the record: without them every member would read it now. */
  onlyViewersNarrow(companyId: string, pluginId: string, recordId: string): boolean
  /** The company chose who sees the plugin's records. */
  viewersChosen(companyId: string, pluginId: string): boolean
  /** The actor, as their membership is now, reads the record now. */
  actorReads(companyId: string, userId: string, recordId: string): boolean
  /** A live record as it is now (its type, title, server fields and version); null when removed or missing. */
  recordNow(companyId: string, recordId: string): { type: string; title: string; version: number; fields: Readonly<Record<string, unknown>> } | null
  /** An AI run as it is now (null: no such run): whose, its generation, its state and its lease (`runAllowsCopy`). */
  runNow(companyId: string, runId: string): { userId: string; generation: number; state: string; claimExpiresAt: string | null } | null
  /** The member keeps the company's destinations now (owner or admin): whose permission the sweep empties rows with. */
  keepsSheets(companyId: string, userId: string): boolean
  /** A business plugin installed in the company: its declared sheets and whether it is on; null when it is not installed. */
  pluginSheets(companyId: string, pluginId: string): { enabled: boolean; sheets: PackageSheet[] } | null
}

/** Records looked at per destination and sweep (from where the last sweep stopped), and cut-off or lost copies taken up at most (the rest the next time). */
export const SHEET_SWEEP_LIMITS = { looked: 2000, page: 200, resumed: 50 } as const
/** Rows emptied in one call (the tab read, one write for all of them, the tab read back), so many rows leave in seconds, not one call each. */
export const SHEET_EMPTY_BATCH = 200
/** How long the sweep waits before trying again a row it could not empty (an admin's press always tries). */
export const SHEET_SWEEP_RETRY_MS = 60 * 60_000
/**
 * How long between two looks at who opens a file that takes viewers-only records, and between two tries of what could not
 * be read or copied into it. Each look is one of the approver's Google calls of the day (`GOOGLE_RELAY_CAP`): every sweep
 * would take over half of them. A little under 15 minutes, so the third sweep of 5 minutes makes it (the screen says 15).
 */
export const SHEET_WATCH_MS = 14 * 60_000
/** Records copied in one call when an admin lets the viewers-only records in (one read of the tab, one of the openers, one write). */
export const SHEET_FILL_BATCH = 200
/** Rows an admin's press empties at most (the rest are said as left: press again). */
export const SHEET_PRESS_EMPTIES = 1000
/** A wanted copy older than this that is still not made was cut off by a stop: the sweep makes it. */
export const SHEET_RESUME_AFTER_MS = 2 * 60_000
/** A copy whose answer was lost is settled by reading its tab back this long after it left (it has landed or not by then). */
export const SHEET_SETTLE_AFTER_MS = 10 * 60_000
/** Lost answers read per sweep to find those due (the ones waiting an hour after a try are passed over). */
const SHEET_SETTLE_LOOKED = 500
/** Names tried for ACB's own tab, one after the other, when the file already uses them. */
const SHEET_TAB_NAMES_TRIED = 10
/** The cause of a copy made because an admin let the viewers-only records in, not because of a change. */
const FILL = 'fill'
/** The causes of a control record that only empties a row (the sweep's, an admin's press): never a copy of values. */
const EMPTYING: ReadonlySet<string> = new Set(['sweep', 'admin-empty'])
/** Open copies whose cells may have reached the file (a lost answer, or cut off mid-send): settled by reading back, not overwritten. */
/** A copy whose answer was lost: settled by reading its tab back. */
const LOST: ReadonlySet<SheetCopyState> = new Set<SheetCopyState>(['unknown'])
const MAY_HAVE_LANDED: ReadonlySet<SheetCopyState> = new Set<SheetCopyState>(['unknown', 'sending'])
/** How long a copy that left without a sure answer keeps its record looked at after its row was emptied (it may land late). */
export const SHEET_UNCERTAIN_WATCH_MS = 24 * 60 * 60_000

/** The relay's word for a day's calls used up (services/google-relay.ts). */
const OVER_CAP = 'over-cap'

/** The header of ACB's tab from the shape the admin approved (`sheetShape`), whatever the plugin declares now. */
function headerOfShape(shape: string): string[] | null {
  try {
    const s = JSON.parse(shape) as { fields?: unknown }
    if (!Array.isArray(s.fields)) return null
    return [SHEET_KEY_HEADER, SHEET_TITLE_HEADER, ...s.fields.map(f => (Array.isArray(f) ? String(f[1] ?? f[0]) : String(f)))]
  } catch { return null }
}

/** Why a copy was not made, or ended an approval: codes for the record's history and the admin's screen. */
export const SHEET_COPY_REASONS = [
  'shape-changed', 'plugin-off', 'narrow-record', 'not-readable', 'run-ended', 'waiting-check', 'superseded', 'value-too-long',
  'audience-outside', 'audience-link', 'audience-new-group', 'audience-unknown', 'audience-unreadable',
  'tab-gone', 'tab-changed', 'two-rows', 'changed-before-send', 'approval-ended',
  // The sweep's: the approving admin no longer keeps the destination; the record may be there again.
  'keeper-gone', 'reads-again',
  // A lost answer settled by reading the tab back: the cells were there, or were not.
  'landed', 'not-landed',
  // The day's calls of the member whose permission is used are used up.
  'over-cap',
  // An emptying read back: someone moved the rows meanwhile, or the tab could not be read.
  'row-moved', 'not-checked',
] as const
export type SheetCopyReason = typeof SHEET_COPY_REASONS[number]
/**
 * The reasons that end the admin's approval: the file, the tab or the declaration is no longer what was approved (the
 * admin sees why and approves again). A member who cannot read who opens the file (`audience-unreadable`) only stops
 * their own copy: it says nothing about the file.
 */
const ENDS_APPROVAL: readonly string[] = ['shape-changed', 'audience-outside', 'audience-link', 'audience-new-group', 'audience-unknown', 'tab-gone', 'tab-changed']

export interface SheetCopyResult {
  pluginId: string
  sheet: string
  state: SheetCopyState
  reason: string | null
}

/** The admin's approval as stored (`audience`): the groups they saw who can open the file. */
export function approvedGroupsOf(destination: Pick<SheetDestinationRow, 'audience'>): string[] {
  try {
    const v = JSON.parse(destination.audience) as { groups?: unknown }
    return Array.isArray(v.groups) ? v.groups.filter((g): g is string => typeof g === 'string') : []
  } catch { return [] }
}

const sameCell = (have: SheetValue | undefined, want: SheetCell) =>
  'number' in want ? have === want.number : (have === undefined ? '' : String(have)) === want.text
const sameRow = (have: readonly SheetValue[] | undefined, want: readonly SheetCell[]) =>
  !!have && want.every((c, i) => sameCell(have[i], c)) && have.slice(want.length).every(v => v === '' || v === undefined)
const blankRow = (row: readonly SheetValue[] | undefined) => !row || row.every(v => v === '' || v === undefined)

/** Someone who joins tomorrow: in no department, group or list (never a real user id). */
const NEWCOMER = '\u0000sheet-copy-newcomer'

/**
 * Who reads a record now, and the record as it is now, for `createSheetCopyService` (read fresh on every call, so the
 * checks right before a write see the memberships, places and lists of that moment).
 */
export function createSheetCopyReach(deps: {
  companyData: CompanyDataSource
  memberships: Pick<MembershipRepository, 'listByCompany'>
  roleOf(companyId: string, userId: string): Role | null
  /** The member as access.ts reads them now (null: not in the company). */
  memberOf(companyId: string, userId: string): Parameters<typeof readsRecordNow>[1] | null
}): Pick<SheetCopyDeps, 'recordNow' | 'everyoneReads' | 'onlyViewersNarrow' | 'viewersChosen' | 'actorReads'> {
  /** Every member reads the record, looked at as `narrowedBy` allows: with no audience of its own, or with that one set aside. */
  function allRead(companyId: string, recordId: string, narrowedBy: string | null): boolean {
    const handle = deps.companyData.forCompany(companyId)
    if (!handle.records.settings().enabled) return false
    const stored = handle.records.byIds([recordId])[0]
    if (!stored || stored.removedAt !== null || (stored.audience?.id ?? null) !== narrowedBy) return false
    const row = { ...stored, audience: null }
    // Never a record with a narrower place of its own, whoever is in the company now: owner-only, members-only or a
    // private folder (a list that holds everyone today does not hold who joins tomorrow).
    if (row.personalOwner !== null || row.members != null || row.scopeId !== null) return false
    const scopes = handle.scopes.listWithRules()
    const members = deps.memberships.listByCompany(companyId).map(m => ({ userId: m.user_id, role: m.role }))
    // Today's members and someone who joins tomorrow (a plain member of no department, group or list): a private
    // folder, or a folder whose rules name today's people or departments, does not let the newcomer in, even when
    // today's members are everyone. The type's own audience stays in the question (a field that names people narrows).
    const asked = [...members, { userId: NEWCOMER, role: 'member' as const }]
    return members.length > 0 && recordReaders(companyId, row, asked, scopes).length === asked.length
  }
  const viewersOf = (companyId: string, pluginId: string) => deps.companyData.forCompany(companyId).plugins.audience(pluginId)?.audienceId ?? null
  return {
    recordNow(companyId, recordId) {
      const records = deps.companyData.forCompany(companyId).records
      const row = records.find(recordId)
      const state = records.states([recordId])[0]
      if (!row || row.removedAt !== null || !state) return null
      let fields: Record<string, unknown> = {}
      try { fields = JSON.parse(state.fields) as Record<string, unknown> } catch { fields = {} }
      return { type: row.type, title: row.title, version: state.version, fields }
    },
    everyoneReads: (companyId, recordId) => allRead(companyId, recordId, null),
    onlyViewersNarrow(companyId, pluginId, recordId) {
      const viewers = viewersOf(companyId, pluginId)
      return viewers !== null && allRead(companyId, recordId, viewers)
    },
    viewersChosen: (companyId, pluginId) => viewersOf(companyId, pluginId) !== null,
    actorReads(companyId, userId, recordId) {
      const member = deps.memberOf(companyId, userId)
      return member !== null && readsRecordNow(deps.companyData.forCompany(companyId), member, recordId, deps.roleOf)
    },
  }
}

/** What the tab may start with: nothing yet, or ACB's own header. */
const freshTabOf = (rows: readonly (readonly SheetValue[])[]) => blankRow(rows[0]) && rows.length <= 1

/** What became of a record's row that was to be emptied. */
type Emptied = { state: SheetCopyState; reason: string | null }

export function createSheetCopyService(deps: SheetCopyDeps) {
  const { companyData, cells, clock, ids } = deps
  const runHolds = (companyId: string, userId: string, run: { id: string; generation: number }) =>
    runAllowsCopy(deps.runNow(companyId, run.id), userId, run.generation, clock.nowMs())
  /** One copy at a time per company, plugin and sheet (in this process; one live destination per sheet and per tab). */
  const chains = new Map<string, Promise<unknown>>()
  function serialised<T>(key: string, run: () => Promise<T>): Promise<T> {
    const before = chains.get(key) ?? Promise.resolve()
    const next = before.then(run, run)
    const tail = next.catch(() => undefined)
    chains.set(key, tail)
    void tail.then(() => { if (chains.get(key) === tail) chains.delete(key) })
    return next
  }

  /** The place takes the records only its business's viewers read now: still approved, and the newest choice says so. */
  const takesViewersOnly = (companyId: string, destination: SheetDestinationRow) => {
    const repo = companyData.forCompany(companyId).sheetCopies
    return repo.destination(destination.id)?.endedAt === null && repo.viewerChoice(destination.id)?.allowed === true
  }
  /** Whether a record may be in a place: every member reads it, or only the business's viewers do and an admin chose to let those in. */
  const mayBeIn = (companyId: string, destination: SheetDestinationRow, recordId: string) =>
    deps.everyoneReads(companyId, recordId) || (takesViewersOnly(companyId, destination) && deps.onlyViewersNarrow(companyId, destination.pluginId, recordId))

  /** The file is open to the whole company: the choice is taken back (the approval stays for the records every member reads). */
  function takeBack(companyId: string, destination: SheetDestinationRow): void {
    if (!takesViewersOnly(companyId, destination)) return
    companyData.forCompany(companyId).sheetCopies.addViewerChoice(destination.id, { allowed: false, by: 'acb', reason: 'company-wide', at: clock.now() })
    logWarn('sheet-copy', 'a place no longer takes viewers-only records', { company: logId(companyId), destination: logId(destination.id) })
  }
  /** End an approval as ACB, once, with why. */
  function endAsAcb(companyId: string, destination: SheetDestinationRow, reason: string): void {
    if (companyData.forCompany(companyId).sheetCopies.endDestination(destination.id, 'acb', reason, clock.now())) {
      logWarn('sheet-copy', 'approval ended', { company: logId(companyId), destination: logId(destination.id), reason: logCode(reason) })
    }
  }

  /** The record's row now: its version and cells (key, title, declared fields in the words in force), or null when it is gone. */
  function rowOf(companyId: string, recordId: string, d: Pick<DeclaredSheet, 'sheet' | 'words'>): { version: number; cells: SheetCell[] } | null {
    const r = deps.recordNow(companyId, recordId)
    return r ? { version: r.version, cells: [{ text: recordId }, { text: r.title }, ...d.sheet.fields.map(f => sheetCell(r.fields[f], d.words.fields[f]))] } : null
  }

  async function copyInto(companyId: string, recordId: string, actor: SheetCopyActor, cause: string, d: DeclaredSheet, version: number | null): Promise<SheetCopyResult | null> {
    const repo: SheetCopyRepository = companyData.forCompany(companyId).sheetCopies
    const destination = repo.liveDestination(d.pluginId, d.name)
    if (!destination) return null
    const out = (state: SheetCopyState, reason: string | null): SheetCopyResult => ({ pluginId: d.pluginId, sheet: d.name, state, reason })
    const caller: SheetCaller = { companyId, userId: actor.userId, ai: actor.kind === 'ai' }
    const now = () => clock.now()

    // Take the open copy, or start one. A lost write stays as it is until a person checks it. A pending copy left by
    // someone else (or another run) is settled, not taken over: the control record names who sent what.
    const runId = actor.kind === 'ai' ? actor.run?.id ?? null : null
    let copy: SheetCopyRow | null = repo.openCopy(destination.id, recordId)
    if (copy && copy.state !== 'pending') {
      if (copy.state === 'sending') repo.moveCopy(copy.id, 'sending', { state: 'unknown', reason: 'interrupted', settledAt: now() })
      return out('refused', 'waiting-check')
    }
    if (copy && (copy.actorKind !== actor.kind || copy.actorId !== actor.userId || copy.runId !== runId)) {
      repo.moveCopy(copy.id, 'pending', { state: 'refused', reason: 'superseded', settledAt: now() })
      copy = null
    }
    if (!copy) {
      copy = {
        id: ids.newId(), destinationId: destination.id, recordId, recordVersion: null, state: 'pending', reason: null, cause,
        actorKind: actor.kind, actorId: actor.userId, runId, rowNumber: null, written: null, createdAt: now(), settledAt: null,
      }
      if (!repo.insertCopy(copy)) return out('refused', 'waiting-check')
    }
    const id = copy.id
    /** The declaration as it is now: a copy waits in line and for the outside, and the company's words may change meanwhile. */
    const declaredNow = () => deps.sheetsFor(companyId, d.sheet.type).find(x => x.pluginId === d.pluginId && x.name === d.name)
    /** The record's row as it is now, in the words in force now. */
    const rowNow = () => { const x = declaredNow(); return x ? rowOf(companyId, recordId, x) : null }
    /** The record's row is still what was read (its version and every cell: the title and a choice's word change apart). */
    const sameAsNow = (want: { version: number; cells: SheetCell[] }) => {
      const fresh = rowNow()
      return !!fresh && fresh.version === want.version && JSON.stringify(fresh.cells) === JSON.stringify(want.cells)
    }
    const refuse = (reason: SheetCopyReason): SheetCopyResult => {
      repo.moveCopy(id, 'pending', { state: 'refused', reason, settledAt: now() })
      if (ENDS_APPROVAL.includes(reason)) endAsAcb(companyId, destination, reason)
      return out('refused', reason)
    }
    /** A call that did not go: a write that may have reached the sheet stays unknown (never re-sent); a read only failed. */
    const failed = (f: SheetCallFailure, from: SheetCopyState = 'pending', write = false): SheetCopyResult => {
      // Stopped while reading because the vault cannot be used now: still wanted, made by a later sweep (`resumePending`).
      if (from === 'pending' && f.kind === 'not-sent' && f.reason === VAULT_UNAVAILABLE) return out('pending', VAULT_UNAVAILABLE)
      const state: SheetCopyState = write && mayHaveLeft(sendOutcomeOf(f)) ? 'unknown' : f.kind === 'not-sent' ? 'refused' : 'failed'
      repo.moveCopy(id, from, { state, reason: f.reason.slice(0, 60), settledAt: now() })
      logInfo('sheet-copy', 'not written', { company: logId(companyId), destination: logId(destination.id), kind: logCode(f.kind), reason: logCode(f.reason.slice(0, 60)) })
      return out(state, f.reason.slice(0, 60))
    }
    /** What must hold for this copy, asked before reading outside and again right before the write leaves. */
    const holds = (): SheetCopyReason | null => {
      // The plugin is still on with this declaration (turned off or changed while the copy waited outside: not sent).
      const now = declaredNow()
      if (!now) return 'plugin-off'
      if (sheetShape(now.sheet, now.def) !== destination.shape || sheetShape(d.sheet, d.def) !== destination.shape) return 'shape-changed'
      if (!mayBeIn(companyId, destination, recordId)) return 'narrow-record'
      if (!deps.actorReads(companyId, actor.userId, recordId)) return 'not-readable'
      if (actor.kind === 'ai' && actor.run && !runHolds(companyId, actor.userId, actor.run)) return 'run-ended'
      return null
    }
    /** Empty the record's row (its id kept), or nothing to do when ACB wrote none. */
    const clearRow = async (rowAt: number | null): Promise<SheetCopyResult> => {
      if (rowAt === null) return refuse('narrow-record')
      const empty: SheetCell[] = [{ text: recordId }, ...sheetColumns(d.sheet, d.def).slice(1).map(() => ({ text: '' }))]
      if (!repo.moveCopy(id, 'pending', { state: 'sending', rowNumber: rowAt, written: JSON.stringify(empty) })) return out('refused', 'waiting-check')
      let lastCheck: SheetCopyReason | null = null
      const sent = await cells.writeCells(caller, destination.spreadsheetId, destination.tabId, [{ at: rowAt, cells: empty }], () => {
        lastCheck = repo.liveDestination(d.pluginId, d.name)?.id !== destination.id ? 'approval-ended' : null
        return lastCheck === null
      })
      if (!sent.ok) {
        if (sent.kind === 'not-sent' && lastCheck !== null) {
          repo.moveCopy(id, 'sending', { state: 'refused', reason: lastCheck, settledAt: now() })
          return out('refused', lastCheck)
        }
        return failed(sent, 'sending', true)
      }
      repo.moveCopy(id, 'sending', { state: 'applied', reason: 'cleared', settledAt: now() })
      return out('applied', 'cleared')
    }
    const first = holds()
    // A record that may not be in the place any more: its row, if ACB wrote one, is emptied (only its id stays) as the
    // person who narrowed it — nothing of it leaves, so no audience is asked.
    const clearing = first === 'narrow-record' && deps.actorReads(companyId, actor.userId, recordId)
      && !(actor.kind === 'ai' && actor.run && !runHolds(companyId, actor.userId, actor.run))
    if (first && !clearing) return refuse(first)

    const header = sheetColumns(d.sheet, d.def)
    const tab = await cells.readCells(caller, destination.spreadsheetId, destination.tabId, header.length)
    if (!tab.ok) return failed(tab)
    if (tab.rows === null) return refuse('tab-gone')
    const rows = tab.rows
    const headerCells: SheetCell[] = header.map(text => ({ text }))
    const freshTab = blankRow(rows[0]) && rows.length <= 1
    if (!freshTab && !sameRow(rows[0], headerCells)) return refuse('tab-changed')
    const at = rows.flatMap((r, i) => (i > 0 && r[0] === recordId ? [i] : []))
    if (at.length > 1) return refuse('two-rows')
    if (clearing) return clearRow(at[0] ?? null)

    const want = rowNow()
    // No row: the record is gone, or the plugin was turned off while the tab was read.
    if (!want) return refuse(declaredNow() ? 'not-readable' : 'plugin-off')
    // Only the change it follows: a later one (someone else's, or one seen outside) is not sent with this actor's permission.
    if (version !== null && want.version !== version) return refuse('superseded')
    if (want.cells.some(c => 'text' in c && c.text.length > SHEET_TEXT_MAX)) return refuse('value-too-long')
    // Who can open the file, asked on every copy (an unchanged one too: a file shared outside since ends the approval)
    // and last before the write, the closest to it an outside read can be; sharing changed after this is not seen —
    // stated, not promised.
    const audience = await cells.audience(caller, destination.spreadsheetId, approvedGroupsOf(destination))
    if (!audience.ok) return audience.kind === 'refused' ? refuse('audience-unreadable') : failed(audience)
    if (audience.verdict !== 'company') return refuse(`audience-${audience.verdict}` as SheetCopyReason)
    if (audience.companyWide) takeBack(companyId, destination)
    const again = holds()
    if (again) return refuse(again)
    if (!sameAsNow(want)) return refuse('changed-before-send')
    if (at.length === 1 && sameRow(rows[at[0]], want.cells)) {
      repo.moveCopy(id, 'pending', { state: 'unchanged', recordVersion: want.version, rowNumber: at[0], written: JSON.stringify(want.cells), settledAt: now() })
      return out('unchanged', null)
    }
    // The row is addressed by its place as read above: the spreadsheet has no conditional write. Someone sorting ACB's
    // tab in between could have it overwrite another record's row; the record's id is written with it, so that record
    // is then found twice and refused (`two-rows`), never guessed. Accepted: the tab is ACB's alone (protected by the
    // approval's screen), and every record in it may be seen by whoever opens it.
    const writes = [
      ...(freshTab ? [{ at: 0, cells: headerCells }] : []),
      { at: at.length === 1 ? at[0] : 'append' as const, cells: want.cells },
    ]
    if (!repo.moveCopy(id, 'pending', { state: 'sending', recordVersion: want.version, rowNumber: at.length === 1 ? at[0] : null, written: JSON.stringify(want.cells) })) {
      return out('refused', 'waiting-check')
    }
    let lastCheck: SheetCopyReason | null = null
    const sent = await cells.writeCells(caller, destination.spreadsheetId, destination.tabId, writes, () => {
      // Right before the call leaves (nothing awaited after this): the approval, the record and the actor as they are now.
      const live = repo.liveDestination(d.pluginId, d.name)
      lastCheck = live?.id !== destination.id ? 'approval-ended' : holds() ?? (sameAsNow(want) ? null : 'changed-before-send')
      return lastCheck === null
    })
    if (!sent.ok) {
      if (sent.kind === 'not-sent' && lastCheck !== null) {
        repo.moveCopy(id, 'sending', { state: 'refused', reason: lastCheck, settledAt: now() })
        return out('refused', lastCheck)
      }
      return failed(sent, 'sending', true)
    }
    repo.moveCopy(id, 'sending', { state: 'applied', settledAt: now() })
    return out('applied', null)
  }

  /**
   * Copy the record's current values into every approved destination of the sheets declared for its type, as `actor`
   * (their own Google permission). Never takes a value. With `version`, only while the record is still at it (the
   * change being followed). Answers each destination's outcome (no values).
   */
  async function copyRecord(input: { companyId: string; recordId: string; actor: SheetCopyActor; cause: string; version?: number }): Promise<SheetCopyResult[]> {
    const { companyId, recordId, actor, cause } = input
    if (!companyData.forCompany(companyId).sheetCopies.anyLive()) return []
    const row = deps.recordNow(companyId, recordId)
    if (!row) return []
    const results: SheetCopyResult[] = []
    for (const d of deps.sheetsFor(companyId, row.type)) {
      if (!companyData.forCompany(companyId).sheetCopies.liveDestination(d.pluginId, d.name)) continue
      const r = await serialised(`${companyId}\n${d.pluginId}\n${d.name}`, () => copyInto(companyId, recordId, actor, cause, d, input.version ?? null))
      if (r) results.push(r)
    }
    return results
  }

  /**
   * Write down a wanted copy of the change at `version` into each approved place of the record's sheets (`pending`). An
   * earlier change's copy not sent yet is settled (this change's copy carries the record now); one that may have reached
   * the file (`sending`, `unknown`) stays, and this change waits for it to be settled.
   */
  function wantCopy(companyId: string, recordId: string, actor: SheetCopyActor, cause: string, version: number): void {
    const repo = companyData.forCompany(companyId).sheetCopies
    const row = deps.recordNow(companyId, recordId)
    if (!row) return
    for (const d of deps.sheetsFor(companyId, row.type)) {
      const destination = repo.liveDestination(d.pluginId, d.name)
      if (!destination) continue
      const open = repo.openCopy(destination.id, recordId)
      if (open && (open.state !== 'pending' || !repo.moveCopy(open.id, 'pending', { state: 'refused', reason: 'superseded', settledAt: clock.now() }))) continue
      repo.insertCopy({
        id: ids.newId(), destinationId: destination.id, recordId, recordVersion: version, state: 'pending', reason: null, cause,
        actorKind: actor.kind, actorId: actor.userId, runId: actor.kind === 'ai' ? actor.run?.id ?? null : null,
        rowNumber: null, written: null, createdAt: clock.now(), settledAt: null,
      })
    }
  }

  /**
   * After a ledger entry is written (the record engine's `recordWritten`): copy the record as the entry's actor, at
   * that entry's version, or not at all (`sheetCopyActorOf`). Not awaited by the write; never throws into it. The wanted
   * copy is written down first (a `pending` control record per approved place, before anything is awaited), so a copy a
   * restart cut off is made by the next sweep (`resumePending`). One refused because a later change came first waits for
   * that change's own copy.
   */
  function follow(companyId: string, entry: Pick<LedgerEntry, 'recordId' | 'version' | 'action' | 'actorKind' | 'actorId' | 'runId' | 'via'>): void {
    try {
      if (!companyData.forCompany(companyId).sheetCopies.anyLive()) return
      const actor = sheetCopyActorOf(entry, runId => deps.runNow(companyId, runId)?.generation ?? null)
      if (!actor) return
      wantCopy(companyId, entry.recordId, actor, entry.action.slice(0, 60), entry.version)
      void copyRecord({ companyId, recordId: entry.recordId, actor, cause: entry.action.slice(0, 60), version: entry.version })
        .catch(err => logWarn('sheet-copy', 'a copy after a change failed', { company: logId(companyId), error: logCode(err instanceof Error ? err.name : 'error') }))
    } catch (err) {
      logWarn('sheet-copy', 'a copy after a change failed', { company: logId(companyId), error: logCode(err instanceof Error ? err.name : 'error') })
    }
  }

  /**
   * Where the record's newest version stands in each of the plugin's approved spreadsheets, read from the control records
   * alone (no call leaves): for the screen's 「係数表に未反映」 (owner decision 12/23 ①: an import's change is not copied;
   * the next change a person or their AI makes copies it). A row whose cells would read otherwise now (a choice's word
   * changed by a new version of the plugin or by the company, a title seen outside), or whose cells are not known, is
   * behind too: the next copy rewrites it. Nothing is said of a record that may not be in the sheet (`leftOutOf` says so),
   * and no value, row or copier is told.
   */
  function statusOf(companyId: string, pluginId: string, recordId: string): Array<{ label: string; status: SheetCopyStatus }> {
    const record = deps.recordNow(companyId, recordId)
    if (!record) return []
    const repo = companyData.forCompany(companyId).sheetCopies
    const sheets = deps.sheetsFor(companyId, record.type).filter(d => d.pluginId === pluginId)
    if (sheets.length === 0) return []
    const copies = repo.copiesOf(recordId, STATUS_COPIES_READ)
    return sheets.flatMap(d => {
      const destination = repo.liveDestination(d.pluginId, d.name)
      if (!destination || !mayBeIn(companyId, destination, recordId)) return []
      // The open copy is read for this sheet itself (at most one per record): never lost among other sheets' copies.
      const open = repo.openCopy(destination.id, recordId)
      const mine = copies.filter(c => c.destinationId === destination.id)
      const cellsNow = JSON.stringify(rowOf(companyId, recordId, d)?.cells)
      // Newest first. The version is the last settled copy's; what the row says is known from the newest one that kept its
      // cells (one that found the row already right did not, before 12/23), or that emptied it.
      const settled = mine.filter(c => c.state === 'applied' || c.state === 'unchanged' || c.state === 'checked')
      const says = settled.find(c => c.written !== null || c.reason === 'cleared')
      const upToDate = !!says && says.reason !== 'cleared' && says.written === cellsNow && (settled[0].recordVersion ?? -1) >= record.version
      const status: SheetCopyStatus = (open && STILL_OPEN[open.state]) ?? (upToDate ? 'copied' : 'behind')
      return [{ label: d.sheet.label, status }]
    })
  }

  /**
   * The labels of the plugin's approved spreadsheets the record is not copied into because only the business's viewers read it
   * and no admin let such records in: for the screen's 「係数表には写していません」. Told only to a reader of the record.
   */
  function leftOutOf(companyId: string, pluginId: string, recordId: string): string[] {
    const record = deps.recordNow(companyId, recordId)
    if (!record || !deps.onlyViewersNarrow(companyId, pluginId, recordId)) return []
    const repo = companyData.forCompany(companyId).sheetCopies
    return deps.sheetsFor(companyId, record.type).filter(d => d.pluginId === pluginId).flatMap(d => {
      const destination = repo.liveDestination(d.pluginId, d.name)
      return destination && !mayBeIn(companyId, destination, recordId) ? [d.sheet.label] : []
    })
  }

  /**
   * The labels of the plugin's approved spreadsheets that hold the record's `version`: a settled copy (written, or found
   * already right) of that version, with no emptied row after it, in a sheet that carries one of the changed `fields`. For 「3か所直しました
   * （顧客の台帳・係数表）」: a sheet whose copy is still on its way, failed, or behind is not named (only what is true).
   * Nothing of a sheet the record may not be in.
   */
  function writtenAt(companyId: string, pluginId: string, recordId: string, version: number, fields: readonly string[], everyoneReadsMemo: Map<string, boolean> = new Map()): string[] {
    const record = deps.recordNow(companyId, recordId)
    if (!record) return []
    // Only a sheet that carries a field this change touched: a copy that found its row already right is no write of it.
    const sheets = deps.sheetsFor(companyId, record.type).filter(d => d.pluginId === pluginId && d.sheet.fields.some(f => fields.includes(f)))
    if (sheets.length === 0) return []
    // One list asks whether every member reads a record once per record and version.
    const readsKey = `${recordId}\n${record.version}`
    let everyone = everyoneReadsMemo.get(readsKey)
    if (everyone === undefined) { everyone = deps.everyoneReads(companyId, recordId); everyoneReadsMemo.set(readsKey, everyone) }
    const repo = companyData.forCompany(companyId).sheetCopies
    const copies = repo.copiesOf(recordId, STATUS_COPIES_READ)
    return sheets.flatMap(d => {
      const destination = repo.liveDestination(d.pluginId, d.name)
      if (!destination || !(everyone || mayBeIn(companyId, destination, recordId))) return []
      // Newest first: a settled copy of this very version (a later person's copy is not this change's), and no row
      // emptying since (a row emptied and shown again does not count by what it held before).
      for (const c of copies) {
        if (c.destinationId !== destination.id || !(c.state === 'applied' || c.state === 'unchanged' || c.state === 'checked')) continue
        if (c.reason === 'cleared') return []
        if (c.recordVersion === version) return [d.sheet.label]
      }
      return []
    })
  }

  /** A record that must not be in the place's tab: gone, or not one that may be in it now. */
  const mustLeave = (companyId: string, destination: SheetDestinationRow, recordId: string) => !deps.recordNow(companyId, recordId) || !mayBeIn(companyId, destination, recordId)

  /** When each lost answer was last tried to be settled (copy id), in this process. */
  const settleTried = new Map<string, number>()
  /** When the sweep last tried a row around a copy waiting for a person (destination + record), in this process. */
  const heldTried = new Map<string, number>()
  /** The destination is still stored (approved or ended: its rows stay in the file either way, so it is still looked after). */
  const stillSwept = (repo: SheetCopyRepository, destination: SheetDestinationRow) => repo.destination(destination.id) !== null

  /**
   * Empty every row of these records in a destination's tab (their ids kept), all in one read, one write and one read back: for records
   * that went away or narrowed without a change of their own (a folder's readers, a role, a removal, a file opened wider),
   * in an approved place or one whose approval ended (its rows stay in the file). By the sweep as the admin who approved the
   * destination (`as` null), or by an admin's press with their own permission (never anyone else's). Nothing of a record is
   * sent, so no audience is asked; the header is the approved shape's, whatever the plugin says now. Only the rows found
   * under these ids are written, and only ACB's columns of them. A copy that may have reached the file (its answer lost, or
   * cut off mid-send) is left as it is for a person to settle: the row is emptied around it. Answers what became of each
   * record tried, as the tab read back says (none: not its turn, or it may be there again).
   */
  async function emptyRows(companyId: string, destination: SheetDestinationRow, recordIds: readonly string[], as: string | null): Promise<Map<string, Emptied>> {
    const repo = companyData.forCompany(companyId).sheetCopies
    const user = as ?? destination.approvedBy
    const done = new Map<string, Emptied>()
    if (!stillSwept(repo, destination)) return done
    const taken = recordIds.flatMap(recordId => {
      const t = takeToEmpty(companyId, repo, destination, recordId, as, done)
      return t ? [t] : []
    })
    if (taken.length === 0) return done
    const all = (state: SheetCopyState, reason: string) => { for (const t of taken) t.settle(state, reason); return done }
    if (!deps.keepsSheets(companyId, user)) return all('refused', 'keeper-gone')
    const header = headerOfShape(destination.shape)
    if (!header) return all('refused', 'shape-changed')
    const caller: SheetCaller = { companyId, userId: user, ai: false, upkeep: destination.id }
    const tab = await cells.readCells(caller, destination.spreadsheetId, destination.tabId, header.length)
    if (!tab.ok) return all(tab.kind === 'not-sent' ? 'refused' : 'failed', tab.reason.slice(0, 60))
    if (tab.rows === null) return all('refused', 'tab-gone')
    const rows = tab.rows
    if (!(blankRow(rows[0]) && rows.length <= 1) && !sameRow(rows[0], header.map(text => ({ text })))) return all('refused', 'tab-changed')
    const places = new Map<string, number[]>()
    rows.forEach((r, i) => { if (i > 0 && typeof r[0] === 'string' && r[0] !== '') places.set(r[0], [...places.get(r[0]) ?? [], i]) })
    let batch = taken.flatMap(t => {
      const at = places.get(t.recordId) ?? []
      const empty: SheetCell[] = [{ text: t.recordId }, ...header.slice(1).map(() => ({ text: '' }))]
      // Nothing of it in the tab: settled as emptied, so it is not looked for again.
      if (at.every(i => sameRow(rows[i], empty))) { t.settle('unchanged', 'cleared'); return [] }
      return t.start(at[0]!, JSON.stringify(empty)) ? [{ ...t, at, empty }] : []
    })
    while (batch.length > 0) {
      let stopped: SheetCopyReason | null = null
      const back = new Set<string>()
      const sent = await cells.writeCells(caller, destination.spreadsheetId, destination.tabId, batch.flatMap(t => t.at.map(i => ({ at: i, cells: t.empty }))), () => {
        stopped = !stillSwept(repo, destination) ? 'approval-ended' : !deps.keepsSheets(companyId, user) ? 'keeper-gone' : null
        if (stopped === null) for (const t of batch) if (!mustLeave(companyId, destination, t.recordId)) back.add(t.recordId)
        return stopped === null && back.size === 0
      })
      if (!sent.ok && sent.kind === 'not-sent' && stopped === null && back.size > 0) {
        // Some may be there again: those stay as they are, and the rest goes without them.
        for (const t of batch) if (back.has(t.recordId)) t.settle('refused', 'reads-again', 'sending')
        batch = batch.filter(t => !back.has(t.recordId))
        continue
      }
      if (sent.ok) {
        // Read back once: a row someone moved between the read and the write was not the one emptied. Only a record with no
        // row left holding anything is emptied; the others stay in the tab's list and go again at the next sweep.
        const after = await cells.readCells(caller, destination.spreadsheetId, destination.tabId, header.length)
        const seen = after.ok ? after.rows ?? [] : null
        for (const t of batch) {
          if (seen === null) t.settle('unknown', 'not-checked', 'sending')
          else if (seen.some((r, i) => i > 0 && r[0] === t.recordId && !sameRow(r, t.empty))) t.settle('failed', 'row-moved', 'sending')
          else t.settle('applied', 'cleared', 'sending')
        }
        break
      }
      const [state, reason]: [SheetCopyState, string] = sent.kind === 'not-sent' && stopped !== null ? ['refused', stopped]
        : [mayHaveLeft(sendOutcomeOf(sent)) ? 'unknown' : sent.kind === 'not-sent' ? 'refused' : 'failed', sent.reason.slice(0, 60)]
      for (const t of batch) t.settle(state, reason, 'sending')
      break
    }
    return done
  }

  /** One record's turn to be emptied: its control record written, how it starts to send and how it is settled; null when it is not tried now (or `done` says why). */
  function takeToEmpty(companyId: string, repo: SheetCopyRepository, destination: SheetDestinationRow, recordId: string, as: string | null, done: Map<string, Emptied>) {
    const user = as ?? destination.approvedBy
    if (!mustLeave(companyId, destination, recordId)) return null
    const now = () => clock.now()
    if (as === null) {
      // The sweep does not try again what is sure to fail the same way, so the control records do not grow every run:
      // the approver is still not an admin, or the last sweep's try failed less than an hour ago (an admin's press always tries).
      const last = repo.lastCopy(destination.id, recordId)
      if (last && last.cause === 'sweep' && (last.state === 'refused' || last.state === 'failed')) {
        if (last.reason === 'keeper-gone') {
          if (!deps.keepsSheets(companyId, user)) { done.set(recordId, { state: 'refused', reason: 'keeper-gone' }); return null }
        } else if (last.reason !== 'reads-again' && last.reason !== 'row-moved' && clock.nowMs() - Date.parse(last.createdAt) < SHEET_SWEEP_RETRY_MS) {
          done.set(recordId, { state: last.state, reason: last.reason })
          return null
        }
      }
    }
    const open = repo.openCopy(destination.id, recordId)
    // An emptying's own lost answer is safe to send again: settled, not held.
    const held = open && !EMPTYING.has(open.cause) && MAY_HAVE_LANDED.has(open.state) ? open : null
    const heldKey = `${destination.id}\n${recordId}`
    if (held) {
      // One a stopped process left mid-send is brought to a person, as a copy does (`interrupted`).
      if (held.state === 'sending') repo.moveCopy(held.id, 'sending', { state: 'unknown', reason: 'interrupted', settledAt: now() })
      // No control record is written around it, so the sweep's hourly wait is kept here.
      const tried = heldTried.get(heldKey)
      if (as === null && tried !== undefined && clock.nowMs() - tried < SHEET_SWEEP_RETRY_MS) return null
    }
    // A copy not sent yet is settled (nothing of it left); one that may have landed stays as it is.
    if (open && !held) repo.moveCopy(open.id, open.state, { state: 'refused', reason: 'superseded', settledAt: now() })
    const id = ids.newId()
    if (!held) {
      const copy: SheetCopyRow = {
        id, destinationId: destination.id, recordId, recordVersion: deps.recordNow(companyId, recordId)?.version ?? null, state: 'pending',
        reason: null, cause: as === null ? 'sweep' : 'admin-empty', actorKind: 'human', actorId: user, runId: null, rowNumber: null, written: null, createdAt: now(), settledAt: null,
      }
      if (!repo.insertCopy(copy)) return null
    }
    return {
      recordId,
      start: (rowNumber: number, written: string) => !!held || repo.moveCopy(id, 'pending', { state: 'sending', rowNumber, written }),
      settle(state: SheetCopyState, reason: string, from: SheetCopyState = 'pending') {
        if (!held) repo.moveCopy(id, from, { state, reason, settledAt: now() })
        else if (state === 'applied' || reason === 'row-moved') heldTried.delete(heldKey)
        else heldTried.set(heldKey, clock.nowMs())
        if (state !== 'applied' && !(state === 'unchanged' && reason === 'cleared')) logWarn('sheet-copy', 'a row to empty was not emptied', { company: logId(companyId), destination: logId(destination.id), reason: logCode(reason) })
        done.set(recordId, { state, reason })
      },
    }
  }

  /** Empty these records' rows a batch at a time, each batch in the destination's own line (a copy may go in between). */
  async function emptyAll(companyId: string, destination: SheetDestinationRow, recordIds: readonly string[], as: string | null): Promise<Map<string, Emptied>> {
    const done = new Map<string, Emptied>()
    for (let i = 0; i < recordIds.length; i += SHEET_EMPTY_BATCH) {
      const part = recordIds.slice(i, i + SHEET_EMPTY_BATCH)
      const r = await serialised(sheetKey(companyId, destination.pluginId, destination.sheet), () => emptyRows(companyId, destination, part, as))
      for (const [id, x] of r) done.set(id, x)
    }
    return done
  }

  /**
   * The records of a destination's tab that must leave, from `after`: up to `wanted` found, looking at most at `looked`
   * (the sweep's share per run; the admin's screen and press look through the whole tab).
   */
  async function leavingOf(companyId: string, destination: SheetDestinationRow, after: string, wanted: number, lookAt: number = SHEET_SWEEP_LIMITS.looked): Promise<{ leaving: string[]; next: string }> {
    const repo = companyData.forCompany(companyId).sheetCopies
    const uncertainSince = new Date(clock.nowMs() - SHEET_UNCERTAIN_WATCH_MS).toISOString()
    let looked = 0
    const leaving: string[] = []
    while (looked < lookAt && leaving.length < wanted) {
      const page = repo.recordsInTab(destination.id, after, SHEET_SWEEP_LIMITS.page, uncertainSince)
      for (const r of page) if (mustLeave(companyId, destination, r)) leaving.push(r)
      looked += page.length
      if (page.length < SHEET_SWEEP_LIMITS.page) return { leaving, next: '' }
      after = page[page.length - 1]!
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    return { leaving, next: after }
  }

  const sheetKey = (companyId: string, pluginId: string, sheet: string) => `${companyId}\n${pluginId}\n${sheet}`

  /**
   * Copies a stopped process, or the vault being out of reach, left not made (the change's `pending` control record stays): made
   * now into that place, as the person the record names, and only while the record is still at the change's version.
   * Checked again in the place's line (the copy may have been made meanwhile). Not made, and settled: an emptying the
   * stop cut off (the sweep finds the row again), an AI run's change (the run's turn at that time is not known), a place
   * no longer approved, a record changed since (that change wrote down its own copy).
   */
  async function resumePending(companyId: string): Promise<number> {
    const repo = companyData.forCompany(companyId).sheetCopies
    const before = new Date(clock.nowMs() - SHEET_RESUME_AFTER_MS).toISOString()
    let resumed = 0
    for (const stale of repo.stalePending(before, SHEET_SWEEP_LIMITS.resumed)) {
      const destination = repo.destination(stale.destinationId)
      const key = destination ? `${companyId}\n${destination.pluginId}\n${destination.sheet}` : `${companyId}\n${stale.destinationId}`
      try {
        const r = await serialised(key, async () => {
          const p = repo.openCopy(stale.destinationId, stale.recordId)
          if (!p || p.id !== stale.id || p.state !== 'pending') return null
          const drop = (reason: SheetCopyReason) => { repo.moveCopy(p.id, 'pending', { state: 'refused', reason, settledAt: clock.now() }); return null }
          if (EMPTYING.has(p.cause) || p.actorKind !== 'human') return drop(EMPTYING.has(p.cause) ? 'superseded' : 'run-ended')
          const row = deps.recordNow(companyId, p.recordId)
          // A record changed since is refused by `copyInto` (it copies only while the record is still at the version).
          if (!row || p.recordVersion === null) return drop('superseded')
          const live = destination && repo.liveDestination(destination.pluginId, destination.sheet)
          const d = live?.id === p.destinationId ? deps.sheetsFor(companyId, row.type).find(x => x.pluginId === live.pluginId && x.name === live.sheet) : undefined
          if (!d) return drop('approval-ended')
          return copyInto(companyId, p.recordId, { kind: 'human', userId: p.actorId }, p.cause, d, p.recordVersion)
        })
        if (r && r.state !== 'pending') resumed++
      } catch (error) {
        // One copy's failure never holds up the others.
        logWarn('sheet-copy', 'a copy left by a stop could not be made', { company: logId(companyId), error: logCode(error instanceof Error ? error.name : 'error') })
      }
    }
    return resumed
  }

  /**
   * Copies whose answer was lost, settled without anyone's press: the place's tab is read back as the admin who approved
   * it (nothing is sent) once the write has surely landed or not. Its row as written → `checked` / `landed`; otherwise
   * `failed` / `not-landed` (the record shows as not yet in the sheet, and its next change copies it). Its row stays
   * looked at by the sweep either way. A place whose approver is no longer an admin, a tab that changed or a read that
   * failed waits for the next sweep.
   */
  async function settleUnknown(companyId: string): Promise<number> {
    const repo = companyData.forCompany(companyId).sheetCopies
    const before = new Date(clock.nowMs() - SHEET_SETTLE_AFTER_MS).toISOString()
    let settled = 0
    // One that could not be settled (a changed tab, a failed read, an approver no longer an admin) waits an hour, so the
    // ones after it are reached and the approver's Google is not asked again every run.
    const due = repo.staleUnknown(before, SHEET_SETTLE_LOOKED).filter(c => {
      const tried = settleTried.get(c.id)
      return tried === undefined || clock.nowMs() - tried >= SHEET_SWEEP_RETRY_MS
    }).slice(0, SHEET_SWEEP_LIMITS.resumed)
    // One read of a tab per run, for all its lost answers: each has left at least `SHEET_SETTLE_AFTER_MS` before, and a
    // record with one open gets no other copy meanwhile.
    const tabs = new Map<string, Awaited<ReturnType<SheetCells['readCells']>>>()
    for (const lost of due) {
      settleTried.set(lost.id, clock.nowMs())
      const destination = repo.destination(lost.destinationId)
      if (!destination) continue
      const header = headerOfShape(destination.shape)
      try {
        const done = await serialised(sheetKey(companyId, destination.pluginId, destination.sheet), async () => {
          const open = repo.openCopy(lost.destinationId, lost.recordId)
          if (open?.id !== lost.id) return false
          // A send a stop cut off (in this line nothing else is sending): it joins the lost answers, settled from now on.
          if (open.state === 'sending') {
            repo.moveCopy(lost.id, 'sending', { state: 'unknown', reason: 'interrupted', settledAt: clock.now() })
            return false
          }
          if (!LOST.has(open.state) || !header || !deps.keepsSheets(companyId, destination.approvedBy)) return false
          const tab = tabs.get(destination.id) ?? await cells.readCells({ companyId, userId: destination.approvedBy, ai: false }, destination.spreadsheetId, destination.tabId, header.length)
          tabs.set(destination.id, tab)
          if (!tab.ok) return false
          // The tab is gone: nothing of the copy can be in it.
          if (tab.rows === null) return repo.moveCopy(lost.id, 'unknown', { state: 'failed', reason: 'not-landed', settledAt: clock.now() })
          // A blank tab (the header never landed either) or ACB's header; anything else someone changed is left alone.
          if (!(blankRow(tab.rows[0]) && tab.rows.length <= 1) && !sameRow(tab.rows[0], header.map(text => ({ text })))) return false
          const written = lost.written === null ? null : JSON.parse(lost.written) as SheetCell[]
          const rows = tab.rows.flatMap((r, i) => (i > 0 && r[0] === lost.recordId ? [r] : []))
          const landed = written !== null && rows.length > 0 && rows.every(r => sameRow(r, written))
          // A lost emptying that landed keeps the emptied mark: its row holds nothing of the record.
          const emptied = written !== null && written.slice(1).every(c => 'text' in c && c.text === '')
          return repo.moveCopy(lost.id, 'unknown', landed
            ? { state: 'checked', reason: emptied ? 'cleared' : 'landed', settledAt: clock.now() }
            : { state: 'failed', reason: 'not-landed', settledAt: clock.now() })
        })
        if (done) { settled++; settleTried.delete(lost.id) }
      } catch (error) {
        logWarn('sheet-copy', 'a copy whose answer was lost could not be settled', { company: logId(companyId), error: logCode(error instanceof Error ? error.name : 'error') })
      }
    }
    return settled
  }

  /** The last look at who opens each file that takes viewers-only records (destination id), in this process: when, and why it did not tell. */
  const watched = new Map<string, { at: number; unseen: string | null }>()
  /**
   * Who can open each file that takes viewers-only records, read again as the admin who approved it (one call per file):
   * open to the whole company → the choice is taken back; a link, someone outside or a group nobody approved → the
   * approval ends, as at a copy. Either way the rows then leave in this same sweep. A look that could not tell changes
   * nothing: it is shown to the admin and tried again later (an outside that does not answer must not empty the sheet).
   */
  async function watchOpeners(companyId: string): Promise<void> {
    const repo = companyData.forCompany(companyId).sheetCopies
    for (const destination of repo.liveDestinations()) {
      if (!takesViewersOnly(companyId, destination)) { watched.delete(destination.id); continue }
      const last = watched.get(destination.id)
      if (last && clock.nowMs() - last.at < SHEET_WATCH_MS) continue
      let unseen: string | null = null
      if (!deps.keepsSheets(companyId, destination.approvedBy)) unseen = 'keeper-gone'
      else {
        const heard = await cells.audience({ companyId, userId: destination.approvedBy, ai: false, upkeep: destination.id }, destination.spreadsheetId, approvedGroupsOf(destination))
        if (!heard.ok) unseen = heard.reason === OVER_CAP ? OVER_CAP : 'unreadable'
        else if (heard.verdict === 'unknown') unseen = 'audience-unknown'
        else if (heard.verdict !== 'company') endAsAcb(companyId, destination, `audience-${heard.verdict}`)
        else if (heard.companyWide) takeBack(companyId, destination)
      }
      watched.set(destination.id, { at: clock.nowMs(), unseen })
    }
  }

  /** The sheet a place was approved for, as the plugin (on now) declares it, with the words in force; null when it is off or its shape changed. */
  function declaredFor(companyId: string, destination: SheetDestinationRow): DeclaredSheet | null {
    const type = deps.pluginSheets(companyId, destination.pluginId)?.sheets.find(x => x.name === destination.sheet)?.sheet.type
    const d = type === undefined ? undefined : deps.sheetsFor(companyId, type).find(x => x.pluginId === destination.pluginId && x.name === destination.sheet)
    return d && sheetShape(d.sheet, d.def) === destination.shape ? d : null
  }

  /** Why the last batch of a place's fill was not copied (destination id), in this process: tried again after `SHEET_WATCH_MS`. */
  const fillStopped = new Map<string, { at: number; reason: string }>()
  /** Records a fill refused by themselves (a value too long, two rows): `destination\nrecord` → when; tried again after an hour. */
  const fillPassed = new Map<string, number>()
  const passedOver = (destinationId: string, recordId: string) => clock.nowMs() - (fillPassed.get(`${destinationId}\n${recordId}`) ?? -Infinity) < SHEET_SWEEP_RETRY_MS

  /**
   * One batch of the records there already when an admin let the viewers-only ones in: those that may be in the place and
   * have no row there, copied as the admin who approved it, with the same checks as a copy after a change — who opens the
   * file is read for the batch, and everything is asked again right before it leaves. Progress is the control records
   * alone, so a stop goes on where it was and no record gets a second row. Answers where the next batch starts, or null
   * when there is no more (or it stopped: `fillStopped`).
   */
  async function fillBatch(companyId: string, destinationId: string, after: string): Promise<string | null> {
    const repo = companyData.forCompany(companyId).sheetCopies
    const destination = repo.destination(destinationId)
    const since = repo.viewerChoice(destinationId)
    const d = destination && declaredFor(companyId, destination)
    if (!destination || !since || !d || !takesViewersOnly(companyId, destination)) return null
    const stop = (reason: string) => { fillStopped.set(destinationId, { at: clock.nowMs(), reason }); return null }
    const page = repo.recordsToFill(destinationId, d.sheet.type, since.at, after, SHEET_FILL_BATCH)
    const next = page.length < SHEET_FILL_BATCH ? null : page[page.length - 1]!.recordId
    const wanted = page.filter(r => !r.there && !passedOver(destinationId, r.recordId) && mayBeIn(companyId, destination, r.recordId)).map(r => r.recordId)
    if (wanted.length === 0) return next
    const user = destination.approvedBy
    if (!deps.keepsSheets(companyId, user)) return stop('keeper-gone')
    const caller: SheetCaller = { companyId, userId: user, ai: false }
    const header: SheetCell[] = sheetColumns(d.sheet, d.def).map(text => ({ text }))
    const why = (f: SheetCallFailure) => stop(f.reason === OVER_CAP ? OVER_CAP : 'unreadable')
    const tab = await cells.readCells(caller, destination.spreadsheetId, destination.tabId, header.length)
    if (!tab.ok) return why(tab)
    // A tab that is gone or changed ends the approval at the next copy, as always: nothing is written into it here.
    if (tab.rows === null) return stop('tab-gone')
    const rows = tab.rows
    if (!freshTabOf(rows) && !sameRow(rows[0], header)) return stop('tab-changed')
    const heard = await cells.audience(caller, destination.spreadsheetId, approvedGroupsOf(destination))
    if (!heard.ok) return why(heard)
    if (heard.verdict !== 'company') {
      if (heard.verdict === 'unknown') return stop('audience-unknown')
      endAsAcb(companyId, destination, `audience-${heard.verdict}`)
      return null
    }
    if (heard.companyWide) { takeBack(companyId, destination); return null }

    const places = new Map<string, number[]>()
    rows.forEach((r, i) => { if (i > 0 && typeof r[0] === 'string') places.set(r[0], [...places.get(r[0]) ?? [], i]) })
    const rowNow = (recordId: string) => { const x = declaredFor(companyId, destination); return x && mayBeIn(companyId, destination, recordId) && deps.actorReads(companyId, user, recordId) ? rowOf(companyId, recordId, x) : null }
    let batch = wanted.flatMap(recordId => {
      const row = rowNow(recordId)
      const at = places.get(recordId) ?? []
      if (!row) return []
      if (at.length > 1 || row.cells.some(c => 'text' in c && c.text.length > SHEET_TEXT_MAX)) { fillPassed.set(`${destinationId}\n${recordId}`, clock.nowMs()); return [] }
      const same = at.length === 1 && sameRow(rows[at[0]!], row.cells)
      const id = ids.newId()
      const written = JSON.stringify(row.cells)
      // Someone's own copy of it is open (a change just made): theirs carries the record.
      if (!repo.insertCopy({
        id, destinationId, recordId, recordVersion: row.version, state: same ? 'unchanged' : 'sending', reason: null, cause: FILL,
        actorKind: 'human', actorId: user, runId: null, rowNumber: at[0] ?? null, written, createdAt: clock.now(), settledAt: same ? clock.now() : null,
      })) return []
      return same ? [] : [{ id, recordId, at: at[0] ?? 'append' as const, cells: row.cells, version: row.version, written }]
    })
    const settle = (list: typeof batch, state: SheetCopyState, reason: string | null) => { for (const t of list) repo.moveCopy(t.id, 'sending', { state, reason, settledAt: clock.now() }) }
    while (batch.length > 0) {
      let ended = false
      const changed = new Set<string>()
      const sent = await cells.writeCells(caller, destination.spreadsheetId, destination.tabId, [
        ...(freshTabOf(rows) ? [{ at: 0, cells: header }] : []), ...batch.map(t => ({ at: t.at, cells: t.cells })),
      ], () => {
        ended = !takesViewersOnly(companyId, destination) || !deps.keepsSheets(companyId, user)
        if (!ended) for (const t of batch) { const now = rowNow(t.recordId); if (!now || now.version !== t.version || JSON.stringify(now.cells) !== t.written) changed.add(t.id) }
        return !ended && changed.size === 0
      })
      if (sent.ok) { settle(batch, 'applied', null); break }
      if (sent.kind === 'not-sent' && ended) { settle(batch, 'refused', 'approval-ended'); return null }
      if (sent.kind === 'not-sent' && changed.size > 0) {
        settle(batch.filter(t => changed.has(t.id)), 'refused', 'changed-before-send')
        batch = batch.filter(t => !changed.has(t.id))
        continue
      }
      settle(batch, mayHaveLeft(sendOutcomeOf(sent)) ? 'unknown' : sent.kind === 'not-sent' ? 'refused' : 'failed', sent.reason.slice(0, 60))
      return why(sent)
    }
    fillStopped.delete(destinationId)
    return next
  }

  /** Copy the records there already into every place that takes viewers-only records and lacks them (`fillBatch`), one batch after the other. */
  async function fillPlaces(companyId: string): Promise<void> {
    for (const destination of companyData.forCompany(companyId).sheetCopies.liveDestinations()) {
      const last = fillStopped.get(destination.id)
      if (!takesViewersOnly(companyId, destination)) { fillStopped.delete(destination.id); continue }
      if (last && clock.nowMs() - last.at < SHEET_WATCH_MS) continue
      let after: string | null = ''
      while (after !== null) {
        const from: string = after
        after = await serialised(sheetKey(companyId, destination.pluginId, destination.sheet), () => fillBatch(companyId, destination.id, from))
        await new Promise<void>(resolve => setImmediate(resolve))
      }
    }
  }
  /** Right after an admin's choice, not waited for by their press (the next sweep goes on with what is left). */
  function fillSoon(companyId: string): void {
    void fillPlaces(companyId).catch(err => logWarn('sheet-copy', 'the records there already could not be copied', { company: logId(companyId), error: logCode(err instanceof Error ? err.name : 'error') }))
  }

  /** How far the fill of a place is, for the admin's screen; null when nothing is left of it. */
  async function fillOf(companyId: string, destination: SheetDestinationRow): Promise<NonNullable<SheetDestinationView['viewers']>['fill']> {
    const repo = companyData.forCompany(companyId).sheetCopies
    const since = repo.viewerChoice(destination.id)
    const d = declaredFor(companyId, destination)
    if (!since || !d || !takesViewersOnly(companyId, destination)) return null
    let total = 0
    let done = 0
    let refused = 0
    for (let after = '', more = true; more;) {
      const page = repo.recordsToFill(destination.id, d.sheet.type, since.at, after, SHEET_SWEEP_LIMITS.page)
      for (const r of page) if (mayBeIn(companyId, destination, r.recordId)) { total++; if (r.there) done++; else if (passedOver(destination.id, r.recordId)) refused++ }
      more = page.length === SHEET_SWEEP_LIMITS.page
      after = page[page.length - 1]?.recordId ?? after
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    return done < total ? { total, done, refused, stopped: fillStopped.get(destination.id)?.reason ?? null } : null
  }

  /**
   * Look at every destination of the company, approved or ended (its rows stay in the file after an approval ends), and
   * empty the rows of records that must not be there (`mustLeave`); first make the copies a stopped process left, and
   * look at who opens the files that take viewers-only records; last copy into those the records they still lack. Run by the server clock and right after a change of who reads what. Answers how many rows
   * were emptied.
   */
  // Where each destination's sweep stopped (record id): the next one goes on from there and wraps around, so every row is
  // looked at however large the tab. Kept in memory: after a restart the sweeps start from the beginning again.
  const sweptTo = new Map<string, string>()
  async function sweep(companyId: string): Promise<number> {
    const repo = companyData.forCompany(companyId).sheetCopies
    if (!repo.anyDestination()) return 0
    try { await resumePending(companyId) } catch (error) {
      logWarn('sheet-copy', 'copies left by a stop could not be made', { company: logId(companyId), error: logCode(error instanceof Error ? error.name : 'error') })
    }
    try { await settleUnknown(companyId) } catch (error) {
      logWarn('sheet-copy', 'copies whose answer was lost could not be settled', { company: logId(companyId), error: logCode(error instanceof Error ? error.name : 'error') })
    }
    try { await watchOpeners(companyId) } catch (error) {
      logWarn('sheet-copy', 'who opens a file could not be looked at', { company: logId(companyId), error: logCode(error instanceof Error ? error.name : 'error') })
    }
    let emptied = 0
    for (const destination of repo.allDestinations()) {
      try {
        const { leaving, next } = await leavingOf(companyId, destination, sweptTo.get(destination.id) ?? '', SHEET_SWEEP_LIMITS.looked)
        sweptTo.set(destination.id, next)
        // Every one found is emptied: none is skipped past the stop.
        for (const r of (await emptyAll(companyId, destination, leaving, null)).values()) if (r.state === 'applied') emptied++
      } catch (error) {
        // One destination's failure never holds up the others; the next sweep tries again.
        logWarn('sheet-copy', 'a destination could not be swept', { company: logId(companyId), destination: logId(destination.id), error: logCode(error instanceof Error ? error.name : 'error') })
      }
    }
    try { await fillPlaces(companyId) } catch (error) {
      logWarn('sheet-copy', 'the records there already could not be copied', { company: logId(companyId), error: logCode(error instanceof Error ? error.name : 'error') })
    }
    return emptied
  }

  // ---- The admin's choice of where a plugin's sheet is copied (管理画面 「業務」 → the plugin) ----

  /** The admin's own view of a destination: never a value, a record or the file's name. */
  async function destinationView(companyId: string, d: SheetDestinationRow): Promise<SheetDestinationView> {
    const repo = companyData.forCompany(companyId).sheetCopies
    const { leaving } = await leavingOf(companyId, d, '', SHEET_LEFT_COUNTED, Infinity)
    let notEmptied = 0
    let notEmptiedReason: string | null = null
    for (const recordId of leaving) {
      const last = repo.copiesOf(recordId, 20).find(c => c.destinationId === d.id)
      if (last && (last.cause === 'sweep' || last.cause === 'admin-empty') && last.state !== 'applied' && last.state !== 'unchanged') {
        notEmptied++
        notEmptiedReason ??= shownReason(last.state, last.reason)
      }
    }
    const choice = repo.viewerChoice(d.id)
    return {
      viewers: choice && { ...choice, unseen: choice.allowed && d.endedAt === null ? watched.get(d.id)?.unseen ?? null : null, fill: await fillOf(companyId, d) },
      id: d.id, link: cells.linkOf(d.spreadsheetId, d.tabId), approvedBy: d.approvedBy, approvedAt: d.approvedAt, groups: approvedGroupsOf(d),
      endedAt: d.endedAt, endReason: d.endReason, toEmpty: Math.min(leaving.length, SHEET_LEFT_COUNTED), notEmptied, notEmptiedReason,
    }
  }

  /** An owner or an admin as the company holds them now (not as the session said when it began). */
  const adminNow = (member: SheetAdmin) => deps.keepsSheets(member.companyId, member.userId)

  /** The installed business plugin's declared sheet, for an admin; a refusal otherwise (choosing and checking a file only). */
  function adminSheet(member: SheetAdmin, pluginId: string, sheet: string | null): Outcome<{ enabled: boolean; sheets: PackageSheet[]; d: PackageSheet | null }> {
    // An owner or an admin as the company holds them now (not as the session said when it began).
    if (!deps.keepsSheets(member.companyId, member.userId)) return refuse('forbidden', SHEETS_FORBIDDEN)
    const found = typeof pluginId === 'string' && pluginId.length <= 40 ? deps.pluginSheets(member.companyId, pluginId) : null
    if (!found) return refuse('not-found', SHEET_PLUGIN_NOT_FOUND.error, { code: SHEET_PLUGIN_NOT_FOUND.code })
    if (sheet === null) return ok({ ...found, d: null })
    const d = found.sheets.find(x => x.name === sheet) ?? null
    if (!d) return refuse('not-found', SHEET_NOT_DECLARED.error, { code: SHEET_NOT_DECLARED.code })
    return ok({ ...found, d })
  }

  /**
   * Every declared sheet of the plugin and every sheet it was ever copied for (a plugin that dropped a sheet, or is no
   * longer installed, still shows the places whose rows must be emptied): where it is copied now, and the ended places
   * that still hold rows to empty.
   */
  async function sheetsView(member: SheetAdmin, pluginId: string): Promise<Outcome<PluginSheetsView>> {
    if (!adminNow(member)) return refuse('forbidden', SHEETS_FORBIDDEN)
    if (typeof pluginId !== 'string' || pluginId.length > 40) return refuse('not-found', SHEET_PLUGIN_NOT_FOUND.error, { code: SHEET_PLUGIN_NOT_FOUND.code })
    const declared = deps.pluginSheets(member.companyId, pluginId)
    const repo = companyData.forCompany(member.companyId).sheetCopies
    const all = repo.destinationsOf(pluginId)
    if (!declared && all.length === 0) return refuse('not-found', SHEET_PLUGIN_NOT_FOUND.error, { code: SHEET_PLUGIN_NOT_FOUND.code })
    const names = [...new Set([...(declared?.sheets ?? []).map(d => d.name), ...all.map(x => x.sheet)])]
    const sheets: PluginSheetsView['sheets'] = []
    for (const name of names) {
      const d = declared?.sheets.find(x => x.name === name) ?? null
      const mine = all.filter(x => x.sheet === name)
      const live = mine.find(x => x.endedAt === null) ?? null
      const left: SheetDestinationView[] = []
      for (const ended of mine.filter(x => x.endedAt !== null)) {
        const v = await destinationView(member.companyId, ended)
        if (v.toEmpty > 0) left.push(v)
      }
      sheets.push({ name, label: d?.sheet.label ?? name, typeLabel: d?.def.label ?? '', declared: d !== null, viewersChosen: deps.viewersChosen(member.companyId, pluginId), headings: d ? sheetColumns(d.sheet, d.def) : [], current: live ? await destinationView(member.companyId, live) : null, left })
    }
    return ok({ pluginId, sheets })
  }

  /** Who can open the file the admin pasted, read with their own permission (nothing is written). */
  async function checkFile(member: SheetAdmin, pluginId: string, sheet: string, link: unknown): Promise<Outcome<SheetOpenersView>> {
    const a = adminSheet(member, pluginId, sheet)
    if (!a.ok) return a
    const fileId = typeof link === 'string' && link.length <= 2000 ? cells.fileOf(link) : null
    if (!fileId) return refuse('bad-request', SHEET_BAD_LINK.error, { code: SHEET_BAD_LINK.code })
    return openersOf(member, fileId, [])
  }

  async function openersOf(member: SheetAdmin, fileId: string, approvedGroups: readonly string[]): Promise<Outcome<SheetOpenersView>> {
    const r = await cells.audience({ companyId: member.companyId, userId: member.userId, ai: false }, fileId, approvedGroups)
    if (!r.ok) return refuse(r.kind === 'refused' || r.kind === 'not-sent' ? 'forbidden' : 'unavailable', SHEET_UNREADABLE.error, { code: SHEET_UNREADABLE.code })
    return ok({ verdict: r.verdict, groups: r.groups, people: r.people, companyWide: r.companyWide })
  }

  /** Who can open the file the sheet is copied into now, read with the asking admin's own permission (nothing is written or decided). */
  async function openers(member: SheetAdmin, pluginId: string, sheet: string): Promise<Outcome<SheetOpenersView>> {
    if (!adminNow(member)) return refuse('forbidden', SHEETS_FORBIDDEN)
    const live = companyData.forCompany(member.companyId).sheetCopies.liveDestination(pluginId, sheet)
    if (!live) return refuse('not-found', SHEET_PLACE_NOT_FOUND.error, { code: SHEET_PLACE_NOT_FOUND.code })
    return openersOf(member, live.spreadsheetId, approvedGroupsOf(live))
  }

  /** Why the records only the business's viewers read may not be let into a file, or null. */
  function viewersRefusal(companyId: string, pluginId: string, heard: Pick<SheetOpenersView, 'companyWide'>): Outcome<never> | null {
    if (!deps.viewersChosen(companyId, pluginId)) return refuse('conflict', SHEET_NO_VIEWERS.error, { code: SHEET_NO_VIEWERS.code })
    if (heard.companyWide) return refuse('conflict', SHEET_COMPANY_WIDE.error, { code: SHEET_COMPANY_WIDE.code })
    return null
  }

  /**
   * 「この表を開ける人には、この業務の記録を見せてよい」 of the place in force, on or off. On: who opens the file is read again
   * with the pressing admin's own permission. Off is always taken: the rows leave with the next sweep, or an admin's press.
   */
  async function chooseViewers(member: SheetAdmin, pluginId: string, sheet: string, allowed: unknown): Promise<Outcome<PluginSheetsView>> {
    if (!adminNow(member)) return refuse('forbidden', SHEETS_FORBIDDEN)
    if (typeof allowed !== 'boolean') return refuse('bad-request', 'viewers: true or false')
    const done = await serialised(sheetKey(member.companyId, pluginId, sheet), async (): Promise<Outcome<null>> => {
      const repo = companyData.forCompany(member.companyId).sheetCopies
      const live = repo.liveDestination(pluginId, sheet)
      if (!live) return refuse('not-found', SHEET_PLACE_NOT_FOUND.error, { code: SHEET_PLACE_NOT_FOUND.code })
      if (allowed) {
        const heard = await openersOf(member, live.spreadsheetId, approvedGroupsOf(live))
        if (!heard.ok) return heard
        if (heard.value.verdict !== 'company') return refuse('conflict', SHEET_AUDIENCE_CHANGED.error, { code: SHEET_AUDIENCE_CHANGED.code, verdict: heard.value.verdict, groups: heard.value.groups })
        const no = viewersRefusal(member.companyId, pluginId, heard.value)
        if (no) return no
        // Read a moment ago: the admin, the place and the one whose permission empties its rows, as they are now.
        if (!adminNow(member)) return refuse('forbidden', SHEETS_FORBIDDEN)
        if (repo.liveDestination(pluginId, sheet)?.id !== live.id) return refuse('conflict', SHEET_AUDIENCE_CHANGED.error, { code: SHEET_AUDIENCE_CHANGED.code })
        if (!deps.keepsSheets(member.companyId, live.approvedBy)) return refuse('conflict', SHEET_KEEPER_GONE.error, { code: SHEET_KEEPER_GONE.code })
      }
      if ((repo.viewerChoice(live.id)?.allowed ?? false) !== allowed) repo.addViewerChoice(live.id, { allowed, by: member.userId, reason: null, at: clock.now() })
      if (allowed) { fillStopped.delete(live.id); fillSoon(member.companyId) }
      return ok(null)
    })
    return done.ok ? sheetsView(member, pluginId) : done
  }

  /**
   * Choose the file for the plugin's sheet: who can open it is read again (only the company and the groups the admin
   * saw pass), ACB's own tab is added (a warning on it, not a lock) with the header, and the choice is kept. A tab id
   * fixed by the company, plugin, sheet, file and how many choices came before, so a retry after a lost answer finds the
   * same tab instead of adding a second one. With the admin's own permission only.
   */
  async function approve(member: SheetAdmin, pluginId: string, sheet: string, link: unknown, groups: unknown, viewers: unknown = false): Promise<Outcome<PluginSheetsView>> {
    const a = adminSheet(member, pluginId, sheet)
    if (!a.ok) return a
    const d = a.value.d!
    if (!a.value.enabled) return refuse('conflict', SHEET_PLUGIN_OFF.error, { code: SHEET_PLUGIN_OFF.code })
    const fileId = typeof link === 'string' && link.length <= 2000 ? cells.fileOf(link) : null
    if (!fileId) return refuse('bad-request', SHEET_BAD_LINK.error, { code: SHEET_BAD_LINK.code })
    const seen = Array.isArray(groups) && groups.length <= 50 && groups.every(g => typeof g === 'string' && g.length <= 320) ? groups as string[] : null
    if (!seen) return refuse('bad-request', SHEET_BAD_GROUPS.error, { code: SHEET_BAD_GROUPS.code })
    const companyId = member.companyId
    return serialised(sheetKey(companyId, pluginId, sheet), async (): Promise<Outcome<PluginSheetsView>> => {
      const repo = companyData.forCompany(companyId).sheetCopies
      if (repo.liveDestination(pluginId, sheet)) return refuse('conflict', SHEET_ALREADY.error, { code: SHEET_ALREADY.code })
      const caller: SheetCaller = { companyId, userId: member.userId, ai: false }
      const heard = await cells.audience(caller, fileId, seen)
      if (!heard.ok) return refuse('forbidden', SHEET_UNREADABLE.error, { code: SHEET_UNREADABLE.code })
      if (heard.verdict !== 'company') return refuse('conflict', SHEET_AUDIENCE_CHANGED.error, { code: SHEET_AUDIENCE_CHANGED.code, verdict: heard.verdict, groups: heard.groups })
      const noViewers = viewers === true ? viewersRefusal(companyId, pluginId, heard) : null
      if (noViewers) return noViewers
      const before = repo.destinationsOf(pluginId).filter(x => x.sheet === sheet && x.spreadsheetId === fileId).length
      const tabId = tabIdFor(companyId, pluginId, sheet, fileId, before)
      if (repo.tabHeld(fileId, tabId)) return refuse('conflict', SHEET_TAB_TAKEN.error, { code: SHEET_TAB_TAKEN.code })
      const header = sheetColumns(d.sheet, d.def)
      const headerCells: SheetCell[] = header.map(text => ({ text }))
      const stillMine = () => deps.keepsSheets(companyId, member.userId) && !repo.liveDestination(pluginId, sheet) && !repo.tabHeld(fileId, tabId)
      // The tab may be there already (a try whose answer was lost): read it first, add it only when it is not.
      let tab = await cells.readCells(caller, fileId, tabId, header.length)
      if (!tab.ok) return refuse('unavailable', SHEET_UNREADABLE.error, { code: SHEET_UNREADABLE.code })
      if (tab.rows === null) {
        const titles = Array.from({ length: SHEET_TAB_NAMES_TRIED }, (_, i) => before + i).map(n => (n === 0 ? `ACB：${d.sheet.label}` : `ACB：${d.sheet.label}（${n + 1}）`).slice(0, 100))
        const added = await cells.addTab(caller, fileId, tabId, titles, stillMine)
        if (!added.ok && !mayHaveLeft(sendOutcomeOf(added))) {
          return refuse(added.kind === 'refused' ? 'conflict' : 'unavailable', SHEET_TAB_NOT_ADDED.error, { code: SHEET_TAB_NOT_ADDED.code })
        }
        tab = await cells.readCells(caller, fileId, tabId, header.length)
        if (!tab.ok || tab.rows === null) return refuse('unavailable', SHEET_TAB_NOT_ADDED.error, { code: SHEET_TAB_NOT_ADDED.code })
      }
      const rows = tab.rows
      const fresh = blankRow(rows[0]) && rows.length <= 1
      // Only a blank tab or ACB's header alone (a try whose answer was lost): a tab with rows was never this choice's.
      const ours = rows.length <= 1 || rows.slice(1).every(r => blankRow(r))
      if (!fresh && !(sameRow(rows[0], headerCells) && ours)) return refuse('conflict', SHEET_TAB_TAKEN.error, { code: SHEET_TAB_TAKEN.code })
      if (fresh) {
        const wrote = await cells.writeCells(caller, fileId, tabId, [{ at: 0, cells: headerCells }], stillMine)
        if (!wrote.ok) return refuse('unavailable', SHEET_TAB_NOT_ADDED.error, { code: SHEET_TAB_NOT_ADDED.code })
      }
      if (!stillMine()) return refuse('conflict', SHEET_ALREADY.error, { code: SHEET_ALREADY.code })
      const id = ids.newId()
      const kept = repo.insertDestination({
        id, pluginId, sheet, spreadsheetId: fileId, tabId, shape: sheetShape(d.sheet, d.def),
        // The groups on the file as read now (all of them among those the admin saw), not every group the request named.
        audience: JSON.stringify({ groups: [...new Set(heard.groups)].sort() }), approvedBy: member.userId, approvedAt: clock.now(),
      })
      if (!kept) return refuse('conflict', SHEET_ALREADY.error, { code: SHEET_ALREADY.code })
      // After the approval: a stop in between leaves it off, never on by itself.
      if (viewers === true) {
        repo.addViewerChoice(id, { allowed: true, by: member.userId, reason: null, at: clock.now() })
        fillSoon(companyId)
      }
      logInfo('sheet-copy', 'a destination was approved', { company: logId(companyId), plugin: logCode(pluginId) })
      return sheetsView(member, pluginId)
    })
  }

  /** Stop copying the plugin's sheet: the rows already written stay until emptied (the sweep goes on looking after them). */
  async function end(member: SheetAdmin, pluginId: string, sheet: string): Promise<Outcome<PluginSheetsView>> {
    if (!adminNow(member)) return refuse('forbidden', SHEETS_FORBIDDEN)
    if (typeof pluginId !== 'string' || typeof sheet !== 'string') return refuse('not-found', SHEET_PLACE_NOT_FOUND.error, { code: SHEET_PLACE_NOT_FOUND.code })
    // In the same line as a choice of the sheet: a stop pressed while a choice is being made ends what that choice keeps.
    await serialised(sheetKey(member.companyId, pluginId, sheet), async () => {
      const repo = companyData.forCompany(member.companyId).sheetCopies
      const live = repo.liveDestination(pluginId, sheet)
      if (live) repo.endDestination(live.id, member.userId, 'admin', clock.now())
    })
    return sheetsView(member, pluginId)
  }

  /**
   * 「残った内容を消す」: empty the rows of a destination's tab that must leave, with the pressing admin's own permission
   * (never anyone else's). How many were emptied, how many were not, and why (a code) for those.
   */
  async function emptyNow(member: SheetAdmin, pluginId: string, destinationId: string): Promise<Outcome<{ emptied: number; left: number; reason: string | null }>> {
    if (!adminNow(member)) return refuse('forbidden', SHEETS_FORBIDDEN)
    const repo = companyData.forCompany(member.companyId).sheetCopies
    const d = typeof destinationId === 'string' ? repo.destination(destinationId) : null
    if (!d || d.pluginId !== pluginId) return refuse('not-found', SHEET_PLACE_NOT_FOUND.error, { code: SHEET_PLACE_NOT_FOUND.code })
    // The whole tab is looked through; at most `SHEET_PRESS_EMPTIES` are emptied per press (the rest are said as left).
    const { leaving } = await leavingOf(member.companyId, d, '', SHEET_PRESS_EMPTIES, Infinity)
    let emptied = 0
    let reason: string | null = null
    for (const r of (await emptyAll(member.companyId, d, leaving, member.userId)).values()) {
      if (r.state === 'applied') emptied++
      else if (!(r.state === 'unchanged' && r.reason === 'cleared')) reason ??= shownReason(r.state, r.reason)
    }
    const left = (await leavingOf(member.companyId, d, '', SHEET_LEFT_COUNTED, Infinity)).leaving.filter(r => {
      const last = repo.copiesOf(r, 20).find(c => c.destinationId === d.id)
      return !(last && last.state === 'unchanged' && last.reason === 'cleared')
    }).length
    return ok({ emptied, left, reason })
  }

  return { copyRecord, follow, sweep, statusOf, leftOutOf, writtenAt, sheetsView, checkFile, openers, approve, chooseViewers, end, emptyNow }
}

/** Who asks on the admin's screen (services/access.ts `Member`'s shape: whether they keep the sheets is asked again now). */
export interface SheetAdmin { userId: string; companyId: string }
/** An answer to the admin's screen (the shape of services/outcome.ts `Outcome`, which routes/respond.ts answers). */
type SheetAnswer<T> = { ok: true; value: T } | { ok: false; kind: 'bad-request' | 'forbidden' | 'not-found' | 'conflict' | 'unavailable'; body: { error: string } & Record<string, unknown> }
type Outcome<T> = SheetAnswer<T>
const ok = <T>(value: T): SheetAnswer<T> => ({ ok: true, value })
const refuse = (kind: Exclude<SheetAnswer<never>, { ok: true }>['kind'], error: string, extra: Record<string, unknown> = {}): SheetAnswer<never> => ({ ok: false, kind, body: { error, ...extra } })

/** States said as they are (their reason is the outside's). */
const SAID_AS_STATE: ReadonlySet<SheetCopyState> = new Set<SheetCopyState>(['failed', 'unknown'])

/** Why a row was not emptied, as the admin's screen may say it: one of ACB's own codes, never the outside's words. */
function shownReason(state: SheetCopyState, reason: string | null): string {
  if (SAID_AS_STATE.has(state)) return state
  return SHEET_COPY_REASONS.includes(reason as SheetCopyReason) ? reason! : 'failed'
}

/**
 * The tab id of a choice (0 … `MAX_SHEET_TAB_ID`): fixed by the company, plugin, sheet, file and how many choices came
 * before for that file, so a retry asks for the same tab and a new choice for a new one (FNV-1a, 31 bits).
 */
function tabIdFor(companyId: string, pluginId: string, sheet: string, fileId: string, before: number): number {
  let h = 0x811c9dc5
  for (const ch of `${companyId}\n${pluginId}\n${sheet}\n${fileId}\n${before}`) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 0x01000193) >>> 0
  }
  // Tab 0 is the first tab of every file: never ACB's.
  return (h % MAX_SHEET_TAB_ID) + 1
}

/** The admin's refusals (shown on 「業務」 as they are: plain words, no file or record named). */
export const SHEETS_FORBIDDEN = '写し先の表を決められるのは、オーナーと管理者だけです'
export const SHEET_PLUGIN_NOT_FOUND = { error: 'この業務はありません', code: 'PLUGIN_NOT_FOUND' } as const
export const SHEET_NOT_DECLARED = { error: 'この業務に、その表はありません', code: 'SHEET_NOT_DECLARED' } as const
export const SHEET_PLUGIN_OFF = { error: 'この業務が止まっています。業務を使う設定にしてから決めてください', code: 'SHEET_PLUGIN_OFF' } as const
export const SHEET_BAD_GROUPS = { error: '開ける人の確かめをやり直してください', code: 'SHEET_BAD_GROUPS' } as const
export const SHEET_BAD_LINK = { error: 'スプレッドシートのリンクを貼ってください', code: 'SHEET_BAD_LINK' } as const
export const SHEET_UNREADABLE = { error: 'この表を開ける人を確かめられませんでした。あなたの Google のアカウントでこの表を開けるか確かめて、もう一度ためしてください', code: 'SHEET_UNREADABLE' } as const
export const SHEET_AUDIENCE_CHANGED = { error: 'この表を開ける人が、確かめたときと変わっています。もう一度確かめてください', code: 'SHEET_AUDIENCE_CHANGED' } as const
export const SHEET_NO_VIEWERS = { error: 'この業務の「見られる人」が、まだ決まっていません', code: 'SHEET_NO_VIEWERS' } as const
export const SHEET_COMPANY_WIDE = { error: '会社の全員が開ける表なので、一部の人だけが見られる記録は写せません', code: 'SHEET_COMPANY_WIDE' } as const
export const SHEET_KEEPER_GONE = { error: '写し先を決めた人が、いまは管理者ではありません。写すのをやめて、表を決め直してください', code: 'SHEET_KEEPER_GONE' } as const
export const SHEET_ALREADY = { error: 'この表の写し先は、もう決まっています', code: 'SHEET_ALREADY' } as const
export const SHEET_TAB_TAKEN = { error: 'この表には、ACB のタブと同じ場所に別のタブがあります。別の表を選ぶか、管理者に相談してください', code: 'SHEET_TAB_TAKEN' } as const
export const SHEET_TAB_NOT_ADDED = { error: 'ACB のタブを足せませんでした。あなたの Google のアカウントでこの表を直せるか確かめて、もう一度ためしてください', code: 'SHEET_TAB_NOT_ADDED' } as const
export const SHEET_PLACE_NOT_FOUND = { error: 'その写し先はありません', code: 'SHEET_PLACE_NOT_FOUND' } as const

/** copied: the newest version is there; behind: an older one or none; on-its-way: a copy is being made; unsure: a copy's answer was lost and waits for a person. */
export type SheetCopyStatus = 'copied' | 'behind' | 'on-its-way' | 'unsure'
/** The newest copy still open says where it stands. */
const STILL_OPEN: Partial<Record<SheetCopyState, SheetCopyStatus>> = { pending: 'on-its-way', sending: 'on-its-way', unknown: 'unsure' }
/** Copies of a record read back for its status (newest first). */
const STATUS_COPIES_READ = 50

export type SheetCopyService = ReturnType<typeof createSheetCopyService>

