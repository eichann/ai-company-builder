/**
 * The PCs used for 「ブラウザ操作」 (agent-browser.md "This PC's registration"; design memo 「ブラウザ操作を担当者の PC で使う」 v2
 * §3–§8, §14-1). The server decides **from which PC** a plan's steps may come:
 *
 * - **Registering** (a person's session + the PC's key header): the member asks (`pending`); an owner / admin presses once
 *   (`enabled`; their own PC too, no further check — owner decision 2026-11-24). An owner / admin's own registration is
 *   usable at once (2026-12-23, fewer presses: they are the ones who would press it), decided by their role at that
 *   request, never by anything the app sends — except a PC whose last registration someone else stopped, which waits. The member is told once when someone else made their PC usable
 *   (`browser_pc_ready`). An owner / admin or the member stops it
 *   (`revoked`, final); leaving the company stops every registration of the person in the removal's transaction.
 *   Registering again after a stop is a new registration (a new id). The key itself is never stored: only its sha256.
 * - **The gate** (`check`, asked first by the plan services' own gate at every step they gate: making a plan, approving,
 *   claiming, every permit, on the old path and on the opened lines): an `enabled` registration of this member for the
 *   key in this company, and for a plan, the registration that made it (`BROWSER_DEVICE_ELSEWHERE` otherwise: another PC
 *   can only 「やめる」, which is not gated). No header → refused for every role, an owner included (the owner's transition
 *   exception ended with D5). The rule itself is the core's `browserDeviceDecision`.
 * - Clean-up never asks it (reports, confirms, cancels, the lists): a stopped PC never keeps a plan from settling.
 */
import {
  BROWSER_DEVICE_LIMITS, BROWSER_DEVICE_WORDS, browserDeviceDecision, normalizeBrowserDeviceLabel, parseBrowserDeviceKey,
  type BrowserDeviceRefusal,
} from '../../shared/core/browser-device'
import type { BrowserDeviceMine, BrowserDevicesList, BrowserDeviceView } from '../../shared/types/browser-devices'
import type { AccountDirectory } from '../ports/accounts'
import type { BrowserDeviceRepository, BrowserDeviceRow, BrowserPlanPath } from '../ports/browser-devices'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import type { TokenDigest } from '../ports/key-broker'
import type { Transactions } from '../ports/transactions'
import { hasFullAccess, type Member } from './access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import { logError, logId } from '../lib/error-log'

export interface BrowserDeviceDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  tokenDigest: TokenDigest
  accounts: Pick<AccountDirectory, 'byIds'>
  /** The company's owners / admins (who are told a PC waits for them). Absent: nobody is told (tests of the gate). */
  memberships?: Pick<MembershipRepository, 'listByCompany'>
  /** Tell these members' apps to read their notices again (the push channel). */
  noticesChanged?(companyId: string, userIds: string[]): void
}

/**
 * The notice an owner / admin gets when a member registers a PC (UX check 12-23: the member was told 「管理者に伝えて」 and
 * nobody else was). It rides the admin-only browser kind (`browser_shape_changed`, as 「Skill の承認」's notices do), keyed
 * by the registration, its text built when read — and only while that registration still waits: once anyone enabled or
 * stopped it, the notice is gone from every admin's inbox.
 */
export const BROWSER_PC_NOTICE_KIND = 'browser_shape_changed'
export const BROWSER_PC_NOTICE_PREFIX = 'browser_pc:'
const PC_NOTICE_RE = /^browser_pc:(bd_[0-9a-f]{32})$/
/**
 * The notice the member gets when an owner / admin made their PC usable (its own kind: members read it, unlike the admin-only
 * browser kind). Keyed by the registration (once each), its text built when read — and only while the PC is still usable
 * and the reader is the one who registered it.
 */
export const BROWSER_PC_READY_NOTICE_KIND = 'browser_pc_ready'
const PC_READY_PREFIX = 'browser_pc_ready:'
const PC_READY_RE = /^browser_pc_ready:(bd_[0-9a-f]{32})$/

/** The plan services' view of the gate (injected; they never see a key's hash or a registration row). */
export interface BrowserDeviceGate {
  /**
   * The device check of one gated step: `plan` null when the step makes the plan, else the plan whose registration must
   * be the one the request comes from. Answers the enabled registration or the refusal.
   */
  check(member: Member, deviceKey: string | undefined, plan: { path: BrowserPlanPath; planId: string } | null): Outcome<{ deviceId: string }>
  /** Bind a plan just made to the registration that made it (inside the caller's transaction). */
  bind(member: Member, path: BrowserPlanPath, planId: string, deviceId: string): void
}

