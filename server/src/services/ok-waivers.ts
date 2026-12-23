// これを外すと起きる事故：OK を出していない人や、宣言の外の範囲で「OK を省く」が保存され、上の人が見ていない値引きが OK なしで決まる
/**
 * 「OK を省く」 (design 「承認から自動へ」 12/23; shared/core/ok-waivers.ts): a person who gives a type rule's OK lets
 * the writes inside a range skip it. This service is where one is given, ended or declined, and where the past OKs are
 * counted to ask. Whether a write goes through one is the record engine's (`okWaiverFor`, in the write itself).
 *
 * - Given only by a person (the route: a session on ACB's own screen), within their authority: the OKs counted are those
 *   of records they read and give this OK on now (`givesOkOn`), and the waiver applies only where they still do.
 *   `setup` (no count) is an owner's / admin's.
 * - The range lies inside the rule's `skippable` and `per_day` within its own; both are asked again at every write.
 * - A waiver is never rewritten: a new range ends the giver's one in force and names it (`replaces`), in one transaction.
 */
import { FULL_ACCESS_ROLES } from '../../shared/core/permissions'
import { canonicalJson } from '../../shared/core/fixed-content'
import { companyDayOf } from '../../shared/core/company-day'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'
import { isRecordActionPayload, type ApprovalPayload } from '../../shared/core/approvals'
import { replayRecordState, type LedgerEntry } from '../../shared/core/record-ledger'
import { isScalar, type Scalar } from '../../shared/core/comparisons'
import {
  rangeWithin, waiverCandidate, WAIVER_ASK, WAIVER_DECLINE_DAYS, type OkRange, type WaiverCandidate, type WaiverSample,
} from '../../shared/core/ok-waivers'
import type { TypeDefinition } from '../../shared/core/record-types'
import type { CompanyDataSource } from '../ports/company-data'
import type { Clock } from '../ports/clock'
import type { IdGenerator } from '../ports/clock'
import type { Transactions } from '../ports/transactions'
import type { OkWaiverRow } from '../ports/ok-waivers'
import type { Member } from './access'
import { currentTypes } from './record-index'
import { waiverRuleHash } from './record-engine/type-rules'
import { hashCanonical } from '../lib/content-hash'
import { ok, refuse, type Outcome } from './outcome'

/** The approval requests read for one count, at most. */
const SCAN_MAX = 2000
const DAY_MS = 86_400_000

export const OK_WAIVER_REFUSALS = {
  notFound: { error: 'この決まりは見つかりません', code: 'OK_WAIVER_NOT_FOUND' },
  notSkippable: { error: 'この決まりの OK は省けません', code: 'OK_WAIVER_NOT_SKIPPABLE' },
  notGiver: { error: 'この OK を出す人だけが決められます', code: 'OK_WAIVER_NOT_GIVER' },
  outOfRange: { error: '省ける範囲の外です。範囲を狭めてください', code: 'OK_WAIVER_OUT_OF_RANGE' },
  notYet: { error: 'まだ決められません。OK がもう少し続いてから、お知らせします', code: 'OK_WAIVER_NOT_YET' },
  busy: { error: 'ほかの人が先に変えました。もう一度開いてください', code: 'OK_WAIVER_CONFLICT' },
} as const

export interface OkWaiverDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  /** The record engine's `givesOkOn`: `member` reads the record and gives the OK `by` on it now (as a person on ACB's screen). */
  givesOkOn: (member: Member, recordId: string, by: string) => boolean
  /** The business plugin that owns a type (its actions' approval requests are named `<plugin>.<action>`). */
  typeOwner: (companyId: string, type: string) => string | null
  timeZoneOf?: (companyId: string) => string
}

export interface OkWaiverAsk extends WaiverCandidate {
  type: string
  rule: string
  /** The rule's own words (`say`). */
  say: string
}

export interface OkWaiverGrant {
  type: string
  rule: string
  range: OkRange
  perDay: number
  how: OkWaiverRow['grantedHow']
}

