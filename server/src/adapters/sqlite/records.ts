/**
 * SQLite storage of the company map (ports/records.ts), bound to one
 * company: built only by the company handle (adapters/sqlite/company-data.ts),
 * every statement limited to `companyId`.
 *
 * Lists of ids are bound as one JSON array (`json_each(?)`), so a query never
 * builds SQL from values and never hits the bound-parameter limit.
 */
import type Database from 'better-sqlite3'
import { parseAiRunProcedure } from '../../../shared/core/ai-runs'
import { ledgerOriginOf, type ExternalReceipt, type LedgerEntry, type LedgerVia } from '../../../shared/core/record-ledger'
import { parseSkillUses } from '../../../shared/core/skill-uses'
import type { ResolvedWhoSubject } from '../../../shared/core/who-subjects'
import type {
  AudienceSubjectRef, DriveLinkMeta, RecordAccessRow, RecordAudience, RecordAudienceSubject, RecordCandidateFilter, RecordLinkRow, RecordMemberSet, RecordProblemRow, RecordRepoKey, RecordRepository,
  RecordRow, RecordStateRow, RecordTypeRow,
  Handed, MeetingEventRow,
} from '../../ports/records'
import { BUNDLE_PART_ENDED_ACTION, CORE_STATE_ACTION, coreTypeDefinitions, DECISION_VERSION, INTERACTION_VERSION, PROJECT_VERSION, MIGRATION_ACTOR, OUTSIDE_TIME_ACTION, REPLY_REQUEST_VERSION, TASK_VERSION } from '../../../shared/core/core-types'
import { canonicalTypeJson, RETIRED_INTERFACE_NAMES, type TypeDefinition } from '../../../shared/core/record-types'
import { driveLinkTarget } from '../../../shared/core/records'
import { CONTENT_REF_PREFIX } from '../../../shared/core/record-contents'
import { sqliteContentStore } from './record-contents'
import { sqliteUniqueKeys, UniqueKeyTaken } from './record-unique-keys'
import { skillUsesJson } from './skill-uses'
import { insertLedgerRow, insertMigrationLedgerRow } from './record-ledger-write'

/**
 * Members-only records (「この人たちだけ」, records.md "Members-only records"): marked by this value
 * in `personal_owner`, their readers in `record_viewers`. An older server build reads the marker
 * as an owner id no member has, so it shows the record to nobody (fails closed). It never leaves
 * this module: rows come out as `personalOwner: null, members: [...]`.
 */
const MEMBERS_ONLY = '@members'
/** The list of a marked row (`alias`: the records table's name in the statement), oldest added first. */
const membersColumn = (alias: string) => `CASE WHEN ${alias}.personal_owner = '${MEMBERS_ONLY}' THEN (SELECT json_group_array(user_id) FROM
  (SELECT v.user_id FROM record_viewers v WHERE v.company_id = ${alias}.company_id AND v.record_id = ${alias}.id ORDER BY v.added_at, v.user_id)) END AS members_json`
const membersOf = (json: string | null): string[] | null => {
  if (json === null) return null
  try {
    const list = JSON.parse(json) as unknown
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}
const ownerOf = (personalOwner: string | null) => personalOwner === MEMBERS_ONLY ? null : personalOwner
/**
 * The groups and departments on a marked row's list (`record_viewer_sets`), each with who is in it
 * now — read here, never stored, like a place rule's `memberIds` (permission-store.ts): changing a
 * group or who belongs to a department changes who reads at once.
 */
const memberSetsColumn = (alias: string) => `CASE WHEN ${alias}.personal_owner = '${MEMBERS_ONLY}' THEN (SELECT json_group_array(json_object(
    'type', s.subject_type, 'id', s.subject_id, 'memberIds', json(CASE s.subject_type
      WHEN 'group' THEN (SELECT json_group_array(g.user_id) FROM member_group_members g WHERE g.company_id = s.company_id AND g.group_id = s.subject_id)
      ELSE (SELECT json_group_array(d.user_id) FROM department_members d WHERE d.company_id = s.company_id AND d.department_id = s.subject_id) END)))
  FROM (SELECT * FROM record_viewer_sets v WHERE v.company_id = ${alias}.company_id AND v.record_id = ${alias}.id ORDER BY v.added_at, v.subject_type, v.subject_id) s) END AS sets_json`
const memberSetsOf = (json: string | null): RecordMemberSet[] | undefined => {
  if (json === null) return undefined
  try {
    const list = JSON.parse(json) as unknown
    if (!Array.isArray(list)) return []
    return list.flatMap((x: Record<string, unknown>) => (x && (x.type === 'group' || x.type === 'department') && typeof x.id === 'string')
      ? [{ type: x.type, id: x.id, memberIds: Array.isArray(x.memberIds) ? x.memberIds.filter((u): u is string => typeof u === 'string') : [] }]
      : [])
  } catch { return [] }
}

/**
 * A row's audience (records.md "Audiences"): its id and its subjects, each group / department with who is in
 * it now. NULL only when the row points at none — an id with no subject left is an audience of nobody.
 */
const audienceColumn = (alias: string) => `CASE WHEN ${alias}.audience_id IS NOT NULL THEN json_object('id', ${alias}.audience_id, 'subjects', json((
  SELECT json_group_array(json_object('type', s.subject_type, 'id', s.subject_id, 'memberIds', json(CASE s.subject_type
      WHEN 'group' THEN (SELECT json_group_array(g.user_id) FROM member_group_members g WHERE g.company_id = s.company_id AND g.group_id = s.subject_id)
      WHEN 'department' THEN (SELECT json_group_array(d.user_id) FROM department_members d WHERE d.company_id = s.company_id AND d.department_id = s.subject_id)
      ELSE '[]' END)))
  FROM record_audience_subjects s WHERE s.company_id = ${alias}.company_id AND s.audience_id = ${alias}.audience_id))) END AS audience_json`
/**
 * A record's type's own audience (records.md "Audiences"), read from the newest version of its type: each subject with
 * who it names now — a `field` the member its record's field holds, a `role` the holders its plugin gave it (none when
 * no plugin stored the type). NULL when the type declares none. Read with the row, so the 担当 changed in a write
 * changes who reads in that same write.
 */
const typeAudienceColumn = (alias: string) => `(SELECT CASE WHEN t.audience IS NOT NULL THEN (
  SELECT json_group_array(json_object('type', json_extract(a.value, '$.type'), 'id', json_extract(a.value, '$.id'), 'memberIds', json(CASE json_extract(a.value, '$.type')
      WHEN 'field' THEN (SELECT json_group_array(v) FROM (SELECT json_extract(st.fields, '$.' || json_extract(a.value, '$.id')) AS v FROM record_state st
        WHERE st.company_id = ${alias}.company_id AND st.record_id = ${alias}.id) WHERE typeof(v) = 'text')
      WHEN 'role' THEN coalesce((SELECT ra.user_ids FROM plugin_role_assignments ra
        WHERE ra.company_id = ${alias}.company_id AND ra.plugin_id = t.plugin_id AND ra.role = json_extract(a.value, '$.id')), '[]')
      ELSE '[]' END)))
  FROM json_each(t.audience) a) END
  FROM (SELECT audience, plugin_id FROM record_types WHERE company_id = ${alias}.company_id AND name = ${alias}.type ORDER BY version DESC LIMIT 1) t) AS type_audience_json`
/** Anything unreadable names nobody (owners and admins alone), never none. */
const typeAudienceOf = (json: string | null): ResolvedWhoSubject[] | null => {
  if (json === null) return null
  try {
    const v = JSON.parse(json) as Array<{ type: unknown; id: unknown; memberIds: unknown }>
    return v.flatMap(s => ((s.type === 'field' || s.type === 'role') && typeof s.id === 'string'
      ? [{ type: s.type, id: s.id, memberIds: Array.isArray(s.memberIds) ? s.memberIds.filter((u): u is string => typeof u === 'string') : [] }]
      : []))
  } catch { return [] }
}
const AUDIENCE_SUBJECTS: readonly string[] = ['everyone', 'department', 'group', 'user'] satisfies RecordAudienceSubject['type'][]
/** Anything unreadable is an audience of nobody (owners and admins alone), never none. */
const audienceOf = (json: string | null): RecordAudience | null => {
  if (json === null) return null
  try {
    const v = JSON.parse(json) as { id: string; subjects: Array<{ type: string; id: string; memberIds?: string[] }> }
    return {
      id: v.id,
      subjects: v.subjects.filter(s => AUDIENCE_SUBJECTS.includes(s.type)).map(s => ({
        type: s.type as RecordAudienceSubject['type'], id: s.id,
        ...(s.type === 'group' || s.type === 'department' ? { memberIds: s.memberIds ?? [] } : {}),
      })),
    }
  } catch { return { id: '', subjects: [] } }
}

type Row = {
  id: string; type: string; type_version: number | null; scope_id: string | null; path: string | null; folder: string | null; personal_owner: string | null
  members_json: string | null; sets_json: string | null; audience_json: string | null; type_audience_json: string | null; title: string; summary: string; created_at: string; updated_at: string; removed_at: string | null
}
const COLUMNS = `id, type, type_version, scope_id, path, folder, personal_owner, ${membersColumn('records')}, ${memberSetsColumn('records')}, ${audienceColumn('records')}, ${typeAudienceColumn('records')}, title, summary, created_at, updated_at, removed_at`
/** `memberSets` only on a marked row that has some (absent otherwise, so a row of people reads exactly as before). */
const withSets = (json: string | null) => { const sets = memberSetsOf(json); return sets === undefined || sets.length === 0 ? {} : { memberSets: sets } }
const toRecord = (r: Row): RecordRow => ({
  id: r.id, type: r.type, typeVersion: r.type_version, scopeId: r.scope_id, path: r.path, folder: r.folder, personalOwner: ownerOf(r.personal_owner),
  members: membersOf(r.members_json), ...withSets(r.sets_json), audience: audienceOf(r.audience_json), typeAudience: typeAudienceOf(r.type_audience_json), title: r.title, summary: r.summary, createdAt: r.created_at, updatedAt: r.updated_at, removedAt: r.removed_at,
})
type LinkRow = { source_id: string; name: string; position: number; target_id: string | null; target_path: string | null; created_by: string | null; target_meta: string | null }
/** A Drive link's kept facts (records.md "Drive and PC file links"); anything unreadable is none. */
function driveMetaOf(text: string | null): DriveLinkMeta | null {
  if (!text) return null
  try {
    const v = JSON.parse(text) as Record<string, unknown>
    if (typeof v !== 'object' || v === null || typeof v.name !== 'string' || typeof v.linkedAt !== 'string') return null
    return {
      name: v.name, linkedAt: v.linkedAt,
      revisionId: typeof v.revisionId === 'string' ? v.revisionId : null,
      sha256: typeof v.sha256 === 'string' ? v.sha256 : null,
      mimeType: typeof v.mimeType === 'string' ? v.mimeType : null,
    }
  } catch {
    return null
  }
}
const toLink = (r: LinkRow): RecordLinkRow => {
  const drive = driveMetaOf(r.target_meta)
  return { sourceId: r.source_id, name: r.name, position: r.position, targetId: r.target_id, targetPath: r.target_path, createdBy: r.created_by ?? null, ...(drive ? { drive } : {}) }
}

type LedgerRow = {
  record_id: string; version: number; action: string; from_state: string | null; to_state: string | null; actor_id: string
  actor_kind: LedgerEntry['actorKind']; actor_source: string | null; at: string; note: string; changes: string; attachments: string
  decision: string | null; is_decision: number; type_version: number | null; reverses_version: number | null
  proposed_by: string | null; conversation_id: string | null; receipt: string | null; on_behalf_of: string | null; run_id: string | null
  procedure: string | null; skills: string | null; via: string | null; asked_by: string | null; site_run_id: string | null
}
const toLedger = (r: LedgerRow): LedgerEntry => ({
  recordId: r.record_id, version: r.version, action: r.action, fromState: r.from_state, toState: r.to_state, actorId: r.actor_id,
  actorKind: r.actor_kind, actorSource: r.actor_source, at: r.at, note: r.note, changes: JSON.parse(r.changes), attachments: JSON.parse(r.attachments),
  decision: r.decision ? JSON.parse(r.decision) : null, isDecision: r.is_decision === 1, typeVersion: r.type_version, reversesVersion: r.reverses_version,
  proposedBy: r.proposed_by === 'ai' ? 'ai' : null, conversationId: r.conversation_id,
  receipt: r.receipt ? JSON.parse(r.receipt) as ExternalReceipt : null,
  runId: r.run_id,
  ...(r.run_id ? { procedure: parseAiRunProcedure(r.procedure) } : {}),
  ...(r.skills ? { skills: parseSkillUses(r.skills) } : {}),
  ...(r.on_behalf_of ? { onBehalfOf: r.on_behalf_of } : {}),
  ...(r.via ? { via: parseLedgerVia(r.via) } : {}),
  ...(r.asked_by ? { askedBy: r.asked_by } : {}),
  ...(r.site_run_id ? { siteRunId: r.site_run_id } : {}),
})

/** A stored `via` (`{ plugin, version }`), or null when it is not that shape. */
function parseLedgerVia(text: string): LedgerVia | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown>
    return v && typeof v.plugin === 'string' && typeof v.version === 'string' ? { plugin: v.plugin, version: v.version } : null
  } catch { return null }
}