const W = BROWSER_DEVICE_WORDS
/** A PC of a 「まとめて使えるようにする」 changed between the read and its write: the whole press is undone. */
class BatchMoved extends Error {}
const DEVICE_ID_RE = /^bd_[0-9a-f]{32}$/
/** Registrations listed for owners / admins (newest first; `more` says older ones exist). */
export const BROWSER_DEVICE_LIST_LIMIT = 500
export const BROWSER_DEVICE_HISTORY_LIMIT = 200
const DAY_MS = 24 * 60 * 60 * 1000
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const iso = (ms: number) => new Date(ms).toISOString()

const view = (d: BrowserDeviceRow): BrowserDeviceView => ({
  id: d.id, userId: d.userId, label: d.label, state: d.state, revokeReason: d.revokeReason, requestedAt: d.requestedAt,
  enabledAt: d.enabledAt, enabledBy: d.enabledBy, revokedAt: d.revokedAt, revokedBy: d.revokedBy, lastUsedAt: d.lastUsedAt,
})

const STATUS: Record<BrowserDeviceRefusal, 'forbidden' | 'conflict'> = {
  BROWSER_DEVICE_NOT_REGISTERED: 'forbidden',
  BROWSER_DEVICE_PENDING: 'forbidden',
  BROWSER_DEVICE_REVOKED: 'forbidden',
  BROWSER_DEVICE_ELSEWHERE: 'conflict',
}

