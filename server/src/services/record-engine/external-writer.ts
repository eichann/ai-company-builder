import type { ExternalReceipt, LedgerChange, LedgerEntry, LedgerValue, LedgerVia } from '../../../shared/core/record-ledger'
import { newRecordId, RECORD_ID_RE } from '../../../shared/core/records'
import type { NoticesTogether } from '../../ports/notifications'
import type { RecordAccessRow, RecordAudience, RecordLinkRow } from '../../ports/records'
import { currentTypes } from '../record-index'
import { followLinkName, linkedParents, placeWithin } from './bundle-place'
import { interfaceLinkMisses } from './links'
import type { RecordEngineDeps } from './types'
import { checkValue } from '../../../shared/core/record-values'
import type { TypeDefinition } from '../../../shared/core/record-types'
import { seenOfAnother } from '../../../shared/core/seen-on-site'
import { askersOf } from '../../../shared/core/ok-askers'
import { rulesRefusal, writerOk, type RuledWrite, type WriterHoldsInCompany } from './type-rules'
import type { RoleHolders } from './types'
import { meetingMaterial, type EvidenceActor } from './evidence'

/**
 * The person whose own write a refusal is judged for (P6): their write gives their OK of an `ok_by` rule naming them,
 * as on ACB's own writes. `managedFolders` and `holdsOnRecord` are the caller's (a plugin's roles; a holder only).
 */
export interface WriteAuthor {
  member: { companyId: string; userId: string; role: string }
  actor: { kind: string; via?: unknown }
  place: string
  /** Who asked for the write besides the writer, whose own OK an `other:` rule never takes: the requester of an approved one, and whom they stood in for. */
  askedBy: readonly (string | null)[]
  managedFolders(companyId: string, userId: string): string[]
  holdsOnRecord: RoleHolders['holdsOnRecord']
  /** A create (no record yet): whether they hold the role in the company's assignment. */
  holdsInCompany?: WriterHoldsInCompany
}

/** Whether `author`'s own write is the OK `ok_by` asks, by the engine's one rule (`writerOk`). */
export function authorOks(type: string, recordId: string | null, author: WriteAuthor, askers: () => ReadonlySet<string> | null): (by: string) => boolean {
  return writerOk({ deps: { managedFolders: author.managedFolders }, roles: () => ({ holdsOnRecord: author.holdsOnRecord, holdsInCompany: author.holdsInCompany }) },
    author.member, author.actor, null, { type, id: recordId, place: author.place, askers })
}

/** What a connector plugin brings in or wrote out for one record (P5 / P6). */
export interface ExternalRecordInput {
  /** The record, or null to create one (server only: imported records never become files, §8-3). */
  recordId: string | null
  type: string
  /** Its readers' folder (the mapping's visible_to_folder); on create only. */
  folder: string | null
  /**
   * The audience the plugin's records are in now (records.md "Audiences"); null = none. Read by the caller in the
   * very transaction that calls `apply`, so a record written while it is being chosen is never left out. An
   * existing record that has none yet takes it.
   */
  audience: RecordAudience | null
  /** The outside title, when the mapping reads one. */
  title: string | null
  /** Server fields as the outside system has them now (only those the mapping reads). */
  fields: Record<string, LedgerValue>
  /** Links filled from the outside system's associations: link name → record ids (replaced). */
  links: Record<string, string[]>
  /** The ledger's action: `<plugin>.import` for an observed change, the operation for a write. */
  action: string
  /** The plugin's id (the ledger's actor source for an observed change). */
  source: string
  receipt: ExternalReceipt
  note?: string
  /**
   * P6 writes: the version the write was decided on. A different version
   * now → nothing written (`stale`).
   */
  expectedVersion?: number
  /** P6: the member (and kind) on whose behalf the plugin wrote; default: the outside system. */
  actor?: { id: string; kind: 'human' | 'ai'; source: string | null; conversationId: string | null; proposedBy?: 'ai' | null; runId?: string | null; via?: LedgerVia | null }
  /** P6: the operation is a decision (`decision: true`): the note is its reason, kept in the entry. */
  decision?: boolean
  /**
   * The decision's own reason when it is not the note: an approval keeps the request's reason (why the change) as the
   * note and the approver's words as the decision's reason, so neither replaces the other in the record's 経緯.
   */
  decisionReason?: string
  /**
   * The meeting a decision on an update rests on (「元の会議」) and who names it, as their membership says now
   * (access.ts `memberNow`): kept with the decision as a material only while they may name it (evidence.ts
   * `meetingMaterial`, asked here, right before the entry is written); otherwise left out.
   */
  restsOn?: { actor: EvidenceActor; meetingId: string }
  /**
   * Milestone 4: write the entry even when no field changes (a meeting logged
   * on a deal in the outside system: the record's ledger notes it, with its receipt).
   */
  entryWithoutChanges?: boolean
  /** As `RecordChange.together`: the run this is brought in by. */
  together?: NoticesTogether
}

