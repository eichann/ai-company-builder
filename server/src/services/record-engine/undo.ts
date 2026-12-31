// これを外すと起きる事故：外のサービスに書いた変更を、ACB の値だけ元に戻してしまい、画面と外の値が食い違ったままになる（#1401）
/** Reversing an earlier ledger entry with a new one (records.md "The state engine"). */
import { CHASE_ACTION } from '../../../shared/core/chase'
import { undoableByAssignee, undoOnlyByAssignee } from '../../../shared/core/core-types'
import { AI_ASKED_PER_TURN, AI_ASKED_REFUSALS, AI_UNDO_WINDOW_MS, aiAskedNeedsSetting, aiOnRequestField, callOf, reaches, type ActionDef, type TypeDefinition } from '../../../shared/core/record-types'
import { ACT_TOGETHER_MAX, AskedLimitReached, VERSION_CONFLICT_TEXT, withStep, writeAllOrNone, type PreparedWrite } from './act'
import { FULL_ACCESS_ROLES } from '../../../shared/core/permissions'
import { RECORD_TITLE_CHANGE, replayRecordState, type LedgerEntry, type LedgerValue } from '../../../shared/core/record-ledger'
import { ERASED_PREFIX } from '../../../shared/core/record-contents'
import { writeTitle } from './act'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { seenByAction, seenOfAnother } from '../../../shared/core/seen-on-site'
import type { RecordSummary } from '../../../shared/types/records'
import type { RecordLinkRow } from '../../ports/records'
import type { Member } from '../access'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import { sourceFieldsView } from '../source-fields'
import { currentTypes } from '../record-index'
import { RECORD_NOT_FOUND, RECORDS_DISABLED } from '../records'
import type { EngineContext } from './context'
import { linksNeedAudience } from './audience'
import { followLinkName, followWords, linkedParents, placeWithin, WIDER_THAN_BUNDLE } from './bundle-place'
import { isPlaceOrLinkChange, linkLedgerValue, linkTargetsOf, withLinkTargets } from './links'
import { linksShown, movesHiddenTarget, scrubLedger } from './personal-links'
import { AI_HANDS_BY_CARD, bad, conflict, featureOffRefusal, OUTSIDE_CHANGE_NOT_UNDOABLE, serviceStateOnly, STATE_CHANGED_BY_SERVICE } from './refusals'
import { askersOf } from '../../../shared/core/ok-askers'
import { readsRecord, rulesRefusal, waiverGiverMay, waiverUndone, writerOk } from './type-rules'
import type { ActorInput } from './types'
import { NOTE_MAX } from '../../../shared/core/record-values'
import { provenance } from './values'

/** What an undo answers: the record as it is now and the new entry (scrubbed for the caller). */
export type UndoAnswer = { record: RecordSummary; entry: LedgerEntry }

interface PreparedUndo extends PreparedWrite<UndoAnswer> {
  /** After the commit: tell, the services' follow-up, the answer. */
  finish(): UndoAnswer
}

/** Engine entries (not a type's action) the AI may take back: a file link, on a type that lets the AI act (as `fileLink`). */
const AI_UNDOABLE_ENGINE_ACTIONS = ['link_file', 'unlink_file']

/**
 * Whether the member's own AI may take this entry back at their request: its action is one the AI may run itself on the
 * record as it is now — `who` lists `ai`, or an `ai_on_request` action whose listed field holds the member — never one
 * needing prior approval or one whose `via` leaves out the consultation; a file link on a type the AI acts on. Answers
 * whether the member's own setting is needed too (`aiAskedNeedsSetting`), or null when the AI may not.
 */
function aiMayUndo(def: TypeDefinition | undefined, actionName: string, fields: Readonly<Record<string, unknown>>, userId: string, actor: ActorInput): { needsSetting: boolean } | null {
  if (!def) return null
  if (AI_UNDOABLE_ENGINE_ACTIONS.includes(actionName)) return Object.values(def.actions).some(a => a.who.includes('ai')) ? { needsSetting: false } : null
  const action: ActionDef | undefined = Object.prototype.hasOwnProperty.call(def.actions, actionName) ? def.actions[actionName] : undefined
  if (!action || action.approval === 'prior' || !reaches(action, callOf(actor))) return null
  if (action.who.includes('ai')) return { needsSetting: false }
  return aiOnRequestField(action, fields, userId) !== null ? { needsSetting: aiAskedNeedsSetting(action) } : null
}

