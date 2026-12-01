/**
 * Outside works (`.claude/rules/outside-works.md`; design memo 2026-12-01 §4-2, §5, §8, §11 step 3): one piece of work
 * about **one outside subject** (a thread), of a kind a business plugin declares (`works`). The server pins the
 * work's read and its write to that subject — the AI never names it — and makes the write safe to repeat:
 *
 * - **read**: the declared read call with `{id}` = the subject, through the calls' gate (`plugin-calls.ts` `read`);
 *   the version it returns is kept as the version the next write is made from.
 * - **write**: the declared act with the subject and that version filled in by the server; the AI gives only the
 *   other declared inputs. One write per attempt (`UNIQUE`); its idempotency key is derived from (work, version,
 *   attempt) and **stored with the hash of the inputs before the first send**. The same attempt is never sent again
 *   with other inputs; a lost answer is looked up by the key (the connector's `result`), and when that does not say
 *   "applied" the work stops for a person (`needs_person`) — never a blind re-send.
 * - **stale** (the write's refusal codes the declaration lists): `regenerate` → the work moves to attempt 1 and wants a
 *   new read (a new version, so a new key: "same key, other inputs" never happens); a second stale refusal, or a
 *   `stop` code → stopped, shown. The attempt is stored, so a restart or another PC never loops.
 *
 * Who: a work is made by a person who may use the read call (`who`), and they are its responsible member; only they
 * and their AI read or write it (anyone else: the same 404 as a work that does not exist); owners / admins may look at
 * it and reconcile it. Nothing here names a service.
 */
import { EXTERNAL_ID_RE, type PluginWork } from '../../shared/core/plugin-declaration'
import { canonicalJson } from '../../shared/core/fixed-content'
import type { PluginCallAnswer } from '../../shared/types/plugins'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { OutsideWorkRow, OutsideWorkState, OutsideWriteState } from '../ports/outside-works'
import type { Transactions } from '../ports/transactions'
import { hasFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import type { CallActor, CallActAnswer, PluginCallService } from './plugin-calls'
import { notActive, type OperationActor } from './plugin-operation-common'
import type { PluginOperationService } from './plugin-operations'
import type { PluginService } from './plugins'

const NOT_FOUND = { error: 'この仕事はありません', code: 'WORK_NOT_FOUND' }
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const KEY_PREFIX = 'acbw_'

/** What a person or the AI sees of a work. Never a body. */
export interface OutsideWorkView {
  id: string
  pluginId: string
  work: string
  label: string
  subject: string
  responsibleUserId: string
  state: string
  /** Why it stopped: the outside's refusal code, `moved-again` after the one regeneration, `unknown-result`. */
  stopCode: string | null
  /** The sentence for people. */
  status: string
  attempt: number
  /** Read since the work (or its regeneration) began: a write may be made now. */
  readyToWrite: boolean
  createdAt: string
  updatedAt: string
}

export type OutsideWriteAnswer =
  | { outcome: 'drafted'; work: OutsideWorkView }
  | { outcome: 'read-again'; work: OutsideWorkView }
  | { outcome: 'stopped'; work: OutsideWorkView }
  | { outcome: 'unknown'; work: OutsideWorkView }
  | { outcome: 'refused'; code: string | null; work: OutsideWorkView }
  | { outcome: 'rate-limited'; work: OutsideWorkView }

export interface OutsideWorkDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  transactions: Transactions
  /** Lower-case hex sha256 of a text (the key's derivation, the inputs' hash). */
  sha256: (text: string) => string
  plugins: Pick<PluginService, 'active' | 'outsideWordsFor'>
  calls: Pick<PluginCallService, 'read' | 'act' | 'lookup'>
  gate: Pick<PluginOperationService['gate'], 'mayRunAt'>
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined)
const KNOWN_STATES: readonly string[] = ['open', 'drafted', 'stopped', 'needs_person']

function statusOf(w: OutsideWorkRow): string {
  switch (w.state) {
    case 'open': return w.seenVersion ? '下書きを作れます' : w.attempt > 0 ? '相手の側で動いたため、読み直してから作り直します' : '読んでから下書きを作ります'
    case 'drafted': return '下書きを作りました（送るのは人です）'
    case 'stopped':
      return w.stopCode === 'moved-again' ? '問い合わせが動き続けているため止めました'
        : `相手の側で問い合わせが動いたため止めました（${w.stopCode ?? '理由不明'}）`
    case 'needs_person': return w.stopCode === 'unknown-result'
      ? '下書きが作れたか分かりません。相手の側で確かめてから「確かめる」を押してください'
      : `相手に断られました（${w.stopCode ?? '理由不明'}）。人が確かめてください`
    default: return '止まっています'
  }
}

