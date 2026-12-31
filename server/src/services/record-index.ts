/**
 * Builds the company map's index from the files (stage 4-2,
 * `.claude/rules/records.md`): type definitions (`.acb/types/<name>.md`, the
 * company repository only) and record files (frontmatter id / type / links)
 * of the company repository and of every private folder's repository.
 *
 * Runs after an accepted push (and when the feature is turned on, or an
 * owner asks for a rebuild), per company, one run at a time; pushes that
 * arrive meanwhile are folded into one more run. Each repository is read from
 * the commit indexed last (its diff), or in full.
 *
 * What the server refuses here is only what concerns safety (owner decision,
 * 4-1); everything else is reported for the app / an admin to fix:
 * - id hijack: a file claiming an id that another live record has keeps
 *   nothing of it (state, history): it is not indexed (`duplicate_id`) — the
 *   app gives the copy a new id. A move (the old file gone in the same push)
 *   keeps the record. A record never moves between a private folder and
 *   anywhere else this way.
 * - type of a record cannot change (`type_changed`).
 * - a file claiming a type whose records live on the server only (every core
 *   type: task, decision, …; owner decision 2026-11-01) is not a record
 *   (`server_only_type`): it stays an ordinary file and no record changes.
 * - links from outside a private folder into it are stored but never shown
 *   or followed (services/record-access.ts linkAllowed).
 * Removed files mark their record removed; its server state is kept (it is
 * not rebuildable), and the same file coming back revives it.
 *
 * Links to files follow them (owner decision 10/29): a file the push renamed
 * or moved (git's rename detection) takes every link to it along, unless that
 * would put a path inside a private folder into a record outside that folder,
 * or carry a link across a private folder's edge — then the link stays on
 * the old path and reads as broken (`followRename`). A folder moved or
 * renamed as a whole comes as a rename of its own (lib/record-files.ts
 * `folderMoves`), so links to a folder follow it by the same rules. A deleted
 * file's links stay (services/records.ts says they are broken).
 */
import { checkTypeFile, coreTypeDefinitions } from '../../shared/core/core-types'
import {
  companyFileProblems, companyPartAsType, compareCompanyParts, composeCoreType, coreDifferences, coreTypeOf, unusedCompanyParts, type UnusedTypePart,
} from '../../shared/core/core-type-extension'
import { isSameOrAncestorPath } from '../../shared/core/paths'
import { findPrivateScope } from '../../shared/core/permissions'
import {
  canonicalTypeJson, compareTypeDefinitions, storedTypeDefinition, typeNameOfPath, type TypeDefinition,
} from '../../shared/core/record-types'
import { retiredTypeWords, reusedRetiredNames, type StoredTypeVersion } from '../../shared/core/record-type-retired'
import { fileLinkPath, parseRecordFile, RECORD_ID_RE, type ParsedRecordFile } from '../../shared/core/records'
import type { ScopeWithRules } from '../../shared/core/permissions'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordAudience } from '../ports/records'
import type { RecordFileChange, RecordFileRename, RecordFileSource } from '../ports/record-files'
import type { RecordLinkRow, RecordProblemRow, RecordRepoKey, RecordRepository, RecordRow, RecordTypeRow } from '../ports/records'
import type { Transactions } from '../ports/transactions'
import { logError, logId } from '../lib/error-log'
import { linkAllowed } from './record-access'

export interface CurrentType {
  version: number
  definition: TypeDefinition
  source: 'file' | 'core' | 'plugin'
  /** The plugin whose roles the type's `audience` names (`RecordTypeRow.pluginId` of the same version); absent = none. */
  pluginId?: string
  /** For a core type: the core's own definition in force, without what the company added. */
  core?: TypeDefinition
}

/** One type's stored rows: the newest of all, of the core's and of the company's files. */
interface NewestRows { any: RecordTypeRow; core?: RecordTypeRow; file?: RecordTypeRow }

