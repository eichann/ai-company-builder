/** Reading a record's ledger and its server values at a version (§13.11). */
import { ledgerCause, replayRecordState, type ComputedField, type LedgerCause, type LedgerEntry, type ReplayedState, type VersionOrigin } from '../../../shared/core/record-ledger'
import { RECORD_ID_RE } from '../../../shared/core/records'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { RECORD_NOT_FOUND, RECORDS_DISABLED } from '../records'
import type { EngineContext } from './context'
import { evidenceToShow, scrubEvidence } from './evidence'
import { linksShown, scrubLedger, scrubLinkValue } from './personal-links'
import { requestWordsFor, sourceFieldsView, type RequestWordsShown } from '../source-fields'

export function ledgerReading(ctx: EngineContext) {
  const { open } = ctx
  return {
    history(member: Member, recordId: string): Outcome<{ entries: Array<LedgerEntry & { cause: LedgerCause; computed?: ComputedField[] }> }> {
      const read = shownHistory(member, recordId)
      return read.ok ? ok({ entries: read.value.entries.map(e => { const { whole, ...rest } = e; void whole; return rest }) }) : read
    },

    /**
     * The same 経緯, each entry also telling whether it is whole for this reader (`whole`: none of its changes was left
     * out — a hidden link target, a source value the reader may not see). For the core's own readers that pass an entry's
     * free text (its reason) on only when nothing of it was hidden (operations/records-tools.ts); never an answer itself.
     */
    shownHistory(member: Member, recordId: string): Outcome<{ entries: Array<LedgerEntry & { cause: LedgerCause; whole: boolean; computed?: ComputedField[] }> }> {
      return shownHistory(member, recordId)
    },

    /**
     * What `member` is shown now of approval requests' own words, by the judgement 経緯 keeps to (source-fields.ts): for
     * approvals.ts, which draws them.
     */
    requestWords(member: Member): (approvalId: string) => RequestWordsShown {
      const { records, scopes } = ctx.companyData.forCompany(member.companyId)
      return requestWordsFor(records, scopes.listWithRules(), member)
    },

    /** The record's server values as they were at `version` (§13.11). */
    atVersion(member: Member, recordId: string, version: string): Outcome<ReplayedState & { origin: VersionOrigin }> {
      const opened = open(member)
      if (!opened) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const row = RECORD_ID_RE.test(recordId) ? opened.records.byIds([recordId]).find(r => opened.reader.record(r)) : undefined
      if (!row) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      const n = /^\d{1,10}$/.test(version) ? Number(version) : NaN
      const ledger = opened.records.ledger(row.id)
      const latest = ledger.length > 0 ? ledger[ledger.length - 1].version : 0
      if (!Number.isInteger(n) || n < 1 || n > latest) return refuse('not-found', 'その版はありません', { code: 'VERSION_NOT_FOUND' })
      const entry = ledger.find(e => e.version === n) as LedgerEntry
      const shown = linksShown(member.userId, row, ledger, opened.records.linksFrom([row.id]), opened.reader, opened.records)
      // A version whose change 経緯 leaves out for this reader is not there for them either: its origin
      // (who, which consultation) would tell of the hidden change (records.md "Links in 経緯 and versions").
      if (scrubLedger([entry], shown).length === 0) return refuse('not-found', 'その版はありません', { code: 'VERSION_NOT_FOUND' })
      const origin: VersionOrigin = {
        action: entry.action, actorId: entry.actorId, actorKind: entry.actorKind, at: entry.at,
        proposedBy: entry.proposedBy, conversationId: entry.conversationId,
      }
      const replayed = replayRecordState(ledger, n)
      const sources = sourceFieldsView(opened.records, opened.reader)
      const fields = sources.project(row, Object.fromEntries(Object.entries(replayed.fields).map(([k, v]) => [k, k.startsWith('links.') ? scrubLinkValue(v, shown) : v])))
      return ok({ ...replayed, fields, origin })
    },
  }

  /** A record's 経緯 as `member` is shown it now; `whole`: nothing of an entry's changes was left out for them. */
  function shownHistory(member: Member, recordId: string): Outcome<{ entries: Array<LedgerEntry & { cause: LedgerCause; whole: boolean; computed?: ComputedField[] }> }> {
    const opened = open(member)
    if (!opened) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
    const row = RECORD_ID_RE.test(recordId) ? opened.records.byIds([recordId]).find(r => opened.reader.record(r) || opened.reader.stub(r)) : undefined
    if (!row) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
    // 「送ったことだけ」 (outbound-mail.md "Who reads a sent mail"): who did what when, and the states — no note (a reason
    // may quote the mail), no field's value, no evidence.
    if (!opened.reader.record(row)) {
      return ok({ entries: opened.records.ledger(row.id).map(e => ({
        ...e, note: '', changes: [], attachments: [], decision: null, receipt: null, runId: e.runId ?? null, cause: ledgerCause(e), whole: e.changes.length === 0,
      })) })
    }
    // Who caused each change: a person, their AI in a consultation, an automated run, the server, outside (records.md).
    const ledger = opened.records.ledger(row.id)
    // Another member's `.personal/` links, and targets the detail would not show this reader now, are not
    // there for them (records.md "Links into .personal/", "Links in 経緯 and versions").
    const shown = linksShown(member.userId, row, ledger, opened.records.linksFrom([row.id]), opened.reader, opened.records)
    // 判断の材料 and attached versions as this reader may see them now (records.md "Evidence"; stored entries unchanged).
    const check = evidenceToShow(opened.reader, opened.records)
    // A source's values (the minutes quote, a similar candidate, a slot key) by the source's read rule now (source-fields.ts).
    const sources = sourceFieldsView(opened.records, opened.reader)
    // How many changes each version made, before anything was left out for this reader.
    const made = new Map(ledger.map(e => [e.version, e.changes.length]))
    const computed = ctx.deps.computedFields?.(member, row.id) ?? []
    return ok({ entries: scrubEvidence(scrubLedger(ledger, shown), member.userId, check).map(e => {
      const seen = sources.entry(row, e)
      // The fields a 業務の関数's answer was put into, only those this reader is shown the change of.
      const from = computed.filter(x => x.version === e.version && seen.changes.some(ch => ch.field === x.field)).map(({ field, label }) => ({ field, label }))
      return { ...seen, ...(from.length > 0 ? { computed: from } : {}), runId: e.runId ?? null, cause: ledgerCause(e), whole: seen.changes.length === made.get(e.version) }
    }) })
  }
}
