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
 *   reply request's `contactId` only for a live, allowed, readable contact — else its id is in no answer. A minutes
 *   review's `askMeetingId` only for that same meeting, while the minutes service asks the member about it.
 * - **Read only**: no repository write is called; GET changes no table.
 * - **Cost**: proportional to the member's own open turns (plus pages of what they cannot read); ledger rows are
 *   read only for records in the member's turn, at most `TURN_ENTRIES_MAX` each, no note or content; titles only for
 *   the items answered.
 * - **The member's other tasks only when asked for** (`handed`): without it no other `task` is added; 頼まれごと are
 *   the first cut at `DECIDE_MAX`, so they never push a decision out.
 * - **Another type's work that first came to the member** (design 型の型の入れ替え §9-4): the same candidates, read check
 *   and ledger rows as every other row; the rule is the core's (`workArrivalOf` through `decisionKindOf`), and its rows
 *   are 頼まれごと (`detail: handed`): cut first.
 */
import { madeBySelf, ORIGIN_ACTIONS } from '../../shared/core/record-origin'
import {
  aiDoneOf, AI_DONE_DAYS, AI_DONE_ENTRIES, AI_DONE_MAX, AI_DONE_STATES,
  decisionKindOf, needsOlderRows, DECIDE_MAX, SET_ROW_VERDICT, TURN_ENTRIES_MAX, TURN_FIELDS, UNCLAIMED_STATE, type DecideFacts, type DecideRun, type DecideVerdict, type TurnEntry, type TurnField,
} from '../../shared/core/decide-list'
import { isWaiting } from '../../shared/core/ai-run-machine'
import { AI_RUN_PERSON_STATES } from '../../shared/core/ai-runs'
import { WAITING_ANSWER_CODE } from '../../shared/core/run-questions'
import { MESSAGE_TYPE, MINUTES_REVIEW_KIND, PROPOSALS, TASK_KIND_FIELD } from '../../shared/core/core-types'
import { SKILL_SHARE_OPERATION } from '../../shared/core/approvals'
import { turnHolder } from '../../shared/core/record-turns'
import { aiTurnStates, implementsInterface, noTurnStates, type TypeDefinition } from '../../shared/core/record-types'
import type { AiDoneAnswer, AiDoneItemView, DecideItemView, DecideListAnswer, DecideSetRef } from '../../shared/types/decide-list'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordAccessRow, RecordCandidateFilter, RecordRepository, RecordStateFieldsRow } from '../ports/records'
import type { Member } from './access'
import { linkAllowed, recordReader, type ConcernedReading } from './record-access'
import { memberReads, seenWorkFrom } from './mail'
import { currentTypes } from './record-index'

/** The core's approval type (decide-list.md: `approval` ④). */
const APPROVAL_TYPE = 'approval'

/** Ledger rows read first per record; the newest `TURN_ENTRIES_MAX` only where they could change the answer. */
export const FIRST_ROWS = 5
/** Rows per page of a candidate read (a page is read, checked, then the next). */
export const DECIDE_PAGE = 500
/** The fields the rule reads from a record's state (short ones only). */
const FIELDS = ['assignee', 'next_actor', TASK_KIND_FIELD, 'due', 'requested_by', 'waiting_on'] as const
/** The link a reply request names its contact by (core `reply_request` → `interaction`, origin). */
const CONTACT_LINK = MESSAGE_TYPE
const REPLY_REQUEST_TYPE = 'reply_request'
const TASK_TYPE = 'task'

export interface DecideListDeps {
  /** Who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`); without it nobody does here. */
  concerned?: ConcernedReading
  companyData: CompanyDataSource
  clock: Clock
  /** Whom the member covers today (services/absences.ts, the one resolution point). */
  actsFor(companyId: string, userId: string): string[]
  /** A type whose feature is off is 「見るだけ」 (records.md "Features on and off"): not a decision. */
  typeOff(companyId: string, type: string): boolean
  /** The meetings that ask the member 「どの〇〇の会議ですか？」 now (the minutes service's one rule, `bundleQuestions`). */
  askedMeetings(member: Member): ReadonlySet<string>
}

interface Candidate {
  row: RecordAccessRow
  department: boolean
}