function newestRows(records: RecordRepository): Map<string, NewestRows> {
  const out = new Map<string, NewestRows>()
  const newer = (a: RecordTypeRow | undefined, b: RecordTypeRow) => (!a || b.version > a.version ? b : a)
  for (const row of records.typeVersions()) {
    const r = out.get(row.name)
    out.set(row.name, {
      any: newer(r?.any, row),
      core: row.source === 'core' ? newer(r?.core, row) : r?.core,
      file: row.source === 'file' ? newer(r?.file, row) : r?.file,
    })
  }
  return out
}

/** The core's own definition of a type: this build's — or the stored one of a newer build the server was put back from. */
function coreInForce(name: string, rows: NewestRows): TypeDefinition | undefined {
  const core = coreTypeOf(name)
  return core && rows.core && rows.core.version > core.version ? storedTypeDefinition(rows.core.definition) : core
}

/**
 * The definition in force of every type the company has: the highest version stored — for a core type, the core's
 * definition with the company's own part laid over it, under the core's version number
 * (shared/core/core-type-extension.ts). The one place that says what a type is now.
 */
export function currentTypes(records: RecordRepository): Map<string, CurrentType> {
  const out = new Map<string, CurrentType>()
  for (const [name, rows] of newestRows(records)) {
    const core = coreInForce(name, rows)
    if (!core) {
      out.set(name, { version: rows.any.version, definition: storedTypeDefinition(rows.any.definition), source: rows.any.source, ...(rows.any.pluginId ? { pluginId: rows.any.pluginId } : {}) })
      continue
    }
    const { definition, extended } = composeCoreType(core, rows.file ? storedTypeDefinition(rows.file.definition) : null)
    out.set(name, { version: core.version, definition, source: extended ? 'file' : 'core', core })
  }
  return out
}

/** Whether `action` is one the company added to a core type (never so for a type of its own or a plugin's). */
export function isCompanyAdded(type: CurrentType | undefined, action: string): boolean {
  return type?.core !== undefined && !Object.prototype.hasOwnProperty.call(type.core.actions, action)
}

/** What of the company's own parts of core types is stored but not in force (stored before the rule, or the core changed). */
export function unusedTypeParts(records: RecordRepository): Array<{ type: string; storedAt: string; unused: UnusedTypePart[] }> {
  const all = records.typeVersions()
  return [...newestRows(records)].flatMap(([type, rows]) => {
    const core = rows.file ? coreInForce(type, rows) : undefined
    const unused = core ? unusedCompanyParts(core, all.filter(r => r.name === type)) : []
    return rows.file && unused.length > 0 ? [{ type, storedAt: rows.file.createdAt, unused }] : []
  })
}

/** Every stored version of every type, oldest first per name (what `reusedRetiredNames` reads). */
export function typeHistory(records: RecordRepository): Map<string, StoredTypeVersion[]> {
  const out = new Map<string, StoredTypeVersion[]>()
  for (const row of records.typeVersions()) {
    const list = out.get(row.name) ?? []
    list.push({ definition: storedTypeDefinition(row.definition), createdAt: row.createdAt })
    out.set(row.name, list)
  }
  return out
}

/**
 * Keep the core types (task, interaction, …; shared/core/core-types.ts) in the company's stored versions, source
 * `core`: a type is the company's once a row of it is there, and the row is the version's history. What is in force does
 * not come from it (`currentTypes`), so a number a company's file took before is left as it is.
 */
export function ensureCoreTypes(records: RecordRepository, at: string): void {
  const stored = new Set(records.typeVersions().map(row => `${row.name}@${row.version}`))
  for (const def of coreTypeDefinitions()) if (!stored.has(`${def.name}@${def.version}`)) records.keepCoreType(def, at)
}

export interface ApplyInput {
  repoKey: RecordRepoKey
  /** The private folder whose repository this is; null = the company repository. */
  scopeId: string | null
  /** Company path of the repository's root ('' for the company repository). */
  prefix: string
  full: boolean
  tip: string
  at: string
  changes: RecordFileChange[]
  /** Files renamed or moved in this repository since its last indexed commit (paths inside it). */
  renames?: RecordFileRename[]
  /** Every scope of the company (to tell a folder made public from one deleted). */
  scopes: ScopeWithRules[]
  /** The audience every record of a type is in now (records.md "Audiences"); absent → none. */
  typeAudience?: (type: string) => RecordAudience | null
  /**
   * Types a migration retired (records.md "Kinds of type change"): their file takes no new
   * definition (`retired_type`). Absent → none retired.
   */
  retiredType?: (type: string) => boolean
}

