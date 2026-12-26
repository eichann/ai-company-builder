/**
 * What every part of a company's plugins (`plugins.ts`, plugins.md "A
 * company's install, mapping and history") shares: the refusals' words, the
 * service's dependencies, a business plugin's running use of its connector
 * (`ActivePlugin`), and storing a business plugin's types.
 */
import { companyExtensionConflicts, type PluginManifest, type PluginMapping } from '../../../shared/core/plugins'
import { canonicalTypeJson, compareTypeDefinitions, storedTypeDefinition, type TypeDefinition } from '../../../shared/core/record-types'
import { retiredTypeWords, reusedRetiredNames } from '../../../shared/core/record-type-retired'
import type { PluginProblem } from '../../../shared/types/plugins'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { Transactions } from '../../ports/transactions'
import type { Member } from '../access'
import type { PluginKeyRefusalDeps } from './plugin-key-refusals'
import type { PluginShelf } from './plugin-shelf'
import { typeHistory } from '../record-index'
import type { RecordRepository } from '../../ports/records'
import { refuse, type Refusal } from '../outcome'
import { reportUniqueOverlaps } from '../../lib/unique-key-overlaps'
import type { Role } from '../../../shared/core/roles'
import type { CompanyFeatures } from '../../../shared/core/features'

export const PLUGINS_FORBIDDEN = 'つなぎ先のプラグインを設定できるのは、オーナーと管理者だけです'

/** The acknowledged "property" of an automatic create operation: `create:<object>`. */
export const AUTO_CREATE_PREFIX = 'create:'

/**
 * The declaration's object for a record's people: a connector declaring it with a `get` can provide
 * contacts (outbound mail's recipients, plugin-import.ts `recordContacts`) — asked by this capability,
 * never by the connector's name.
 */
export const CONTACT_OBJECT = 'contact'

export const PLUGIN_NOT_FOUND = { error: 'このプラグインはありません', code: 'PLUGIN_NOT_FOUND' } as const
/** A business plugin asked for a connector's settings; the sentence names its connector (`notAConnectorText`, outside-words.ts). */
export const NOT_A_CONNECTOR = { code: 'NOT_A_CONNECTOR' } as const
export const NOT_A_BUSINESS = { error: 'つなぎ先には、読み替え表・取り込み・記録への操作はありません。それはつなぎ先を使う業務（例：法人営業）で設定します', code: 'NOT_A_BUSINESS' } as const
export const NO_CONNECTOR = { error: 'この業務は外のサービスにつながないため、読み替え表や取り込みはありません', code: 'NO_CONNECTOR' } as const

/** What a business plugin's mapping needs (owner decision 2026-11-01): its connector, at least that version, installed. */
export const connectorRequired = (label: string, minVersion: string) =>
  `先に「${label}」（${minVersion} 以上）を入れてください（読み替え表は「${label}」の項目と照らし合わせます）`

/** A business plugin's problems that mean "its connector is not there for it" (its connector-backed parts stop). */
export const CONNECTOR_PROBLEMS: readonly PluginProblem[] = ['connector-missing', 'connector-stopped', 'connector-mismatch', 'no-key', 'key-stopped', 'key-destination']

/**
 * What storing a business plugin's types would do in the company: the
 * definitions to store, and the conflicts with the company's own extensions
 * (`.acb/types/<name>.md` in force, source `file`; `companyExtensionConflicts`,
 * plugins.md "Fitting a company" ④). A type the company extended is never
 * stored over: with a conflict it is reported, without one the company's
 * definition already holds everything.
 */
