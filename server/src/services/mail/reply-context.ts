// これを外すと起きる事故：返事の下書きの下調べに、本人が読めない記録（ほかの人だけの記録・見えない部署・同僚のメール）が混ざる（#1298）
/**
 * 「返事の下調べ」 (owner decision 2026-12-18, `shared/types/reply-context.ts`): before the member's AI writes a reply
 * draft, the server — not the AI — finds who the reply is to and what it is about, and hands back the company's records
 * about them, so the AI knows what it can and cannot say.
 *
 * - **The server decides the counterpart and the topic** from the records' own links (the 連絡's `counterpart` and
 *   `bundle`, a 返事のお願い's or やること's `interaction`): the AI names only the record it was started on, never a search.
 *   A run of a built-in step may only ask about its own record (`shared/core/ai-turn-routes.ts` `run-record`).
 * - **Only rows the member reads in full**: every row goes through `readRow` / `readableRows` (#1293) with the member's
 *   own reader and the company's rule of who reads a mail, so another member's owner-only record, a department the member
 *   cannot read and a colleague's mail the company's mail setting hides (B: only one's own) never appear — not even as a
 *   count. A colleague's mail the setting lets the member read (A) is listed as 「引用しない」.
 * - **A fixed order and a fixed amount** (`REPLY_CONTEXT_LIMITS`: 20 items, 8,000 characters): the counterpart, its open
 *   まとまり (案件・プロジェクト), open やること, 決めたこと, the last 3 meetings and the last 5 other exchanges. Cut → said so.
 * - **Everything is 「社外に出さない」 by default** (`keep`); a 決めたこと not yet confirmed and a まとまり not changed for
 *   `STALE_DAYS` are 「確かめてから」 (`confirm`); only the counterpart's own name is sayable. No field of a まとまり but its state is read (an amount stays where it is).
 */
import { REPLY_CONTEXT_LIMITS, type ReplyContextItem, type ReplyContextKind, type ReplyContextView } from '../../../shared/types/reply-context'
import { implementsInterface, type TypeDefinition } from '../../../shared/core/record-types'
import { copiedRun, namedRecordId, type DraftBasis, type DraftBasisView, type StoredDraftBasis } from '../../../shared/core/reply-context'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../shared/core/calendar'
import { companyDayOf } from '../../../shared/core/company-day'
import type { CompanyDataSource } from '../../ports/company-data'
import type { RecordCandidateFilter, RecordRow } from '../../ports/records'
import type { Clock } from '../../ports/clock'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { linkAllowed, recordReader, type ConcernedReading } from '../record-access'
import { currentTypes } from '../record-index'
import { keepReadable, openReadable, readableRows, readRow } from '../readable-row'
import { readableCandidates } from '../records'

const RECORDS_DISABLED = { error: 'この会社では記録の機能が有効になっていません', code: 'RECORDS_DISABLED' } as const
const RECORD_NOT_FOUND = { error: '記録が見つかりません', code: 'RECORD_NOT_FOUND' } as const

/** A まとまり not changed for this many days is 「確かめてから」: what it says may be old. */
export const STALE_DAYS = 30
const MEETINGS_MAX = 3
const EXCHANGES_MAX = 5
/** Candidates read per kind and anchor before the reader (the reader then keeps what the member reads). */
const CANDIDATES = 50
const WHY_MAX = 200

/** A draft that names a record's id (meaningless outside, and the company's own). */
export const DRAFT_NAMES_RECORD = '下書きの本文に、社内の記録の id が入っています。社外の人には意味がないので、消してから作り直してください。下書きは作っていません。'
/** A draft that copies a record's words: what was copied, and what to do. */
export const draftCopiesWords = (run: string) =>
  `社内の記録の文が、そのまま下書きに入っています（「${run}」の部分）。社外に送る文なので、言い換えるか、その部分を（要確認：…）にしてください。下書きは作っていません。`

/** The one rule handed with every answer (ACB's own words). */
export const REPLY_CONTEXT_RULE = [
  'ここにあるものは、言えること・言えないことを判断するためだけに使い、本文には書かない（社外に出さない）。',
  '本文に書いてよいのは、同じスレッドですでに相手と話したことと、sayable にある相手についての事実だけ。',
  'outside が confirm のもの・分からないことは本文で言い切らず、（要確認：〇〇）と残す。記録の id や社内の呼び名は書かない。',
  '使ったものの ref は下書きの basis.sources に、確かめられなかったことは basis.unconfirmed に、あえて書かなかったことは basis.leftOut に入れる。',
].join('')