/** Where the content id starts in a reference (`acb-content:<id>:…`, 1-based for substr). */
const CONTENT_ID_AT = CONTENT_REF_PREFIX.length + 1

/** A LIKE pattern matching `text` anywhere, with %, _ and \ taken literally. */
function likeAnywhere(text: string): string {
  return `%${text.replace(/[\\%_]/g, m => `\\${m}`)}%`
}

/**
 * The core types stop naming a business plugin's types (owner decision 2026-11-01
 * night, records.md "Core interfaces"): links to `deal` / `customer` became links to
 * the `bundle` / `counterpart` interfaces, the `minutes` type became `meeting`
 * (会議), and the links named `minutes` / `about` were renamed. Production had no
 * record data then; staging data is carried over at startup (db/index.ts, every
 * company), idempotently — every statement matches only the old shape, so a second
 * run changes nothing — in one transaction per company:
 *
 * - records of type `minutes` become `meeting` (version 1 of the new type); their
 *   ids (`minutes-…`) stay, so the ledger, contents, notices and the app's
 *   consultations that point at them stay valid;
 * - link rows of core records are renamed: task / interaction / meeting
 *   `customer` → `counterpart`, interaction / meeting / decision `deal` → `bundle`,
 *   approval / outbound_message `about` → `bundle`, approval / outbound_message /
 *   decision `minutes` → `meeting`;
 * - an interaction's text field `counterpart` becomes `counterpart_text` (the
 *   name `counterpart` is now its link);
 * - the stored core definitions of `minutes` are dropped (the type no longer
 *   exists; a company's own file definition, if any, is left alone).
 *
 * The ledger is history and is not rewritten: an old `links.deal` entry no longer
 * matches a link of the type, so undoing it answers CHANGED_SINCE.
 */
export function migrateCompanyCoreInterfaceLinks(conn: Database.Database, companyId: string): { records: number; links: number } {
  return conn.transaction(() => {
    const records = conn.prepare(`UPDATE records SET type = 'meeting', type_version = 1 WHERE company_id = ? AND type = 'minutes'`).run(companyId).changes
    const rename = conn.prepare(`
      UPDATE record_links SET name = ?
      WHERE company_id = ? AND name = ? AND source_id IN (
        SELECT r.id FROM records r WHERE r.company_id = ? AND r.type IN (SELECT value FROM json_each(?)))
    `)
    const renames: Array<{ old: string; renamed: string; types: string[] }> = [
      { old: 'customer', renamed: 'counterpart', types: ['task', 'interaction', 'meeting'] },
      { old: 'deal', renamed: 'bundle', types: ['interaction', 'meeting', 'decision'] },
      { old: 'about', renamed: 'bundle', types: ['approval', 'outbound_message'] },
      { old: 'minutes', renamed: 'meeting', types: ['approval', 'outbound_message', 'decision'] },
    ]
    let links = 0
    for (const r of renames) links += rename.run(r.renamed, companyId, r.old, companyId, JSON.stringify(r.types)).changes
    conn.prepare(`
      UPDATE record_state SET fields = json_set(json_remove(fields, '$.counterpart'), '$.counterpart_text', json_extract(fields, '$.counterpart'))
      WHERE company_id = ? AND json_valid(fields) AND json_type(fields, '$.counterpart') IS NOT NULL AND record_id IN (
        SELECT r.id FROM records r WHERE r.company_id = ? AND r.type = 'interaction')
    `).run(companyId, companyId)
    conn.prepare(`DELETE FROM record_types WHERE company_id = ? AND name = 'minutes' AND source = 'core'`).run(companyId)
    return { records, links }
  })()
}

/**
 * The retired interface names rewritten in a company's stored type definitions (owner decision 2026-12-18,
 * 「全部最新の型の型にする」: `request` → `work`, `counterpart` → `actor`, `prepared` → `artifact`,
 * `RETIRED_INTERFACE_NAMES`). Since then no reader takes an old name as an interface, so every stored version —
 * core, a plugin's, a company's own `.acb/types/` file — is rewritten once, in place: its `implements` and the
 * target of every link to an interface (`targetIsInterface`). Nothing else changes: not the version (the core's
 * shipped definitions carry the new names at the same versions, so a rewritten core row equals the shipped one),
 * not a link's or a field's name (`counterpart_kind`, the links named `counterpart` / `prepared` keep their names:
 * design §5-1/§5-2), not a record, a link row or the ledger. Forward only and idempotent: a row already written
 * with the new names is left as it is, so a second run changes nothing. One transaction per company.
 */
export function migrateCompanyRetiredInterfaceNames(conn: Database.Database, companyId: string): number {
  const renamed = (name: string): string => (Object.prototype.hasOwnProperty.call(RETIRED_INTERFACE_NAMES, name) ? RETIRED_INTERFACE_NAMES[name] : name)
  return conn.transaction(() => {
    const rows = conn.prepare(`SELECT name, version, definition FROM record_types WHERE company_id = ?`).all(companyId) as Array<{ name: string; version: number; definition: string }>
    const update = conn.prepare(`UPDATE record_types SET definition = ? WHERE company_id = ? AND name = ? AND version = ?`)
    let changed = 0
    for (const row of rows) {
      const def = JSON.parse(row.definition) as TypeDefinition
      let touched = false
      if (Array.isArray(def.implements)) {
        const next: string[] = []
        for (const i of def.implements) {
          const now = renamed(i)
          if (now === i) { next.push(i); continue }
          touched = true
          // An interface claimed under both names would now be claimed twice: the renamed copy goes (a list written
          // with the current names only is left exactly as stored).
          if (!next.includes(now) && !def.implements.includes(now)) next.push(now)
        }
        def.implements = next
      }
      for (const l of Object.values(def.links ?? {})) {
        if (!l.targetIsInterface) continue
        const now = renamed(l.target)
        if (now !== l.target) { l.target = now; touched = true }
      }
      if (!touched) continue
      update.run(canonicalTypeJson(def), companyId, row.name, row.version)
      changed++
    }
    return changed
  })()
}

/**
 * Meeting version 2 (records.md "Outside time"): every meeting whose server values have
 * `meeting_at` but no `occurred_at` gets it, as a new ledger entry (action
 * OUTSIDE_TIME_ACTION, the server's migration actor) with a compare-and-set on the
 * version — the ledger stays the record's history and replays to the same values.
 * Idempotent: a meeting carried over (or written by the version 2 intake) is skipped.
 */