export type ExternalRecordResult =
  | { ok: true; recordId: string; version: number; created: boolean; changed: boolean; entry: LedgerEntry | null; problems: string[] }
  | { ok: false; reason: 'records-off' | 'type-unknown' | 'type-retired' | 'type-mismatch' | 'stale' | 'not-found' | 'duplicate' }

/**
 * The engine's one entry for results of an exchange with an outside system
 * (milestone 3, records.md "Outside systems"). Only the connector plugin's
 * services get it (composition.ts); no route, screen or AI reaches it. Same
 * duties as the engine — state and ledger in one transaction with a
 * compare-and-set on the version, tell whom the record names — and nothing
 * else: it sends nothing outside, computes nothing, writes no file.
 */
/** The fields that put a person in charge of a record or next to act on it: who is told of a change. */
const PEOPLE_FIELDS = ['assignee', 'next_actor'] as const

/** A title from outside is cut to this. */
const TITLE_MAX = 200

export function createExternalRecordWriter(deps: Pick<RecordEngineDeps, 'companyData' | 'transactions' | 'clock' | 'ids' | 'isMember' | 'roleOf' | 'notify' | 'recordChanged' | 'recordWritten' | 'typeRetirement'>) {
  /** The values of a write the record would keep, and what is said of the others. */
  function keptValues(companyId: string, def: TypeDefinition, given: Readonly<Record<string, unknown>>): { fields: Record<string, LedgerValue>; problems: string[] } {
    const problems: string[] = []
    const fields: Record<string, LedgerValue> = {}
    for (const [name, value] of Object.entries(given)) {
      const f = def.fields[name]
      if (!f || f.source !== 'server') { problems.push(`欄「${name}」は型にありません`); continue }
      // The outside system's own amount is mirrored as it is (it is the source of truth for money): the whole-yen check
      // is for what ACB writes and sends (#1268), never a reason to keep a stale amount here.
      const v = checkValue({ kind: f.kind, options: f.options }, value, id => deps.isMember(companyId, id))
      if (v !== null && typeof v === 'object') { problems.push(`欄「${name}」: ${v.error}`); continue }
      fields[name] = v
    }
    return { fields, problems }
  }

  return {
    /**
     * The refusal of a write this company's own people or AI ask to be sent outside, by its type's rules (type-rules.ts):
     * asked before it is sent, since `apply` copies what the outside took and never refuses it. Judged on what `apply`
     * would keep of `fields`: a value it would leave out does not count as given.
     */
    unmetRules(companyId: string, w: Omit<RuledWrite, 'before' | 'after' | 'waiverFor'> & { recordId: string | null; fields: Record<string, LedgerValue>; author?: WriteAuthor }) {
      const records = deps.companyData.forCompany(companyId).records
      const def = currentTypes(records).get(w.type)?.definition
      if (!def?.rules && !def?.unique) return null
      const stored = w.recordId === null ? undefined : records.states([w.recordId])[0]
      let before: Record<string, LedgerValue> | null = null
      if (w.recordId !== null) { try { before = stored ? JSON.parse(stored.fields) as Record<string, LedgerValue> : {} } catch { before = {} } }
      const after = { ...before, ...keptValues(companyId, def, w.fields).fields }
      return rulesRefusal(records, {
        type: w.type, before, after, by: w.by, gives: w.gives, recordId: w.recordId,
        roleLabel: w.roleLabel, okGiven: w.okGiven, readable: w.readable,
        // A person's own write is their OK of an `ok_by` naming them, by the engine's one rule (`writerOk`).
        writerOks: w.writerOks ?? (w.author === undefined ? undefined : authorOks(w.type, w.recordId, w.author, () => askersOf(w.recordId === null ? null : () => records.ledger(w.recordId!), { after, moves: false, askedBy: w.author!.askedBy }))),
      })
    },

    /**
     * Of `given` (values read outside, after `apply`), what the record does not hold: `not-kept`, a value it cannot keep
     * (too long); `behind`, one it could, but the record was not written. Compared as `apply` keeps them. Its own fields
     * only: the title and summary are never written outside (plugin-mapping.ts). Reads only.
     */
    notHeld(companyId: string, recordId: string, given: Readonly<Record<string, unknown>>): Map<string, 'not-kept' | 'behind'> {
      const out = new Map<string, 'not-kept' | 'behind'>()
      const records = deps.companyData.forCompany(companyId).records
      const row = records.byIds([recordId])[0]
      const def = row && currentTypes(records).get(row.type)?.definition
      if (!def) return out
      const { fields } = keptValues(companyId, def, given)
      const held = JSON.parse(records.states([recordId])[0]?.fields ?? '{}') as Record<string, unknown>
      for (const f of Object.keys(given)) {
        if (!Object.prototype.hasOwnProperty.call(fields, f)) out.set(f, 'not-kept')
        else if ((held[f] ?? null) !== fields[f]) out.set(f, 'behind')
      }
      return out
    },

    apply(companyId: string, input: ExternalRecordInput): ExternalRecordResult {
      const records = deps.companyData.forCompany(companyId).records
      if (!records.settings().enabled) return { ok: false, reason: 'records-off' }
      const def = currentTypes(records).get(input.type)?.definition
      if (!def) return { ok: false, reason: 'type-unknown' }
      // A type a migration keeps 「見るだけ」 (records.md "Retired types": the old one from 切替中 on, the new ones until
      // done or after a rollback) takes nothing from outside: no new record, no change of an old one. A feature that is
      // off does not stop an import (records.md "Features on and off").
      if (deps.typeRetirement?.(companyId, def.name)) return { ok: false, reason: 'type-retired' }
      const { fields, problems } = keptValues(companyId, def, input.fields)
      const at = deps.clock.now()
      const actor = input.actor ?? { id: input.source, kind: 'external' as const, source: input.source, conversationId: null }
      const follow = followLinkName(def)
      const linkRows = (id: string, place: RecordAccessRow): RecordLinkRow[] => Object.entries(input.links).flatMap(([name, targets]) => {
        const valid = targets.filter(t => RECORD_ID_RE.test(t))
        // An interface link (`interface: bundle`) keeps only records implementing it, as every other writer.
        const link = Object.prototype.hasOwnProperty.call(def.links, name) ? def.links[name] : undefined
        const misses = link ? interfaceLinkMisses(records, link, valid) : []
        let kept = valid.filter(t => !misses.includes(t))
        // A parent the record follows (`place_follows`, records.md "Following the parent's 見える範囲"): an import never
        // widens a record past its parent — a new parent it would be wider than is not linked (the record stays where
        // the mapping puts it) and a problem says so; a parent already linked is kept as it is.
        if (name === follow) {
          const already = new Set(records.linksFrom([id]).filter(l => l.name === name).map(l => l.targetId))
          const fresh = kept.filter(t => !already.has(t))
          const parents = linkedParents(records, def, fresh.map(t => ({ name, targetId: t })))
          const scopes = parents.length > 0 ? deps.companyData.forCompany(companyId).scopes.listWithRules() : []
          const wider = new Set(parents.filter(p => !placeWithin(companyId, scopes, u => deps.roleOf(companyId, u), place, p)).map(p => p.id))
          if (wider.size > 0) {
            problems.push(`つながり「${def.links[name].label}」の相手より多くの人に見える場所にあるため、つなぎませんでした`)
            kept = kept.filter(t => !wider.has(t))
          }
        }
        return kept.map((t, i) => ({ sourceId: id, name, position: i, targetId: t, targetPath: null }))
      })
      const tellAbout = (values: Record<string, LedgerValue>, entry: LedgerEntry, before: Record<string, LedgerValue>) => {
        try { deps.recordChanged?.(companyId, entry.recordId) } catch { /* the app's own check catches up */ }
        try { deps.recordWritten?.(companyId, { type: def.name, entry, fields: values }) } catch { /* a follower's own failure is its own */ }
        // What the outside system changed by itself tells a person only when it makes them the one in charge or the
        // one to act next: the outside is followed often, and each edit made there would otherwise be a notice. A write
        // on someone's behalf (`input.actor`) tells whom the record names, as the engine's actions do.
        const named = PEOPLE_FIELDS.filter(f => input.actor !== undefined || values[f] !== (before[f] ?? null)).map(f => values[f])
        const to = [...new Set(named.filter((u): u is string => typeof u === 'string'))]
        if (to.length > 0) { try { deps.notify(companyId, to, { type: def.name, entry, fields: values, ...(input.together ? { together: input.together } : {}) }) } catch { /* the app's own check catches up */ } }
      }
      const title = input.title === null ? null : input.title.normalize('NFC').slice(0, TITLE_MAX)

      if (input.recordId === null) {
        const id = newRecordId(def.name, deps.ids.newToken().slice(0, 16))
        const newLinks = linkRows(id, { id, type: def.name, scopeId: null, path: null, folder: input.folder, personalOwner: null, members: null, audience: input.audience, typeAudience: null })
        const changes: LedgerChange[] = [
          { field: 'state', before: null, after: def.initial },
          ...Object.entries(fields).filter(([, v]) => v !== null).map(([field, after]) => ({ field, before: null, after })),
          // What a member's create linked is said in its entry (an import's links are the outside's own): `linkedAtCreate`.
          ...(input.actor ? Object.keys(input.links).flatMap(name => {
            const after = newLinks.filter(l => l.name === name).map(l => l.targetId).join(',')
            return after ? [{ field: `links.${name}`, before: null, after }] : []
          }) : []),
        ]
        const entry: LedgerEntry = {
          recordId: id, version: 1, action: 'create', fromState: null, toState: def.initial, actorId: actor.id, actorKind: actor.kind,
          actorSource: actor.source, at, note: input.note ?? '', changes, attachments: [],
          decision: input.decision ? { reason: input.decisionReason ?? input.note ?? '', materials: [], policyVersion: null, precedents: [], supersedes: null } : null, isDecision: input.decision === true,
          typeVersion: def.version, reversesVersion: null, proposedBy: null, conversationId: actor.conversationId, receipt: input.receipt,
          runId: 'runId' in actor && actor.kind === 'ai' ? actor.runId ?? null : null,
        }
        const made = deps.transactions.run((): boolean | 'duplicate' => {
          // Again inside the write: a migration started in another process since the check closes the type.
          if (deps.typeRetirement?.(companyId, def.name)) return false
          // A second record with the same values in one of the type's `unique` keys is not made (an import skips it).
          if (records.uniqueClash(def.name, null, fields)) return 'duplicate'
          records.upsert({
            id, type: def.name, typeVersion: def.version, scopeId: null, path: null, folder: input.folder, personalOwner: null, members: null, audience: input.audience, typeAudience: null,
            title: title || def.label, summary: '', createdAt: at, updatedAt: at, removedAt: null,
          })
          records.replaceLinks(id, newLinks)
          if (!records.writeState({ recordId: id, state: def.initial, fields: JSON.stringify(fields), version: 1, updatedAt: at }, 0)) throw new Error('record id taken')
          records.appendLedger(entry)
          return true
        })
        if (made === 'duplicate') return { ok: false, reason: 'duplicate' }
        if (!made) return { ok: false, reason: 'type-retired' }
        tellAbout(fields, entry, {})
        return { ok: true, recordId: id, version: 1, created: true, changed: true, entry, problems }
      }

      const stored = records.byIds([input.recordId])[0]
      if (!stored || stored.removedAt !== null) return { ok: false, reason: 'not-found' }
      // The record is changed only as what it is: a mapping naming another type (a plugin version that moved an object
      // to another record type, keeping its links) never reaches it — nor a retired record through an open type.
      if (stored.type !== def.name) return { ok: false, reason: 'type-mismatch' }
      if (input.audience && !stored.audience) records.giveAudience(stored.id, input.audience.id, null)
      const row = { ...stored, audience: stored.audience ?? input.audience }
      const s = records.states([row.id])[0]
      let now: Record<string, LedgerValue> = {}
      try { now = s ? JSON.parse(s.fields) as Record<string, LedgerValue> : {} } catch { now = {} }
      const version = s?.version ?? 0
      if (input.expectedVersion !== undefined && input.expectedVersion !== version) return { ok: false, reason: 'stale' }
      // The outside changed the number or the page: what a site showed of the one before is not known of this one.
      for (const f of seenOfAnother(def.fields, now, { ...now, ...fields })) if ((now[f] ?? null) !== null) fields[f] = null
      const changes: LedgerChange[] = []
      for (const [field, after] of Object.entries(fields)) {
        const before = now[field] ?? null
        if (before !== after) changes.push({ field, before, after })
      }
      const titleChanged = title !== null && title !== row.title
      const wanted = linkRows(row.id, row)
      // Compared in one order (by name, each name's targets in their own order): stored links come back by name, the
      // wanted ones in the mapping's order, so with two kinds of links the same links would otherwise look changed.
      const inOneOrder = (ls: Array<{ name: string; targetId: string | null }>) =>
        JSON.stringify([...ls].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map(l => [l.name, l.targetId]))
      const linksChanged = Object.keys(input.links).length > 0
        && inOneOrder(records.linksFrom([row.id]).filter(l => l.name in input.links)) !== inOneOrder(wanted)
      // What a member's create linked is said in its entry here too (the object was read in before its create's answer).
      if (input.actor && linksChanged) {
        for (const name of Object.keys(input.links)) {
          const after = wanted.filter(l => l.name === name).map(l => l.targetId).join(',')
          if (after) changes.push({ field: `links.${name}`, before: null, after })
        }
      }
      const sideEffects = () => {
        if (titleChanged) records.upsert({ ...row, title: title as string, updatedAt: at })
        if (linksChanged) records.replaceLinks(row.id, [...records.linksFrom([row.id]).filter(l => !(l.name in input.links)), ...wanted])
      }
      const closedNow = () => deps.typeRetirement?.(companyId, def.name) ?? null
      if (changes.length === 0 && !input.entryWithoutChanges) {
        if (titleChanged || linksChanged) {
          if (!deps.transactions.run(() => { if (closedNow()) return false; sideEffects(); return true })) return { ok: false, reason: 'type-retired' }
          // The title or a link is what members see: their apps read it again (no entry, so no notice and no copy).
          try { deps.recordChanged?.(companyId, row.id) } catch { /* the app's own check catches up */ }
        }
        return { ok: true, recordId: row.id, version, created: false, changed: false, entry: null, problems }
      }
      const next = { ...now, ...fields }
      const state = s?.state ?? def.initial
      // The meeting it rests on, judged now (no await since): one the actor may no longer name is left out.
      const meeting = input.decision && input.restsOn
        ? meetingMaterial(input.restsOn.actor, deps.companyData.forCompany(companyId).scopes.listWithRules(), records, row, input.restsOn.meetingId)
        : null
      const materials = meeting ? [meeting] : []
      const entry: LedgerEntry = {
        recordId: row.id, version: version + 1, action: input.action, fromState: state, toState: state,
        actorId: actor.id, actorKind: actor.kind, actorSource: actor.source, at, note: input.note ?? '', changes, attachments: [],
        decision: input.decision ? { reason: input.decisionReason ?? input.note ?? '', materials, policyVersion: null, precedents: [], supersedes: null } : null,
        isDecision: input.decision === true, typeVersion: row.typeVersion, reversesVersion: null,
          proposedBy: 'proposedBy' in actor && actor.kind === 'human' && actor.proposedBy === 'ai' ? 'ai' : null, conversationId: actor.conversationId, receipt: input.receipt,
          runId: 'runId' in actor && actor.kind === 'ai' ? actor.runId ?? null : null,
          // A person's write through a plugin's screen says so, as the engine's actions do (act.ts).
          ...('via' in actor && actor.kind === 'human' && actor.via ? { via: { plugin: actor.via.plugin, version: actor.via.version } } : {}),
      }
      const written = deps.transactions.run((): boolean | 'type-retired' | 'duplicate' => {
        if (closedNow()) return 'type-retired'
        if (records.uniqueClash(def.name, row.id, next)) return 'duplicate'
        if (!records.writeState({ recordId: row.id, state, fields: JSON.stringify(next), version: entry.version, updatedAt: at }, version)) return false
        records.appendLedger(entry)
        sideEffects()
        return true
      })
      if (written === 'type-retired') return { ok: false, reason: 'type-retired' }
      if (written === 'duplicate') return { ok: false, reason: 'duplicate' }
      if (!written) return { ok: false, reason: 'stale' }
      tellAbout(next, entry, now)
      return { ok: true, recordId: row.id, version: entry.version, created: false, changed: true, entry, problems }
    },
  }
}

export type ExternalRecordWriter = ReturnType<typeof createExternalRecordWriter>