/**
 * May a link of `source` to the file at `from` follow it to `to`? Only when
 * both paths are in the same place (the company repository, or one private
 * folder) and the new path is one the source may link to at all
 * (`linkAllowed`): a record outside a private folder never gets a path
 * inside it, and no link crosses a private folder's edge.
 */
export function followRename(source: { scopeId: string | null }, from: string, to: string, scopes: ScopeWithRules[]): boolean {
  const before = findPrivateScope(scopes, from)?.id ?? null
  const after = findPrivateScope(scopes, to)?.id ?? null
  return before === after && linkAllowed(source, { scopeId: after })
}

/** Point links at renamed files' new paths (company paths), where `followRename` allows. */
function followRenames(records: RecordRepository, renames: Array<{ from: string; to: string }>, scopes: ScopeWithRules[]): void {
  const next = new Map(renames.map(r => [r.from, r.to]))
  const links = records.fileLinksTo([...next.keys()])
  if (links.length === 0) return
  const sources = new Map(records.byIds([...new Set(links.map(l => l.sourceId))]).map(r => [r.id, r]))
  const moves: Array<{ sourceId: string; name: string; position: number; targetPath: string }> = []
  for (const l of links) {
    const from = l.targetPath as string
    const to = next.get(from)
    const source = sources.get(l.sourceId)
    if (to === undefined || !source || !followRename(source, from, to, scopes)) continue
    moves.push({ sourceId: l.sourceId, name: l.name, position: l.position, targetPath: to })
  }
  records.retargetFileLinks(moves)
}

const PROBLEM_TEXT = {
  duplicate_id: 'この id はほかの記録が使っています（コピーしたファイルなど）。アプリが新しい id を付け直します',
  moved_across_folders: 'この id の記録は別の場所（非公開のフォルダの中と外）にあります。アプリが新しい id を付け直します',
  type_changed: '記録の型は変えられません。いまの型のままにしています',
  unknown_type: 'この型の定義がありません（.acb/types/ に定義を置いてください）',
  type_has_rules: 'この型には、プラグインの決まり（この値にするには、この欄が要る・作れる人・同じ物は1つだけ・時間がたったら知らせる）があります。会社のファイルに替えると決まりが守られなくなるため、いまの定義のままにしています',
  type_file_removed: '定義のファイルが消えました。いまの定義をそのまま使います',
  server_only_type: 'この型の記録はサーバーだけに置きます。このファイルは記録としては読まず、ふつうのファイルのままにしています',
}

/**
 * A company's file for a core type: only its own part counts — checked, compared with its last file's part and stored
 * with the core's part as the core has it (so a server put back to an older build does not read the file's). Returns
 * the problem to show, if any.
 */
function applyCoreTypeFile(records: RecordRepository, core: TypeDefinition, def: TypeDefinition, by: { commitSha: string; at: string }): { kind: string; detail: string } | null {
  const rows = records.typeVersions().filter(r => r.name === core.name)
  const files = rows.filter(r => r.source === 'file').sort((a, b) => a.version - b.version).map(r => ({ definition: storedTypeDefinition(r.definition), createdAt: r.createdAt }))
  const prev = files.at(-1)?.definition ?? null
  const refused = companyFileProblems(core, prev, def)
  if (refused.length > 0) return { kind: 'invalid_type', detail: refused.slice(0, 5).join(' / ') }
  const change = compareCompanyParts(core, prev, def)
  if (change.breaking.length > 0) return { kind: 'breaking_type_change', detail: breakingWords(change.breaking) }
  // Among the company's own files only: a name a core update took away is not one the company retired.
  const reused = reusedRetiredNames(files, companyPartAsType(core, def))
  if (reused.length > 0) return { kind: 'retired_name_reused', detail: reused.slice(0, 5).join(' / ') }
  // Also when the file no longer says what could not be used: its row is what that is read from.
  if (change.changed || unusedCompanyParts(core, rows).length > 0) {
    // The rows' own numbers, not the one in force: every version is one row.
    const last = Math.max(0, ...rows.map(r => r.version))
    if (def.version <= last) return { kind: 'type_version', detail: `定義を変えたときは version を ${last} より大きくしてください（今は ${def.version}）` }
    records.insertTypeVersion({
      name: core.name, version: def.version, definition: canonicalTypeJson({ ...composeCoreType(core, def).definition, version: def.version }),
      source: 'file', commitSha: by.commitSha, createdAt: by.at,
    })
  }
  const differs = coreDifferences(core, def)
  return differs.length > 0
    ? { kind: 'core_part_ignored', detail: `本体の部分が、いまの本体と違います（${differs.slice(0, 5).join('・')}${differs.length > 5 ? ' など' : ''}）。この部分は本体のものを使っています` }
    : null
}

