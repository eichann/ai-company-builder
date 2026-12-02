/**
 * 「決めること」 of the new inbox: the server's read (design 「新しい受け箱 A と B」 第2版 A-3, slice 2;
 * `.claude/rules/decide-list.md`). `GET /me/decide` builds the member's list again on every read from the records
 * they read now; it writes nothing at all. The rule of each record is `shared/core/decide-list.ts`.
 *
 * Invariants and what keeps each:
 * - **Visibility first, counting after** (design A-3; Codex review 1 #1, review 2 #1 #2 #4): every candidate —
 *   the member's turns, a department's unclaimed messages, the records of the member's stopped runs, a meeting's
 *   proposals — is read page by page (`candidatePage`, `openRecordRunsPage`: keyset by id, no cap) and passes the
 *   member's `recordReader`, the type's 「使う機能」 and the old-connection check before anything about it is looked
 *   at. The cap (`DECIDE_MAX`), the order and `total` are applied to the readable, classified items only. So a
 *   record the member cannot read changes no item, `total`, `coverage` or order — only time
 *   (`decide-list.test.ts` 「unreadable records don't change …」).
 * - **Links** (A-3's table): a minutes review's meeting and a proposal of it count only when live, `linkAllowed`
 *   and read by the member; a proposal is looked for until the first readable one (never "many links ⇒ some"). A
 *   reply request's `contactId` only for a live, allowed, readable contact — else its id is in no answer.
 * - **Read only**: no repository write is called; GET changes no table.
 * - **Cost**: proportional to the member's own open turns (plus pages of what they cannot read); ledger rows are
 *   read only for records in the member's turn, at most `TURN_ENTRIES_MAX` each, no note or content; titles only for
 *   the items answered.
 */
import {
  decisionKindOf, needsOlderRows, DECIDE_MAX, TURN_ENTRIES_MAX, TURN_FIELDS, UNCLAIMED_STATE, type DecideFacts, type DecideRun, type DecideVerdict, type TurnEntry, type TurnField,
} from '../../shared/core/decide-list'
import { AI_RUN_PERSON_STATES } from '../../shared/core/ai-runs'
import { MESSAGE_TYPE, MINUTES_REVIEW_KIND, PROPOSALS, TASK_KIND_FIELD } from '../../shared/core/core-types'
import { turnHolder } from '../../shared/core/record-turns'
import { aiTurnStates, noTurnStates, type TypeDefinition } from '../../shared/core/record-types'
import type { DecideItemView, DecideListAnswer } from '../../shared/types/decide-list'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordAccessRow, RecordCandidateFilter, RecordRepository } from '../ports/records'
import type { Member } from './access'
import { linkAllowed, recordReader, type RecordReader } from './record-access'
import { currentTypes } from './record-index'

/** Ledger rows read first per record; the newest `TURN_ENTRIES_MAX` only where they could change the answer. */
export const FIRST_ROWS = 5
/** Rows per page of a candidate read (a page is read, checked, then the next). */
export const DECIDE_PAGE = 500
/** The fields the rule reads from a record's state (short ones only). */
const FIELDS = ['assignee', 'next_actor', TASK_KIND_FIELD, 'due'] as const
/** The link a reply request names its contact by (core `reply_request` → `interaction`, origin). */
const CONTACT_LINK = MESSAGE_TYPE
const REPLY_REQUEST_TYPE = 'reply_request'
const TASK_TYPE = 'task'

export interface DecideListDeps {
  companyData: CompanyDataSource
  clock: Clock
  /** Whom the member covers today (services/absences.ts, the one resolution point). */
  actsFor(companyId: string, userId: string): string[]
  /** A type whose feature is off is 「見るだけ」 (records.md "Features on and off"): not a decision. */
  typeOff(companyId: string, type: string): boolean
}

interface Candidate {
  row: RecordAccessRow
  department: boolean
}