/** Where a look-up may start: a 連絡, a 返事のお願い, a やること, a meeting — or a まとまり / 相手 itself. */
const START_TYPES = ['interaction', 'reply_request', 'task', 'meeting'] as const
/** The records of the same exchange: already in the thread the AI reads, so not listed again. */
const THREAD_TYPES = ['interaction', 'reply_request'] as const

declare const checkedMark: unique symbol
/**
 * The internal texts of one look-up for one member (what a draft's body must not copy), and the ids it found. Made only
 * by `internalTexts` here (a cast into it elsewhere is an ESLint error: `shared/guardrails/gates.mjs`).
 */
export interface ReplyContextChecked {
  readonly [checkedMark]: true
  readonly member: { companyId: string; userId: string }
  readonly texts: readonly string[]
  /** Every record id the look-up read (the start, the thread, each item): none may appear in a body. */
  readonly ids: readonly string[]
  /** The items' refs (what a draft's `basis.sources` may name). */
  readonly refs: ReadonlyMap<string, { kind: ReplyContextKind; title: string }>
}

export interface ReplyContextDeps {
  companyData: CompanyDataSource
  concerned?: ConcernedReading
  clock: Clock
  /** The company's time zone (the day a meeting or an exchange is told as); absent → `DEFAULT_COMPANY_TIME_ZONE` (Japan). */
  timeZoneOf?: (companyId: string) => string
}

export type ReplyContextService = ReturnType<typeof createReplyContextService>

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const day = (v: unknown): string | null => { const s = str(v); return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null }

