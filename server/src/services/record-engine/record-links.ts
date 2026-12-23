/**
 * Linking one record to another after it was made, or removing that link (records.md "Linking
 * records later", owner decision 2026-11-02 「つなぐ・外す・新しく作るの動線」): the same shape as
 * linking files (./file-links.ts) for record links.
 */
import type { LedgerEntry } from '../../../shared/core/record-ledger'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { findPrivateScope } from '../../../shared/core/permissions'
import type { RecordSummary } from '../../../shared/types/records'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { linkAllowed } from '../record-access'
import { currentTypes } from '../record-index'
import { RECORD_NOT_FOUND, RECORDS_DISABLED } from '../records'
import type { RecordAccessRow } from '../../ports/records'
import type { EngineContext } from './context'
import { linkLedgerValue, MAX_LINK_TARGETS, withLinkTargets } from './links'
import { bad, conflict, featureOffRefusal, outsideOwnedRefusal, serviceStateOnly, STATE_CHANGED_BY_SERVICE } from './refusals'
import type { ActorInput } from './types'
import { NOTE_MAX } from '../../../shared/core/record-values'
import { provenance } from './values'
import { followLinkName, followWords, NAMED_PERSON_CANNOT_READ, PLACE_NOT_FOR_TYPE, placeWithin, PRIVATE_NOT_FOR_TYPE, WIDER_THAN_BUNDLE } from './bundle-place'
import { linksNeedAudience } from './audience'
import { placeOfRow } from './service-writer'
import { listLedgerValue } from './members'
import { implementsInterface, interfaceDef } from '../../../shared/core/record-types'
import { linksShown, scrubLedger } from './personal-links'

/** A link that says where the record came from (`origin: true`): history, never changed by hand. */
export const LINK_IS_ORIGIN = { error: 'このつながりは、この記録がどこから来たかを表すので外せません', code: 'LINK_IS_ORIGIN' } as const

/** A 決めたこと seen by more people than the owner-only / members-only まとまり it would be linked to. */
export const DECISION_WIDER_THAN_BUNDLE = {
  error: 'この決めたことは、つなぐ案件・プロジェクトより多くの人に見えているため、つなげません。限られた人だけの案件・プロジェクトには、そこで記録した決めたことだけをつなげます。',
  code: 'WIDER_THAN_BUNDLE',
} as const