/** Every page of a candidate query, each row kept only when `keep` says so (the read check). */
function readAll(records: RecordRepository, filter: RecordCandidateFilter, keep: (r: RecordAccessRow) => boolean): RecordAccessRow[] {
  const out: RecordAccessRow[] = []
  let after: string | null = null
  for (;;) {
    const page = records.candidatePage(filter, after, DECIDE_PAGE)
    for (const r of page) if (keep(r)) out.push(r)
    if (page.length < DECIDE_PAGE) return out
    after = page[page.length - 1].id
  }
}

/** Order (design question 6): stopped → nearest due (past first; none last) → newest → id. */
function compareItems(a: DecideItemView, b: DecideItemView): number {
  const stop = (x: DecideItemView) => (x.back === 'stopped' ? 0 : 1)
  if (stop(a) !== stop(b)) return stop(a) - stop(b)
  if (a.due !== b.due) {
    if (a.due === null) return 1
    if (b.due === null) return -1
    return a.due < b.due ? -1 : 1
  }
  if (a.at !== b.at) return a.at < b.at ? 1 : -1
  return a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0
}

export function createDecideListService(deps: DecideListDeps) {
  return {
    list(member: Member): DecideListAnswer {
      const checkedAt = deps.clock.now()
      const handle = deps.companyData.forCompany(member.companyId)
      const records = handle.records
      if (!records.settings().enabled) return { available: false, items: [], total: 0, coverage: [], checkedAt }

      const reader = recordReader(member, handle.scopes.listWithRules())
      const old = new Set(handle.plugins.oldConnectionRecordIds())
      const types = currentTypes(records)
      const defOf = (type: string): TypeDefinition | undefined => types.get(type)?.definition
      const usable = (type: string) => !deps.typeOff(member.companyId, type)
      // The read check, before anything else is looked at.
      const reads = (r: RecordAccessRow) => !old.has(r.id) && usable(r.type) && reader.record(r)

      const requestTypes = [...types].filter(([name, t]) => t.definition.implements.includes('request') && usable(name))
      const people = [member.userId, ...deps.actsFor(member.companyId, member.userId).filter(u => u !== member.userId)]
      const candidates = new Map<string, Candidate>()
      const add = (row: RecordAccessRow, department = false) => {
        const had = candidates.get(row.id)
        candidates.set(row.id, { row, department: department || !!had?.department })
      }

      if (requestTypes.length > 0) {
        // In someone's turn now: neither final, the AI's turn nor a proposal (the rule checks the exact turn again).
        const names = requestTypes.map(([n]) => n)
        const states = [...new Set(requestTypes.flatMap(([, t]) => {
          const none = noTurnStates(t.definition)
          return t.definition.states.filter(s => !none.has(s))
        }))]
        for (const r of readAll(records, { types: names, states, fields: [{ name: 'next_actor', values: people }], notOwnerOnlyOfOthers: member.userId }, reads)) add(r)
        for (const r of readAll(records, { types: names, states, fields: [{ name: 'assignee', values: people }, { name: 'next_actor', values: [null] }], notOwnerOnlyOfOthers: member.userId }, reads)) add(r)
      }
      // ② for the department: unclaimed messages the member reads (inbox.md "Routing": never a private folder or owner-only).
      if (types.has(MESSAGE_TYPE) && usable(MESSAGE_TYPE)) {
        for (const r of readAll(records, { types: [MESSAGE_TYPE], states: [UNCLAIMED_STATE], notOwnerOnlyOfOthers: member.userId }, reads)) add(r, true)
      }
      // ⑦ stopped: the member's own open runs waiting for a person, every page; their records through the same check.
      const runsByRecord = new Map<string, DecideRun[]>()
      let after: string | null = null
      for (;;) {
        const page = handle.aiRuns.openRecordRunsPage(member.userId, AI_RUN_PERSON_STATES, after, DECIDE_PAGE)
        for (const run of page) {
          const list = runsByRecord.get(run.subject.id) ?? []
          list.push({ id: run.id, state: run.state, generation: run.generation, updatedAt: run.updatedAt })
          runsByRecord.set(run.subject.id, list)
        }
        if (page.length < DECIDE_PAGE) break
        after = page[page.length - 1].id
      }
      const stoppedIds = [...runsByRecord.keys()].filter(id => !candidates.has(id))
      for (let i = 0; i < stoppedIds.length; i += DECIDE_PAGE) {
        for (const r of records.byIds(stoppedIds.slice(i, i + DECIDE_PAGE))) {
          if (defOf(r.type)?.implements.includes('request') && reads(r)) add(r)
        }
      }

      const ids = [...candidates.keys()]
      const facts = new Map(records.stateFields(ids, [...FIELDS]).map(f => [f.recordId, f]))
      const proposals = openProposalsOf(records, reader, ids.filter(id => {
        const c = candidates.get(id)!
        return c.row.type === TASK_TYPE && facts.get(id)?.values[TASK_KIND_FIELD] === MINUTES_REVIEW_KIND
      }).map(id => candidates.get(id)!.row), usable)

      const inputs = new Map<string, DecideFacts>()
      for (const id of ids) {
        const c = candidates.get(id)!
        const def = defOf(c.row.type)
        const f = facts.get(id)
        if (!def || !f) continue
        const holder = turnHolder(def, f.state, f.values)
        const actingFor = holder !== null && holder !== member.userId && people.includes(holder) ? holder : null
        inputs.set(id, {
          me: member.userId, actingFor, type: c.row.type, def, state: f.state, fields: f.values, updatedAt: f.updatedAt,
          recentEntries: [], openProposals: proposals.has(id) ? 1 : 0,
          // A stop is the viewer's own run, never one of whom they cover.
          runs: actingFor === null && f.state !== null && aiTurnStates(def).has(f.state) ? runsByRecord.get(id) ?? [] : [],
          department: c.department,
        })
      }
      // Ledger rows only for records in a turn of the member (or of whom they cover): a few first, the newest
      // `TURN_ENTRIES_MAX` only where older rows could still change the answer (`needsOlderRows`).
      const readEntries = (forIds: string[], perRecord: number) => {
        const out = new Map<string, TurnEntry[]>(forIds.map(id => [id, []]))
        for (const e of records.turnEntries(forIds, perRecord, TURN_FIELDS)) {
          out.get(e.recordId)?.push({
            version: e.version, action: e.action, fromState: e.fromState, toState: e.toState, actorId: e.actorId, actorKind: e.actorKind,
            askedBy: e.askedBy, onBehalfOf: e.onBehalfOf, at: e.at,
            turnChanges: e.changes.map(c => ({ field: c.field as TurnField, before: c.before, after: c.after })),
          })
        }
        return out
      }
      const turnIds = [...inputs].filter(([, f]) => {
        const holder = turnHolder(f.def, f.state, f.fields)
        return holder !== null && people.includes(holder)
      }).map(([id]) => id)
      const more: string[] = []
      for (const [id, rows] of readEntries(turnIds, FIRST_ROWS)) {
        const f = inputs.get(id)!
        f.recentEntries = rows
        if (rows.length === FIRST_ROWS && needsOlderRows(f)) more.push(id)
      }
      for (const [id, rows] of readEntries(more, TURN_ENTRIES_MAX)) inputs.get(id)!.recentEntries = rows

      const verdicts: Array<{ view: DecideItemView; row: RecordAccessRow }> = []
      for (const [id, input] of inputs) {
        const c = candidates.get(id)!
        const v: DecideVerdict | null = decisionKindOf(input)
        if (!v) continue
        const dueValue = input.fields.due
        const due = typeof dueValue === 'string' && dueValue !== '' ? dueValue : null
        verdicts.push({
          row: c.row,
          view: {
            key: `record:${id}`, kind: v.kind, ...(v.back ? { back: v.back } : {}), ...(v.detail ? { detail: v.detail } : {}),
            recordId: id, recordType: c.row.type, title: '', at: v.at, due,
            ...(v.returnKey ? { returnKey: v.returnKey } : {}), ...(input.actingFor ? { actingFor: input.actingFor } : {}),
          },
        })
      }

      verdicts.sort((a, b) => compareItems(a.view, b.view))
      const shown = verdicts.slice(0, DECIDE_MAX)
      // Titles and contacts only for what is answered (they change no item, total or order).
      const titles = new Map(records.byIds(shown.map(s => s.view.recordId)).map(r => [r.id, r.title]))
      const contacts = contactsOf(records, reader, shown.filter(s => s.view.kind === 'reply_needed' && s.row.type === REPLY_REQUEST_TYPE).map(s => s.row), usable)
      const items = shown.map(s => ({
        ...s.view, title: titles.get(s.view.recordId) ?? '',
        ...(contacts.has(s.view.recordId) ? { contactId: contacts.get(s.view.recordId)! } : {}),
      }))
      return { available: true, items, total: verdicts.length, coverage: verdicts.length > DECIDE_MAX ? ['items_cap'] : [], checkedAt }
    },
  }
}