export function createReplyContextService(deps: ReplyContextDeps) {
  function gather(member: Member, recordId: unknown): Outcome<{ view: ReplyContextView; texts: string[]; ids: string[] }> {
    const handle = deps.companyData.forCompany(member.companyId)
    if (!handle.records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
    const notFound = refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
    if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return notFound
    const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
    const types = currentTypes(handle.records)
    const def = (type: string): TypeDefinition | undefined => types.get(type)?.definition
    const isBundle = (row: RecordRow) => implementsInterface(def(row.type), 'bundle')
    const isCounterpart = (row: RecordRow) => implementsInterface(def(row.type), 'actor')
    /** Only rows the member reads in full (the one check, #1293), live. */
    const readable = (ids: readonly string[]): RecordRow[] => (ids.length === 0 ? [] : readableRows(reader, member, handle.records, handle.records.byIds([...new Set(ids)])))
    /** The records `from` link to (any link name), read in full, each link one that may be followed (`linkAllowed`). */
    const linkedFrom = (from: readonly RecordRow[]): RecordRow[] => {
      const byId = new Map(from.map(r => [r.id, r]))
      const links = handle.records.linksFrom([...byId.keys()]).filter(l => l.targetId)
      const targets = new Map(readable(links.map(l => l.targetId as string)).map(r => [r.id, r]))
      return [...new Map(links.flatMap(l => {
        const t = targets.get(l.targetId as string)
        const src = byId.get(l.sourceId)
        return t && src && linkAllowed(src, t) ? [[t.id, t] as const] : []
      })).values()]
    }
    /**
     * Live records of `types` whose link `name` (null: any link) holds one of `targets`, read in full — the read check
     * before the cut, so an unreadable record never takes a readable one's place —, each link one that may be followed.
     */
    let scanCut = false
    const linking = (types: string[], name: string | null, targets: readonly RecordRow[], only: Pick<RecordCandidateFilter, 'states' | 'sort'> = {}): RecordRow[] => {
      const out = new Map<string, RecordRow>()
      for (const target of targets) {
        // Only what may be listed (open, not retracted…) and newest by when it happened, before the cut (review round 2).
        const found = name !== null ? readableCandidates(handle.records, { types, link: { name, id: target.id }, ...only }, keepReadable(reader), CANDIDATES) : null
        if (found?.more) scanCut = true
        const ids = found ? found.rows.map(r => r.id) : handle.records.linksTo([target.id]).map(l => l.sourceId)
        for (const row of readable(ids)) if (types.includes(row.type) && linkAllowed(row, target)) out.set(row.id, row)
      }
      return [...out.values()]
    }

    const startRow = handle.records.byIds([recordId])[0]
    if (!startRow) return notFound
    const read = readRow(reader, member, handle.records, startRow)
    if (read.kind !== 'readable') return notFound
    const start = openReadable(read.proof, member, recordId)
    if (!(START_TYPES as readonly string[]).includes(start.type) && !isBundle(start) && !isCounterpart(start)) return notFound

    // The exchange itself (the thread the AI reads with inbox_read): the 連絡 and what answers it.
    const threadRows = [...(start.type === 'interaction' ? [start] : []), ...linkedFrom([start]).filter(r => r.type === 'interaction')]
    const thread = new Set<string>([...threadRows.map(r => r.id), ...(start.type === 'reply_request' ? [start.id] : [])])
    const anchors = [start, ...threadRows.filter(r => r.id !== start.id)]

    // The counterpart and the まとまり: from the records' own links (whatever a type names the link), never from the text.
    const anchorTargets = linkedFrom(anchors)
    const counterparts = [...(isCounterpart(start) ? [start] : []), ...anchorTargets.filter(r => isCounterpart(r) && r.id !== start.id)]
    const states = (ids: string[]) => new Map(handle.records.states(ids).map(s => [s.recordId, s]))
    const fieldsOf = (stateRow: { fields: string } | undefined): Record<string, unknown> => {
      try { return stateRow ? JSON.parse(stateRow.fields) as Record<string, unknown> : {} } catch { return {} }
    }
    const bundleTypes = [...types.entries()].filter(([, t]) => implementsInterface(t.definition, 'bundle')).map(([name]) => name)
    // Open まとまり only: the one the exchange is filed under, and the counterpart's.
    const bundleRows = [...new Map([
      ...(isBundle(start) ? [start] : []), ...anchorTargets.filter(isBundle), ...linking(bundleTypes, null, counterparts),
    ].map(b => [b.id, b] as const)).values()]
    const bundleStates = states(bundleRows.map(b => b.id))
    const openBundles = bundleRows.filter(b => {
      const st = bundleStates.get(b.id)?.state ?? null
      return st === null || !(def(b.type)?.final ?? []).includes(st)
    })
    const stateWord = (row: RecordRow, state: string | null) => (state ? def(row.type)?.stateLabels?.[state] ?? state : null)
    const nowMs = deps.clock.nowMs()
    // The day of a moment as the company counts it: an early-morning meeting in Japan is never told as the day before (#766).
    const zone = deps.timeZoneOf?.(member.companyId) ?? DEFAULT_COMPANY_TIME_ZONE
    const dayOfMoment = (at: string): string | null => companyDayOf(at, zone)
    /** Newest first by a full timestamp, then the id (one order whatever the storage gives). */
    const newestFirst = (at: (r: RecordRow) => string) => (a: RecordRow, b: RecordRow) => at(b).localeCompare(at(a)) || a.id.localeCompare(b.id)

    const items: ReplyContextItem[] = []
    for (const c of counterparts) {
      items.push({ ref: c.id, kind: 'counterpart', title: c.title, facts: [], sayable: [c.title], outside: 'say' })
    }
    for (const b of openBundles) {
      const st = bundleStates.get(b.id)
      const changed = st && st.updatedAt > b.updatedAt ? st.updatedAt : b.updatedAt
      const stale = nowMs - Date.parse(changed) > STALE_DAYS * 86_400_000
      const facts = [stateWord(b, st?.state ?? null) ? `段階：${stateWord(b, st?.state ?? null)}` : null, (dayOfMoment(changed) ? `最後に変わった日：${dayOfMoment(changed)}` : null)].filter((f): f is string => f !== null)
      items.push({ ref: b.id, kind: 'bundle', title: b.title, facts, sayable: [], ...(stale ? { outside: 'confirm' as const, why: `${STALE_DAYS}日以上変わっていない記録です。いまも同じか確かめてから` } : { outside: 'keep' as const }) })
    }
    // The やること made from this exchange first (what the member promised in it), then the counterpart's and the まとまり's.
    const openTask = { states: (def('task')?.states ?? []).filter(st => !(def('task')?.final ?? []).includes(st)) }
    const taskRows = [...linking(['task'], 'interaction', threadRows, openTask), ...linking(['task'], 'counterpart', counterparts, openTask), ...linking(['task'], 'bundle', openBundles, openTask)]
    const taskStates = states(taskRows.map(t => t.id))
    const seenTasks = new Set<string>()
    for (const t of taskRows) {
      if (seenTasks.has(t.id) || t.id === start.id) continue
      seenTasks.add(t.id)
      const st = taskStates.get(t.id)
      if (st?.state && (def('task')?.final ?? []).includes(st.state)) continue
      const f = fieldsOf(st)
      const facts = [stateWord(t, st?.state ?? null) ? `状態：${stateWord(t, st?.state ?? null)}` : null, day(f.due) ? `期限：${day(f.due)}` : null].filter((x): x is string => x !== null)
      items.push({ ref: t.id, kind: 'task', title: t.title, facts, sayable: [], outside: 'keep' })
    }
    const decisionRows = linking(['decision'], 'bundle', openBundles, { states: (def('decision')?.states ?? []).filter(st => st !== 'retracted') })
    const decisionStates = states(decisionRows.map(d => d.id))
    for (const d of decisionRows) {
      const st = decisionStates.get(d.id)
      if (st?.state === 'retracted') continue
      const f = fieldsOf(st)
      const why = str(f.why)
      const facts = why ? [`なぜ：${why.slice(0, WHY_MAX)}`] : []
      const unconfirmed = st?.state !== 'confirmed'
      const exception = f.exception === true
      items.push({
        ref: d.id, kind: 'decision', title: d.title, facts, sayable: [],
        ...(unconfirmed ? { outside: 'confirm' as const, why: 'まだ確かめていない案です。言い切らない' }
          : exception ? { outside: 'keep' as const, why: 'この件だけの例外です。ほかの件の前例にしない' } : { outside: 'keep' as const }),
      })
    }
    const newestOccurred = { sort: { field: 'occurred_at', order: 'desc' as const } }
    const meetingRows = [...linking(['meeting'], 'counterpart', counterparts, newestOccurred), ...linking(['meeting'], 'bundle', openBundles, newestOccurred)]
    const meetingStates = states(meetingRows.map(mt => mt.id))
    const meetingAt = (mt: RecordRow) => { const f = fieldsOf(meetingStates.get(mt.id)); return str(f.occurred_at) ?? str(f.meeting_at) ?? mt.createdAt }
    const meetings = [...new Map(meetingRows.filter(mt => mt.id !== start.id).map(mt => [mt.id, mt] as const)).values()].sort(newestFirst(meetingAt)).slice(0, MEETINGS_MAX)
    for (const mt of meetings) {
      // Not sayable: a meeting filed under a まとまり is no proof the person written to was there.
      const at = dayOfMoment(meetingAt(mt))
      items.push({ ref: mt.id, kind: 'meeting', title: mt.title, facts: at ? [`日付：${at}`] : [], sayable: [], outside: 'keep' })
    }
    const exchangeRows = linking(['interaction'], 'counterpart', counterparts, newestOccurred).filter(x => !thread.has(x.id))
    const exchangeStates = states(exchangeRows.map(x => x.id))
    const exchangeAt = (x: RecordRow) => str(fieldsOf(exchangeStates.get(x.id)).occurred_at) ?? x.createdAt
    for (const x of [...exchangeRows].sort(newestFirst(exchangeAt)).slice(0, EXCHANGES_MAX)) {
      const f = fieldsOf(exchangeStates.get(x.id))
      const colleague = str(f.assignee) !== null && f.assignee !== member.userId
      items.push({
        ref: x.id, kind: 'exchange', title: x.title, facts: dayOfMoment(exchangeAt(x)) ? [`日付：${dayOfMoment(exchangeAt(x))}`] : [], sayable: [], outside: 'keep',
        why: colleague ? 'ほかの人のやりとりです。引用しない' : '別のスレッドのやりとりです。引用しない',
      })
    }

    // The limits: whole items, in this order, until either is reached.
    const kept: ReplyContextItem[] = []
    let chars = 0
    // More candidates than were read for one of them: said too (never looks complete when it is not).
    let truncated = scanCut
    for (const item of items) {
      const size = item.title.length + item.facts.reduce((n, f) => n + f.length, 0)
      if (kept.length >= REPLY_CONTEXT_LIMITS.items || chars + size > REPLY_CONTEXT_LIMITS.chars) { truncated = true; break }
      kept.push(item)
      chars += size
    }
    const notConfirmed = [
      ...(counterparts.length === 0 ? ['相手の記録が見つかりませんでした（相手について記録から確かめられません）'] : []),
      ...(truncated ? [`記録が多いので、${REPLY_CONTEXT_LIMITS.items}件・${REPLY_CONTEXT_LIMITS.chars.toLocaleString('en-US')}字で切りました（それより後は見ていません）`] : []),
    ]
    // What a body must not copy: every text of the look-up but what may be said, and the start's own words when it is
    // not the exchange itself (a やること's or a meeting's title is the company's).
    const texts = [
      ...((THREAD_TYPES as readonly string[]).includes(start.type) ? [] : [start.title]),
      // An exchange's title is a mail's subject, which the counterpart already has: not the company's own words (a reply
      // that keeps a subject used in another 連絡 of the same conversation is not a copy; review round 2).
      ...kept.flatMap(i => [...(i.outside === 'say' || i.kind === 'exchange' ? [] : [i.title]), ...i.facts.filter(f => !i.sayable.some(x => f.includes(x)))]),
    ]
    const ids = [start.id, ...thread, ...kept.map(i => i.ref)]
    return ok({ view: { about: start.id, items: kept, notConfirmed, truncated, rule: REPLY_CONTEXT_RULE }, texts, ids })
  }

  /**
   * The same look-ups, for the draft check: the texts a body must not copy and the ids it must not name, over every
   * record the draft is about. A record the member does not read (or not a start) adds nothing.
   */
  function internalTexts(member: Member, recordIds: readonly string[]): ReplyContextChecked {
    const texts: string[] = []
    const ids: string[] = []
    const refs = new Map<string, { kind: ReplyContextKind; title: string }>()
    // A draft names the 連絡 it answers; its AI turn may have looked up from the 返事のお願い or the やること made from that
    // 連絡 (follow-up, task-wait-over), whose links can reach more: those starts are checked too (review round 2).
    const handle = deps.companyData.forCompany(member.companyId)
    const fromThread = handle.records.linksTo([...recordIds]).filter(l => l.name === 'interaction').map(l => l.sourceId)
    for (const id of new Set([...recordIds, ...fromThread])) {
      const r = gather(member, id)
      if (!r.ok) continue
      texts.push(...r.value.texts)
      ids.push(...r.value.ids)
      for (const i of r.value.view.items) refs.set(i.ref, { kind: i.kind, title: i.title })
    }
    const checked = { member: { companyId: member.companyId, userId: member.userId }, texts, ids: [...new Set(ids)], refs }
    return checked as unknown as ReplyContextChecked
  }

  return {
    /** The look-up the AI asks (GET /api/records-ai/inbox/reply-context/:recordId). */
    lookUp(member: Member, recordId: unknown): Outcome<ReplyContextView> {
      const r = gather(member, recordId)
      return r.ok ? ok(r.value.view) : r
    },

    internalTexts,

    /**
     * The server's check of a draft its AI wrote (outbound-mail.ts, every way an AI draft is made or changed): refused
     * when its words copy a company record's text the look-up of what it is about holds (`copiedRun`, the safe side) or
     * name one of those records' ids; else the basis to keep, its sources only refs that look-up answered for the member.
     */
    checkDraft(member: Member, about: readonly string[], text: string, basis: DraftBasis | null): Outcome<StoredDraftBasis | null> {
      const checked = internalTexts(member, about)
      const id = namedRecordId(text, checked.ids)
      if (id) return refuse('bad-request', DRAFT_NAMES_RECORD, { code: 'DRAFT_COPIES_RECORD', id })
      const run = copiedRun(text, checked.texts)
      if (run) return refuse('bad-request', draftCopiesWords(run), { code: 'DRAFT_COPIES_RECORD', copied: run })
      if (!basis) return ok(null)
      return ok({
        sources: basis.sources.flatMap(s => { const r = checked.refs.get(s); return r ? [{ id: s, kind: r.kind }] : [] }),
        unconfirmed: basis.unconfirmed, leftOut: basis.leftOut,
      })
    },

    /**
     * What the draft's card shows of its basis, for its author now: each kept source read again through the reader (one
     * the member no longer reads is left out, its title never shown). `lookedUp` false: the AI kept no basis.
     */
    basisView(member: Member, stored: StoredDraftBasis | null): DraftBasisView {
      if (!stored) return { lookedUp: false, sources: [], unconfirmed: [], leftOut: [] }
      const handle = deps.companyData.forCompany(member.companyId)
      const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
      const kindOf = new Map(stored.sources.map(s => [s.id, s.kind]))
      const rows = stored.sources.length === 0 ? [] : readableRows(reader, member, handle.records, handle.records.byIds(stored.sources.map(s => s.id)))
      const byId = new Map(rows.map(r => [r.id, r]))
      // The AI's own lines may tell of what it read: shown only while every source it kept is still the member's to read.
      const allStillRead = stored.sources.every(s => byId.has(s.id))
      return {
        lookedUp: true,
        sources: stored.sources.flatMap(s => { const r = byId.get(s.id); return r ? [{ id: r.id, kind: kindOf.get(r.id) ?? s.kind, title: r.title }] : [] }),
        unconfirmed: allStillRead ? [...stored.unconfirmed] : [], leftOut: allStillRead ? [...stored.leftOut] : [],
      }
    },
  }
}