export function migrateCompanyOutsideTimes(conn: Database.Database, companyId: string, at: string): number {
  return conn.transaction(() => {
    const rows = conn.prepare(`
      SELECT s.record_id, s.state, s.version, json_extract(s.fields, '$.meeting_at') AS meeting_at FROM record_state s
      JOIN records r ON r.company_id = s.company_id AND r.id = s.record_id
      WHERE s.company_id = ? AND r.type = 'meeting' AND json_valid(s.fields)
        AND json_type(s.fields, '$.meeting_at') = 'text' AND json_type(s.fields, '$.occurred_at') IS NULL
    `).all(companyId) as Array<{ record_id: string; state: string | null; version: number; meeting_at: string }>
    const write = conn.prepare(`
      UPDATE record_state SET fields = json_set(fields, '$.occurred_at', ?), version = version + 1, updated_at = ?
      WHERE company_id = ? AND record_id = ? AND version = ?
    `)
    // The record now holds what version 2 asks (the index row says which version it was made under).
    const version2 = conn.prepare(`UPDATE records SET type_version = 2 WHERE company_id = ? AND id = ? AND (type_version IS NULL OR type_version < 2)`)
    let moved = 0
    for (const r of rows) {
      if (write.run(r.meeting_at, at, companyId, r.record_id, r.version).changes !== 1) continue
      version2.run(companyId, r.record_id)
      insertMigrationLedgerRow(conn, companyId, {
        recordId: r.record_id, version: r.version + 1, action: OUTSIDE_TIME_ACTION, fromState: r.state, toState: r.state, actorId: MIGRATION_ACTOR.id,
        actorKind: MIGRATION_ACTOR.kind, actorSource: MIGRATION_ACTOR.source, at,
        changes: JSON.stringify([{ field: 'occurred_at', before: null, after: r.meeting_at }]), typeVersion: 2,
      })
      moved++
    }
    return moved
  })()
}

/**
 * Meeting version 4 (minutes.md "A まとまり chosen later"): a meeting left in version 3's
 * `bundle_waiting` / `bundle_working` (an AI run for the まとまり's part, which is no more) goes back
 * to `read`, as a new ledger entry (action BUNDLE_PART_ENDED_ACTION, the server's migration
 * actor — cause `system`, never a person) with a compare-and-set on the version. Idempotent:
 * nothing is left in those states afterwards.
 */
export function migrateCompanyBundleParts(conn: Database.Database, companyId: string, at: string): number {
  return conn.transaction(() => {
    const rows = conn.prepare(`
      SELECT s.record_id, s.state, s.version FROM record_state s
      JOIN records r ON r.company_id = s.company_id AND r.id = s.record_id
      WHERE s.company_id = ? AND r.type = 'meeting' AND s.state IN ('bundle_waiting', 'bundle_working')
    `).all(companyId) as Array<{ record_id: string; state: string; version: number }>
    const write = conn.prepare(`UPDATE record_state SET state = 'read', version = version + 1, updated_at = ? WHERE company_id = ? AND record_id = ? AND version = ?`)
    const version4 = conn.prepare(`UPDATE records SET type_version = 4 WHERE company_id = ? AND id = ? AND (type_version IS NULL OR type_version < 4)`)
    let moved = 0
    for (const r of rows) {
      if (write.run(at, companyId, r.record_id, r.version).changes !== 1) continue
      version4.run(companyId, r.record_id)
      insertMigrationLedgerRow(conn, companyId, {
        recordId: r.record_id, version: r.version + 1, action: BUNDLE_PART_ENDED_ACTION, fromState: r.state, toState: 'read', actorId: MIGRATION_ACTOR.id,
        actorKind: MIGRATION_ACTOR.kind, actorSource: MIGRATION_ACTOR.source, at,
        changes: JSON.stringify([{ field: 'state', before: r.state, after: 'read' }]), typeVersion: 4,
      })
      moved++
    }
    return moved
  })()
}

/**
 * A core type's live records in a state only the company's definition had (no longer used:
 * shared/core/core-type-extension.ts) go to one of the core's — the operator's command (cli/type-extensions.ts, which
 * says which states may be left and entered). As the startup moves: one ledger entry each by the migration actor, a
 * compare-and-set on the version, no value changed. Returns how many moved.
 */
export function moveCompanyRecordsToCoreState(conn: Database.Database, companyId: string, m: { type: string; from: string; to: string; typeVersion: number; at: string }): number {
  return conn.transaction(() => {
    const rows = conn.prepare(`
      SELECT s.record_id, s.version FROM record_state s JOIN records r ON r.company_id = s.company_id AND r.id = s.record_id
      WHERE s.company_id = ? AND r.type = ? AND r.removed_at IS NULL AND s.state = ?
    `).all(companyId, m.type, m.from) as Array<{ record_id: string; version: number }>
    const write = conn.prepare('UPDATE record_state SET state = ?, version = version + 1, updated_at = ? WHERE company_id = ? AND record_id = ? AND version = ?')
    for (const r of rows) {
      if (write.run(m.to, m.at, companyId, r.record_id, r.version).changes !== 1) throw new Error('a record changed meanwhile')
      insertMigrationLedgerRow(conn, companyId, {
        recordId: r.record_id, version: r.version + 1, action: CORE_STATE_ACTION, fromState: m.from, toState: m.to, actorId: MIGRATION_ACTOR.id,
        actorKind: MIGRATION_ACTOR.kind, actorSource: MIGRATION_ACTOR.source, at: m.at,
        changes: JSON.stringify([{ field: 'state', before: m.from, after: m.to }]), typeVersion: m.typeVersion,
      })
    }
    return rows.length
  }).immediate()
}

/**
 * Task versions 9 and up (records.md "Task version 9"): every task of a company whose map holds the task
 * type is moved to `TASK_VERSION`. The core definition of that version is stored first when no
 * version at least as new is there (as `ensureCoreTypes` would on the next index run), so the
 * engine answers by it from the first request. Only the index row's `type_version` changes — no
 * value does (9 only adds), so no ledger entry and nothing in the 経緯. Idempotent; returns the
 * tasks moved.
 */
export function migrateCompanyTaskVersion(conn: Database.Database, companyId: string, at: string): number {
  return migrateCompanyCoreTypeVersion(conn, companyId, 'task', TASK_VERSION, at)
}

/**
 * The same for decisions (decision version 6, records.md "Decisions": `DECISION_VERSION`). Additive:
 * no value changes, no ledger entry.
 */
export function migrateCompanyDecisionVersion(conn: Database.Database, companyId: string, at: string): number {
  return migrateCompanyCoreTypeVersion(conn, companyId, 'decision', DECISION_VERSION, at)
}

/** The same for 返事のお願い (reply_request version 6: `ai_on_request`, `REPLY_REQUEST_VERSION`). Additive. */
export function migrateCompanyReplyRequestVersion(conn: Database.Database, companyId: string, at: string): number {
  return migrateCompanyCoreTypeVersion(conn, companyId, 'reply_request', REPLY_REQUEST_VERSION, at)
}

/** The same for 来た連絡 (interaction version 9: `ai_on_request` on 「済んだ」, `INTERACTION_VERSION`). Additive. */
export function migrateCompanyInteractionVersion(conn: Database.Database, companyId: string, at: string): number {
  return migrateCompanyCoreTypeVersion(conn, companyId, 'interaction', INTERACTION_VERSION, at)
}

/** The same for the core プロジェクト (project version 3: `ai_on_request: [owner]`, `PROJECT_VERSION`). Additive. */
export function migrateCompanyProjectVersion(conn: Database.Database, companyId: string, at: string): number {
  return migrateCompanyCoreTypeVersion(conn, companyId, 'project', PROJECT_VERSION, at)
}

/** A core definition kept as its version's row, unless that number is taken (`ensureCoreTypes` and the startup moves alike). */
function keepCoreTypeRow(conn: Database.Database, companyId: string, def: TypeDefinition, at: string): void {
  conn.prepare(`INSERT INTO record_types (company_id, name, version, definition, source, commit_sha, created_at) VALUES (?, ?, ?, ?, 'core', NULL, ?)
    ON CONFLICT (company_id, name, version) DO NOTHING`).run(companyId, def.name, def.version, canonicalTypeJson(def), at)
}

/** One core type's records moved to `version` (the core definition kept first when missing). */
function migrateCompanyCoreTypeVersion(conn: Database.Database, companyId: string, type: string, version: number, at: string): number {
  return conn.transaction(() => {
    const stored = conn.prepare(`SELECT MAX(version) AS v FROM record_types WHERE company_id = ? AND name = ?`).get(companyId, type) as { v: number | null }
    if (stored.v === null) return 0
    const def = coreTypeDefinitions().find(d => d.name === type)
    if (!def || def.version !== version) throw new Error(`core ${type} definition is not at version ${version}`)
    keepCoreTypeRow(conn, companyId, def, at)
    return conn.prepare(`UPDATE records SET type_version = ? WHERE company_id = ? AND type = ? AND (type_version IS NULL OR type_version < ?)`)
      .run(version, companyId, type, version).changes
  })()
}