export function undoing(ctx: EngineContext) {
  const { transactions, clock, open, tell, summaryOf } = ctx
  return {
    /**
     * Reverse an earlier entry (a new entry; nothing is rewritten). Its actor or an owner/admin — or the member's own
     * AI at their request (records.md "The AI at the member's request"): only in a turn they started (never a run),
     * only an entry the member made (themselves or their AI; never an admin's reach over others, never the inbox's
     * entries the assignee may take back), at most `AI_UNDO_WINDOW_MS` old, counted toward the turn's cap.
     */
    undo(member: Member, actor: ActorInput, recordId: string, body: unknown): Outcome<UndoAnswer> {
      const prepared = prepareUndo(member, actor, recordId, body)
      if (!prepared.ok) return prepared
      let written: true | false | Refusal
      try {
        written = transactions.run(() => prepared.value.write())
      } catch (error) {
        if (error instanceof AskedLimitReached) return refuse('conflict', AI_ASKED_REFUSALS.limit.error, { code: AI_ASKED_REFUSALS.limit.code })
        throw error
      }
      if (written !== true && written !== false) return written
      if (!written) return conflict(VERSION_CONFLICT_TEXT, 'VERSION_CONFLICT')
      return ok(prepared.value.finish())
    },

    /**
     * Several entries, each of its own record, taken back **all or none** (inbox.md "One contact"): each is checked by
     * exactly the rules of `undo` (whose entry, `CHANGED_SINCE`, the version the caller saw…), then every reversal is
     * written in one transaction with its own compare-and-set; one refused leaves every record as it was. A refusal
     * carries `step`. People only: the AI's 「取り消して」 is one entry at a time (`undo`).
     */
    undoTogether(member: Member, actor: ActorInput, steps: ReadonlyArray<{ recordId: string; body: unknown }>): Outcome<UndoAnswer[]> {
      if (actor.kind !== 'human') return refuse('forbidden', AI_ASKED_REFUSALS.undoNotAsked.error, { code: AI_ASKED_REFUSALS.undoNotAsked.code })
      if (steps.length === 0 || steps.length > ACT_TOGETHER_MAX) return bad(`steps: 1 to ${ACT_TOGETHER_MAX}`)
      if (new Set(steps.map(s => s.recordId)).size !== steps.length) return bad('steps: each on another record')
      const prepared: PreparedUndo[] = []
      for (const [i, s] of steps.entries()) {
        const r = prepareUndo(member, actor, s.recordId, s.body)
        if (!r.ok) return withStep(r, i)
        prepared.push(r.value)
      }
      const lost = writeAllOrNone(transactions, prepared)
      if (lost) return withStep(lost.result === false ? conflict(VERSION_CONFLICT_TEXT, 'VERSION_CONFLICT') : lost.result, lost.step)
      return ok(prepared.map(p => p.finish()))
    },
  }

  /** Every check of an undo and the entry it would write; nothing is written here (`write` inside the caller's transaction). */
  function prepareUndo(member: Member, actor: ActorInput, recordId: string, body: unknown): Outcome<PreparedUndo> {
      const askedTurn = actor.kind === 'ai' && actor.askedTurn && !actor.runId ? actor.askedTurn : null
      if (actor.kind === 'ai' && !askedTurn) return refuse('forbidden', AI_ASKED_REFUSALS.undoNotAsked.error, { code: AI_ASKED_REFUSALS.undoNotAsked.code })
      const opened = open(member)
      if (!opened) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const { records, reader } = opened
      const row = RECORD_ID_RE.test(recordId) ? records.byIds([recordId]).find(r => reader.record(r)) : undefined
      if (!row) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      // An undo would reopen a used approval or a sent message: never through here.
      if (serviceStateOnly(row.type)) return refuse('forbidden', STATE_CHANGED_BY_SERVICE.error, { code: STATE_CHANGED_BY_SERVICE.code })
      const off = featureOffRefusal(ctx.deps, member.companyId, row.type)
      if (off) return off
      const b = body as Record<string, unknown> | null
      if (typeof b !== 'object' || b === null) return bad('The body must be an object')
      if (!Number.isInteger(b.version) || !Number.isInteger(b.expectedVersion)) return bad('version and expectedVersion are required')
      const note = b.note === undefined ? '' : b.note
      if (typeof note !== 'string' || note.length > NOTE_MAX) return bad(`note: up to ${NOTE_MAX} characters`)
      const ledger = records.ledger(row.id)
      const found = ledger.find(e => e.version === b.version)
      // An entry that linked or took off another member's `.personal/` or PC file — or a file or record
      // this member does not read now — is not there for this member (records.md "Drive and PC file
      // links", "Links in 経緯 and versions"): the same answer as a version that does not exist, so
      // undoing cannot tell it existed nor take it away.
      const shown = linksShown(member.userId, row, ledger, records.linksFrom([row.id]), reader, records)
      const target = found && !movesHiddenTarget(found, shown) ? found : undefined
      if (!target) return refuse('not-found', 'その変更はありません', { code: 'ENTRY_NOT_FOUND' })
      // Sharing an owner-only record is not taken back: the folder's readers may already have seen it.
      if (target.action === 'create' || target.action === 'undo' || target.action === CHASE_ACTION || target.changes.some(c => c.field.startsWith('place.'))) {
        return bad('This change cannot be undone', 'NOT_UNDOABLE')
      }
      // A change written to, or read from, an outside system: undone here, only ACB's side would go back and the two would
      // disagree. The way back is the operation's own (plugins/plugin-operation-undo.ts: outside first, then the ledger).
      // An older change made in ACB alone, whose field was matched with the outside since, is the same: the value may be back
      // to what it wrote, so `CHANGED_SINCE` below does not see it.
      const its = new Set(target.changes.map(c => c.field))
      if (target.receipt || ledger.some(e => e.version > target.version && e.receipt && e.changes.some(c => its.has(c.field)))) {
        return conflict(OUTSIDE_CHANGE_NOT_UNDOABLE, 'NOT_UNDOABLE')
      }
      const latest = ledger.length > 0 ? ledger[ledger.length - 1].version : 0
      const now = replayRecordState(ledger, latest)
      // The system's own entries its assignee may take back (UNDO_BY_ASSIGNEE: the inbox closing a mail
      // that left the mailbox inbox, or taking it out there — each told with ［元に戻す］).
      const assigneeMay = undoableByAssignee(row.type, target, now.fields.assignee, member.userId)
      let undoNeedsSetting = false
      // Her own calendar's event: only she takes it back (its undo deletes it with her permission).
      if (undoOnlyByAssignee(row.type, target.action) && !assigneeMay) {
        return refuse('forbidden', '本人のカレンダーの予定なので、本人だけが取り消せます', { code: 'NOT_ALLOWED' })
      }
      if (askedTurn) {
        // The inbox's own entries its assignee may take back put mail back in Gmail: the person's ［元に戻す］ only.
        if (assigneeMay) return refuse('forbidden', AI_ASKED_REFUSALS.undoMailbox.error, { code: AI_ASKED_REFUSALS.undoMailbox.code })
        if (target.actorId !== member.userId) return refuse('forbidden', AI_ASKED_REFUSALS.undoNotOwn.error, { code: AI_ASKED_REFUSALS.undoNotOwn.code })
        if (!(Date.parse(target.at) >= clock.nowMs() - AI_UNDO_WINDOW_MS)) return refuse('conflict', AI_ASKED_REFUSALS.undoTooOld.error, { code: AI_ASKED_REFUSALS.undoTooOld.code })
        const may = aiMayUndo(currentTypes(records).get(row.type)?.definition, target.action, now.fields, member.userId, actor)
        if (!may) return refuse('forbidden', AI_ASKED_REFUSALS.undoNotAiAction.error, { code: AI_ASKED_REFUSALS.undoNotAiAction.code })
        undoNeedsSetting = may.needsSetting
        if (undoNeedsSetting && ctx.deps.aiAskedOn?.(member.companyId, member.userId) !== true) return refuse('forbidden', AI_ASKED_REFUSALS.off.error, { code: AI_ASKED_REFUSALS.off.code })
      } else if (target.actorId !== member.userId && !FULL_ACCESS_ROLES.has(member.role) && !assigneeMay
        && !waiverGiverMay(ctx, member, records, row, target.version)) return refuse('forbidden', '自分の変更か、管理者だけが取り消せます', { code: 'NOT_ALLOWED' })
      if (b.expectedVersion !== latest) return conflict('ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', 'VERSION_CONFLICT', { version: latest })
      // `links.<name>` changes (a file linked, the meeting's まとまり) are compared with and restored to
      // the link rows themselves: a rename the indexer followed changed them without an entry.
      const def = currentTypes(records).get(row.type)?.definition
      const currentLinks = records.linksFrom([row.id])
      const linkOf = (field: string) => {
        const name = field.slice('links.'.length)
        const l = def && Object.prototype.hasOwnProperty.call(def.links, name) ? def.links[name] : undefined
        return l ? { name, target: l.target } : null
      }
      const valueOf = (field: string): LedgerValue | undefined => {
        if (field === 'state') return now.state
        // The record's own title (「件名を直す」): compared with the record as it is now.
        if (field === RECORD_TITLE_CHANGE) return row.title
        if (!field.startsWith('links.')) return now.fields[field] ?? null
        const l = linkOf(field)
        return l ? linkLedgerValue(l.target, currentLinks.filter(x => x.name === l.name)) : undefined
      }
      const back = { ...now.fields, ...Object.fromEntries(target.changes.map(c => [c.field, c.before])) }
      // Seen of the number or page this undo takes away: emptied below whatever it is now, so a look since is no change in its way.
      const ofAnother = def ? seenOfAnother(def.fields, now.fields, back) : []
      if (target.changes.some(c => valueOf(c.field) !== c.after && !ofAnother.includes(c.field))) {
        return conflict('そのあとにも変更があるため、この変更だけを取り消せません', 'CHANGED_SINCE')
      }
      const changes = target.changes.map(c => ({ field: c.field, before: c.after, after: c.before }))
      // A look taken back says it was not so: what it kept is not known any more, not what an earlier look saw (which a second
      // look at the same state did not write again). Nor is what was seen brought back with a number or a page: the other of
      // the two may have changed since.
      if (def) {
        for (const field of new Set([...seenByAction(def.fields, target.action), ...ofAnother])) {
          const before = now.fields[field] ?? null
          const at = changes.findIndex(c => c.field === field)
          if (at >= 0) changes.splice(at, 1)
          if (before !== null) changes.push({ field, before, after: null })
        }
      }
      const nextFields = Object.fromEntries(Object.entries(now.fields).filter(([k]) => !isPlaceOrLinkChange(k)))
      let nextState = now.state
      let nextLinks: RecordLinkRow[] | null = null
      let nextTitle: string | null = null
      for (const c of changes) {
        if (c.field === 'state') nextState = typeof c.after === 'string' ? c.after : null
        else if (c.field === RECORD_TITLE_CHANGE) {
          // The title it had comes back as it was stored (one made before today's title rule too: it was the record's
          // title); an erased one (「消去済み（…）」) is never written back as live text.
          if (typeof c.after !== 'string' || c.after.trim() === '' || row.path !== null) return conflict('そのあとにも変更があるため、この変更だけを取り消せません', 'CHANGED_SINCE')
          if ([c.before, c.after].some(v => typeof v === 'string' && v.startsWith(ERASED_PREFIX))) {
            return conflict('件名が消去されているため、この変更は取り消せません', 'TITLE_ERASED')
          }
          nextTitle = c.after
        }
        else if (c.field.startsWith('links.')) {
          const l = linkOf(c.field) as { name: string; target: string }
          const targets = linkTargetsOf(l.target, c.after)
          if (targets === null) return conflict('そのあとにも変更があるため、この変更だけを取り消せません', 'CHANGED_SINCE')
          // A file brought back is the one who took it off's (only its maker could see it to take it off).
          nextLinks = withLinkTargets(row.id, nextLinks ?? currentLinks, l.name, l.target, targets, target.actorId)
        } else nextFields[c.field] = c.after
      }
      // A state the type no longer has (one a company had added to a core type): nothing could move the record from there.
      if (def && nextState !== null && nextState !== now.state && !def.states.includes(nextState)) return conflict('前の状態は今は使われていないため、この変更は取り消せません', 'NOT_UNDOABLE')
      // The member's AI never hands a record to someone else by taking a change back either (independent review of the
      // U4 follow-up: an undo of the member's own 担当を替える put it back on the former assignee, who was told): a person
      // field the undo would set to another member than now, not the member themself, is the member's press on screen.
      if (actor.kind === 'ai' && changes.some(c => def?.fields[c.field]?.kind === 'person' && typeof c.after === 'string'
        && c.after !== member.userId && c.after !== now.fields[c.field])) {
        return refuse('forbidden', AI_HANDS_BY_CARD.error, { code: AI_HANDS_BY_CARD.code })
      }
      // A parent the record follows (`place_follows`) brought back by an undo: only when the record is within it
      // now (it may have been shared wider meanwhile) — never wider than its parent, as when linking (record-links).
      const follow = def ? followLinkName(def) : null
      if (def && follow !== null && nextLinks) {
        const fresh = nextLinks.filter(x => x.name === follow && x.targetId !== null && !currentLinks.some(c => c.name === follow && c.targetId === x.targetId))
        const parents = linkedParents(records, def, fresh)
        if (parents.length > 0) {
          const scopes = ctx.companyData.forCompany(member.companyId).scopes.listWithRules()
          if (parents.some(p => !placeWithin(member.companyId, scopes, id => ctx.deps.roleOf(member.companyId, id), row, p))) {
            const r = followWords(row.type, WIDER_THAN_BUNDLE)
            return bad(r.error, r.code)
          }
        }
      }
      // …and a source with an audience this record lacks (records.md "Audiences"; given one meanwhile) is not brought back.
      if (def && nextLinks && linksNeedAudience(records, def, nextLinks, row)) {
        const r = followWords(row.type, WIDER_THAN_BUNDLE)
        return bad(r.error, r.code)
      }
      const at = clock.now()
      const entry: LedgerEntry = {
        recordId: row.id, version: latest + 1, action: 'undo', fromState: now.state, toState: nextState, actorId: member.userId,
        actorKind: actor.kind, actorSource: actor.source ?? null, at, note, changes, attachments: [], decision: null, isDecision: false,
        typeVersion: row.typeVersion, reversesVersion: target.version, ...provenance(actor),
        ...(askedTurn ? { askedBy: member.userId } : {}),
      }
      return ok({
        unchanged: null,
        write: () => {
          // The member's setting again, inside the write (turned off meanwhile: nothing written).
          if (undoNeedsSetting && ctx.deps.aiAskedOn?.(member.companyId, member.userId) !== true) return refuse('forbidden', AI_ASKED_REFUSALS.off.error, { code: AI_ASKED_REFUSALS.off.code })
          const unmet = rulesRefusal(records, { type: row.type, before: now.fields, after: nextFields, by: actor, gives: () => false, roleLabel: r => ctx.roles()?.labelOnType(member.companyId, row.type, r) ?? null,
            writerOks: writerOk(ctx, member, actor, null, { type: row.type, id: row.id, place: row.path ?? row.folder ?? '', askers: () => askersOf(() => records.ledger(row.id), { after: nextFields, moves: nextState !== now.state, askedBy: [] }) }), recordId: row.id, readable: readsRecord(records, reader) })
          if (unmet) return unmet
          if (!records.writeState({ recordId: row.id, state: nextState, fields: JSON.stringify(nextFields), version: entry.version, updatedAt: at }, latest)) return false
          // One of the turn's `AI_ASKED_PER_TURN`, taken with the write (a write refused gives it back).
          if (askedTurn && !records.takeAskedAction(member.userId, askedTurn.tokenId, AI_ASKED_PER_TURN)) throw new AskedLimitReached()
          if (nextLinks) records.replaceLinks(row.id, nextLinks)
          if (nextTitle !== null) writeTitle(records, row.id, nextTitle, at)
          records.appendLedger(entry)
          // A write that skipped an OK (「OK を省く」), taken back: marked, and its waiver stopped when taken back too often.
          waiverUndone(ctx.companyData.forCompany(member.companyId).okWaivers, row.id, target.version, member.userId, at)
          return true
        },
        finish: () => {
          tell(member, [nextFields.next_actor], { type: row.type, entry, fields: nextFields })
          // The services' follow-up of an undo (the inbox puts a mail back in the mailbox inbox).
          try { ctx.deps.afterAct?.(member.companyId, { type: row.type, entry, fields: nextFields }) } catch { /* the undo stands */ }
          // A source's value in the entry by the source's readers, as 経緯 shows it (source-fields.ts; Codex round 2).
          return { record: summaryOf(records, row.id, reader), entry: sourceFieldsView(records, reader).entry(row, scrubLedger([entry], shown)[0] ?? { ...entry, changes: [] }) }
        },
      })
  }
}