const breakingWords = (breaking: string[]): string => `消す・名前を変える変更はまだできません: ${breaking.slice(0, 5).join(' / ')}`

/**
 * Apply one repository's changes to the index. Synchronous: run it inside
 * one transaction (the indexer does).
 */
export function applyRecordChanges(records: RecordRepository, input: ApplyInput): void {
  const { scopeId, prefix, at } = input
  const problems: RecordProblemRow[] = []
  const touched = new Set<string>()
  const problem = (path: string, kind: string, detail: string) => problems.push({ repo: input.repoKey, path, kind, detail, foundAt: at })
  const companyPath = (p: string) => (prefix ? `${prefix}/${p}` : p)

  // 1. Type definitions (company repository only), before the records that use them.
  const types = currentTypes(records)
  const history = typeHistory(records)
  const recordChanges: RecordFileChange[] = []
  for (const c of input.changes) {
    const name = scopeId === null ? typeNameOfPath(c.path) : null
    if (name === null) { recordChanges.push(c); continue }
    touched.add(c.path)
    const cur = types.get(name)
    if (c.text === null) {
      if (cur) problem(c.path, 'type_file_removed', PROBLEM_TEXT.type_file_removed)
      continue
    }
    if (input.retiredType?.(name)) { problem(c.path, 'retired_type', retiredTypeWords(name)); continue }
    const parsed = checkTypeFile(name, c.text)
    if (!parsed.ok) { problem(c.path, 'invalid_type', parsed.errors.slice(0, 5).join(' / ')); continue }
    const def = parsed.definition
    // The core in force (a newer one than this build's, on a server put back), as `currentTypes` reads it.
    const core = cur?.core ?? coreTypeOf(name)
    if (core) {
      const found = applyCoreTypeFile(records, core, def, { commitSha: input.tip, at })
      if (found) problem(c.path, found.kind, found.detail)
      const now = currentTypes(records).get(name)
      if (now) types.set(name, now)
      continue
    }
    if (cur) {
      // Stored, the file's definition would be the one in force, without them.
      // Its rules, who may make one (`create_who`) and what is only one (`unique`) and its `waits` alike: a company file holds none.
      if (cur.definition.rules || cur.definition.createWho || cur.definition.unique || cur.definition.waits) { problem(c.path, 'type_has_rules', PROBLEM_TEXT.type_has_rules); continue }
      const change = compareTypeDefinitions(cur.definition, def)
      if (change.breaking.length > 0) {
        problem(c.path, 'breaking_type_change', breakingWords(change.breaking))
        continue
      }
      const reused = reusedRetiredNames(history.get(name) ?? [], def)
      if (reused.length > 0) { problem(c.path, 'retired_name_reused', reused.slice(0, 5).join(' / ')); continue }
      if (change.versionProblem) { problem(c.path, 'type_version', change.versionProblem); continue }
      if (def.version === cur.version) continue
    }
    records.insertTypeVersion({ name, version: def.version, definition: canonicalTypeJson(def), source: 'file', commitSha: input.tip, createdAt: at })
    types.set(name, { version: def.version, definition: def, source: 'file' })
  }

  // 2. Record files.
  const vacating = new Map<string, RecordRow>()
  const vacate = (path: string) => {
    const row = records.findByPath(path)
    if (row && row.scopeId === scopeId) vacating.set(row.id, row)
  }
  const parsed: Array<{ path: string; rec: ParsedRecordFile }> = []
  for (const c of recordChanges) {
    const path = companyPath(c.path)
    touched.add(path)
    if (c.text === null) { vacate(path); continue }
    const r = parseRecordFile(path, c.text)
    if (r.kind === 'record') {
      parsed.push({ path, rec: r.record })
      const existing = records.findByPath(path)
      if (existing && existing.id !== r.record.id && existing.scopeId === scopeId) vacating.set(existing.id, existing)
    } else {
      vacate(path)
      if (r.kind === 'invalid') problem(path, 'invalid_record', r.problems.join(' / '))
    }
  }
  if (input.full) {
    const present = new Set(parsed.map(p => p.path))
    for (const row of records.fileRecordsIn(scopeId)) if (row.path !== null && !present.has(row.path)) vacating.set(row.id, row)
  }

  const scopeById = new Map(input.scopes.map(s => [s.id, s]))
  const claimed = new Set<string>()
  parsed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  for (const { path, rec } of parsed) {
    if (claimed.has(rec.id)) { problem(path, 'duplicate_id', PROBLEM_TEXT.duplicate_id); continue }
    const row = records.find(rec.id)
    const typeDef = types.get(rec.type)
    if (typeDef && typeDef.definition.storage !== 'file') {
      // Server-only records never come from files. A row indexed from this very file before its
      // type became server-only is left as it was (not removed, not changed).
      problem(path, 'server_only_type', PROBLEM_TEXT.server_only_type)
      if (row && row.removedAt === null && row.path === path && row.scopeId === scopeId) { claimed.add(rec.id); vacating.delete(rec.id) }
      continue
    }
    let ok = false
    if (!row) ok = true
    else if (row.removedAt === null && row.path === path && row.scopeId === scopeId) ok = true
    else if (row.removedAt === null && vacating.has(rec.id) && row.scopeId === scopeId) ok = true // moved
    else if (row.removedAt !== null && row.scopeId === scopeId) ok = true // came back
    else if (row.scopeId !== null && scopeId === null) {
      // The private folder was made public: its records now live in the company repository.
      const s = scopeById.get(row.scopeId)
      ok = !!s && s.repoId === null && isSameOrAncestorPath(s.path, path)
    }
    if (!ok) {
      problem(path, row && (row.scopeId === null) !== (scopeId === null) ? 'moved_across_folders' : 'duplicate_id',
        row && (row.scopeId === null) !== (scopeId === null) ? PROBLEM_TEXT.moved_across_folders : PROBLEM_TEXT.duplicate_id)
      continue
    }
    if (row && row.type !== rec.type) { problem(path, 'type_changed', PROBLEM_TEXT.type_changed); continue }
    claimed.add(rec.id)
    vacating.delete(rec.id)
    if (!typeDef) problem(path, 'unknown_type', PROBLEM_TEXT.unknown_type)
    if (rec.problems.length > 0) problem(path, 'ignored_keys', rec.problems.slice(0, 5).join(' / '))
    records.upsert({
      id: rec.id,
      type: rec.type,
      typeVersion: row?.typeVersion ?? typeDef?.version ?? null,
      scopeId,
      path,
      folder: null,
      personalOwner: null,
      members: null,
      audience: null,
      typeAudience: null,
      title: rec.title,
      summary: rec.summary,
      createdAt: row?.createdAt ?? at,
      updatedAt: at,
      removedAt: null,
    })
    const audience = row?.audience ? null : input.typeAudience?.(rec.type) ?? null
    if (audience) records.giveAudience(rec.id, audience.id, null)
    const links: RecordLinkRow[] = []
    let position = 0
    for (const [name, targets] of Object.entries(rec.links)) {
      const declared = typeDef?.definition.links[name]
      for (const t of targets) {
        const asFile = declared ? declared.target === 'file' : !RECORD_ID_RE.test(t)
        if (asFile) {
          const p = fileLinkPath(t)
          if (p !== null) links.push({ sourceId: rec.id, name, position: position++, targetId: null, targetPath: p })
        } else if (RECORD_ID_RE.test(t)) {
          links.push({ sourceId: rec.id, name, position: position++, targetId: t, targetPath: null })
        }
      }
    }
    records.replaceLinks(rec.id, links)
  }
  for (const id of vacating.keys()) records.markRemoved(id, at)

  // 3. Links follow renamed / moved files (after the record files: a record file re-read in this
  //    push wrote its links from its own text, which may still name the old path).
  if (input.renames && input.renames.length > 0) {
    followRenames(records, input.renames.map(r => ({ from: companyPath(r.from), to: companyPath(r.to) })), input.scopes)
  }

  records.replaceProblems(input.repoKey, input.full ? null : [...touched], problems)
  records.setHead(input.repoKey, input.tip, at)
}