export function createOutsideWorks(deps: OutsideWorkDeps) {
  const { companyData, clock, ids, transactions, sha256, plugins, calls, gate } = deps

  const viewOf = (w: OutsideWorkRow, label: string): OutsideWorkView => ({
    id: w.id, pluginId: w.pluginId, work: w.work, label, subject: w.subject, responsibleUserId: w.responsibleUserId,
    state: KNOWN_STATES.includes(w.state) ? w.state : 'stopped', stopCode: w.stopCode, status: statusOf(w), attempt: w.attempt,
    readyToWrite: w.state === 'open' && w.seenVersion !== null, createdAt: w.createdAt, updatedAt: w.updatedAt,
  })

  /** The work and its declared kind, if this member may act on it (its responsible member, or their AI). */
  async function workFor(member: Member, workId: string, mayLook = false):
    Promise<{ ok: true; w: OutsideWorkRow; kind: PluginWork } | { ok: false; refusal: ReturnType<typeof refuse> }> {
    const w = typeof workId === 'string' && ID_RE.test(workId) ? companyData.forCompany(member.companyId).outsideWorks.work(workId) : null
    const allowed = w && (w.responsibleUserId === member.userId || (mayLook && hasFullAccess(member.role)))
    if (!w || !allowed) return { ok: false, refusal: refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code }) }
    const active = await plugins.active(member.companyId, w.pluginId, { collectingFacts: mayLook })
    if (!active.ok) return { ok: false, refusal: notActive(active.problem, plugins.outsideWordsFor(member.companyId, w.pluginId)) }
    const kind = own(active.plugin.manifest.works, w.work)
    if (!kind) return { ok: false, refusal: refuse('conflict', 'この仕事の種類は、いまの業務の版にありません', { code: 'WORK_KIND_GONE' }) }
    // Started on one outside account: after a new connection the same ids may name something else there.
    if (active.plugin.connectionId !== w.connectionId) return { ok: false, refusal: refuse('conflict', 'つなぎ先が新しくなったため、この仕事は続けられません', { code: 'WORK_CONNECTION_CHANGED' }) }
    return { ok: true, w, kind }
  }

  const labelOf = (kind: PluginWork) => kind.label
  const keyOf = (workId: string, version: string, attempt: number) => `${KEY_PREFIX}${sha256(`${workId}.${version}.${attempt}`).slice(0, 48)}`

  function move(companyId: string, w: OutsideWorkRow, to: { state: OutsideWorkState; attempt?: number; stopCode?: string | null; seenVersion?: string | null }) {
    return companyData.forCompany(companyId).outsideWorks.changeWork(w.id, { state: w.state, attempt: w.attempt }, to, clock.now())
  }

  /** Settle a write whose answer was lost: applied only when the service says so; otherwise the work waits for a person. */
  async function settleUnknown(member: Member, w: OutsideWorkRow, key: string): Promise<'applied' | 'unknown'> {
    const store = companyData.forCompany(member.companyId).outsideWorks
    const found = await calls.lookup(member.companyId, w.pluginId, key)
    const at = clock.now()
    if (found === 'applied') {
      transactions.run(() => {
        store.settleWrite(key, 'applied', null, at)
        store.changeWork(w.id, { state: w.state, attempt: w.attempt }, { state: 'drafted', stopCode: null }, at)
      })
      return 'applied'
    }
    transactions.run(() => {
      store.settleWrite(key, 'unknown', found === 'not_found' ? 'not-found' : found, at)
      store.changeWork(w.id, { state: w.state, attempt: w.attempt }, { state: 'needs_person', stopCode: 'unknown-result' }, at)
    })
    return 'unknown'
  }

  /** Writes being sent by this process now (a pending write not in here was left by a stopped server). */
  const inFlight = new Set<string>()

  const fresh = (companyId: string, id: string) => companyData.forCompany(companyId).outsideWorks.work(id) as OutsideWorkRow

  return {
    /** A person starts a work about one subject (later: an event starts it). They must be allowed the read call. */
    async create(member: Member, pluginId: string, body: unknown): Promise<Outcome<OutsideWorkView>> {
      if (!isObj(body) || typeof body.work !== 'string' || typeof body.subject !== 'string') return refuse('bad-request', 'Body: { work, subject }')
      if (!EXTERNAL_ID_RE.test(body.subject)) return refuse('bad-request', 'subject は外の番号です', { code: 'WORK_SUBJECT_INVALID' })
      const active = await plugins.active(member.companyId, pluginId)
      if (!active.ok) return notActive(active.problem, plugins.outsideWordsFor(member.companyId, pluginId))
      const kind = own(active.plugin.manifest.works, body.work)
      if (!kind) return refuse('not-found', 'この仕事の種類はありません', { code: 'WORK_KIND_NOT_FOUND' })
      const read = own(active.plugin.manifest.calls, kind.read)
      const person: OperationActor = { kind: 'human' }
      if (!read || !gate.mayRunAt(member, person, read.who, {}, '', { pluginId, recordId: null })) {
        return refuse('forbidden', 'この仕事を始める権限がありません', { code: 'NOT_ALLOWED' })
      }
      const at = clock.now()
      const row: OutsideWorkRow = {
        id: ids.newId(), pluginId, work: body.work, subject: body.subject, responsibleUserId: member.userId, connectionId: active.plugin.connectionId, state: 'open', stopCode: null,
        seenVersion: null, attempt: 0, createdAt: at, createdBy: member.userId, updatedAt: at,
      }
      companyData.forCompany(member.companyId).outsideWorks.add(row)
      return ok(viewOf(row, labelOf(kind)))
    },

    /** The work as its responsible member (or an owner / admin) sees it. */
    async get(member: Member, workId: string): Promise<Outcome<OutsideWorkView>> {
      const found = await workFor(member, workId, true)
      if (!found.ok) return found.refusal
      return ok(viewOf(found.w, labelOf(found.kind)))
    },

    /** Read the work's own subject (the server fills `{id}`), and keep the version it returns for the next write. */
    async read(member: Member, actor: CallActor, workId: string): Promise<Outcome<{ answer: PluginCallAnswer; work: OutsideWorkView }>> {
      const found = await workFor(member, workId)
      if (!found.ok) return found.refusal
      const { w, kind } = found
      if (w.state !== 'open') return refuse('conflict', statusOf(w), { code: 'WORK_NOT_OPEN', state: w.state })
      const read = await calls.read(member, actor, w.pluginId, kind.read, { input: { id: w.subject } }, true)
      if (!read.ok) return read
      const version = read.value.outcome === 'ok' && isObj(read.value.data) ? read.value.data[kind.version] : undefined
      if (typeof version === 'string' && EXTERNAL_ID_RE.test(version)) {
        companyData.forCompany(member.companyId).outsideWorks.setSeenVersion(w.id, w.attempt, version, clock.now())
      }
      return ok({ answer: read.value, work: viewOf(fresh(member.companyId, w.id), labelOf(kind)) })
    },

    /**
     * Write the work's one draft: the server fills the subject and the version the last read saw; the caller gives the
     * other declared inputs only. Stored before it is sent; never sent twice with other inputs.
     */
    async write(member: Member, actor: CallActor, workId: string, body: unknown): Promise<Outcome<OutsideWriteAnswer>> {
      const found = await workFor(member, workId)
      if (!found.ok) return found.refusal
      const { w, kind } = found
      const store = companyData.forCompany(member.companyId).outsideWorks
      if (w.state !== 'open') return refuse('conflict', statusOf(w), { code: 'WORK_NOT_OPEN', state: w.state })
      if (!w.seenVersion) return refuse('conflict', '先に問い合わせを読んでください', { code: 'WORK_READ_FIRST' })
      const given = isObj(body) && isObj(body.input) ? body.input : isObj(body) && body.input === undefined ? {} : null
      if (!given) return refuse('bad-request', 'Body: { input }')
      if (own(given, kind.subject) !== undefined || own(given, kind.versionInput) !== undefined) {
        return refuse('bad-request', `「${kind.subject}」と「${kind.versionInput}」はサーバーが入れます`, { code: 'WORK_INPUT_PINNED' })
      }
      // An attempt that already has a write keeps that write's version (a later read does not move it).
      const existing = store.writeOf(w.id, w.attempt)
      const version = existing?.version ?? w.seenVersion
      const input = { ...given, [kind.subject]: w.subject, [kind.versionInput]: version }
      const key = keyOf(w.id, version, w.attempt)
      const bodyHash = sha256(canonicalJson(input))
      const at = clock.now()

      // One write per attempt, stored before it is sent. The same attempt again: only the very same inputs, and only
      // when nothing could have been applied (a 429); a pending write no request of this process is sending (the
      // server stopped half-way) is looked up, never re-sent; everything else answers what is known.
      if (existing) {
        if (existing.id !== key) return refuse('conflict', 'この回の下書きは、もう送っています', { code: 'WORK_WRITE_EXISTS' })
        // The key stands for the inputs it was first sent with: after a 429, only the very same inputs go again.
        if (existing.bodyHash !== bodyHash) return refuse('conflict', '回数の上限で止まった下書きは、同じ中身でもう一度送ってください', { code: 'WORK_RETRY_SAME_INPUT', state: existing.state })
        if (existing.state === 'pending' && !inFlight.has(existing.id)) {
          const settled = await settleUnknown(member, w, existing.id)
          const view = viewOf(fresh(member.companyId, w.id), labelOf(kind))
          return ok(settled === 'applied' ? { outcome: 'drafted', work: view } : { outcome: 'unknown', work: view })
        }
        if (existing.state !== 'rate_limited') return refuse('conflict', '下書きは送ったところです。結果を待ってください', { code: 'WORK_WRITE_IN_FLIGHT', state: existing.state })
        store.settleWrite(key, 'pending', null, at)
      } else if (!store.addWrite({ id: key, workId: w.id, attempt: w.attempt, version, bodyHash, state: 'pending', code: null, createdAt: at, settledAt: null })) {
        return refuse('conflict', 'この回の下書きは、もう送っています', { code: 'WORK_WRITE_EXISTS' })
      }

      inFlight.add(key)
      try {
        const sent = await calls.act(member, actor, w.pluginId, kind.write, input, key)
        if (!sent.ok) {
          // Refused before anything left ACB (the gate, a stop, the pace): the stored write goes, the work stays open.
          store.dropUnsent(key)
          return sent
        }
        return ok(await settle(member, w, kind, key, sent.value))
      } finally {
        inFlight.delete(key)
      }
    },

    /** A person (the responsible member or an owner / admin) asks again whether a lost write was applied. */
    async reconcile(member: Member, workId: string): Promise<Outcome<OutsideWorkView>> {
      const found = await workFor(member, workId, true)
      if (!found.ok) return found.refusal
      const { w, kind } = found
      const last = companyData.forCompany(member.companyId).outsideWorks.latestWrite(w.id)
      // A lost answer, or a write left pending by a stopped server (no request of this process is sending it).
      const abandoned = last?.state === 'pending' && !inFlight.has(last.id) && w.state === 'open'
      if (!last || !(abandoned || (last.state === 'unknown' && w.state === 'needs_person'))) return refuse('conflict', '確かめる書き込みはありません', { code: 'WORK_NOTHING_TO_RECONCILE' })
      await settleUnknown(member, w, last.id)
      return ok(viewOf(fresh(member.companyId, w.id), labelOf(kind)))
    },
  }

  async function settle(member: Member, w: OutsideWorkRow, kind: PluginWork, key: string, a: CallActAnswer): Promise<OutsideWriteAnswer> {
    const store = companyData.forCompany(member.companyId).outsideWorks
    const at = clock.now()
    const view = () => viewOf(fresh(member.companyId, w.id), labelOf(kind))
    const done = (state: OutsideWriteState, code: string | null, to: Parameters<typeof move>[2] | null) =>
      transactions.run(() => {
        store.settleWrite(key, state, code, at)
        if (to) move(member.companyId, w, to)
      })
    if (a.outcome === 'applied') {
      done('applied', null, { state: 'drafted', stopCode: null })
      return { outcome: 'drafted', work: view() }
    }
    if (a.outcome === 'unknown') {
      const settled = await settleUnknown(member, w, key)
      return settled === 'applied' ? { outcome: 'drafted', work: view() } : { outcome: 'unknown', work: view() }
    }
    if (a.outcome === 'not-sent') {
      // Nothing left ACB after the gate (a precheck stopped it): the write goes, the work stays as it was.
      store.dropUnsent(key)
      return { outcome: 'refused', code: null, work: view() }
    }
    if (a.rateLimited) {
      done('rate_limited', a.code ?? null, null)
      return { outcome: 'rate-limited', work: view() }
    }
    const code = a.code ?? null
    if (code !== null && kind.stale.regenerate.includes(code)) {
      if (w.attempt === 0) {
        // Once: the subject moved; read the newest version and write again (a new version and attempt: a new key).
        done('stale', code, { state: 'open', attempt: 1, seenVersion: null, stopCode: null })
        return { outcome: 'read-again', work: view() }
      }
      done('stale', code, { state: 'stopped', stopCode: 'moved-again' })
      return { outcome: 'stopped', work: view() }
    }
    if (code !== null && kind.stale.stop.includes(code)) {
      done('stale', code, { state: 'stopped', stopCode: code })
      return { outcome: 'stopped', work: view() }
    }
    done('refused', code, { state: 'needs_person', stopCode: code ?? `status-${a.status ?? 'unknown'}` })
    return { outcome: 'refused', code, work: view() }
  }
}

export type OutsideWorks = ReturnType<typeof createOutsideWorks>