export function businessTypePlan(
  companyData: CompanyDataSource, companyId: string, types: Record<string, TypeDefinition>, retiredType?: (name: string) => boolean,
): { store: TypeDefinition[]; conflicts: string[]; breakingUpgrade: boolean } {
  const records = companyData.forCompany(companyId).records
  const history = typeHistory(records)
  const current = new Map<string, { version: number; definition: string; source: string }>()
  for (const row of records.typeVersions()) {
    const prev = current.get(row.name)
    if (!prev || row.version > prev.version) current.set(row.name, row)
  }
  const store: TypeDefinition[] = []
  const conflicts: string[] = []
  let breakingUpgrade = false
  for (const def of Object.values(types)) {
    const cur = current.get(def.name)
    // A type a migration retired takes no new definition, the company's or a plugin's
    // (records.md "Kinds of type change"); a retired field, link, state or action name never
    // comes back in a newer version either (below).
    if (retiredType?.(def.name)) {
      breakingUpgrade = true
      conflicts.push(retiredTypeWords(def.name))
      continue
    }
    if (cur?.source === 'file') {
      conflicts.push(...companyExtensionConflicts(storedTypeDefinition(cur.definition), def))
      continue
    }
    if (cur && cur.version > def.version) continue
    if (cur) {
      // A plugin version is held to the rule a company's own type change is (records.md "Type
      // definitions": removing or renaming is breaking, refused until a migration tool exists;
      // a changed definition needs a higher version). Its records keep the version in force;
      // nothing is stored over it (2026-12-12). The same version is compared too: a field
      // dropped without a higher version would otherwise pass unseen (Codex review).
      const change = compareTypeDefinitions(storedTypeDefinition(cur.definition), def)
      if (change.breaking.length > 0) {
        breakingUpgrade = true
        for (const b of change.breaking) conflicts.push(`型「${def.name}」: この版（版 ${def.version}）は、いまの版（版 ${cur.version}）から「${b}」変更です。消す・名前を変える変更はまだできません`)
        continue
      }
      const reused = reusedRetiredNames(history.get(def.name) ?? [], def)
      if (reused.length > 0) {
        breakingUpgrade = true
        for (const r of reused) conflicts.push(`型「${def.name}」: ${r}`)
        continue
      }
      if (cur.version === def.version) {
        if (change.changed) {
          breakingUpgrade = true
          conflicts.push(`型「${def.name}」: この版の定義は、いまの定義と同じ版（版 ${def.version}）なのに中身が違います`)
        }
        continue
      }
    }
    store.push(def)
  }
  return { store, conflicts, breakingUpgrade }
}

/**
 * Store a business plugin's types in the company (source `plugin`) unless a
 * version at least as new is there. Owner decision 2026-11-01: when it is
 * turned on, not at the first import (the import still does it, for a newer
 * version chosen meanwhile). A type the company extended is never stored over
 * (`businessTypePlan`): its conflicts are returned, the company's fields stay.
 */
export function storeBusinessTypes(
  companyData: CompanyDataSource, companyId: string, pluginId: string, types: Record<string, TypeDefinition>, at: string, retiredType?: (name: string) => boolean,
): string[] {
  const records = companyData.forCompany(companyId).records
  const plan = businessTypePlan(companyData, companyId, types, retiredType)
  // What each type's `unique` keys were (type-create.ts): a key added or given other fields must not find records sharing it.
  const keyFields = (name: string) => new Map(Object.entries(currentUnique(records, name) ?? {}).map(([k, u]) => [k, JSON.stringify(u.fields)]))
  const uniqueBefore = new Map(plan.store.map(def => [def.name, keyFields(def.name)]))
  for (const def of plan.store) {
    records.insertTypeVersion({ name: def.name, version: def.version, definition: canonicalTypeJson(def), source: 'plugin', commitSha: null, createdAt: at, pluginId })
  }
  // The keys made again from the records' values, in the caller's transaction (every caller writes the version in one).
  const touched = plan.store.filter(def => def.unique || (uniqueBefore.get(def.name)?.size ?? 0) > 0).map(def => def.name)
  if (touched.length > 0) {
    const overlaps = records.rebuildUniqueKeys(touched)
    // Per key, by its fields: an overlap left on a key that was already so (an older server ran) is said, not a stop.
    const fresh = overlaps.filter(o => uniqueBefore.get(o.type)?.get(o.key) !== keyFields(o.type).get(o.key))
    if (fresh.length > 0) throw new TypeUniqueOverlap(fresh.map(o => ({ type: o.type, key: o.key, count: o.recordIds.length })))
    reportUniqueOverlaps(companyId, overlaps)
  }
  return plan.conflicts
}

const currentUnique = (records: RecordRepository, name: string) => {
  let newest: { version: number; definition: string } | null = null
  for (const row of records.typeVersions()) if (row.name === name && (!newest || row.version > newest.version)) newest = row
  return newest ? storedTypeDefinition(newest.definition).unique : undefined
}

/**
 * A version whose `unique` (added or changed) finds records already sharing the values: nothing of it is stored (thrown
 * inside the caller's transaction, so the install or switch written with it is undone too). Counts only, never values.
 */
export class TypeUniqueOverlap extends Error {
  constructor(readonly overlaps: Array<{ type: string; key: string; count: number }>) { super('unique keys overlap') }
}

/** The history entry of a first switch-on refused by `TypeUniqueOverlap`: the page says it while the plugin stays off. */
export const UNIQUE_OVERLAP_REFUSED = 'enable-refused'

export const TYPE_UNIQUE_OVERLAP = {
  error: 'この版では「同じ物は1つだけ」の決まりが増えますが、いまの記録に同じ物が重なっているため、変えていません。重なっている記録を直してから、もう一度お試しください',
  code: 'TYPE_UNIQUE_OVERLAP',
} as const

