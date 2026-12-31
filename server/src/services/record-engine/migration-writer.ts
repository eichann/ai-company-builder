/**
 * The migration writer (型の移行 段C, records.md "Moving records to new types"): the one way records of new types are
 * made from the records of an old type an owner approved moving. Only the operator's migration commands get it
 * (composition / cli); no route, screen, AI or plugin reaches it.
 *
 * Why not the other writers: the generic create starts only in a type's first states and tells people; the
 * external writer starts in the first state, tells people and leaves the owner and list empty. This one:
 *
 * - makes a record in **any state** of its type, and **tells nobody** (no notice, no push signal: it has no such
 *   dependency at all). The ledger's first entry is written through the one entry (`appendLedger` →
 *   record-ledger-write.ts) by `MIGRATION_ACTOR`, so the row carries the `migration` origin (event-triggered jobs
 *   never take it as an event) and its action `MIGRATION_CREATE_ACTION` says it was made by a move;
 * - **copies every layer of who sees the old record** — its folder (private folder too), owner-only, the members-only
 *   list with its groups and departments, the audience — and then checks the new record is **not wider than every
 *   old record it comes from** (new ⊆ old); wider → nothing is written;
 * - **never writes an old record or its ledger**: it only inserts new ids; the old rows are read, never written;
 * - makes the record of a group (the people's approved 「田中さん」「法人Bの講座X」) **once per company**
 *   (`record_migration_made`): a second old record of the same group, a resumed run or another run finds it;
 * - writes the new record, its ledger entry and both bookkeeping rows in **one transaction**.
 *
 * Whether a type is 「見るだけ」 because of a migration is judged in one place (`services/type-retirement.ts`, from the
 * run table); this writer takes that answer (`retirement`) and does not go through the engine's closed-type checks:
 * it writes only while the old type is `retired` and the new type is `moving` (the run it writes for is switching).
 */
import { MIGRATION_ACTOR, SERVICE_STATE_TYPES } from '../../../shared/core/core-types'
import type { LedgerChange, LedgerEntry, LedgerValue } from '../../../shared/core/record-ledger'
import { implementsInterface, normalizeRecordTitle, type TypeDefinition } from '../../../shared/core/record-types'
import type { TypeRetirementReason } from '../../../shared/core/type-retirement'
import { newRecordId, RECORD_ID_RE } from '../../../shared/core/records'
import type { MigrationResult, MigrationRunRow } from '../../ports/record-migrations'
import type { RecordAccessRow, RecordLinkRow, RecordRepository, RecordRow } from '../../ports/records'
import { recordReaders } from '../record-access'
import { currentTypes } from '../record-index'
import { linksNeedAudience, placeBesideParent } from './audience'
import { followLinkName, placeWithin } from './bundle-place'
import { MAX_LINK_TARGETS } from './links'
import type { RecordEngineDeps } from './types'
import { checkValue } from '../../../shared/core/record-values'

/** The ledger action of a record made by a move (its first entry). */
export const MIGRATION_CREATE_ACTION = 'migrate_create'

/**
 * What a move wrote besides state and fields, in its create entry: each link (`links.<name>`, the targets in order) and
 * the audience (`place.audience`). 戻す compares the record with it (`migrationMadeShapeDiffers`): a link or an audience
 * changed by a path that writes no entry (an import's link update) is still seen as a change.
 */
export function migrationMadeShape(links: readonly RecordLinkRow[], audienceId: string | null): LedgerChange[] {
  const names = [...new Set(links.map(l => l.name))].sort()
  return [
    ...names.map(name => ({ field: `links.${name}`, before: null, after: shapeTargets(links.filter(l => l.name === name)) })),
    ...(audienceId !== null ? [{ field: 'place.audience', before: null, after: audienceId }] : []),
  ]
}

function shapeTargets(rows: readonly RecordLinkRow[]): string {
  return [...rows].sort((a, b) => a.position - b.position).map(l => l.targetId ?? 'file').join(',')
}

/** Does the record's links or audience differ from what its create entry says the move wrote? */
export function migrationMadeShapeDiffers(entry: LedgerEntry, links: readonly RecordLinkRow[], audienceId: string | null): boolean {
  const want = new Map(entry.changes.filter(c => c.field.startsWith('links.') || c.field === 'place.audience').map(c => [c.field, c.after]))
  const now = new Map(migrationMadeShape(links, audienceId).map(c => [c.field, c.after]))
  return want.size !== now.size || [...want].some(([k, v]) => now.get(k) !== v)
}
/** The first entry's note (no old id, no run detail: the bookkeeping tables hold those). */
export const MIGRATION_CREATE_NOTE = '前の形の記録から移しました'