/**
 * The minutes review tasks (of `tasks`) whose meeting has at least one proposal the member reads (design A-3's link
 * rule; Codex review 2 #2): the meeting live, linked allowed from the task and read; a proposal live, `proposed`,
 * linked allowed to the meeting and read. Proposals are paged until the first such one — none found is none,
 * however many links there are.
 */
function openProposalsOf(records: RecordRepository, reader: RecordReader, tasks: RecordAccessRow[], usable: (type: string) => boolean): Set<string> {
  const out = new Set<string>()
  const proposal = PROPOSALS[TASK_TYPE]
  if (tasks.length === 0 || !proposal) return out
  const links = records.linksFrom(tasks.map(t => t.id)).filter(l => l.name === proposal.origin && l.targetId !== null)
  const meetings = new Map(records.byIds([...new Set(links.map(l => l.targetId as string))]).map(m => [m.id, m]))
  for (const task of tasks) {
    const link = links.find(l => l.sourceId === task.id)
    const meeting = link ? meetings.get(link.targetId as string) : undefined
    if (!meeting || !linkAllowed(task, meeting) || !reader.record(meeting)) continue
    // The meeting's incoming links of the proposal's name (ids only, however many), then those sources a page at a
    // time by id, each through the checks, until the first one that counts.
    const sources = [...new Set(records.linksTo([meeting.id]).filter(l => l.name === proposal.origin).map(l => l.sourceId))].sort()
    for (let i = 0; i < sources.length; i += DECIDE_PAGE) {
      const page = records.candidatePage({ ids: sources.slice(i, i + DECIDE_PAGE), types: [TASK_TYPE], states: [proposal.state] }, null, DECIDE_PAGE)
      if (page.some(p => usable(p.type) && linkAllowed(p, meeting) && reader.record(p))) { out.add(task.id); break }
    }
  }
  return out
}

/** Each reply request's contact (its `interaction` origin link) when live, allowed and read by the member. */
function contactsOf(records: RecordRepository, reader: RecordReader, requests: RecordAccessRow[], usable: (type: string) => boolean): Map<string, string> {
  const out = new Map<string, string>()
  if (requests.length === 0) return out
  const links = records.linksFrom(requests.map(r => r.id)).filter(l => l.name === CONTACT_LINK && l.targetId !== null)
  const targets = new Map(records.byIds([...new Set(links.map(l => l.targetId as string))]).map(t => [t.id, t]))
  for (const r of requests) {
    const link = links.find(l => l.sourceId === r.id)
    const t = link ? targets.get(link.targetId as string) : undefined
    if (t && t.type === MESSAGE_TYPE && usable(t.type) && linkAllowed(r, t) && reader.record(t)) out.set(r.id, t.id)
  }
  return out
}