/** `fn` (a transaction that stores a version's types), or the refusal when a `unique` it adds finds records sharing it. */
export function refusingUniqueOverlap<T>(fn: () => T): T | Refusal {
  try {
    return fn()
  } catch (e) {
    if (!(e instanceof TypeUniqueOverlap)) throw e
    return refuse('conflict', TYPE_UNIQUE_OVERLAP.error, { code: TYPE_UNIQUE_OVERLAP.code, overlaps: e.overlaps })
  }
}



/** 409 when a version's types conflict with the company's extensions (nothing changed). */
/** The same 409 when the new version itself removes or renames something of a type in force (same code, `conflicts`). */
export const TYPE_UPGRADE_BREAKING = {
  error: 'この版の型は、いまの型から消す・名前を変える変更を含むため、変えていません。プラグインを作った側に確かめてください',
  code: 'TYPE_EXTENSION_CONFLICT',
} as const

export const TYPE_EXTENSION_CONFLICT = {
  error: 'この版の型が、会社で広げた型と合わないため、変えていません。会社の型（.acb/types/）を先に直してください',
  code: 'TYPE_EXTENSION_CONFLICT',
} as const

/** What the connector needs to know about a key (never its value). */
export interface PluginKeyInfo {
  scope: string
  service: string
  status: string
  hosts: string[]
}

export interface PluginServiceDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  /** An install's change re-reads and writes in one synchronous transaction after its awaits (SERVERCORE-4). */
  transactions: Transactions
  shelf: PluginShelf
  /** What a connector's service says of its key (`plugin-key-refusals.ts`). Absent (tests without it): nothing is kept. */
  keyRefusals?: Pick<PluginKeyRefusalDeps, 'fullAccessIds' | 'keyStamp' | 'timeZoneOf' | 'noticesChanged'>
  /** The company's broker key `keyId`, or null (another company's key id finds nothing). */
  companyKey: (companyId: string, keyId: string) => PluginKeyInfo | null
  isMember: (companyId: string, userId: string) => boolean
  /** The member's role in the company, or null. */
  roleOf: (companyId: string, userId: string) => Role | null
  /**
   * Turn the relay's read-only switch on for the service (owner 0.21: once the
   * connector is on, writes to it go only through the typed operations).
   * Recorded in the key broker's history as this member's change.
   */
  relayReadOnly: (member: Member, service: string) => void
  /**
   * Turn the company's records feature on (records.md "Off per company") when a business plugin
   * starts: its types and operations need it (管理画面の見直し 2-4). Optional: tests without it skip.
   */
  recordsOn?: (member: Member) => void
  /** Does the member use this business plugin (`plugin-users.ts`)? Optional: absent = yes. */
  usesPlugin?: (member: Member, pluginId: string) => boolean
  /**
   * Is the type one a migration retired in the company (records.md "Retired names are never used again")? A plugin
   * version naming it is a conflict and is not stored. composition.ts passes the run table's answer; absent = none.
   */
  retiredType?: (companyId: string, type: string) => boolean
  /**
   * What the company's shape (company-shape.ts) reads beyond the plugins: the members, the features in force, and a
   * random source for its placeholders. Absent (tests that do not export one): the shape is refused.
   */
  shapeReads?: {
    members: (companyId: string) => Array<{ userId: string; role: Role }>
    featuresOf: (companyId: string) => CompanyFeatures
    randomInt: (max: number) => number
  }
}

/**
 * A business plugin's use of its connector, ready to run (everything
 * `active()` checked). Keyed by the business plugin: its id is what routes,
 * links, operations and the ledger name; the key, connection and account are
 * its connector's.
 */
export interface ActivePlugin {
  /** The business plugin. */
  pluginId: string
  /** The business plugin's version. */
  version: string
  /** The connector it uses, and its installed version. */
  connectorId: string
  connectorVersion: string
  /** The combined use (`combineUse`): only the objects and operations the business plugin declared. */
  manifest: PluginManifest
  /** The business plugin's types. */
  types: Record<string, TypeDefinition>
  mapping: PluginMapping
  mappingVersion: number
  keyId: string
  /** Both packages' fingerprints (`<business>+<connector>`, kept on every ledger receipt): either changing makes an approval stale. */
  fingerprint: string
  /** The business plugin's own package fingerprint (the shelf's; what a procedure pin names). */
  businessFingerprint: string
  connectionId: string
  /** The outside account, once the connector has bound the connection to it. */
  accountId: string | null
}