export interface MigrationWriterDeps extends Pick<RecordEngineDeps, 'companyData' | 'transactions' | 'clock' | 'ids' | 'isMember' | 'roleOf'> {
  /**
   * Why a migration keeps this type 「見るだけ」 now, or null (`TypeRetirement.reasonOf`, read from the run table). The
   * writer refuses unless the old type is `retired` and the new type `moving` — it is the one writer of a moving type.
   */
  retirement: (companyId: string, type: string) => TypeRetirementReason | null
}

export interface MigrationStartInput {
  oldType: string
  newTypes: string[]
  /** The fingerprint of the approved package (the operator's command computes it; only it is kept). */
  packageFingerprint: string
  /** The old records the approval covers. */
  oldIds: string[]
  approvedBy: string
  approvedAt: string
}

export interface MigrationMakeInput {
  /** The old records this new record comes from (one or more: a person of two old rows). */
  oldIds: string[]
  /** Whose place the new record takes (one of `oldIds`; default the first). It must also be within every other. */
  placeFrom?: string
  /** What the new record is for the old ones (`person`, `contract`, `enrollment`). */
  role: string
  /** The group the people approved; a group's record is made once per company. */
  groupKey: string
  type: string
  title: string
  /** Any state of the type (null only for a type without states). */
  state: string | null
  fields: Record<string, LedgerValue>
  /** Record links: link name → record ids (records made earlier in the move, as a rule). */
  links: Record<string, string[]>
}

export interface MigrationLeaveInput {
  oldId: string
  role: string
  result: Exclude<MigrationResult, 'migrated'>
  reason: string
}

export type MigrationRefusal =
  | 'records-off' | 'run-not-found' | 'run-not-switching' | 'already-switching' | 'type-unknown' | 'not-server-type' | 'same-type'
  | 'old-type-not-read-only' | 'type-not-moving' | 'type-not-in-run' | 'not-in-package' | 'old-record-missing'
  | 'clock-behind' | 'bad-value' | 'bad-link' | 'wider-than-old' | 'wider-than-parent' | 'group-type-differs' | 'destination-differs'
  | 'service-machine-type' | 'duplicate'

export type MigrationOutcome<T> = ({ ok: true } & T) | { ok: false; reason: MigrationRefusal; detail?: string }

export type Place = Pick<RecordAccessRow, 'id' | 'type' | 'scopeId' | 'path' | 'folder' | 'personalOwner' | 'members' | 'memberSets' | 'audience' | 'typeAudience'>

/**
 * Is every member who reads `next` also a reader of `old` (new ⊆ old)? `placeWithin` answers it for a shared place;
 * an owner-only record it counts as never wider (a task linked to its owner's project), so here the owner must read the
 * old record themselves. The writer asks it before every write; the operator's 試す and 照合する ask the same.
 */
export function placeWithinOld(deps: Pick<RecordEngineDeps, 'companyData' | 'roleOf'>, companyId: string, next: Place, old: Place): boolean {
  const scopes = deps.companyData.forCompany(companyId).scopes.listWithRules()
  if (next.personalOwner !== null) {
    const role = deps.roleOf(companyId, next.personalOwner)
    return role !== null && recordReaders(companyId, old, [{ userId: next.personalOwner, role }], scopes).length > 0
  }
  return placeWithin(companyId, scopes, u => deps.roleOf(companyId, u), next, old)
}

const refuse = (reason: MigrationRefusal, detail?: string): { ok: false; reason: MigrationRefusal; detail?: string } => (detail ? { ok: false, reason, detail } : { ok: false, reason })