export function recordLinking(ctx: EngineContext) {
  const { deps, companyData, transactions, clock, open, canRead, stateOf, summaryOf, changed } = ctx
  return {
    /**
     * Link a record to this one (`link`), or remove that link (`unlink`). Any record link of the
     * type but an origin one (`LinkDef.origin`, 400 `LINK_IS_ORIGIN`). The caller reads the
     * record; when linking, the target too — of the link's type or implementing its interface,
     * and one the record may reach (`linkAllowed`): another type, an unreadable record, another
     * company's and a missing id get one answer, 400 `BAD_LINK`. Removing a target that is not
     * linked — or that the caller cannot see — is 404 `LINK_NOT_FOUND`. A `one` link is replaced.
     * The member's AI only on types that let the AI act at all. A ledger entry `link_record` /
     * `unlink_record` with `links.<name>` before / after, so it can be undone (取り消す). Only the
     * link changes: the other record stays as it is. Nobody is told.
     */
    recordLink(member: Member, actor: ActorInput, recordId: string, op: 'link' | 'unlink', body: unknown): Outcome<{ record: RecordSummary; entry: LedgerEntry | null; changed: boolean }> {
      const opened = open(member)
      if (!opened) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const { records, reader } = opened
      const row = RECORD_ID_RE.test(recordId) ? records.byIds([recordId]).find(r => reader.record(r)) : undefined
      if (!row) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      if (serviceStateOnly(row.type)) return refuse('forbidden', STATE_CHANGED_BY_SERVICE.error, { code: STATE_CHANGED_BY_SERVICE.code })
      const off = featureOffRefusal(ctx.deps, member.companyId, row.type)
      if (off) return off
      const types = currentTypes(records)
      const def = types.get(row.type)?.definition
      if (!def) return conflict('この記録の型の定義がありません', 'TYPE_UNKNOWN')
      if (actor.kind === 'ai' && !Object.values(def.actions).some(a => a.who.includes('ai'))) {
        return refuse('forbidden', 'この記録のつながりは AI からは変えられません。本人が画面から行ってください', { code: 'NOT_ALLOWED' })
      }
      // A file record's links are its text (the next index of the file would overwrite them).
      if (row.path !== null) return bad('この記録のつながりはファイルに書かれています。ファイルを直してください', 'FILE_RECORD')

      const b = body as Record<string, unknown> | null
      if (typeof b !== 'object' || b === null || Array.isArray(b)) return bad('The body must be an object')
      const name = b.link
      const l = typeof name === 'string' && Object.prototype.hasOwnProperty.call(def.links, name) ? def.links[name] : undefined
      if (typeof name !== 'string' || !l || l.target === 'file') {
        const names = Object.entries(def.links).filter(([, x]) => x.target !== 'file' && !x.origin).map(([n]) => n)
        return bad(`link: one of ${names.join(', ')}`, 'BAD_LINK')
      }
      if (l.origin) return bad(LINK_IS_ORIGIN.error, LINK_IS_ORIGIN.code)
      const target = b.target
      if (typeof target !== 'string' || !RECORD_ID_RE.test(target)) return bad('target: a record id', 'BAD_LINK')
      if (!Number.isInteger(b.expectedVersion) || (b.expectedVersion as number) < 0) return bad('expectedVersion: the version you saw', 'VERSION_REQUIRED')
      const note = b.note === undefined ? '' : b.note
      if (typeof note !== 'string' || note.length > NOTE_MAX) return bad(`note: up to ${NOTE_MAX} characters`)

      const allLinks = records.linksFrom([row.id])
      const mine = allLinks.filter(x => x.name === name)
      const before = mine.map(x => x.targetId).filter((t): t is string => t !== null)
      let after: string[]
      let targetRow: RecordAccessRow | null = null
      if (op === 'link') {
        const t = records.byIds([target]).find(r => r.removedAt === null)
        const fits = !!t && (l.targetIsInterface ? implementsInterface(types.get(t.type)?.definition, l.target) : t.type === l.target)
        if (!t || !fits || !reader.record(t) || !linkAllowed(row, t)) {
          // One answer for another type, an unreadable record, another company's and a missing id.
          const label = l.targetIsInterface ? (interfaceDef(l.target)?.label ?? l.target) : (types.get(l.target)?.definition.label ?? l.target)
          return refuse('bad-request', `つながり「${l.label}」には、あなたが見られる「${label}」の記録だけをつなげます`, { code: 'BAD_LINK', link: name })
        }
        if (before.includes(target)) return ok({ record: summaryOf(records, row.id, reader), entry: null, changed: false })
        targetRow = t
        after = l.cardinality === 'one' ? [target] : [...before, target]
        if (after.length > MAX_LINK_TARGETS) return bad(`At most ${MAX_LINK_TARGETS} records per link`, 'TOO_MANY_LINKS')
      } else {
        // A target the caller cannot see is answered like one that is not linked (nothing about it leaks).
        const seen = records.byIds([target]).some(r => reader.record(r) && linkAllowed(row, r))
        if (!before.includes(target) || !seen) return refuse('not-found', 'この記録はこのつながりにありません', { code: 'LINK_NOT_FOUND' })
        after = before.filter(t => t !== target)
      }

      const current = stateOf(records, row, def)
      // A record never seen by more people than the parent it follows (`place_follows`; records.md "Following the
      // parent's 見える範囲", a task's まとまり): a wider one is linked only when the person asks to narrow it to the
      // parent's place (`narrow: true`, the card's 「プロジェクトと同じ人たちだけに見えるようにしますか？」) — in the same entry.
      let narrowTo: { folder: string | null; personalOwner: string | null } | null = null
      let giveAudience: string | null = null
      if (targetRow && name === followLinkName(def)) {
        const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
        if (!placeWithin(member.companyId, scopes, id => deps.roleOf(member.companyId, id), row, targetRow)) {
          const from = placeOfRow(targetRow)
          const wider = followWords(row.type, WIDER_THAN_BUNDLE)
          const parent = targetRow
          // Its place already is the parent's readers' or fewer, and only the audience is missing: it keeps its place
          // (a list is not traded for the wider folder) and takes the audience.
          const placed = row.audience === null && parent.audience !== null
            && placeWithin(member.companyId, scopes, id => deps.roleOf(member.companyId, id), { ...row, audience: parent.audience }, parent)
          // A list cannot be given to a record that has none (never quietly wider): refused as wider.
          if (b.narrow !== true || (!placed && 'members' in from)) return bad(wider.error, wider.code)
          // A record keeps its audience: one of another audience cannot be narrowed into this parent's.
          if (row.audience && from.audience && row.audience.id !== from.audience.id) return bad(wider.error, wider.code)
          // A business plugin's record is never owner-only (other records take their readers from it).
          if (!placed && 'personalOwner' in from && records.typeVersions().some(t => t.name === row.type && t.source === 'plugin')) {
            return bad(PLACE_NOT_FOR_TYPE.error, PLACE_NOT_FOR_TYPE.code)
          }
          // Nor in a private folder (`PRIVATE_NOT_FOR_TYPE`): narrowed into one, it is refused the same.
          if (!placed && 'folder' in from && from.folder && findPrivateScope(scopes, from.folder)
            && records.typeVersions().some(t => t.name === row.type && t.source === 'plugin')) {
            return bad(PRIVATE_NOT_FOR_TYPE.error, PRIVATE_NOT_FOR_TYPE.code)
          }
          if (!placed && 'personalOwner' in from) narrowTo = { folder: null, personalOwner: from.personalOwner }
          else if (!placed && 'folder' in from) narrowTo = { folder: from.folder ?? null, personalOwner: null }
          if (from.audience && !row.audience && !('personalOwner' in from)) giveAudience = from.audience.id
          const place = { ...row, ...(narrowTo ? { ...narrowTo, members: null } : {}), audience: row.audience ?? from.audience ?? null }
          const named = Object.entries(current.fields).filter(([f, v]) => def.fields[f]?.kind === 'person' && typeof v === 'string' && v !== '')
          if (named.some(([, v]) => !canRead(member.companyId, v as string, place))) {
            const r = followWords(row.type, NAMED_PERSON_CANNOT_READ)
            return bad(r.error, r.code)
          }
        }
      }
      // A 決めたこと linked later to an owner-only / members-only まとまり (records.md "Other records made for a
      // まとまり"): one made for it takes its place, so one seen by more people is not linked (never narrowed here:
      // its readers may already have read it).
      if (targetRow && row.type === 'decision' && (targetRow.personalOwner !== null || targetRow.members !== null)) {
        const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
        if (!placeWithin(member.companyId, scopes, id => deps.roleOf(member.companyId, id), row, targetRow)) {
          return bad(DECISION_WIDER_THAN_BUNDLE.error, DECISION_WIDER_THAN_BUNDLE.code)
        }
      }
      const expected = b.expectedVersion as number
      if (expected !== current.version) return conflict('ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', 'VERSION_CONFLICT', { version: current.version })
      const nextLinks = withLinkTargets(row.id, allLinks, name, l.target, after)
      // A link the connected service's associations fill (shared/core/outside-fields.ts): changed there only.
      const outsideRefused = outsideOwnedRefusal(deps.outsideOwned?.(member.companyId, row.id) ?? null,
        [{ field: `links.${name}`, before: linkLedgerValue(l.target, mine), after: linkLedgerValue(l.target, nextLinks.filter(x => x.name === name)) }], def, actor.kind)
      if (outsideRefused) return outsideRefused
      // …and one linked later to something with an audience it lacks (records.md "Audiences"), likewise.
      if (op === 'link' && linksNeedAudience(records, def, nextLinks, row)) {
        return row.type === 'decision' ? bad(DECISION_WIDER_THAN_BUNDLE.error, DECISION_WIDER_THAN_BUNDLE.code) : bad(followWords(row.type, WIDER_THAN_BUNDLE).error, WIDER_THAN_BUNDLE.code)
      }
      const at = clock.now()
      // Narrowed: `place.*` changes, so the entry is never undone (undoing it would widen the task again).
      const placeChanges: LedgerEntry['changes'] = narrowTo === null ? [] : [
        row.members !== null
          ? { field: 'place.members', before: listLedgerValue(row.members, (row.memberSets ?? []).map(s => ({ type: s.type, id: s.id }))), after: null }
          : { field: 'place.personal_owner', before: row.personalOwner, after: narrowTo.personalOwner },
        { field: 'place.folder', before: row.folder, after: narrowTo.folder },
      ]
      if (giveAudience) placeChanges.push({ field: 'place.audience', before: null, after: giveAudience })
      const entry: LedgerEntry = {
        recordId: row.id, version: current.version + 1, action: op === 'link' ? 'link_record' : 'unlink_record', fromState: current.state, toState: current.state,
        actorId: member.userId, actorKind: actor.kind, actorSource: actor.source ?? null, at, note,
        changes: [...placeChanges, { field: `links.${name}`, before: linkLedgerValue(l.target, mine), after: linkLedgerValue(l.target, nextLinks.filter(x => x.name === name)) }],
        attachments: [], decision: null, isDecision: false, typeVersion: row.typeVersion, reversesVersion: null, ...provenance(actor),
      }
      const written = transactions.run(() => {
        if (!records.writeState({ recordId: row.id, state: current.state, fields: JSON.stringify(current.fields), version: entry.version, updatedAt: at }, expected)) return false
        if (narrowTo) records.setPlace(row.id, narrowTo, at)
        if (giveAudience) records.giveAudience(row.id, giveAudience, at)
        records.replaceLinks(row.id, nextLinks)
        records.appendLedger(entry)
        return true
      })
      if (!written) return conflict('ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', 'VERSION_CONFLICT')
      changed(member.companyId, row.id)
      // The answer's entry as this member may see it: the link's other targets they do not read now left out
      // (records.md "Links in 経緯 and versions"); the change they made is theirs, so it stays.
      const shown = linksShown(member.userId, row, [entry], nextLinks, reader, records)
      return ok({ record: summaryOf(records, row.id, reader), entry: scrubLedger([entry], shown)[0] ?? { ...entry, changes: [] }, changed: true })
    },
  }
}