/** Every page of a candidate query, each row kept only when `keep` says so (the read check, `prime`d a page at a time). */
function readAll(records: RecordRepository, filter: RecordCandidateFilter, keep: (r: RecordAccessRow) => boolean, prime: (rows: readonly RecordAccessRow[]) => void): RecordAccessRow[] {
  const out: RecordAccessRow[] = []
  let after: string | null = null
  for (;;) {
    const page = records.candidatePage(filter, after, DECIDE_PAGE)
    prime(page)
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
    /**
     * `handed`: the app asked for 頼まれごと too (tasks in the member's turn they did not make). `skillShare`: the app
     * shows a Skill asked to be shared (approvals.md "Skills asked to be shared"); to any other app such an approval
     * is no decision (it would approve it without placing it). `preparing`: requests a run at work still prepares the rest of
     * its set around (prepared-press.ts `preparing`): no rows until it ends or stops. `questions`: the app draws what a work
     * waits for (run-questions.ts); to any other app such a work is a stopped one, the only place it can be seen there.
     */
    list(member: Member, ask: { handed?: boolean; skillShare?: boolean; sets?: readonly SetToPress[]; setRows?: boolean; questions?: boolean; preparing?: ReadonlySet<string> } = {}): DecideListAnswer {
      const checkedAt = deps.clock.now()
      const handle = deps.companyData.forCompany(member.companyId)
      const records = handle.records
      if (!records.settings().enabled) return { available: false, items: [], total: 0, coverage: [], checkedAt }

      const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
      const old = new Set(handle.plugins.oldConnectionRecordIds())
      const types = currentTypes(records)
      const defOf = (type: string): TypeDefinition | undefined => types.get(type)?.definition
      const usable = (type: string) => !deps.typeOff(member.companyId, type)
      // The read check, before anything else is looked at.
      const reads = (r: RecordAccessRow) => !old.has(r.id) && usable(r.type) && reader.record(r)

      const requestTypes = [...types].filter(([name, t]) => implementsInterface(t.definition, 'work') && usable(name))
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
        for (const r of readAll(records, { types: names, states, fields: [{ name: 'next_actor', values: people }], notOwnerOnlyOfOthers: member.userId }, reads, reader.prime)) add(r)
        for (const r of readAll(records, { types: names, states, fields: [{ name: 'assignee', values: people }, { name: 'next_actor', values: [null] }], notOwnerOnlyOfOthers: member.userId }, reads, reader.prime)) add(r)
      }
      // ② for the department: unclaimed messages the member reads (inbox.md "Routing": never a private folder or owner-only).
      if (types.has(MESSAGE_TYPE) && usable(MESSAGE_TYPE)) {
        for (const r of readAll(records, { types: [MESSAGE_TYPE], states: [UNCLAIMED_STATE], notOwnerOnlyOfOthers: member.userId }, reads, reader.prime)) add(r, true)
      }
      // ⑦ stopped: the member's own open runs waiting for a person, every page; their records through the same check.
      const runsByRecord = new Map<string, DecideRun[]>()
      let after: string | null = null
      for (;;) {
        const page = handle.aiRuns.openRecordRunsPage(member.userId, AI_RUN_PERSON_STATES, after, DECIDE_PAGE)
        for (const run of page) {
          // One that waits for an answer is not stopped: it is said as what it waits for (run-questions.ts).
          const wait = ask.questions === true ? handle.runWaits.waitingOn(run.subject.id) : null
          if (wait?.runId === run.id && isWaiting(run, wait.generation, WAITING_ANSWER_CODE)) continue
          const list = runsByRecord.get(run.subject.id) ?? []
          list.push({ id: run.id, state: run.state, generation: run.generation, updatedAt: run.updatedAt })
          runsByRecord.set(run.subject.id, list)
        }
        if (page.length < DECIDE_PAGE) break
        after = page[page.length - 1].id
      }
      const stoppedIds = [...runsByRecord.keys()].filter(id => !candidates.has(id))
      for (let i = 0; i < stoppedIds.length; i += DECIDE_PAGE) {
        const rows = records.byIds(stoppedIds.slice(i, i + DECIDE_PAGE))
        reader.prime(rows)
        for (const r of rows) {
          if (implementsInterface(defOf(r.type), 'work') && reads(r)) add(r)
        }
      }

      if (ask.skillShare !== true) {
        const approvals = [...candidates.values()].filter(c => c.row.type === APPROVAL_TYPE).map(c => c.row.id)
        for (const f of records.stateFields(approvals, ['operation'])) if (f.values.operation === SKILL_SHARE_OPERATION) candidates.delete(f.recordId)
      }
      for (const id of ask.preparing ?? []) candidates.delete(id)
      const ids = [...candidates.keys()]
      const facts = new Map(records.stateFields(ids, [...FIELDS]).map(f => [f.recordId, f]))
      const proposals = openProposalsOf(records, reads, ids.filter(id => {
        const c = candidates.get(id)!
        return c.row.type === TASK_TYPE && facts.get(id)?.values[TASK_KIND_FIELD] === MINUTES_REVIEW_KIND
      }).map(id => candidates.get(id)!.row))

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
      if (ask.handed === true) {
        const tasks = turnIds.filter(id => inputs.get(id)!.type === TASK_TYPE)
        const origins = new Map(records.newestEntries(tasks, ORIGIN_ACTIONS).map(e => [e.recordId, e]))
        for (const id of tasks) {
          const f = inputs.get(id)!
          f.handed = !madeBySelf(origins.get(id) ?? null, f.fields.requested_by, f.actingFor ? [f.me, f.actingFor] : [f.me])
        }
      }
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
      const isHanded = (v: { view: DecideItemView }) => v.view.detail === 'handed'
      const handed = verdicts.filter(isHanded)
      // 頼まれごと are cut first: they never push one of the other decisions out.
      const shown = handed.length === 0 ? verdicts.slice(0, DECIDE_MAX)
        : [...verdicts.filter(v => !isHanded(v)), ...handed].slice(0, DECIDE_MAX).sort((a, b) => compareItems(a.view, b.view))
      // Titles and contacts only for what is answered (they change no item, total or order).
      const titles = new Map(records.byIds(shown.map(s => s.view.recordId)).map(r => [r.id, r.title]))
      const contacts = contactsOf(records, reads, shown.filter(s => s.view.kind === 'reply_needed' && s.row.type === REPLY_REQUEST_TYPE).map(s => s.row))
      // Asked only while a minutes review is answered; never for whom the member covers (the question is the assignee's own).
      const asked = shown.some(s => s.view.kind === 'minutes_proposals') ? deps.askedMeetings(member) : new Set<string>()
      const askOf = (s: { view: DecideItemView }) => {
        const meetingId = s.view.kind === 'minutes_proposals' ? proposals.get(s.view.recordId) : undefined
        return meetingId !== undefined && asked.has(meetingId) ? { askMeetingId: meetingId } : {}
      }
      const items = shown.map(s => ({
        ...s.view, title: titles.get(s.view.recordId) ?? '',
        ...(contacts.has(s.view.recordId) ? { contactId: contacts.get(s.view.recordId)! } : {}),
        ...askOf(s),
      }))
      // 「確かめて送る」 (one job, one row): the items of a set still to press, named only while the member reads its record.
      const sets = setsOf(records, reads, items, ask.sets ?? [], ask.setRows === true)
      for (const i of items) { const ref = sets.refs.get(i.recordId); if (ref) Object.assign(i, { set: ref }) }
      const all = sets.alone.length === 0 ? items : [...items, ...sets.alone].sort(compareItems)
      return { available: true, items: all, total: verdicts.length + sets.alone.length, coverage: verdicts.length > DECIDE_MAX ? ['items_cap'] : [], checkedAt, ...(ask.handed === true ? { handed: { total: handed.length } } : {}) }
    },

    /**
     * 「AI が済ませたもの」 (`decide-list.md` "What the AI dealt with by itself"): the member's own messages the AI (or
     * intake) closed within `AI_DONE_DAYS` without asking them, newest first. The same order of work as `list`: every
     * candidate page is read and passes the read check before anything else about it (ledger, links, messages,
     * fields) is looked at; the rule is `aiDoneOf`; the cap comes last. Writes nothing.
     */
    aiDone(member: Member): AiDoneAnswer {
      const checkedAt = deps.clock.now()
      const none: AiDoneAnswer = { available: false, items: [], total: 0, days: AI_DONE_DAYS, checkedAt }
      const handle = deps.companyData.forCompany(member.companyId)
      const records = handle.records
      if (!records.settings().enabled) return none
      const types = currentTypes(records)
      if (!types.has(MESSAGE_TYPE) || deps.typeOff(member.companyId, MESSAGE_TYPE)) return none
      const reads = memberReads(member, handle, deps.typeOff, deps.concerned)
      const since = new Date(deps.clock.nowMs() - AI_DONE_DAYS * 24 * 60 * 60 * 1000).toISOString()

      // The member's own closed messages changed within the window (a close inside it changed the record then, so its
      // state's time ≥ the close: `changedSince`), every page, each read-checked. The ledger's `finishedSince` filter was
      // measured at 5 s for 12,000 closed messages (an EXISTS per row and page): this reads the state row only.
      const rows = readAll(records, {
        types: [MESSAGE_TYPE], states: [...AI_DONE_STATES], fields: [{ name: 'assignee', values: [member.userId] }],
        changedSince: since, notOwnerOnlyOfOthers: member.userId,
      }, reads, () => {}) // messages: not a concerned type, nothing to prime
      const ids = rows.map(r => r.id)
      const facts = new Map<string, RecordStateFieldsRow>()
      for (let i = 0; i < ids.length; i += DECIDE_PAGE) {
        for (const f of records.stateFields(ids.slice(i, i + DECIDE_PAGE), [...AI_DONE_FIELDS])) facts.set(f.recordId, f)
      }
      const entries = new Map<string, TurnEntry[]>(ids.map(id => [id, []]))
      for (const e of records.turnEntries(ids, AI_DONE_ENTRIES, [])) {
        entries.get(e.recordId)?.push({ ...e, turnChanges: [] })
      }
      // Work made from a message as the member sees it (message-work.ts, the one judgement 「返事が要る」 uses too): an
      // unreadable record never changes the answer. Only handled messages can have any.
      const made = seenWorkFrom(handle, rows.filter(r => facts.get(r.id)?.state === 'handled'), reads)

      const found: Array<Omit<AiDoneItemView, 'title'>> = []
      for (const id of ids) {
        const f = facts.get(id)
        if (!f) continue
        const verdict = aiDoneOf({
          state: f.state, intakeReason: typeof f.values.intake_reason === 'string' ? f.values.intake_reason : null,
          entries: entries.get(id) ?? [], me: member.userId, madeWork: made.has(id),
          // Read only for a message the AI's judgement closed (the rule asks it last).
          repliedInThread: () => handle.inbox.messagesOf(id).some(m => m.direction === 'out'),
        })
        if (!verdict || verdict.at < since) continue
        found.push({
          key: `record:${id}`, recordId: id, why: verdict.why, at: verdict.at, version: f.version,
          // 「やることにする」 for what was set aside; 「返事が要る」 (inbox.needsReply, the same core rule) for 「返事は要らない」.
          ...(f.state === 'excluded' ? { putBack: 'take_up' as const } : verdict.why === 'no_reply' ? { putBack: 'needs_reply' as const } : {}),
        })
      }
      found.sort((a, b) => (a.at !== b.at ? (a.at < b.at ? 1 : -1) : a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0))
      const shown = found.slice(0, AI_DONE_MAX)
      const titles = new Map(records.byIds(shown.map(s => s.recordId)).map(r => [r.id, r.title]))
      return { available: true, items: shown.map(s => ({ ...s, title: titles.get(s.recordId) ?? '' })), total: found.length, days: AI_DONE_DAYS, checkedAt }
    },
  }
}