export interface RecordIndexerDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  recordFiles: RecordFileSource
  /**
   * Does the company have its shared folder (services/company-folder.ts)? Without one there are no
   * record files and no company types (`.acb/types/`): only the core and plugin types. Absent → yes.
   */
  hasCompanyFolder?: (companyId: string) => boolean
  /** As the engine's (`RecordEngineDeps.typeAudience`): a record file of such a type is in it too. */
  typeAudience: (companyId: string, type: string) => RecordAudience | null
  /** Types a migration retired in the company (`ApplyInput.retiredType`). Absent → none. */
  retiredType?: (companyId: string, type: string) => boolean
}

export function createRecordIndexer({ companyData, transactions, clock, recordFiles, hasCompanyFolder, typeAudience, retiredType }: RecordIndexerDeps) {
  const runs = new Map<string, { again: boolean; done: Promise<void> }>()

  async function indexCompany(companyId: string): Promise<void> {
    const handle = companyData.forCompany(companyId)
    if (!handle.records.settings().enabled) return
    transactions.run(() => ensureCoreTypes(handle.records, clock.now()))
    if (hasCompanyFolder && !hasCompanyFolder(companyId)) return
    const scopes = handle.scopes.listWithRules()
    const repos: Array<{ key: RecordRepoKey; scopeId: string | null; prefix: string; repo: Parameters<RecordFileSource['read']>[1] }> = [
      { key: 'company', scopeId: null, prefix: '', repo: { kind: 'company' } },
      ...scopes.filter(s => s.repoId !== null).map(s => ({
        key: `scope:${s.id}` as RecordRepoKey, scopeId: s.id, prefix: s.path, repo: { kind: 'scope' as const, repoId: s.repoId as string },
      })),
    ]
    for (const r of repos) {
      const read = await recordFiles.read(companyId, r.repo, handle.records.head(r.key))
      if (read.tip === null || (read.changes.length === 0 && read.renames.length === 0 && !read.full && read.tip === handle.records.head(r.key))) continue
      const tip = read.tip
      transactions.run(() => applyRecordChanges(handle.records, {
        repoKey: r.key, scopeId: r.scopeId, prefix: r.prefix, full: read.full, tip, at: clock.now(), changes: read.changes, renames: read.renames, scopes,
        typeAudience: type => typeAudience(companyId, type),
        ...(retiredType ? { retiredType: (type: string) => retiredType(companyId, type) } : {}),
      }))
    }
  }

  /**
   * Index the company now (if the feature is on). Calls while a run is going
   * share one more run after it. Never rejects: a failure is logged and the
   * next push retries from the last commit indexed.
   */
  function schedule(companyId: string): Promise<void> {
    const running = runs.get(companyId)
    if (running) { running.again = true; return running.done }
    const state = { again: false, done: Promise.resolve() }
    state.done = (async () => {
      try {
        do {
          state.again = false
          try {
            await indexCompany(companyId)
          } catch (err) {
            logError('records', 'Indexing the company map failed', err, { company: logId(companyId) })
          }
        } while (state.again)
      } finally {
        runs.delete(companyId)
      }
    })()
    runs.set(companyId, state)
    return state.done
  }

  return { schedule }
}

export type RecordIndexer = ReturnType<typeof createRecordIndexer>