/** The approval's `requested_by` from its stored fields (JSON). */
function requesterOf(fields: string | undefined): string | null {
  try { const v = fields ? (JSON.parse(fields) as Record<string, unknown>).requested_by : null; return typeof v === 'string' ? v : null } catch { return null }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function createOkWaiverService(deps: OkWaiverDeps) {
  const { companyData, transactions, clock } = deps
  const dayOf = (companyId: string, at: string) => companyDayOf(at, deps.timeZoneOf?.(companyId) ?? DEFAULT_COMPANY_TIME_ZONE) ?? at.slice(0, 10)

  function ruleOf(companyId: string, type: string, rule: string): { def: TypeDefinition; by: string } | null {
    const def = currentTypes(companyData.forCompany(companyId).records).get(type)?.definition
    const r = def?.rules && Object.prototype.hasOwnProperty.call(def.rules, rule) ? def.rules[rule] : undefined
    return def && r?.okBy ? { def, by: r.okBy } : null
  }

  /**
   * The past OK requests of the rule that `member` may count: approved or sent back, asked for this rule as it is now
   * (its hash then equals the rule as written now, `skippable` left out or not), on records they read and give this OK on.
   */
  function samplesFor(member: Member, type: string, rule: string, def: TypeDefinition, by: string): WaiverSample[] {
    const handle = companyData.forCompany(member.companyId)
    const plugin = deps.typeOwner(member.companyId, type)
    if (!plugin) return []
    const r = def.rules?.[rule]
    if (!r) return []
    const withoutSkippable = { ...r }
    delete withoutSkippable.skippable
    const hashes = new Set([hashCanonical(canonicalJson(r)), hashCanonical(canonicalJson(withoutSkippable))])
    const operations = Object.keys(def.actions).map(a => `${plugin}.${a}`)
    const requests = handle.records.candidates({ types: ['approval'], states: ['approved', 'sent_back'], fields: [{ name: 'operation', values: operations }] }, SCAN_MAX)
    const payloads = new Map(handle.fixedPayloads.latestOf('approval', requests.map(q => q.id)).map(p => [p.ownerId, p]))
    const watched = [...new Set([...r.when, ...r.need, ...(r.skippable?.upTo ?? [])].map(c => c.field))]
    const out: WaiverSample[] = []
    const ledgers = new Map<string, LedgerEntry[]>()
    const ledgerOf = (id: string) => { let l = ledgers.get(id); if (!l) { l = handle.records.ledger(id); ledgers.set(id, l) } return l }
    for (const q of requests) {
      const fp = payloads.get(q.id)
      let payload: ApprovalPayload | null = null
      try { payload = fp?.canonical ? JSON.parse(fp.canonical) as ApprovalPayload : null } catch { payload = null }
      if (!isRecordActionPayload(payload) || payload.record.type !== type) continue
      if (!payload.rules.some(x => x.rule === rule && x.by === by && hashes.has(x.hash))) continue
      if (!deps.givesOkOn(member, payload.record.id, by)) continue
      const own = ledgerOf(q.id)
      const decided = [...own].reverse().find(e => e.action === 'approve' || e.action === 'send_back')
      if (!decided) continue
      const requestedBy = requesterOf(handle.records.states([q.id])[0]?.fields) ?? own[0]?.actorId ?? ''
      const outcome = decided.action === 'approve' ? 'approved' as const : 'sent_back' as const
      let values: Record<string, Scalar> = {}
      let correctedAfter = false
      if (outcome === 'approved') {
        const entries = ledgerOf(payload.record.id)
        const written = payload.record.version + 1
        if (!entries.some(e => e.version === written)) continue
        let state: ReturnType<typeof replayRecordState>
        try { state = replayRecordState(entries, written) } catch { continue }
        values = Object.fromEntries(Object.entries(state.fields).filter(([, v]) => isScalar(v)).map(([k, v]) => [k, v as Scalar]))
        const until = Date.parse(decided.at) + WAIVER_ASK.watchDays * DAY_MS
        const stateBefore = entries.find(e => e.version === written)?.fromState ?? null
        // Within the watch: undone, a field of the rule changed again, or the state moved back to where it was.
        correctedAfter = entries.some(e => e.version > written && Date.parse(e.at) <= until
          && (e.reversesVersion === written || e.changes.some(c => watched.includes(c.field) || (c.field === 'state' && stateBefore !== null && c.after === stateBefore))))
      }
      out.push({ recordId: payload.record.id, requestedBy, decidedAt: decided.at, outcome, values, correctedAfter, day: dayOf(member.companyId, decided.at) })
    }
    return out
  }

  return {
    /**
     * Whether to ask `member` now (right after they gave this rule's OK), and with what: null when the rule cannot be
     * skipped, they already let it be skipped, they said 「今のままにする」 within `WAIVER_DECLINE_DAYS` and the count
     * has not doubled since, or the count does not ask yet.
     */
    ask(member: Member, type: string, rule: string): OkWaiverAsk | null {
      const found = ruleOf(member.companyId, type, rule)
      const r = found?.def.rules?.[rule]
      if (!found || !r?.skippable) return null
      const handle = companyData.forCompany(member.companyId)
      if (handle.okWaivers.live(type, rule).some(w => w.grantedBy === member.userId)) return null
      const candidate = waiverCandidate(samplesFor(member, type, rule, found.def, found.by), clock.now(), r)
      if (!candidate) return null
      const declined = handle.okWaivers.declined(type, rule, member.userId)
      if (declined && Date.parse(clock.now()) - Date.parse(declined.at) < WAIVER_DECLINE_DAYS * DAY_MS && candidate.count < declined.count * 2) return null
      return { ...candidate, type, rule, say: r.say }
    },

    /**
     * Let the rule's OK be skipped inside `range` (`member` is a person on ACB's own screen: the route's). From the card
     * or the list, the count must ask now and the range lie inside the rule's `skippable`; `setup` is an owner's / admin's.
     * A waiver of theirs in force for the rule is ended and named by the new one.
     */
    grant(member: Member, g: OkWaiverGrant): Outcome<{ waiver: OkWaiverRow }> {
      const found = ruleOf(member.companyId, g.type, g.rule)
      const r = found?.def.rules?.[g.rule]
      if (!found || !r) return refuse('not-found', OK_WAIVER_REFUSALS.notFound.error, { code: OK_WAIVER_REFUSALS.notFound.code })
      if (!r.skippable) return refuse('conflict', OK_WAIVER_REFUSALS.notSkippable.error, { code: OK_WAIVER_REFUSALS.notSkippable.code })
      if (!Array.isArray(g.range) || !g.range.every(isObj) || !rangeWithin(g.range, r)
        || !Number.isInteger(g.perDay) || g.perDay < 1 || g.perDay > r.skippable.perDay) {
        return refuse('bad-request', OK_WAIVER_REFUSALS.outOfRange.error, { code: OK_WAIVER_REFUSALS.outOfRange.code })
      }
      let shown: Record<string, unknown>
      if (g.how === 'setup') {
        if (!FULL_ACCESS_ROLES.has(member.role)) return refuse('forbidden', OK_WAIVER_REFUSALS.notGiver.error, { code: OK_WAIVER_REFUSALS.notGiver.code })
        shown = { how: 'setup' }
      } else {
        const samples = samplesFor(member, g.type, g.rule, found.def, found.by)
        if (samples.length === 0) return refuse('forbidden', OK_WAIVER_REFUSALS.notGiver.error, { code: OK_WAIVER_REFUSALS.notGiver.code })
        const candidate = waiverCandidate(samples, clock.now(), r)
        if (!candidate) return refuse('conflict', OK_WAIVER_REFUSALS.notYet.error, { code: OK_WAIVER_REFUSALS.notYet.code })
        shown = { count: candidate.count, firstAt: candidate.firstAt, lastAt: candidate.lastAt, requesters: candidate.requesters, proposed: candidate.range, proposedPerDay: candidate.perDay }
      }
      const hash = waiverRuleHash(found.def, g.rule)
      if (!hash) return refuse('not-found', OK_WAIVER_REFUSALS.notFound.error, { code: OK_WAIVER_REFUSALS.notFound.code })
      const handle = companyData.forCompany(member.companyId)
      const at = clock.now()
      const row = {
        id: `okw_${deps.ids.newToken().slice(0, 20)}`, type: g.type, rule: g.rule, ruleHash: hash, bounds: canonicalJson(g.range), perDay: g.perDay,
        shown: canonicalJson(shown), grantedBy: member.userId, grantedAt: at, grantedHow: g.how, replaces: null as string | null,
      }
      const saved = transactions.run(() => {
        const mine = handle.okWaivers.live(g.type, g.rule).find(w => w.grantedBy === member.userId)
        if (mine) { handle.okWaivers.end(mine.id, member.userId, 'person', at); row.replaces = mine.id }
        return handle.okWaivers.insert(row)
      })
      if (!saved) return refuse('conflict', OK_WAIVER_REFUSALS.busy.error, { code: OK_WAIVER_REFUSALS.busy.code })
      return ok({ waiver: handle.okWaivers.byId(row.id) as OkWaiverRow })
    },

    /** 「毎回 OK に戻す」: end a waiver — its giver, or an owner / admin. Ended already: done (the same answer). */
    end(member: Member, id: string): Outcome<{ ended: true }> {
      const handle = companyData.forCompany(member.companyId)
      const w = handle.okWaivers.byId(id)
      if (!w || (w.grantedBy !== member.userId && !FULL_ACCESS_ROLES.has(member.role))) return refuse('not-found', OK_WAIVER_REFUSALS.notFound.error, { code: OK_WAIVER_REFUSALS.notFound.code })
      if (w.endedAt === null) handle.okWaivers.end(id, member.userId, 'person', clock.now())
      return ok({ ended: true })
    },

    /** 「今のままにする」: not asked again for `WAIVER_DECLINE_DAYS`, or until the count has doubled. */
    decline(member: Member, type: string, rule: string): Outcome<{ declined: true }> {
      const found = ruleOf(member.companyId, type, rule)
      if (!found) return refuse('not-found', OK_WAIVER_REFUSALS.notFound.error, { code: OK_WAIVER_REFUSALS.notFound.code })
      const r = found.def.rules?.[rule]
      const candidate = r ? waiverCandidate(samplesFor(member, type, rule, found.def, found.by), clock.now(), r) : null
      companyData.forCompany(member.companyId).okWaivers.decline(type, rule, member.userId, clock.now(), candidate?.count ?? 0)
      return ok({ declined: true })
    },
  }
}

export type OkWaiverService = ReturnType<typeof createOkWaiverService>
