/**
 * What every part of the typed operations shares (plugins.md "Typed
 * operations"): the words shown for an undo / a recreate, the actor of a run,
 * the answer's shape, the refusals several parts give, the per-object
 * serialisation, and small value helpers. The service is composed in
 * `plugin-operations.ts`.
 */
import { unreadableFields, type AcbValue, type ExternalProperties } from '../../../shared/core/plugins'
import type { LedgerVia } from '../../../shared/core/record-ledger'
import type { PluginOperationRecordView } from '../../../shared/types/plugins'
import type { AgentStopPolicy } from '../../../shared/types/agent-stop'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { ConnectorWire } from '../../ports/connector-wire'
import type { Transactions } from '../../ports/transactions'
import type { PluginOperationRow, PluginRepository } from '../../ports/plugins'
import type { Member } from '../access'
import { refuse, type Refusal } from '../outcome'
import { VAULT_UNAVAILABLE } from '../../ports/secret-cipher'
import { KEY_VAULT_BUSY, NOT_SENT_VAULT_TEXT } from '../../../shared/core/vault-words'
import type { PluginConnector } from './plugin-connector'
import type { PluginImportService } from './plugin-import'
import { outsideName, outsideValueUnknown } from '../outside-words'
import type { ActivePlugin, PluginService } from './plugins'
import type { ExternalRecordWriter } from '../record-engine'
import { RECORD_NOT_FOUND } from '../records'
import type { Role } from '../../../shared/core/roles'

/**
 * The words for an undo, on the screens and to the AI (review §5.4 / §6.4). What the notice beside
 * it says, and the warning before 「もう一度作る」 (design §4-4), name the outside system:
 * `outsideWords` (outside-words.ts) `undoNotice`, `createUndoNotice`, `recreateWarning`.
 */
export const UNDO_LABEL = '変更前の値を書き戻す'
/** The undo of a create: an archive (the outside system's recycling bin). */
export const CREATE_UNDO_LABEL = '作ったものを取り消す'
/** A create looked up by search only this long after it was sent (an outside search may not see a new object at once). */
export const CREATE_SEARCH_DELAY_MS = 60_000
/** From an operation's row to the moment its request leaves, at most: the pacing's longest wait and the last checks. */
const LEAVES_WITHIN_MS = 60_000
/**
 * An update whose answer was lost holds up the next write to the same outside object this long after it was sent: until
 * then it may still arrive and land over the next one. After it, a reading that still shows the values of before lets
 * the next write go; time alone never does. Counted from its row, so the
 * time until it leaves is on top: never less than ten minutes since the send.
 */
export const LATE_ARRIVAL_MS = 10 * 60_000 + LEAVES_WITHIN_MS

export interface OperationActor {
  kind: 'human' | 'ai'
  /** For the AI: the agent of its token. */
  source?: string
  conversationId?: string | null
  /** A person confirming what their AI suggested (informational, self-reported by the app; records.md "Provenance"). */
  proposedBy?: 'ai' | null
  /** For the AI: the execution run its token is bound to (S10b; from the token). */
  runId?: string | null
  /** For the AI: the run's generation its token was issued for (from the token): a run claimed again since is fenced. */
  runGeneration?: number | null
  /** For a person: the plugin screen the call came through (the bridge, plan 4b B6; never a body). */
  via?: LedgerVia | null
  /** For the AI: its token still holds now (`ActorInput.held`); asked in every precheck's synchronous part. */
  held?: () => boolean
}

/** An operation record as its record's readers see it (contract: shared/types/plugins.ts). */
export type OperationView = PluginOperationRecordView

export type RecordRef = { id: string; version: number }
export type RunAnswer = { operation: OperationView | null; record: RecordRef | null }

export interface PluginOperationDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  plugins: PluginService
  connector: PluginConnector
  writer: ExternalRecordWriter
  importer: PluginImportService
  /** How the outside system's requests and answers read (ports/connector-wire.ts). */
  wire: ConnectorWire
  roleOf: (companyId: string, userId: string) => Role | null
  managedFolders: (companyId: string, userId: string) => string[]
  /**
   * The emergency stop in force for the member (the company's and their own, merged: `agentStops.policyFor`), judged
   * by `aiStopCovers` (path `plugin-operation`) for the AI's operations.
   */
  aiStops: (member: Pick<Member, 'companyId' | 'userId'>) => AgentStopPolicy
  /** The 相手 records the member is told are one with these (services/identities.ts `sameActor`); absent: none widened. */
  sameActor?: (member: Member, recordIds: string[]) => string[]
}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const conflict = (error: string, code: string, extra: Record<string, unknown> = {}) => refuse('conflict', error, { code, ...extra })
/** The record is no longer at the version the request was made on. */
export const changedMeanwhile = (version: number) => conflict('ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', 'VERSION_CONFLICT', { version })
/** Not sent, the vault not being usable now: nothing was started, so it can be pressed again. */
export const notSentVault = () => refuse('unavailable', NOT_SENT_VAULT_TEXT, { code: KEY_VAULT_BUSY.code, reason: VAULT_UNAVAILABLE })
/**
 * The refusal when the account asked about is not the one meant (`error`), or was not confirmed. The vault not being
 * usable says nothing of the account: never `ACCOUNT_CHANGED`, which uses an approval up as stale.
 */