export function createMigrationRecordWriter(deps: MigrationWriterDeps) {
  const recordsOf = (companyId: string) => deps.companyData.forCompany(companyId).records
  const bookOf = (companyId: string) => deps.companyData.forCompany(companyId).recordMigrations

  const withinOld = (companyId: string, next: Place, old: Place) => placeWithinOld(deps, companyId, next, old)

  /** The old records, read again: live, of the run's old type, on the server only. */
  function oldRows(records: RecordRepository, run: MigrationRunRow, ids: string[]): RecordRow[] | null {
    const rows = records.byIds(ids)
    if (rows.length !== new Set(ids).size) return null
    return rows.every(r => r.removedAt === null && r.type === run.oldType && r.path === null) ? rows : null
  }

  /** The run as it is now, and the checks every write shares. */
  function openRun(companyId: string, runId: string): MigrationOutcome<{ run: MigrationRunRow }> {
    if (!recordsOf(companyId).settings().enabled) return refuse('records-off')
    const run = bookOf(companyId).run(runId)
    if (!run) return refuse('run-not-found')
    if (run.state !== 'switching') return refuse('run-not-switching')
    if (deps.retirement(companyId, run.oldType) !== 'retired') return refuse('old-type-not-read-only')
    return { ok: true, run }
  }

  function checkFields(companyId: string, def: TypeDefinition, input: Record<string, LedgerValue>): MigrationOutcome<{ fields: Record<string, LedgerValue> }> {
    const fields: Record<string, LedgerValue> = {}
    for (const [name, value] of Object.entries(input)) {
      const f = Object.prototype.hasOwnProperty.call(def.fields, name) ? def.fields[name] : undefined
      if (!f || f.source !== 'server') return refuse('bad-value', name)
      // Money is written only through an approval request (records.md "Money"): a move never fills it.
      if (f.money) return refuse('bad-value', name)
      const v = checkValue(f, value, id => deps.isMember(companyId, id))
      if (v !== null && typeof v === 'object') return refuse('bad-value', name)
      fields[name] = v
    }
    return { ok: true, fields }
  }

  function linkRows(records: RecordRepository, def: TypeDefinition, id: string, input: Record<string, string[]>): MigrationOutcome<{ rows: RecordLinkRow[] }> {
    const types = currentTypes(records)
    const rows: RecordLinkRow[] = []
    for (const [name, targets] of Object.entries(input)) {
      const link = Object.prototype.hasOwnProperty.call(def.links, name) ? def.links[name] : undefined
      if (!link || link.target === 'file') return refuse('bad-link', name)
      const unique = [...new Set(targets)]
      if (unique.length > (link.cardinality === 'one' ? 1 : MAX_LINK_TARGETS) || unique.some(t => !RECORD_ID_RE.test(t))) return refuse('bad-link', name)
      const found = records.byIds(unique)
      const fits = found.filter(r => r.removedAt === null
        && (link.targetIsInterface ? implementsInterface(types.get(r.type)?.definition, link.target) : r.type === link.target))
      if (fits.length !== unique.length) return refuse('bad-link', name)
      unique.forEach((t, i) => rows.push({ sourceId: id, name, position: i, targetId: t, targetPath: null }))
    }
    return { ok: true, rows }
  }

  return {
    /**
     * Begin a run (切り替える ①): from now on the old type is read-only (順3 reads the switching run). Refused when
     * another run of the same old type is switching, or the old ids are not live server records of the old type.
     */
    start(companyId: string, input: MigrationStartInput): MigrationOutcome<{ run: MigrationRunRow }> {
      const records = recordsOf(companyId)
      if (!records.settings().enabled) return refuse('records-off')
      const types = currentTypes(records)
      const newTypes = [...new Set(input.newTypes)]
      if (newTypes.length === 0 || newTypes.includes(input.oldType)) return refuse('same-type')
      for (const t of [input.oldType, ...newTypes]) {
        const def = types.get(t)?.definition
        if (!def) return refuse('type-unknown', t)
        // The first moves are of server types only: a file record can be changed from Git, out of the read-only's reach.
        if (def.storage !== 'server') return refuse('not-server-type', t)
      }
      // A move writes records in any state and tells nobody: never of a machine only its service moves (承認のお願い in
      // 承認済み without anyone approving; a 送るもの 送った without sending).
      for (const t of newTypes) if (SERVICE_STATE_TYPES.includes(t)) return refuse('service-machine-type', t)
      const oldIds = [...new Set(input.oldIds)]
      const rows = records.byIds(oldIds)
      if (rows.length !== oldIds.length || rows.some(r => r.removedAt !== null || r.type !== input.oldType || r.path !== null)) return refuse('old-record-missing')
      const at = deps.clock.now()
      // The later run decides which types are closed (`typeRetirementsOf`, by `startedAt`): a clock behind the last run
      // of this old type would let a rolled-back run decide over this one. Stop rather than start one that would not count.
      if (bookOf(companyId).runs().some(r => r.oldType === input.oldType && r.startedAt >= at)) return refuse('clock-behind')
      const run: MigrationRunRow = {
        id: `mig.${deps.ids.newToken().slice(0, 32)}`, oldType: input.oldType, newTypes, state: 'switching', packageFingerprint: input.packageFingerprint,
        oldIds, approvedBy: input.approvedBy, approvedAt: input.approvedAt, startedAt: at, updatedAt: at,
      }
      if (!bookOf(companyId).startRun(run)) return refuse('already-switching')
      return { ok: true, run }
    },

    /**
     * Make (or find) the new record of one group for some old records, and note where each of them went for this
     * role. Nothing is written when any check fails: the old records are read again in the write's transaction.
     */
    make(companyId: string, runId: string, input: MigrationMakeInput): MigrationOutcome<{ recordId: string; created: boolean }> {
      const opened = openRun(companyId, runId)
      if (!opened.ok) return opened
      const { run } = opened
      if (!run.newTypes.includes(input.type)) return refuse('type-not-in-run')
      if (SERVICE_STATE_TYPES.includes(input.type)) return refuse('service-machine-type', input.type)
      // Only the run's own new types while it switches: never one opened by 済み (people may be changing it) or withdrawn.
      if (deps.retirement(companyId, input.type) !== 'moving') return refuse('type-not-moving')
      const oldIds = [...new Set(input.oldIds)]
      const placeFrom = input.placeFrom ?? oldIds[0]
      if (oldIds.length === 0 || !oldIds.includes(placeFrom) || oldIds.some(id => !run.oldIds.includes(id))) return refuse('not-in-package')
      const records = recordsOf(companyId)
      const def = currentTypes(records).get(input.type)?.definition
      if (!def) return refuse('type-unknown', input.type)
      if (def.storage !== 'server') return refuse('not-server-type', input.type)
      if (def.states.length > 0 ? input.state === null || !def.states.includes(input.state) : input.state !== null) return refuse('bad-value', 'state')
      const title = normalizeRecordTitle(input.title)
      if ('error' in title) return refuse('bad-value', 'title')
      const checked = checkFields(companyId, def, input.fields)
      if (!checked.ok) return checked
      const { fields } = checked
      const id = newRecordId(def.name, deps.ids.newToken().slice(0, 16))
      const links = linkRows(records, def, id, input.links)
      if (!links.ok) return links
      const book = bookOf(companyId)

      return deps.transactions.run((): MigrationOutcome<{ recordId: string; created: boolean }> => {
        // The run and the type again, in the write's transaction (Codex review 2026-12-13): a rollback or 済み committed
        // since the checks above (another process) writes nothing.
        const still = openRun(companyId, runId)
        if (!still.ok) return still
        if (deps.retirement(companyId, input.type) !== 'moving') return refuse('type-not-moving')
        const olds = oldRows(records, run, oldIds)
        if (!olds) return refuse('old-record-missing')
        const made = book.made(run.oldType, input.role, input.groupKey)
        let place: Place
        if (made) {
          const existing = records.byIds([made.recordId])[0]
          if (!existing || existing.removedAt !== null || existing.type !== input.type) return refuse('group-type-differs')
          place = existing
        } else {
          // Every layer of who sees it, copied from the old record it takes its place from.
          const from = olds.find(r => r.id === placeFrom) as RecordRow
          place = {
            id, type: def.name, scopeId: from.scopeId, path: null, folder: from.folder, personalOwner: from.personalOwner,
            members: from.members, ...(from.memberSets ? { memberSets: from.memberSets } : {}), audience: from.audience,
            // The new type's own audience is the new type's (read with the row once written), never the old one's: judged
            // as none here, so an old record read only by its 担当 or roles is never moved somewhere its folder reads it.
            typeAudience: null,
          }
        }
        // New ⊆ old, for every old record it comes from (a person of two old rows within both).
        if (olds.some(old => !withinOld(companyId, place, old))) return refuse('wider-than-old')
        for (const oldId of oldIds) {
          const was = book.destination(run.oldType, oldId, input.role)
          if (was && (was.result !== 'migrated' || was.groupKey !== input.groupKey)) return refuse('destination-differs', oldId)
        }
        const at = deps.clock.now()
        if (!made) {
          // A record that follows its parent (`place_follows`) is never wider than the parent it is made for.
          const follow = followLinkName(def)
          const parentIds = follow ? links.rows.filter(l => l.name === follow).map(l => l.targetId as string) : []
          const parents = records.byIds(parentIds)
          if (parents.some(p => !withinOld(companyId, placeBesideParent(records, place, p), p))
            || linksNeedAudience(records, def, links.rows, place)) return refuse('wider-than-parent')
          // The new type's `unique` (type-create.ts): a second record with the same values is not made; the operator
          // decides what the old one becomes (leave it, or carry it into the one already made).
          if (records.uniqueClash(def.name, null, fields)) return refuse('duplicate')
          const changes: LedgerChange[] = [
            { field: 'state', before: null, after: input.state },
            ...Object.entries(fields).filter(([, v]) => v !== null).map(([field, after]) => ({ field, before: null, after })),
            ...migrationMadeShape(links.rows, place.audience?.id ?? null),
          ]
          const entry: LedgerEntry = {
            recordId: id, version: 1, action: MIGRATION_CREATE_ACTION, fromState: null, toState: input.state,
            actorId: MIGRATION_ACTOR.id, actorKind: MIGRATION_ACTOR.kind, actorSource: MIGRATION_ACTOR.source, at, note: MIGRATION_CREATE_NOTE,
            changes, attachments: [], decision: null, isDecision: false, typeVersion: def.version, reversesVersion: null, proposedBy: null,
            conversationId: null, receipt: null,
          }
          // Only a new id is ever written: an id already there stops the whole transaction before any row is touched.
          if (records.byIds([id]).length > 0) throw new Error('record id taken')
          const members = place.members === null ? null : [...place.members]
          records.upsert({
            id, type: def.name, typeVersion: def.version, scopeId: place.scopeId, path: null, folder: place.folder, personalOwner: place.personalOwner,
            members, audience: place.audience, typeAudience: null, title: title.title, summary: '', createdAt: at, updatedAt: at, removedAt: null,
          })
          if (members !== null) {
            records.addMembers(id, members, MIGRATION_ACTOR.id, at)
            const sets = (place.memberSets ?? []).map(s => ({ type: s.type, id: s.id }))
            if (sets.length > 0) records.addMemberSets(id, sets, MIGRATION_ACTOR.id, at)
          }
          records.replaceLinks(id, links.rows)
          if (!records.writeState({ recordId: id, state: input.state, fields: JSON.stringify(fields), version: 1, updatedAt: at }, 0)) throw new Error('record id taken')
          records.appendLedger(entry)
          book.insertMade({ oldType: run.oldType, role: input.role, groupKey: input.groupKey, recordId: id, runId: run.id, createdAt: at })
        }
        for (const oldId of oldIds) {
          if (book.destination(run.oldType, oldId, input.role)) continue
          book.insertDestination({ oldType: run.oldType, oldId, role: input.role, groupKey: input.groupKey, result: 'migrated', reason: '', runId: run.id, createdAt: at })
        }
        return { ok: true, recordId: made ? made.recordId : id, created: !made }
      })
    },

    /** Note that an old record was not moved for a role (要確認 / 対象外), with its reason. Nothing else is written. */
    leave(companyId: string, runId: string, input: MigrationLeaveInput): MigrationOutcome<{ written: boolean }> {
      const opened = openRun(companyId, runId)
      if (!opened.ok) return opened
      const { run } = opened
      if (!run.oldIds.includes(input.oldId)) return refuse('not-in-package')
      const records = recordsOf(companyId)
      const book = bookOf(companyId)
      return deps.transactions.run((): MigrationOutcome<{ written: boolean }> => {
        const still = openRun(companyId, runId)
        if (!still.ok) return still
        if (!oldRows(records, run, [input.oldId])) return refuse('old-record-missing')
        const was = book.destination(run.oldType, input.oldId, input.role)
        if (was) return was.result === input.result && was.reason === input.reason ? { ok: true, written: false } : refuse('destination-differs', input.oldId)
        book.insertDestination({
          oldType: run.oldType, oldId: input.oldId, role: input.role, groupKey: null, result: input.result, reason: input.reason, runId: run.id, createdAt: deps.clock.now(),
        })
        return { ok: true, written: true }
      })
    },

    /** End a run: `done` from switching (照合が済んだ), `rolled_back` from switching or done (戻す). Compare-and-set. */
    end(companyId: string, runId: string, to: 'done' | 'rolled_back'): MigrationOutcome<{ run: MigrationRunRow }> {
      const book = bookOf(companyId)
      const run = book.run(runId)
      if (!run) return refuse('run-not-found')
      const from = run.state
      const allowed = to === 'done' ? from === 'switching' : from === 'switching' || from === 'done'
      if (!allowed || !book.setRunState(runId, from, to, deps.clock.now())) return refuse('run-not-switching')
      return { ok: true, run: book.run(runId) as MigrationRunRow }
    },
  }
}

export type MigrationRecordWriter = ReturnType<typeof createMigrationRecordWriter>