/** The short fields 「AI が済ませたもの」 reads of a message (no content field). */
const AI_DONE_FIELDS = ['intake_reason'] as const

/**
 * The minutes review tasks (of `tasks`), each with its meeting's id, whose meeting has at least one proposal the member reads (`reads`: the reader,
 * the type's feature and not an earlier connection's — the same check as every candidate) (design A-3's link
 * rule; Codex review 2 #2): the meeting live, linked allowed from the task and read; a proposal live, `proposed`,
 * linked allowed to the meeting and read. Proposals are paged until the first such one — none found is none,
 * however many links there are.
 */
function openProposalsOf(records: RecordRepository, reads: (r: RecordAccessRow) => boolean, tasks: RecordAccessRow[]): Map<string, string> {
  const out = new Map<string, string>()
  const proposal = PROPOSALS[TASK_TYPE]
  if (tasks.length === 0 || !proposal) return out
  const links = records.linksFrom(tasks.map(t => t.id)).filter(l => l.name === proposal.origin && l.targetId !== null)
  const meetings = new Map(records.byIds([...new Set(links.map(l => l.targetId as string))]).map(m => [m.id, m]))
  for (const task of tasks) {
    const link = links.find(l => l.sourceId === task.id)
    const meeting = link ? meetings.get(link.targetId as string) : undefined
    if (!meeting || !linkAllowed(task, meeting) || !reads(meeting)) continue
    // The meeting's incoming links of the proposal's name (ids only, however many), then those sources a page at a
    // time by id, each through the checks, until the first one that counts.
    const sources = [...new Set(records.linksTo([meeting.id]).filter(l => l.name === proposal.origin).map(l => l.sourceId))].sort()
    for (let i = 0; i < sources.length; i += DECIDE_PAGE) {
      const page = records.candidatePage({ ids: sources.slice(i, i + DECIDE_PAGE), types: [TASK_TYPE], states: [proposal.state] }, null, DECIDE_PAGE)
      if (page.some(p => linkAllowed(p, meeting) && reads(p))) { out.set(task.id, meeting.id); break }
    }
  }
  return out
}