export const accountRefused = (account: { ok: true } | { ok: false; reason: string }, error: string) => (!account.ok && account.reason === VAULT_UNAVAILABLE
  ? notSentVault() : conflict(error, 'ACCOUNT_CHANGED', { reason: account.ok ? 'other-account' : account.reason }))
export const notFound = () => refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
export const opNotFound = () => refuse('not-found', 'その操作はありません', { code: 'OPERATION_RECORD_NOT_FOUND' })
/** The plugin cannot run now; `outside` names the system it reaches (`plugins.outsideWordsFor(…).notActive`). */
export const notActive = (problem: string, outside: { notActive: string }) => conflict(outside.notActive, 'PLUGIN_NOT_ACTIVE', { problem })
export const approvalRequired = (fields?: string[]) => conflict(
  fields ? `承認が必要な欄のため、変えていません：${fields.join('、')}（ほかの欄も変えていません。承認を頼んでください）` : 'この操作は承認が必要です。承認されるまで何も送っていません',
  'APPROVAL_REQUIRED', fields ? { fields } : {})
export const operationOff = () => refuse('bad-request', 'この操作はいまは使わない設定です（何も送っていません）', { code: 'OPERATION_OFF' })

/** `fields` may not be changed over what `properties`, just read outside, holds: ACB shows an older value of one of them. */
export function overUnreadable(plugin: ActivePlugin, object: string, properties: ExternalProperties, fields: readonly string[]): Refusal | null {
  const unreadable = unreadableFields({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, object, properties, fields)
  if (unreadable.length === 0) return null
  const type = plugin.types[plugin.manifest.objects[object]?.recordType ?? '']
  return conflict(outsideValueUnknown(outsideName(plugin.manifest), unreadable.map(f => type?.fields[f]?.label ?? f)), 'OUTSIDE_VALUE_UNKNOWN', { fields: unreadable })
}

/** The plugin's `who` in the engine's words (`viewer` is anyone who reaches the record: it was read-checked first). */
export const engineWho = (who: string[]) => who.map(w => (w === 'viewer' ? 'anyone' : w))

/** The ISO time of an epoch-milliseconds outside value (`at` slot), or the raw value. */
export const isoOf = (raw: string) => (/^\d{1,15}$/.test(raw) ? new Date(Number(raw)).toISOString() : raw)

/** The raw outside values of `names` (absent / null → ''). */
export const rawOf = (props: ExternalProperties, names: string[]) =>
  Object.fromEntries(names.map(n => [n, props[n] === undefined || props[n] === null ? '' : String(props[n])]))
/**
 * An applied undo (`undo`, its `undoOf`) marks what it took back as written back — as a whole only once every property
 * that operation wrote is taken back by its applied undos (a field at a time, records.undo with `fields`). Both the
 * undo's own send and a later read that settles it (plugin-operation-sending.ts) call this.
 */
export function markUndone(repo: Pick<PluginRepository, 'operation' | 'operationsOn' | 'updateOperation'>, undo: PluginOperationRow, at: string): void {
  if (!undo.undoOf || undo.recordId === null) return
  const of = repo.operation(undo.undoOf)
  if (!of) return
  const taken = new Set(repo.operationsOn(undo.pluginId, undo.recordId, 500)
    .filter(o => o.undoOf === of.id && (o.state === 'applied' || o.id === undo.id))
    .flatMap(o => Object.keys(JSON.parse(o.written) as object)))
  if (Object.keys(JSON.parse(of.written) as object).every(k => taken.has(k))) repo.updateOperation(of.id, { undoneBy: undo.id }, at)
}
export const same = (a: Record<string, string>, b: Record<string, string>) => Object.keys(a).every(k => (a[k] ?? '') === (b[k] ?? ''))

/** ACB values without the record's title / summary (those are not fields of a created record). */
export function stripTitle(values: Record<string, AcbValue>): Record<string, AcbValue> {
  const { title: _t, summary: _s, ...rest } = values
  void _t; void _s
  return rest
}

/**
 * One write (or undo) per outside object at a time inside this server (review
 * §5.5). One serialiser is shared by every part of the service: a run, an
 * undo and an approved write on the same object wait for each other.
 */
export function createSerialiser() {
  const locks = new Map<string, Promise<unknown>>()
  return async function serialised<T>(key: string, run: () => Promise<T>): Promise<T> {
    const before = locks.get(key) ?? Promise.resolve()
    const mine = before.catch(() => undefined).then(run)
    locks.set(key, mine)
    try { return await mine } finally { if (locks.get(key) === mine) locks.delete(key) }
  }
}
export type Serialised = ReturnType<typeof createSerialiser>