export function createBrowserDeviceService(deps: BrowserDeviceDeps) {
  const { companyData, transactions, clock, ids, tokenDigest } = deps
  const repo = (companyId: string): BrowserDeviceRepository => companyData.forCompany(companyId).browserDevices
  /** The stored form of a key: its sha256, never the key. */
  const keyHash = (key: string) => tokenDigest.digest(key)
  const badKey = (): Refusal => refuse('bad-request', W.badKey, { code: 'BROWSER_DEVICE_BAD_KEY' })
  const missing = (): Refusal => refuse('not-found', W.notFound, { code: 'BROWSER_DEVICE_NOT_FOUND' })
  const forbidden = (): Refusal => refuse('forbidden', W.manageForbidden)

  function history(companyId: string, d: BrowserDeviceRow, actorId: string, action: 'request' | 'enable' | 'revoke', at: string) {
    repo(companyId).appendHistory({ id: ids.newId(), deviceId: d.id, userId: d.userId, actorId, action, reason: action === 'revoke' ? (repo(companyId).byId(d.id)?.revokeReason ?? null) : null, at })
  }

  const gate: BrowserDeviceGate = {
    check(member, deviceKey, plan) {
      const key = deviceKey === undefined ? null : parseBrowserDeviceKey(deviceKey)
      const r = repo(member.companyId)
      const registration = key ? r.forKey(member.userId, keyHash(key)) : null
      const decision = browserDeviceDecision({
        key: deviceKey === undefined ? 'absent' : key ? 'present' : 'malformed',
        registration,
        plan: plan ? { boundTo: r.planDevice(plan.path, plan.planId) } : null,
      })
      if (!decision.ok) return refuse(STATUS[decision.code], W.refusals[decision.code], { code: decision.code })
      const now = clock.nowMs()
      r.touch(decision.deviceId, iso(now), iso(now - DAY_MS))
      return ok({ deviceId: decision.deviceId })
    },
    bind(member, path, planId, deviceId) {
      repo(member.companyId).bindPlan(path, planId, deviceId, iso(clock.nowMs()))
    },
  }

  /** Inside the registration's transaction: one notice per owner / admin (not the member themself), once per registration. */
  function tellAdmins(companyId: string, deviceId: string, by: string, at: string): void {
    if (!deps.memberships) return
    try {
      const admins = deps.memberships.listByCompany(companyId).filter(m => hasFullAccess(m.role) && m.user_id !== by).map(m => m.user_id)
      if (admins.length === 0) return
      const written = companyData.forCompany(companyId).notifications.insert(admins.map(userId => ({
        id: ids.newId(), userId, kind: BROWSER_PC_NOTICE_KIND, recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: `${BROWSER_PC_NOTICE_PREFIX}${deviceId}`, createdAt: at, readAt: null,
      })))
      if (written.length > 0) deps.noticesChanged?.(companyId, admins)
    } catch (err) {
      // A notice never undoes the registration: the PCs page still lists it.
      logError('browser-devices', 'Telling owners and admins of a PC failed', err, { company: logId(companyId) })
    }
  }

  /** Inside an enable's transaction: the members whose PCs another made usable are told, once per registration. */
  function tellMembers(companyId: string, rows: BrowserDeviceRow[], by: string, at: string): void {
    const told = rows.filter(d => d.userId !== by)
    if (told.length === 0) return
    try {
      const written = companyData.forCompany(companyId).notifications.insert(told.map(d => ({
        id: ids.newId(), userId: d.userId, kind: BROWSER_PC_READY_NOTICE_KIND, recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: `${PC_READY_PREFIX}${d.id}`, createdAt: at, readAt: null,
      })))
      if (written.length > 0) deps.noticesChanged?.(companyId, [...new Set(told.map(d => d.userId))])
    } catch (err) {
      // A notice never undoes the enabling: the member's settings show the PC as usable.
      logError('browser-devices', 'Telling a member their PC is usable failed', err, { company: logId(companyId) })
    }
  }

  return {
    gate,

    /**
     * The inbox's text of a `browser_pc_ready:` notice, built when read: only to the one who registered that PC, and only
     * while it is still usable (stopped since: null, not shown).
     */
    readyNoticeText(member: Member, dedupeKey: string | null): string | null {
      const m = dedupeKey ? PC_READY_RE.exec(dedupeKey) : null
      const row = m ? repo(member.companyId).byId(m[1]) : null
      if (!row || row.userId !== member.userId || row.state !== 'enabled') return null
      return W.readyNotice(row.label)
    },

    /**
     * The inbox's text of a `browser_pc:` notice, built when read: an owner / admin only, and only while that registration
     * still waits (enabled or stopped since: null, not shown). Who and the PC's name as the PCs page shows them.
     */
    noticeText(member: Member, dedupeKey: string | null): string | null {
      if (!hasFullAccess(member.role) || !dedupeKey) return null
      const m = PC_NOTICE_RE.exec(dedupeKey)
      const row = m ? repo(member.companyId).byId(m[1]) : null
      if (!row || row.state !== 'pending') return null
      const name = deps.accounts.byIds([row.userId]).get(row.userId)?.name?.trim() || W.someone
      return W.waitingNotice(name, row.label)
    },

    /**
     * POST /browser-devices { label } with the PC's key header: this member registers this PC — `pending` for a member,
     * `enabled` at once for an owner / admin (their role now, as the session's membership says) unless this PC's last
     * registration was stopped by someone else (then `pending`, the others told). A second ask for a PC
     * already registered (pending or enabled) answers that registration; after a stop it is a new one.
     *
     * `asking: true`: registered with a member's 「サイトを使えるようにする」 press, whose request tells the admins of this PC
     * too: no notice of its own (services/browser-access-requests.ts). An owner / admin's sends no request, so theirs is told.
     */
    register(member: Member, deviceKey: string | undefined, body: unknown): Outcome<{ created: boolean; device: BrowserDeviceMine }> {
      const key = parseBrowserDeviceKey(deviceKey)
      if (!key) return badKey()
      const asking = isMap(body) && body.asking === true
      const label = isMap(body) && Object.keys(body).length === (asking ? 2 : 1) ? normalizeBrowserDeviceLabel(body.label) : null
      if (!label) return refuse('bad-request', W.badLabel, { code: 'BROWSER_DEVICE_BAD_LABEL' })
      return transactions.run(() => {
        const r = repo(member.companyId)
        const found = r.forKey(member.userId, keyHash(key))
        if (found && found.state !== 'revoked') return ok({ created: false, device: view(found) })
        if (r.liveCountOf(member.userId) >= BROWSER_DEVICE_LIMITS.livePerMember) return refuse('conflict', W.tooMany, { code: 'BROWSER_DEVICE_LIMIT' })
        const at = iso(clock.nowMs())
        // An owner / admin's own PC is usable at once — unless this PC's last registration was stopped by someone else
        // (an owner stopping an admin's lost PC, or a removal): then it waits for a press as a member's does (owner
        // decision 2026-12-23). A stop they made themselves does not hold it back.
        const stoppedByOther = found !== null && found.state === 'revoked' && found.revokedBy !== member.userId
        const usableAtOnce = hasFullAccess(member.role) && !stoppedByOther
        const row: BrowserDeviceRow = {
          id: `bd_${ids.newToken().slice(0, 32)}`, userId: member.userId, keyHash: keyHash(key), label, state: usableAtOnce ? 'enabled' : 'pending', revokeReason: null,
          requestedAt: at, enabledAt: usableAtOnce ? at : null, enabledBy: usableAtOnce ? member.userId : null, revokedAt: null, revokedBy: null, lastUsedAt: null,
        }
        r.insert(row)
        history(member.companyId, row, member.userId, 'request', at)
        if (usableAtOnce) history(member.companyId, row, member.userId, 'enable', at)
        else if (asking && !hasFullAccess(member.role)) r.noteAsked(row.id)
        else tellAdmins(member.companyId, row.id, member.userId, at)
        return ok({ created: true, device: view(row) })
      })
    },

    /** GET /browser-devices-me with the PC's key header: this member's registration of this PC (or `none`). */
    mine(member: Member, deviceKey: string | undefined): Outcome<BrowserDeviceMine> {
      const key = parseBrowserDeviceKey(deviceKey)
      if (!key) return badKey()
      const found = repo(member.companyId).forKey(member.userId, keyHash(key))
      return ok(found ? view(found) : { state: 'none' })
    },

    /** DELETE /browser-devices-me with the PC's key header: 取り下げる / この PC での利用をやめる (stopped, `self`). */
    withdraw(member: Member, deviceKey: string | undefined): Outcome<BrowserDeviceMine> {
      const key = parseBrowserDeviceKey(deviceKey)
      if (!key) return badKey()
      return transactions.run(() => {
        const r = repo(member.companyId)
        const found = r.forKey(member.userId, keyHash(key))
        if (!found) return missing()
        if (found.state === 'revoked') return ok(view(found))
        const at = iso(clock.nowMs())
        if (!r.revoke(found.id, found.state, 'self', member.userId, at)) return refuse('conflict', W.stateChanged, { code: 'BROWSER_DEVICE_STATE_CHANGED' })
        history(member.companyId, found, member.userId, 'revoke', at)
        return ok(view(r.byId(found.id) as BrowserDeviceRow))
      })
    },

    /** GET /browser-devices (owner/admin): the company's registrations, newest first, with names, and the history. */
    list(member: Member): Outcome<BrowserDevicesList> {
      if (!hasFullAccess(member.role)) return forbidden()
      const r = repo(member.companyId)
      const rows = r.list(BROWSER_DEVICE_LIST_LIMIT + 1)
      const shown = rows.slice(0, BROWSER_DEVICE_LIST_LIMIT)
      const people = deps.accounts.byIds([...new Set(shown.map(d => d.userId))])
      return ok({
        items: shown.map(d => ({ ...view(d), name: people.get(d.userId)?.name ?? null })),
        more: rows.length > BROWSER_DEVICE_LIST_LIMIT,
        history: r.history(BROWSER_DEVICE_HISTORY_LIMIT).map(h => ({ deviceId: h.deviceId, userId: h.userId, actorId: h.actorId, action: h.action, reason: h.reason, at: h.at })),
      })
    },

    /** POST /browser-devices/:deviceId/enable (owner/admin): 使えるようにする, from `pending` only. */
    enable(member: Member, deviceId: string): Outcome<BrowserDeviceView> {
      if (!hasFullAccess(member.role)) return forbidden()
      if (!DEVICE_ID_RE.test(deviceId)) return missing()
      return transactions.run(() => {
        const r = repo(member.companyId)
        const found = r.byId(deviceId)
        if (!found) return missing()
        const at = iso(clock.nowMs())
        if (found.state !== 'pending' || !r.enable(found.id, member.userId, at)) return refuse('conflict', W.stateChanged, { code: 'BROWSER_DEVICE_STATE_CHANGED', state: found.state })
        history(member.companyId, found, member.userId, 'enable', at)
        tellMembers(member.companyId, [found], member.userId, at)
        return ok(view(r.byId(found.id) as BrowserDeviceRow))
      })
    },

    /**
     * POST /browser-devices-enable { deviceIds } (owner/admin): 「まとめて使えるようにする」 — the PCs the screen listed, all
     * or none: each must still be waiting (`pending`) when pressed, else nothing changes and the screen reads the list again
     * (a PC stopped or withdrawn meanwhile is never made usable by a list read before). Each is its own `enable` in the
     * history, as one press per PC would leave it. `told: false`: the caller tells the member itself.
     */
    enableMany(member: Member, body: unknown, { told = true }: { told?: boolean } = {}): Outcome<{ devices: BrowserDeviceView[] }> {
      if (!hasFullAccess(member.role)) return forbidden()
      const raw = isMap(body) && Object.keys(body).length === 1 ? body.deviceIds : null
      const deviceIds = Array.isArray(raw) ? [...new Set(raw)] : null
      if (!deviceIds || deviceIds.length === 0 || deviceIds.length > BROWSER_DEVICE_LIMITS.enableAtOnce || deviceIds.length !== (raw as unknown[]).length
        || !deviceIds.every(id => typeof id === 'string' && DEVICE_ID_RE.test(id))) {
        return refuse('bad-request', W.badBatch, { code: 'BROWSER_DEVICE_BAD_BATCH' })
      }
      try {
        return transactions.run((): Outcome<{ devices: BrowserDeviceView[] }> => {
          const r = repo(member.companyId)
          const found = (deviceIds as string[]).map(id => r.byId(id))
          if (found.some(d => d === null || d.state !== 'pending')) return refuse('conflict', W.stateChanged, { code: 'BROWSER_DEVICE_STATE_CHANGED' })
          const at = iso(clock.nowMs())
          for (const d of found as BrowserDeviceRow[]) {
            // Read just above in this transaction: a write that does not take means another changed it; undo all of them.
            if (!r.enable(d.id, member.userId, at)) throw new BatchMoved()
            history(member.companyId, d, member.userId, 'enable', at)
          }
          if (told) tellMembers(member.companyId, found as BrowserDeviceRow[], member.userId, at)
          return ok({ devices: (found as BrowserDeviceRow[]).map(d => view(r.byId(d.id) as BrowserDeviceRow)) })
        })
      } catch (e) {
        if (e instanceof BatchMoved) return refuse('conflict', W.stateChanged, { code: 'BROWSER_DEVICE_STATE_CHANGED' })
        throw e
      }
    },

    /** POST /browser-devices/:deviceId/revoke (owner/admin): 止める. A stopped one stays as it is. */
    revoke(member: Member, deviceId: string): Outcome<BrowserDeviceView> {
      if (!hasFullAccess(member.role)) return forbidden()
      if (!DEVICE_ID_RE.test(deviceId)) return missing()
      return transactions.run(() => {
        const r = repo(member.companyId)
        const found = r.byId(deviceId)
        if (!found) return missing()
        if (found.state === 'revoked') return ok(view(found))
        const at = iso(clock.nowMs())
        if (!r.revoke(found.id, found.state, 'admin', member.userId, at)) return refuse('conflict', W.stateChanged, { code: 'BROWSER_DEVICE_STATE_CHANGED' })
        history(member.companyId, found, member.userId, 'revoke', at)
        return ok(view(r.byId(found.id) as BrowserDeviceRow))
      })
    },

    /**
     * In the transaction that ends the last request waiting for this PC without a yes: a registration made with that press
     * and still waiting ends too, for no one was told of it by itself; the PC's next use registers it anew. Ended as the
     * member's own (`self`), never as a stop: an admin's stop would hold back the next request. Any other is left as it is.
     */
    endAsked(companyId: string, deviceId: string, actorId: string): void {
      const r = repo(companyId)
      const found = r.byId(deviceId)
      if (!found || found.state !== 'pending' || !r.wasAsked(deviceId)) return
      const at = iso(clock.nowMs())
      if (r.revoke(deviceId, 'pending', 'self', found.userId, at)) history(companyId, found, actorId, 'revoke', at)
    },

    /** In removeMember's transaction: every registration of the person not stopped yet is stopped (`left`). */
    memberLeft(companyId: string, userId: string, actorId: string): void {
      const r = repo(companyId)
      const at = iso(clock.nowMs())
      for (const id of r.revokeAllOf(userId, 'left', actorId, at)) {
        const d = r.byId(id)
        if (d) history(companyId, d, actorId, 'revoke', at)
      }
    },
  }
}

export type BrowserDeviceService = ReturnType<typeof createBrowserDeviceService>