/** Each reply request's contact (its `interaction` origin link) when live, allowed and read by the member. */
/** A set the member's own run prepared, still to press (`prepared-press.ts` `pendingSets`); `at` = when its run closed. */
export interface SetToPress { runId: string; recordId: string; itemIds: readonly string[]; at: string; correcting?: DecideSetRef['correcting'] }

/**
 * Each answered item that is in a set to press → the set's ref. A set whose record is gone or not read by the member names
 * nothing (its items stay rows of their own); an item in two sets keeps the first (the newest). `count` = every item of the set ready to
 * press (each read by the member: `pendingSets` leaves out a set holding anything they cannot read).
 * A set none of whose items is a row here (only a mail draft: a draft is no decision of its own) comes back in `alone`, as the
 * row 「案ができました」 on its record — unless that record is already a row, which opens the same card — and only for an app
 * that draws a set's row (`ownRows`, `?sets=rows`: an older one would take the row for its record and hide its notices).
 */
function setsOf(records: RecordRepository, reads: (r: RecordAccessRow) => boolean, answered: readonly DecideItemView[], sets: readonly SetToPress[], ownRows: boolean):
  { refs: Map<string, DecideSetRef>; alone: DecideItemView[] } {
  const refs = new Map<string, DecideSetRef>()
  const alone: DecideItemView[] = []
  if (sets.length === 0) return { refs, alone }
  const here = new Map(answered.map(i => [i.recordId, i]))
  const rows = new Map(records.byIds([...new Set(sets.map(s => s.recordId))]).map(r => [r.id, r]))
  for (const s of sets) {
    const mine = s.itemIds.filter(id => here.has(id) && !refs.has(id))
    const row = rows.get(s.recordId)
    if (!row || row.removedAt !== null || !reads(row)) continue
    const ref: DecideSetRef = { key: `set:${s.runId}`, recordId: s.recordId, title: row.title, count: s.itemIds.length, ...(s.correcting ? { correcting: s.correcting } : {}) }
    for (const id of mine) refs.set(id, ref)
    // A correction left halfway: the record's own row 「止まりました」, of that same run, is the same job.
    if (s.correcting && here.get(s.recordId)?.returnKey?.startsWith(`run:${s.runId}:`)) refs.set(s.recordId, ref)
    // At work by itself, a set with no row waits for nobody.
    if (!ownRows || s.correcting === 'working' || mine.length > 0 || s.itemIds.some(id => here.has(id)) || here.has(s.recordId) || alone.some(a => a.recordId === s.recordId)) continue
    alone.push({ key: `record:${s.recordId}`, ...SET_ROW_VERDICT, recordId: s.recordId, recordType: row.type, title: row.title, at: s.at, due: null, set: ref })
  }
  return { refs, alone }
}

function contactsOf(records: RecordRepository, reads: (r: RecordAccessRow) => boolean, requests: RecordAccessRow[]): Map<string, string> {
  const out = new Map<string, string>()
  if (requests.length === 0) return out
  const links = records.linksFrom(requests.map(r => r.id)).filter(l => l.name === CONTACT_LINK && l.targetId !== null)
  const targets = new Map(records.byIds([...new Set(links.map(l => l.targetId as string))]).map(t => [t.id, t]))
  for (const r of requests) {
    const link = links.find(l => l.sourceId === r.id)
    const t = link ? targets.get(link.targetId as string) : undefined
    if (t && t.type === MESSAGE_TYPE && linkAllowed(r, t) && reads(t)) out.set(r.id, t.id)
  }
  return out
}