export function sqliteRecordRepository(conn: Database.Database, companyId: string): RecordRepository {
  // Titles, summaries, content fields, notes and reasons live in the content store
  // (./record-contents.ts): stored as references on the way in, resolved on the way out.
  const contents = sqliteContentStore(conn, companyId)
  const keys = sqliteUniqueKeys(conn, companyId)
  /** A state row's values as an object (an unreadable one holds nothing). */
  const valuesOf = (json: string): Record<string, unknown> => { try { const v = JSON.parse(json) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {} } catch { return {} } }
  /** The record's values now (resolved), or null when it has none yet. */
  const valuesNow = (recordId: string): Record<string, unknown> | null => { const s = repo.states([recordId])[0]; return s ? valuesOf(s.fields) : null }
  const resolveRows = (rows: RecordRow[]): RecordRow[] => {
    const resolve = contents.resolver(rows.flatMap(r => [{ recordId: r.id, value: r.title }, { recordId: r.id, value: r.summary }]))
    return rows.map(r => ({ ...r, title: resolve(r.id, r.title), summary: resolve(r.id, r.summary) }))
  }
  /** One calendar event as the minutes' discovery knows it (`meeting_events`). */
  function meetingEventRow(eventKey: string): MeetingEventRow | null {
    const r = conn.prepare('SELECT event_key, record_id, private, tries, next_at FROM meeting_events WHERE company_id = ? AND event_key = ?').get(companyId, eventKey) as
      { event_key: string; record_id: string | null; private: number; tries: number; next_at: string | null } | undefined
    return r ? { eventKey: r.event_key, recordId: r.record_id, private: r.private === 1, tries: r.tries, nextAt: r.next_at } : null
  }

  /** The WHERE parts of a candidate query (after `r.company_id = ?`, whose value is the first parameter). */
  function candidateWhere(filter: RecordCandidateFilter): { where: string[]; params: unknown[] } {
    const where: string[] = []
    const params: unknown[] = [companyId]
    if (filter.types) { where.push('r.type IN (SELECT value FROM json_each(?))'); params.push(JSON.stringify(filter.types)) }
    if (filter.ids) { where.push('r.id IN (SELECT value FROM json_each(?))'); params.push(JSON.stringify(filter.ids)) }
    if (filter.states) { where.push('s.state IN (SELECT value FROM json_each(?))'); params.push(JSON.stringify(filter.states)) }
    for (const f of filter.fields ?? []) {
      const values = f.values.filter(v => v !== null)
      const parts: string[] = []
      if (values.length > 0) {
        parts.push('json_extract(s.fields, ?) IN (SELECT value FROM json_each(?))')
        params.push(`$.${f.name}`, JSON.stringify(values))
      }
      if (f.values.includes(null)) { parts.push('json_extract(s.fields, ?) IS NULL'); params.push(`$.${f.name}`) }
      where.push(parts.length > 0 ? `(${parts.join(' OR ')})` : '0')
    }
    for (const c of filter.contains ?? []) {
      // A tags value is the JSON text of an array of strings; anything else holds no tag.
      where.push(`EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(json_extract(s.fields, ?)) AND json_type(json_extract(s.fields, ?)) = 'array'
        THEN json_extract(s.fields, ?) ELSE '[]' END) t WHERE t.type = 'text' AND t.value = ?)`)
      const at = `$.${c.name}`
      params.push(at, at, at, c.tag)
    }
    for (const r of filter.ranges ?? []) {
      if (r.gte !== undefined) { where.push('json_extract(s.fields, ?) >= ?'); params.push(`$.${r.name}`, r.gte) }
      if (r.lt !== undefined) { where.push('json_extract(s.fields, ?) < ?'); params.push(`$.${r.name}`, r.lt) }
    }
    if (filter.changedSince !== undefined) { where.push('s.updated_at >= ?'); params.push(filter.changedSince) }
    if (filter.finishedSince) {
      // Now in a final state of its type, entered (from another state) at or after `since`.
      // `+l.at`: read each record's own entries, never every entry of the company since then for each record.
      where.push(`r.type || ' ' || s.state IN (SELECT json_extract(value, '$.type') || ' ' || json_extract(value, '$.state') FROM json_each(?))`)
      params.push(JSON.stringify(filter.finishedSince.finals))
      where.push(`EXISTS (SELECT 1 FROM record_ledger l WHERE l.company_id = r.company_id AND l.record_id = r.id AND l.to_state = s.state
        AND (l.from_state IS NULL OR l.from_state <> l.to_state) AND +l.at >= ?)`)
      params.push(filter.finishedSince.since)
    }
    if (filter.link) {
      where.push('EXISTS (SELECT 1 FROM record_links k WHERE k.company_id = r.company_id AND k.source_id = r.id AND k.name = ? AND k.target_id = ?)')
      params.push(filter.link.name, filter.link.id)
    }
    if (filter.notOwnerOnlyOfOthers !== undefined) {
      // An owner-only record of anyone else is never readable to this member (`@members` marks a list: kept for the reader).
      where.push(`(r.personal_owner IS NULL OR r.personal_owner = ? OR r.personal_owner = '${MEMBERS_ONLY}')`)
      params.push(filter.notOwnerOnlyOfOthers)
    }
    if (filter.text) {
      // Title and summary are in the content store (an erased one matches nothing); a row
      // written before the store (or by an older build) still holds its text.
      where.push(`(EXISTS (SELECT 1 FROM record_contents c WHERE c.company_id = r.company_id AND c.record_id = r.id AND c.text IS NOT NULL
          AND c.id IN (substr(r.title, ${CONTENT_ID_AT}, 32), substr(r.summary, ${CONTENT_ID_AT}, 32)) AND c.text LIKE ? ESCAPE '\\')
        OR (r.title NOT LIKE '${CONTENT_REF_PREFIX}%' AND r.title LIKE ? ESCAPE '\\')
        OR (r.summary NOT LIKE '${CONTENT_REF_PREFIX}%' AND r.summary LIKE ? ESCAPE '\\'))`)
      params.push(likeAnywhere(filter.text), likeAnywhere(filter.text), likeAnywhere(filter.text))
    }
    return { where, params }
  }

  const addAudienceSubjects = (id: string, subjects: readonly AudienceSubjectRef[], at: string, by: string) => {
    for (const s of subjects) {
      conn.prepare('INSERT INTO record_audience_subjects (company_id, audience_id, subject_type, subject_id, added_at, added_by) VALUES (?, ?, ?, ?, ?, ?)')
        .run(companyId, id, s.type, s.id, at, by)
    }
  }
  const accessRow = (r: { id: string; type: string; scope_id: string | null; path: string | null; folder: string | null; personal_owner: string | null; members_json: string | null; sets_json: string | null; audience_json: string | null; type_audience_json: string | null }): RecordAccessRow =>
    ({ id: r.id, type: r.type, scopeId: r.scope_id, path: r.path, folder: r.folder, personalOwner: ownerOf(r.personal_owner), members: membersOf(r.members_json), ...withSets(r.sets_json), audience: audienceOf(r.audience_json), typeAudience: typeAudienceOf(r.type_audience_json) })

  const repo: RecordRepository = {
    settings() {
      const r = conn.prepare('SELECT enabled, updated_at, updated_by FROM record_settings WHERE company_id = ?').get(companyId) as
        { enabled: number; updated_at: string; updated_by: string | null } | undefined
      return r ? { enabled: r.enabled === 1, updatedAt: r.updated_at, updatedBy: r.updated_by } : { enabled: false, updatedAt: null, updatedBy: null }
    },
    setEnabled(enabled, by, at) {
      conn.prepare(`
        INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?)
        ON CONFLICT(company_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      `).run(companyId, enabled ? 1 : 0, at, by)
    },
    minutesFolder() {
      const r = conn.prepare('SELECT minutes_folder FROM record_settings WHERE company_id = ?').get(companyId) as { minutes_folder: string | null } | undefined
      return r?.minutes_folder ?? null
    },
    setMinutesFolder(folder, by, at) {
      // A new row keeps the feature off (enabled 0); an existing row keeps its switch.
      conn.prepare(`
        INSERT INTO record_settings (company_id, enabled, updated_at, updated_by, minutes_folder) VALUES (?, 0, ?, ?, ?)
        ON CONFLICT(company_id) DO UPDATE SET minutes_folder = excluded.minutes_folder, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      `).run(companyId, at, by, folder)
    },
    meetingIntake() {
      const r = conn.prepare('SELECT meeting_intake FROM record_settings WHERE company_id = ?').get(companyId) as { meeting_intake: string | null } | undefined
      return r?.meeting_intake ?? null
    },
    setMeetingIntake(value, by, at) {
      // A new row keeps the feature off (enabled 0); an existing row keeps its switch.
      conn.prepare(`
        INSERT INTO record_settings (company_id, enabled, updated_at, updated_by, meeting_intake) VALUES (?, 0, ?, ?, ?)
        ON CONFLICT(company_id) DO UPDATE SET meeting_intake = excluded.meeting_intake, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      `).run(companyId, at, by, value)
    },
    meetingBundleDays() {
      const r = conn.prepare('SELECT meeting_bundle_days FROM record_settings WHERE company_id = ?').get(companyId) as { meeting_bundle_days: number | null } | undefined
      return r?.meeting_bundle_days ?? null
    },
    setMeetingBundleDays(days, by, at) {
      // A new row keeps the feature off (enabled 0); an existing row keeps its switch.
      conn.prepare(`
        INSERT INTO record_settings (company_id, enabled, updated_at, updated_by, meeting_bundle_days) VALUES (?, 0, ?, ?, ?)
        ON CONFLICT(company_id) DO UPDATE SET meeting_bundle_days = excluded.meeting_bundle_days, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      `).run(companyId, at, by, days)
    },

    typeVersions() {
      return (conn.prepare('SELECT name, version, definition, source, commit_sha, created_at, plugin_id FROM record_types WHERE company_id = ? ORDER BY name, version')
        .all(companyId) as Array<{ name: string; version: number; definition: string; source: 'file' | 'core' | 'plugin'; commit_sha: string | null; created_at: string; plugin_id: string | null }>)
        .map(r => ({ name: r.name, version: r.version, definition: r.definition, source: r.source, commitSha: r.commit_sha, createdAt: r.created_at, ...(r.plugin_id ? { pluginId: r.plugin_id } : {}) }))
    },
    typeCounts() {
      return conn.prepare('SELECT type, COUNT(*) AS count FROM records WHERE company_id = ? AND removed_at IS NULL GROUP BY type ORDER BY type')
        .all(companyId) as Array<{ type: string; count: number }>
    },
    insertTypeVersion(row: RecordTypeRow) {
      // `audience`: the definition's own, copied here only (migrateRecordTypeAudience), so it cannot differ from it.
      conn.prepare(`INSERT INTO record_types (company_id, name, version, definition, source, commit_sha, created_at, plugin_id, audience)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN json_type(?, '$.audience') = 'array' THEN json_extract(?, '$.audience') END)`)
        .run(companyId, row.name, row.version, row.definition, row.source, row.commitSha, row.createdAt, row.pluginId ?? null, row.definition, row.definition)
    },

    keepCoreType: (def, at) => keepCoreTypeRow(conn, companyId, def, at),

    find(id) {
      const r = conn.prepare(`SELECT ${COLUMNS} FROM records WHERE company_id = ? AND id = ?`).get(companyId, id) as Row | undefined
      return r ? resolveRows([toRecord(r)])[0] : null
    },
    findByPath(path) {
      const r = conn.prepare(`SELECT ${COLUMNS} FROM records WHERE company_id = ? AND path = ? AND removed_at IS NULL`).get(companyId, path) as Row | undefined
      return r ? resolveRows([toRecord(r)])[0] : null
    },
    fileRecordsIn(scopeId) {
      const rows = (conn.prepare(`SELECT ${COLUMNS} FROM records WHERE company_id = ? AND path IS NOT NULL AND removed_at IS NULL AND scope_id IS ?`)
        .all(companyId, scopeId) as Row[]).map(toRecord)
      return resolveRows(rows)
    },
    upsert(row) {
      if (Array.isArray(row.members) && row.personalOwner) throw new Error('a record is owner-only or members-only, not both')
      if (Array.isArray(row.members)) {
        // Members-only is written on insert only: an existing row keeps its place, so asking for a
        // list on one that is not already members-only would leave it wider than asked (fail closed).
        const was = conn.prepare('SELECT personal_owner FROM records WHERE company_id = ? AND id = ?').get(companyId, row.id) as { personal_owner: string | null } | undefined
        if (was && was.personal_owner !== MEMBERS_ONLY) throw new Error('members asked for an existing record that is not members-only')
      }
      if (row.audience) {
        // Likewise: an existing row keeps its audience, so asking for another would leave it wider than asked.
        const was = conn.prepare('SELECT audience_id FROM records WHERE company_id = ? AND id = ?').get(companyId, row.id) as { audience_id: string | null } | undefined
        if (was && was.audience_id !== row.audience.id) throw new Error('an existing record does not change its audience')
      }
      const b = contents.batch(row.id, row.type)
      const title = b.put(row.title)
      const summary = b.put(row.summary)
      conn.prepare(`
        INSERT INTO records (company_id, id, type, type_version, scope_id, path, folder, personal_owner, audience_id, title, summary, created_at, updated_at, removed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(company_id, id) DO UPDATE SET type = excluded.type, type_version = excluded.type_version, scope_id = excluded.scope_id,
          path = excluded.path, folder = excluded.folder, title = excluded.title, summary = excluded.summary,
          updated_at = excluded.updated_at, removed_at = excluded.removed_at
      `).run(companyId, row.id, row.type, row.typeVersion, row.scopeId, row.path, row.folder, Array.isArray(row.members) ? MEMBERS_ONLY : row.personalOwner ?? null,
        row.audience?.id ?? null, title, summary, row.createdAt, row.updatedAt, row.removedAt)
      b.flush(row.updatedAt)
    },
    setPlace(id, place, at) {
      conn.prepare('UPDATE records SET folder = ?, personal_owner = ?, updated_at = ? WHERE company_id = ? AND id = ?')
        .run(place.folder, place.personalOwner, at, companyId, id)
      // No longer members-only: its list goes (the ledger keeps who was on it).
      conn.prepare('DELETE FROM record_viewers WHERE company_id = ? AND record_id = ?').run(companyId, id)
      conn.prepare('DELETE FROM record_viewer_sets WHERE company_id = ? AND record_id = ?').run(companyId, id)
    },
    giveAudience(id, audienceId, at) {
      const was = conn.prepare('SELECT audience_id FROM records WHERE company_id = ? AND id = ?').get(companyId, id) as { audience_id: string | null } | undefined
      if (was?.audience_id != null && was.audience_id !== audienceId) throw new Error('a record does not change its audience')
      conn.prepare('UPDATE records SET audience_id = ?, updated_at = coalesce(?, updated_at) WHERE company_id = ? AND id = ?').run(audienceId, at, companyId, id)
    },
    audience(id) {
      const r = conn.prepare(`SELECT ${audienceColumn('a')} FROM (SELECT company_id, id AS audience_id FROM record_audiences WHERE company_id = ? AND id = ?) a`)
        .get(companyId, id) as { audience_json: string } | undefined
      return r ? audienceOf(r.audience_json) : null
    },
    createAudience(id, subjects, at, by) {
      conn.transaction(() => {
        conn.prepare('INSERT INTO record_audiences (company_id, id, created_at, created_by) VALUES (?, ?, ?, ?)').run(companyId, id, at, by)
        addAudienceSubjects(id, subjects, at, by)
      })()
    },
    setAudienceSubjects(id, subjects, at, by) {
      conn.transaction(() => {
        const key = (s: AudienceSubjectRef) => `${s.type}|${s.id}`
        const wanted = new Set(subjects.map(key))
        const now = conn.prepare('SELECT subject_type AS type, subject_id AS id FROM record_audience_subjects WHERE company_id = ? AND audience_id = ?').all(companyId, id) as AudienceSubjectRef[]
        for (const s of now) {
          if (!wanted.has(key(s))) conn.prepare('DELETE FROM record_audience_subjects WHERE company_id = ? AND audience_id = ? AND subject_type = ? AND subject_id = ?').run(companyId, id, s.type, s.id)
        }
        const had = new Set(now.map(key))
        addAudienceSubjects(id, subjects.filter(s => !had.has(key(s))), at, by)
      })()
    },
    resolveAudience(id, subjects) {
      const memberIds = (sql: string, subjectId: string) => (conn.prepare(sql).all(companyId, subjectId) as Array<{ user_id: string }>).map(r => r.user_id)
      return {
        id,
        subjects: subjects.map(s => ({
          ...s,
          ...(s.type === 'group' ? { memberIds: memberIds('SELECT user_id FROM member_group_members WHERE company_id = ? AND group_id = ?', s.id) } : {}),
          ...(s.type === 'department' ? { memberIds: memberIds('SELECT user_id FROM department_members WHERE company_id = ? AND department_id = ?', s.id) } : {}),
        })),
      }
    },
    addMembers(id, userIds, by, at) {
      const marked = conn.prepare('SELECT 1 FROM records WHERE company_id = ? AND id = ? AND personal_owner = ?').get(companyId, id, MEMBERS_ONLY)
      // Never quietly nothing: the caller believes the record is read by a list (fail closed, inside its transaction).
      if (!marked) throw new Error('not a members-only record')
      const add = conn.prepare('INSERT OR IGNORE INTO record_viewers (company_id, record_id, user_id, added_at, added_by) VALUES (?, ?, ?, ?, ?)')
      return [...new Set(userIds)].filter(userId => add.run(companyId, id, userId, at, by).changes > 0)
    },
    addMemberSets(id, sets, by, at) {
      const marked = conn.prepare('SELECT 1 FROM records WHERE company_id = ? AND id = ? AND personal_owner = ?').get(companyId, id, MEMBERS_ONLY)
      if (!marked) throw new Error('not a members-only record')
      const add = conn.prepare('INSERT OR IGNORE INTO record_viewer_sets (company_id, record_id, subject_type, subject_id, added_at, added_by) VALUES (?, ?, ?, ?, ?, ?)')
      const seen = new Set<string>()
      return sets.filter(s => {
        const key = `${s.type}:${s.id}`
        if (seen.has(key)) return false
        seen.add(key)
        return add.run(companyId, id, s.type, s.id, at, by).changes > 0
      }).map(s => ({ type: s.type, id: s.id }))
    },
    removeMembers(id, userIds, sets) {
      const marked = conn.prepare('SELECT 1 FROM records WHERE company_id = ? AND id = ? AND personal_owner = ?').get(companyId, id, MEMBERS_ONLY)
      if (!marked) throw new Error('not a members-only record')
      const dropUser = conn.prepare('DELETE FROM record_viewers WHERE company_id = ? AND record_id = ? AND user_id = ?')
      const dropSet = conn.prepare('DELETE FROM record_viewer_sets WHERE company_id = ? AND record_id = ? AND subject_type = ? AND subject_id = ?')
      return {
        users: [...new Set(userIds)].filter(u => dropUser.run(companyId, id, u).changes > 0),
        sets: sets.filter(s => dropSet.run(companyId, id, s.type, s.id).changes > 0).map(s => ({ type: s.type, id: s.id })),
      }
    },
    forgetMember(userId) {
      conn.prepare('DELETE FROM record_viewers WHERE company_id = ? AND user_id = ?').run(companyId, userId)
      conn.prepare('DELETE FROM meeting_auto_series WHERE company_id = ? AND user_id = ?').run(companyId, userId)
      conn.prepare('DELETE FROM meeting_series_off WHERE company_id = ? AND user_id = ?').run(companyId, userId)
      conn.prepare('DELETE FROM meeting_auto_read WHERE company_id = ? AND user_id = ?').run(companyId, userId)
    },
    meetingEvent(eventKey) {
      return meetingEventRow(eventKey)
    },
    setMeetingEvent(eventKey, change, at) {
      const now = meetingEventRow(eventKey) ?? { eventKey, recordId: null, private: false, tries: 0, nextAt: null }
      const next = { ...now, ...change }
      conn.prepare(`
        INSERT INTO meeting_events (company_id, event_key, record_id, private, tries, next_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(company_id, event_key) DO UPDATE SET record_id = excluded.record_id, private = excluded.private, tries = excluded.tries,
          next_at = excluded.next_at, updated_at = excluded.updated_at
      `).run(companyId, eventKey, next.recordId, next.private ? 1 : 0, next.tries, next.nextAt, at)
    },
    listedBy(id, userId, by) {
      return !!conn.prepare('SELECT 1 FROM record_viewers WHERE company_id = ? AND record_id = ? AND user_id = ? AND added_by = ?').get(companyId, id, userId, by)
    },
    listedRecordIds(userId, type) {
      return (conn.prepare(`SELECT v.record_id FROM record_viewers v JOIN records r ON r.company_id = v.company_id AND r.id = v.record_id
        WHERE v.company_id = ? AND v.user_id = ? AND r.type = ? AND r.removed_at IS NULL`).all(companyId, userId, type) as Array<{ record_id: string }>).map(r => r.record_id)
    },
    meetingSeriesChoices(userId) {
      const out = new Map<string, 'auto' | 'off'>()
      for (const r of conn.prepare('SELECT series_key FROM meeting_series_off WHERE company_id = ? AND user_id = ?').all(companyId, userId) as Array<{ series_key: string }>) out.set(r.series_key, 'off')
      // 読む wins over a stray 読まない (an older build adding 読む never clears this table).
      for (const r of conn.prepare('SELECT series_key FROM meeting_auto_series WHERE company_id = ? AND user_id = ?').all(companyId, userId) as Array<{ series_key: string }>) out.set(r.series_key, 'auto')
      return out
    },
    setMeetingSeriesChoice(userId, seriesKey, choice, at) {
      conn.transaction(() => {
        if (choice === 'auto') conn.prepare('INSERT OR IGNORE INTO meeting_auto_series (company_id, user_id, series_key, created_at) VALUES (?, ?, ?, ?)').run(companyId, userId, seriesKey, at)
        else conn.prepare('DELETE FROM meeting_auto_series WHERE company_id = ? AND user_id = ? AND series_key = ?').run(companyId, userId, seriesKey)
        if (choice === 'off') conn.prepare('INSERT OR IGNORE INTO meeting_series_off (company_id, user_id, series_key, created_at) VALUES (?, ?, ?, ?)').run(companyId, userId, seriesKey, at)
        else conn.prepare('DELETE FROM meeting_series_off WHERE company_id = ? AND user_id = ? AND series_key = ?').run(companyId, userId, seriesKey)
      })()
    },
    meetingAutoRead(userId) {
      const r = conn.prepare('SELECT mode, chosen, updated_at FROM meeting_auto_read WHERE company_id = ? AND user_id = ?').get(companyId, userId) as { mode: string; chosen: number; updated_at: string } | undefined
      return r ? { mode: r.mode, chosen: r.chosen === 1, updatedAt: r.updated_at } : null
    },
    setMeetingAutoRead(userId, mode, at) {
      conn.prepare(`INSERT INTO meeting_auto_read (company_id, user_id, mode, chosen, updated_at) VALUES (?, ?, ?, 1, ?)
        ON CONFLICT(company_id, user_id) DO UPDATE SET mode = excluded.mode, chosen = 1, updated_at = excluded.updated_at`).run(companyId, userId, mode, at)
    },
    markRemoved(id, at) {
      conn.prepare('UPDATE records SET removed_at = ?, updated_at = ? WHERE company_id = ? AND id = ? AND removed_at IS NULL').run(at, at, companyId, id)
      conn.prepare('DELETE FROM record_links WHERE company_id = ? AND source_id = ?').run(companyId, id)
    },

    driveFileFixed(fileId) {
      // The ledger keeps materials / attachments as JSON; a Drive one carries `"kind":"drive","fileId":"<id>"`. The id is
      // Google's (letters, digits, - and _): `_` is escaped for LIKE.
      const like = `%"fileId":"${fileId.replace(/[\\%_]/g, ch => `\\${ch}`)}"%`
      return conn.prepare(`SELECT 1 FROM record_ledger WHERE company_id = ? AND (attachments LIKE ? ESCAPE '\\' OR decision LIKE ? ESCAPE '\\') LIMIT 1`)
        .get(companyId, like, like) !== undefined
    },
    driveLinkSources(userId, fileId) {
      // A link row exists only while its record does (`markRemoved` deletes them) and its link is not taken off.
      return (conn.prepare(`SELECT DISTINCT source_id FROM record_links WHERE company_id = ? AND target_id IS NULL AND target_path = ? AND created_by = ? AND target_meta IS NOT NULL
        ORDER BY source_id LIMIT 50`).all(companyId, driveLinkTarget(fileId) ?? '', userId) as Array<{ source_id: string }>).map(r => r.source_id)
    },
    linksFrom(ids) {
      if (ids.length === 0) return []
      return (conn.prepare('SELECT source_id, name, position, target_id, target_path, created_by, target_meta FROM record_links WHERE company_id = ? AND source_id IN (SELECT value FROM json_each(?)) ORDER BY source_id, name, position')
        .all(companyId, JSON.stringify(ids)) as LinkRow[]).map(toLink)
    },
    linksTo(ids) {
      if (ids.length === 0) return []
      return (conn.prepare('SELECT source_id, name, position, target_id, target_path, created_by, target_meta FROM record_links WHERE company_id = ? AND target_id IN (SELECT value FROM json_each(?)) ORDER BY source_id, name, position')
        .all(companyId, JSON.stringify(ids)) as LinkRow[]).map(toLink)
    },
    fileLinksTo(paths) {
      if (paths.length === 0) return []
      return (conn.prepare('SELECT source_id, name, position, target_id, target_path, created_by, target_meta FROM record_links WHERE company_id = ? AND target_path IN (SELECT value FROM json_each(?)) ORDER BY source_id, name, position')
        .all(companyId, JSON.stringify(paths)) as LinkRow[]).map(toLink)
    },
    retargetFileLinks(links) {
      const update = conn.prepare('UPDATE record_links SET target_path = ? WHERE company_id = ? AND source_id = ? AND name = ? AND position = ? AND target_id IS NULL')
      for (const l of links) update.run(l.targetPath, companyId, l.sourceId, l.name, l.position)
    },
    moveFolder(from, to) {
      // At or under `from` without LIKE (folder names may hold _ and %).
      const params = { old: from, new: to }
      conn.prepare("UPDATE records SET folder = @new || substr(folder, length(@old) + 1) WHERE company_id = ? AND (folder = @old OR substr(folder, 1, length(@old) + 1) = @old || '/')")
        .run(companyId, params)
      conn.prepare("UPDATE record_links SET target_path = @new || substr(target_path, length(@old) + 1) WHERE company_id = ? AND target_id IS NULL AND (target_path = @old OR substr(target_path, 1, length(@old) + 1) = @old || '/')")
        .run(companyId, params)
      conn.prepare('UPDATE record_settings SET minutes_folder = @new WHERE company_id = ? AND minutes_folder = @old').run(companyId, params)
    },
    placedIn(folder) {
      // At or under `folder` without LIKE (folder names may hold _ and %), as moveFolder.
      return (conn.prepare("SELECT id FROM records WHERE company_id = ? AND removed_at IS NULL AND (folder = @f OR substr(folder, 1, length(@f) + 1) = @f || '/')")
        .all(companyId, { f: folder }) as Array<{ id: string }>).map(r => r.id)
    },
    replaceLinks(sourceId, links) {
      conn.prepare('DELETE FROM record_links WHERE company_id = ? AND source_id = ?').run(companyId, sourceId)
      const insert = conn.prepare('INSERT INTO record_links (company_id, source_id, name, position, target_id, target_path, created_by, target_meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      for (const l of links) insert.run(companyId, sourceId, l.name, l.position, l.targetId, l.targetPath, l.createdBy ?? null, l.drive ? JSON.stringify(l.drive) : null)
    },

    states(ids) {
      if (ids.length === 0) return []
      const rows = (conn.prepare(`SELECT s.record_id, s.state, s.fields, s.version, s.updated_at, r.type FROM record_state s
          LEFT JOIN records r ON r.company_id = s.company_id AND r.id = s.record_id
          WHERE s.company_id = ? AND s.record_id IN (SELECT value FROM json_each(?))`)
        .all(companyId, JSON.stringify(ids)) as Array<{ record_id: string; state: string | null; fields: string; version: number; updated_at: string; type: string | null }>)
      const fields = contents.resolveFields(rows.map(r => ({ recordId: r.record_id, type: r.type, fields: r.fields })))
      return rows.map((r, i): RecordStateRow => ({ recordId: r.record_id, state: r.state, fields: fields[i], version: r.version, updatedAt: r.updated_at }))
    },

    writeState(row, expectedVersion) {
      const type = contents.typeOfRecord(row.recordId)
      // The type's unique keys: a write that would newly take one another live record holds is undone whole (its
      // door asked `uniqueClash` first; this holds what did not).
      const clashed = keys.clash(type, row.recordId, valuesOf(row.fields), () => (expectedVersion === 0 ? null : valuesNow(row.recordId)))
      if (clashed) throw new UniqueKeyTaken(clashed)
      const b = contents.batch(row.recordId, type)
      const stored = contents.storeFields(b, type, row.fields)
      let r
      if (expectedVersion === 0) {
        r = conn.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(company_id, record_id) DO NOTHING')
          .run(companyId, row.recordId, row.state, stored, row.version, row.updatedAt)
      } else {
        r = conn.prepare('UPDATE record_state SET state = ?, fields = ?, version = ?, updated_at = ? WHERE company_id = ? AND record_id = ? AND version = ?')
          .run(row.state, stored, row.version, row.updatedAt, companyId, row.recordId, expectedVersion)
      }
      // The texts and the keys only when the write happened (a lost compare-and-set stores nothing).
      if (r.changes === 1) { b.flush(row.updatedAt); keys.hold(type, row.recordId, valuesOf(row.fields)) }
      return r.changes === 1
    },
    uniqueClash(type, recordId, values) {
      return keys.clash(type, recordId, values, () => (recordId === null ? null : valuesNow(recordId)))
    },
    rebuildUniqueKeys(types) {
      return keys.rebuild(types ?? keys.typesWithKeys(), ids => repo.states(ids).map(s => ({ recordId: s.recordId, fields: valuesOf(s.fields) })))
    },

    writtenByRun(runId) {
      return (conn.prepare('SELECT record_id FROM record_ledger WHERE company_id = ? AND run_id = ? GROUP BY record_id ORDER BY MIN(at), record_id').all(companyId, runId) as Array<{ record_id: string }>).map(r => r.record_id)
    },
    madeByRuns(runIds, limit) {
      return (conn.prepare(`SELECT record_id AS id FROM record_ledger WHERE company_id = ? AND run_id IN (SELECT value FROM json_each(?)) AND version = 1
          ORDER BY at DESC, record_id LIMIT ?`).all(companyId, JSON.stringify(runIds), limit) as Array<{ id: string }>).map(r => r.id)
    },
    ledger(recordId) {
      const entries = (conn.prepare(`SELECT record_id, version, action, from_state, to_state, actor_id, actor_kind, actor_source, at, note, changes, attachments,
          decision, is_decision, type_version, reverses_version, proposed_by, conversation_id, receipt, on_behalf_of, run_id, procedure, skills, via, asked_by, site_run_id FROM record_ledger WHERE company_id = ? AND record_id = ? ORDER BY version`)
        .all(companyId, recordId) as LedgerRow[]).map(toLedger)
      return contents.resolveEntries(recordId, contents.typeOfRecord(recordId), entries)
    },
    noteTurnOpened(o) {
      return conn.prepare(`INSERT OR IGNORE INTO record_turn_opens (company_id, record_id, turn_version, holder_id, opened_by, opened_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(companyId, o.recordId, o.turnVersion, o.holderId, o.openedBy, o.openedAt).changes === 1
    },
    turnOpens(recordId) {
      return (conn.prepare(`SELECT record_id, turn_version, holder_id, opened_by, opened_at FROM record_turn_opens WHERE company_id = ? AND record_id = ? ORDER BY turn_version`)
        .all(companyId, recordId) as Array<{ record_id: string; turn_version: number; holder_id: string; opened_by: string; opened_at: string }>)
        .map(r => ({ recordId: r.record_id, turnVersion: r.turn_version, holderId: r.holder_id, openedBy: r.opened_by, openedAt: r.opened_at }))
    },
    appendLedger(entry: LedgerEntry) {
      const type = contents.typeOfRecord(entry.recordId)
      const b = contents.batch(entry.recordId, type)
      const e = contents.storeEntry(b, type, entry)
      // An entry written in an execution run copies the run's procedure as it is now (records.md
      // "Which procedure"): a later re-claim never changes what an earlier entry says.
      // The AI's entry copies the Skills its consultation had used by now (records.md "Which Skill").
      // Its delivery number and origin mark: record-ledger-write.ts (records.md "Delivery order").
      insertLedgerRow(conn, companyId, {
        recordId: e.recordId, version: e.version, action: e.action, fromState: e.fromState, toState: e.toState, actorId: e.actorId,
        actorKind: e.actorKind, actorSource: e.actorSource, at: e.at, note: e.note, changes: JSON.stringify(e.changes),
        attachments: JSON.stringify(e.attachments), decision: e.decision ? JSON.stringify(e.decision) : null, isDecision: e.isDecision ? 1 : 0,
        typeVersion: e.typeVersion, reversesVersion: e.reversesVersion, proposedBy: e.proposedBy, conversationId: e.conversationId,
        receipt: e.receipt ? JSON.stringify(e.receipt) : null, onBehalfOf: e.onBehalfOf ?? null, runId: e.runId ?? null,
        skills: e.actorKind === 'ai' ? skillUsesJson(conn, companyId, e.actorId, e.conversationId) : null,
        via: e.via ? JSON.stringify({ plugin: e.via.plugin, version: e.via.version }) : null,
        origin: ledgerOriginOf(e.actorId),
        askedBy: e.askedBy ?? null, siteRunId: e.siteRunId ?? null,
      })
      b.flush(e.at)
    },

    candidates(filter: RecordCandidateFilter, limit: number): RecordAccessRow[] {
      const { where, params } = candidateWhere(filter)
      // Most recently changed first: an action moves only record_state, so its time counts too
      // (the summary's updatedAt is the later of the two; an archived task sorts by when it was archived).
      let order = 'max(r.updated_at, coalesce(s.updated_at, r.updated_at)) DESC, r.id'
      if (filter.sort) {
        // The field name is bound; only the direction is spliced, from a closed set. Empty values last.
        const dir = filter.sort.order === 'desc' ? 'DESC' : 'ASC'
        order = `json_extract(s.fields, ?) IS NULL, json_extract(s.fields, ?) ${dir}, ${order}`
        params.push(`$.${filter.sort.field}`, `$.${filter.sort.field}`)
      }
      params.push(limit)
      const extra = where.map(w => ` AND ${w}`).join('')
      return (conn.prepare(`
        SELECT r.id, r.type, r.scope_id, r.path, r.folder, r.personal_owner, ${membersColumn('r')}, ${memberSetsColumn('r')}, ${audienceColumn('r')}, ${typeAudienceColumn('r')} FROM records r
        LEFT JOIN record_state s ON s.company_id = r.company_id AND s.record_id = r.id
        WHERE r.company_id = ? AND r.removed_at IS NULL${extra}
        ORDER BY ${order} LIMIT ?
      `).all(...params) as Parameters<typeof accessRow>[0][]).map(accessRow)
    },
    belonging({ of, by, final, to }) {
      const field = `$.${by}`
      const [parents, given] = 'ids' in to ? ['SELECT value FROM json_each(?)', [JSON.stringify(to.ids)]]
        : [`SELECT p.id FROM records p JOIN record_state ps ON ps.company_id = p.company_id AND ps.record_id = p.id
            WHERE p.company_id = ? AND p.type = ? AND p.removed_at IS NULL AND ps.state = ?`, [companyId, to.about, to.state]]
      // A state that is none (`IS NULL`) is not over: COUNT(*) counts it, the sum does not.
      return new Map((conn.prepare(`SELECT json_extract(cs.fields, ?) AS parent, json_group_array(c.id) AS ids,
            COUNT(*) = SUM(coalesce(cs.state IN (SELECT value FROM json_each(?)), 0)) AS settled
          FROM records c JOIN record_state cs ON cs.company_id = c.company_id AND cs.record_id = c.id
          WHERE c.company_id = ? AND c.type = ? AND c.removed_at IS NULL AND json_extract(cs.fields, ?) IN (${parents})
          GROUP BY 1 ORDER BY MAX(cs.updated_at), 1`)
        .all(field, JSON.stringify(final), companyId, of, field, ...given) as Array<{ parent: string; ids: string; settled: number }>)
        .map(r => [r.parent, { ids: JSON.parse(r.ids) as string[], settled: r.settled === 1 }]))
    },
    removedFrom: ({ of, by, id, since }) => conn.prepare(`SELECT 1 FROM records c JOIN record_state cs ON cs.company_id = c.company_id AND cs.record_id = c.id
        WHERE c.company_id = ? AND c.type = ? AND c.removed_at >= ? AND json_extract(cs.fields, ?) = ? LIMIT 1`).get(companyId, of, since, `$.${by}`, id) !== undefined,
    candidatePage(filter, afterId, limit) {
      // Keyset by id (no OFFSET): the caller reads every page, so the read check comes before any cap.
      const { where, params } = candidateWhere(filter)
      if (afterId !== null) { where.push('r.id > ?'); params.push(afterId) }
      params.push(limit)
      const extra = where.map(w => ` AND ${w}`).join('')
      return (conn.prepare(`
        SELECT r.id, r.type, r.scope_id, r.path, r.folder, r.personal_owner, ${membersColumn('r')}, ${memberSetsColumn('r')}, ${audienceColumn('r')}, ${typeAudienceColumn('r')} FROM records r
        LEFT JOIN record_state s ON s.company_id = r.company_id AND s.record_id = r.id
        WHERE r.company_id = ? AND r.removed_at IS NULL${extra}
        ORDER BY r.id LIMIT ?
      `).all(...params) as Parameters<typeof accessRow>[0][]).map(accessRow)
    },
    stateFields(ids, names) {
      if (ids.length === 0) return []
      // Only named short fields (person / date / choice: never a content field), straight from the row; no content read.
      const cols = names.map((_, i) => `json_extract(s.fields, ?) AS f${i}`).join(', ')
      const rows = conn.prepare(`SELECT s.record_id, s.state, s.version, s.updated_at${cols ? `, ${cols}` : ''} FROM record_state s
          WHERE s.company_id = ? AND s.record_id IN (SELECT value FROM json_each(?))`)
        .all(...names.map(n => `$.${n}`), companyId, JSON.stringify(ids)) as Array<Record<string, unknown>>
      return rows.map(r => ({
        recordId: r.record_id as string, state: r.state as string | null, version: r.version as number, updatedAt: r.updated_at as string,
        values: Object.fromEntries(names.map((n, i) => {
          const v = r[`f${i}`]
          return [n, typeof v === 'string' || typeof v === 'number' ? v : null]
        })),
      }))
    },
    turnEntries(ids, perRecord, fields) {
      if (ids.length === 0) return []
      // The newest `perRecord` rows of each record, only the columns a turn needs (no note, no content resolved): one
      // indexed read per record (the primary key's order), so older rows are never touched.
      const newest = conn.prepare(`SELECT record_id, version, action, from_state, to_state, actor_id, actor_kind, asked_by, on_behalf_of, at, changes
          FROM record_ledger WHERE company_id = ? AND record_id = ? ORDER BY version DESC LIMIT ?`)
      const rows = ids.flatMap(id => newest.all(companyId, id, perRecord) as Array<{
          record_id: string; version: number; action: string; from_state: string | null; to_state: string | null; actor_id: string
          actor_kind: LedgerEntry['actorKind']; asked_by: string | null; on_behalf_of: string | null; at: string; changes: string
        }>)
      const wanted = new Set(fields)
      return rows.map(r => {
        let changes: Array<{ field: string; before: unknown; after: unknown }> = []
        try { const c = JSON.parse(r.changes) as unknown; if (Array.isArray(c)) changes = c } catch { /* none */ }
        const str = (v: unknown) => (typeof v === 'string' ? v : null)
        return {
          recordId: r.record_id, version: r.version, action: r.action, fromState: r.from_state, toState: r.to_state, actorId: r.actor_id,
          actorKind: r.actor_kind, askedBy: r.asked_by, onBehalfOf: r.on_behalf_of, at: r.at,
          changes: changes.filter(c => c && wanted.has(c.field)).map(c => ({ field: c.field, before: str(c.before), after: str(c.after) })),
        }
      })
    },
    arrivals(ids) {
      if (ids.length === 0) return []
      // The newest row whose state differs from the one before it (a create comes from none): one indexed read per record.
      const one = conn.prepare(`SELECT record_id, version, actor_id, actor_kind, via, asked_by, site_run_id, at FROM record_ledger
          WHERE company_id = ? AND record_id = ? AND from_state IS NOT to_state ORDER BY version DESC LIMIT 1`)
      return ids.flatMap(id => {
        const r = one.get(companyId, id) as { record_id: string; version: number; actor_id: string; actor_kind: LedgerEntry['actorKind']; via: string | null; asked_by: string | null; site_run_id: string | null; at: string } | undefined
        return r ? [{ recordId: r.record_id, version: r.version, actorId: r.actor_id, actorKind: r.actor_kind, via: r.via ? parseLedgerVia(r.via) : null, askedBy: r.asked_by, siteRunId: r.site_run_id, at: r.at }] : []
      })
    },
    newestEntries(ids, actions) {
      if (ids.length === 0) return []
      const one = conn.prepare(`SELECT record_id, actor_id, actor_kind, asked_by, on_behalf_of, run_id FROM record_ledger
          WHERE company_id = ? AND record_id = ? AND action IN (SELECT value FROM json_each(?)) ORDER BY version DESC LIMIT 1`)
      const names = JSON.stringify(actions)
      return ids.flatMap(id => one.all(companyId, id, names) as Array<{
        record_id: string; actor_id: string; actor_kind: LedgerEntry['actorKind']; asked_by: string | null; on_behalf_of: string | null; run_id: string | null
      }>).map(r => ({ recordId: r.record_id, actorId: r.actor_id, actorKind: r.actor_kind, askedBy: r.asked_by, onBehalfOf: r.on_behalf_of, runId: r.run_id }))
    },
    byIds(ids) {
      if (ids.length === 0) return []
      return resolveRows((conn.prepare(`SELECT ${COLUMNS} FROM records WHERE company_id = ? AND removed_at IS NULL AND id IN (SELECT value FROM json_each(?))`)
        .all(companyId, JSON.stringify(ids)) as Row[]).map(toRecord))
    },
    requestSources(approvalIds) {
      if (approvalIds.length === 0) return new Map()
      const rows = conn.prepare(`
        SELECT owner_id, json_extract(canonical, '$.record.id') AS record, json_extract(canonical, '$.basis.meetingId') AS meeting,
          COALESCE(json_extract(canonical, '$.basis.quote'), '') <> '' AS quoted FROM fixed_payloads f
          WHERE company_id = ? AND owner_kind = 'approval' AND owner_id IN (SELECT value FROM json_each(?))
            AND version = (SELECT MAX(version) FROM fixed_payloads g WHERE g.company_id = f.company_id AND g.owner_kind = 'approval' AND g.owner_id = f.owner_id)
            AND CASE WHEN json_valid(canonical) THEN 1 ELSE 0 END`).all(companyId, JSON.stringify(approvalIds)) as Array<{ owner_id: string; record: string | null; meeting: string | null; quoted: number }>
      return new Map(rows.map(r => [r.owner_id, { record: r.record, meeting: r.meeting, quoted: r.quoted === 1 }]))
    },
    requestOfOperation(operationId) {
      const r = conn.prepare('SELECT approval_id FROM plugin_operations WHERE company_id = ? AND id = ?').get(companyId, operationId) as { approval_id: string | null } | undefined
      return r?.approval_id ?? null
    },

    head(repo) {
      const r = conn.prepare('SELECT commit_sha FROM record_index_heads WHERE company_id = ? AND repo = ?').get(companyId, repo) as { commit_sha: string } | undefined
      return r?.commit_sha ?? null
    },
    setHead(repo, commitSha, at) {
      conn.prepare(`
        INSERT INTO record_index_heads (company_id, repo, commit_sha, indexed_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(company_id, repo) DO UPDATE SET commit_sha = excluded.commit_sha, indexed_at = excluded.indexed_at
      `).run(companyId, repo, commitSha, at)
    },
    clearHeads() {
      conn.prepare('DELETE FROM record_index_heads WHERE company_id = ?').run(companyId)
    },

    insertAiToken(t) {
      conn.prepare(`INSERT INTO record_ai_tokens (id, company_id, user_id, token_hash, scope, agent, conversation_id, created_at, expires_at, revoked_at, run_id, run_generation, member_turn)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`).run(t.id, companyId, t.userId, t.tokenHash, t.scope, t.agent, t.conversationId, t.createdAt, t.expiresAt,
        t.runId ?? null, t.runGeneration ?? null, t.memberTurn === true ? 1 : null)
    },
    aiTokenByHash(tokenHash) {
      const r = conn.prepare('SELECT id, user_id, token_hash, scope, agent, conversation_id, created_at, expires_at, revoked_at, run_id, run_generation, member_turn FROM record_ai_tokens WHERE company_id = ? AND token_hash = ?')
        .get(companyId, tokenHash) as { id: string; user_id: string; token_hash: string; scope: 'read' | 'act'; agent: string; conversation_id: string; created_at: string; expires_at: string; revoked_at: string | null; run_id: string | null; run_generation: number | null; member_turn: number | null } | undefined
      return r ? {
        id: r.id, userId: r.user_id, tokenHash: r.token_hash, scope: r.scope, agent: r.agent, conversationId: r.conversation_id,
        createdAt: r.created_at, expiresAt: r.expires_at, revokedAt: r.revoked_at, runId: r.run_id, runGeneration: r.run_generation,
        memberTurn: r.member_turn === 1,
      } : null
    },
    takeAskedAction(userId, tokenId, max) {
      // Compare-and-set inside the caller's transaction: a rolled-back action gives its count back.
      return conn.prepare(`UPDATE record_ai_tokens SET asked_closes = asked_closes + 1
        WHERE company_id = ? AND user_id = ? AND id = ? AND member_turn = 1 AND run_id IS NULL AND asked_closes < ?`).run(companyId, userId, tokenId, max).changes === 1
    },
    revokeAiToken(userId, tokenId, at) {
      return conn.prepare('UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ? AND user_id = ? AND id = ? AND revoked_at IS NULL').run(at, companyId, userId, tokenId).changes === 1
    },
    revokeConversationAiTokens(userId, conversationId, at) {
      return conn.prepare('UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ? AND user_id = ? AND conversation_id = ? AND run_id IS NULL AND revoked_at IS NULL')
        .run(at, companyId, userId, conversationId).changes
    },
    liveAiTokens(userId, now) {
      return (conn.prepare('SELECT COUNT(*) AS n FROM record_ai_tokens WHERE company_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?').get(companyId, userId, now) as { n: number }).n
    },
    pruneAiTokens(before) {
      conn.prepare('DELETE FROM record_ai_tokens WHERE company_id = ? AND expires_at < ?').run(companyId, before)
    },
    noteHanded(userId, conversationId, handed, at) {
      // One statement: all of an answer's or none.
      conn.prepare(`INSERT OR IGNORE INTO ai_handed (company_id, user_id, conversation_id, kind, ref, how, first_at)
        SELECT ?, ?, ?, json_extract(value, '$.kind'), json_extract(value, '$.ref'), json_extract(value, '$.how'), ? FROM json_each(?)`)
        .run(companyId, userId, conversationId, at, JSON.stringify(handed))
    },
    handedTo(userId, conversationId, until) {
      return conn.prepare('SELECT kind, ref, how FROM ai_handed WHERE company_id = ? AND user_id = ? AND conversation_id = ? AND first_at <= ?')
        .all(companyId, userId, conversationId, until) as Handed[]
    },
    handedSince() {
      return (conn.prepare('SELECT MIN(first_at) AS at FROM ai_handed WHERE company_id = ?').get(companyId) as { at: string | null }).at
    },
    pruneHanded(before) {
      conn.prepare('DELETE FROM ai_handed WHERE company_id = ? AND first_at < ?').run(companyId, before)
    },

    problems(limit) {
      return (conn.prepare('SELECT repo, path, kind, detail, found_at FROM record_index_problems WHERE company_id = ? ORDER BY found_at DESC, path LIMIT ?')
        .all(companyId, limit) as Array<{ repo: RecordRepoKey; path: string; kind: string; detail: string; found_at: string }>)
        .map((r): RecordProblemRow => ({ repo: r.repo, path: r.path, kind: r.kind, detail: r.detail, foundAt: r.found_at }))
    },
    replaceProblems(repo, paths, problems) {
      if (paths === null) conn.prepare('DELETE FROM record_index_problems WHERE company_id = ? AND repo = ?').run(companyId, repo)
      else if (paths.length > 0) {
        conn.prepare('DELETE FROM record_index_problems WHERE company_id = ? AND repo = ? AND path IN (SELECT value FROM json_each(?))').run(companyId, repo, JSON.stringify(paths))
      }
      const insert = conn.prepare(`
        INSERT INTO record_index_problems (company_id, repo, path, kind, detail, found_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(company_id, repo, path, kind) DO UPDATE SET detail = excluded.detail, found_at = excluded.found_at
      `)
      for (const p of problems) insert.run(companyId, repo, p.path, p.kind, p.detail, p.foundAt)
    },
  }
  return repo
}
