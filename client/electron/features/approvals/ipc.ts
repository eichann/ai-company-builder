// The chat's approval card (milestone 4 G6, .claude/rules/approvals.md): the person's own
// acts on an approval request, sent with the member's **session** — never the AI's record
// token (the server has no AI route that approves). The card fetches the request every time
// it is shown, with the names of the members it mentions from the company's member list.
//   approvals:get        the request (fixed content, hash, precedents, materials, state)
//   approvals:approve    「承認」 with the reason and the hash the card shows
//   approvals:sendBack   「差し戻す」 with the reason
//   approvals:withdraw   「取り下げる」 (the requester)
//   approvals:sameAs     「これと同じ…です（作らない）」 (the requester or an approver; plugins.md "Similar records")
// 「OK を省く」 (design 「承認から自動へ」 12/23): an approve of a rule's OK may carry the card's question (`okWaiver`).
//   okWaivers:list       「OK を省いている決まり」 with the names of the members it mentions
//   okWaivers:grant      ［次から OK を省く］ (card) / a range narrowed in the list (list)
//   okWaivers:decline    ［今のままにする］
//   okWaivers:end        ［毎回 OK に戻す］
//   okWaivers:stopAll    an owner / admin: every one of the company

import { APPROVALS_OFFLINE_TEXT, namedMembers, type ApprovalResult, type OkWaiverActResult, type OkWaiverGrantInput, type OkWaiverListResult } from '../../../shared/approvals'
import type { OkWaiverAskView, OkWaiverList } from '../../../../shared/types/ok-waivers'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import type { ApprovalView } from '../../../../shared/types/approvals'
import { APPROVAL_KINDS_HEADER, APPROVAL_KIND_SKILL_SHARE } from '../../../../shared/types/approvals'
import type { IpcRegistrar } from '../../ipc/registrar'
import { safeLog, logLabel, type SafeLog, logAnswerCode } from '../../app-log'

export interface ApprovalsDeps {
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  /** Per request (default 30 s: approving writes to the outside system). */
  timeoutMs?: number
}

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/
const APPROVAL = /^approval-[0-9a-z]{6,32}$/
const HASH = /^sha256:[0-9a-f]{64}$/

const WAIVER = /^okw_[A-Za-z0-9_-]{1,40}$/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isRange = (v: unknown) => Array.isArray(v) && v.length <= 20 && v.every(b => isObj(b) && typeof b.field === 'string' && typeof b.op === 'string')

/** The card's question in an approve's answer, when it is whole; else none (the card shows no question). */
function askOf(v: unknown): OkWaiverAskView | null {
  if (!isObj(v) || typeof v.type !== 'string' || typeof v.rule !== 'string' || typeof v.say !== 'string' || typeof v.count !== 'number'
    || !isRange(v.range) || !isRange(v.upTo) || typeof v.perDay !== 'number' || typeof v.perDayMax !== 'number' || !Array.isArray(v.fields)) return null
  return v as unknown as OkWaiverAskView
}

function listOf(v: unknown): OkWaiverList | null {
  if (!isObj(v) || !Array.isArray(v.waivers) || typeof v.mayStopAll !== 'boolean') return null
  const ok = v.waivers.every(w => isObj(w) && typeof w.id === 'string' && typeof w.say === 'string' && isRange(w.range) && Array.isArray(w.uses) && typeof w.grantedBy === 'string')
  return ok ? v as unknown as OkWaiverList : null
}

const isGrant = (v: unknown): v is OkWaiverGrantInput =>
  isObj(v) && typeof v.type === 'string' && typeof v.rule === 'string' && isRange(v.range) && Number.isInteger(v.perDay) && (v.how === 'card' || v.how === 'list')

export function createApprovalsApi(deps: ApprovalsDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog

  async function call(companyId: string, path: string, method: 'GET' | 'POST', body?: unknown): Promise<{ status: number; json: Record<string, unknown> | null } | null> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 30_000),
        headers: { Cookie: cookies.join('; '), [APPROVAL_KINDS_HEADER]: APPROVAL_KIND_SKILL_SHARE, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null }
    } catch {
      return null
    }
  }

  /** Display names of the members a view names (the company's member list; never shown as ids). */
  async function namesFor(companyId: string, view: ApprovalView | undefined): Promise<Record<string, string>> {
    if (!view) return {}
    return namesOf(companyId, namedMembers(view))
  }

  async function namesOf(companyId: string, ids: readonly string[]): Promise<Record<string, string>> {
    const wanted = new Set(ids)
    if (wanted.size === 0) return {}
    const r = await call(companyId, '/members', 'GET')
    const list = r && r.status === 200 && Array.isArray(r.json?.data) ? r.json.data as Array<{ userId?: unknown; name?: unknown; email?: unknown }> : []
    const names: Record<string, string> = {}
    for (const m of list) {
      if (typeof m.userId !== 'string' || !wanted.has(m.userId)) continue
      const name = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : typeof m.email === 'string' ? m.email.split('@')[0] : ''
      if (name) names[m.userId] = name
    }
    return names
  }

  async function request(companyId: string, approvalId: string, suffix: '' | '/approve' | '/send-back' | '/withdraw' | '/same-as', body?: unknown): Promise<ApprovalResult> {
    if (!COMPANY.test(companyId) || !APPROVAL.test(approvalId)) return { success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }
    const r = await call(companyId, `/approvals/${approvalId}${suffix}`, suffix === '' ? 'GET' : 'POST', body)
    if (!r) {
      // An approve whose answer was lost is not known to have failed: the card reads the request again.
      log.warn('[approvals] the server could not be reached', { op: logLabel(suffix || 'get') })
      return { success: false, offline: true, code: null, error: APPROVALS_OFFLINE_TEXT }
    }
    const data = r.json?.data as { approval?: ApprovalView; meeting?: unknown } | undefined
    if (r.status >= 200 && r.status < 300 && data?.approval) {
      const meeting = data.meeting === 'linked' || data.meeting === 'not-linked' || data.meeting === 'not-asked' ? data.meeting : undefined
      const okWaiver = suffix === '/approve' ? askOf((data as { okWaiver?: unknown }).okWaiver) : null
      return { success: true, approval: data.approval, names: await namesFor(companyId, data.approval), ...(meeting ? { meeting } : {}), ...(okWaiver ? { okWaiver } : {}) }
    }
    const code = typeof r.json?.code === 'string' ? r.json.code : null
    log.warn('[approvals] answered', { op: logLabel(suffix || 'get'), status: r.status, code: logAnswerCode(code) })
    const approval = r.json?.approval && typeof r.json.approval === 'object' ? r.json.approval as ApprovalView : undefined
    return {
      success: false, offline: r.status >= 500, code,
      error: typeof r.json?.error === 'string' && r.status < 500 ? r.json.error : `サーバーでエラーが起きました（HTTP ${r.status}）。`,
      ...(approval ? { approval, names: await namesFor(companyId, approval) } : {}),
    }
  }

  /** A press on 「OK を省く」's card or list: its answer, or why not in the server's words. */
  async function waiverPress(companyId: string, path: string, body?: unknown): Promise<OkWaiverActResult> {
    if (!COMPANY.test(companyId)) return { success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }
    const r = await call(companyId, path, 'POST', body)
    if (!r) {
      log.warn('[approvals] the server could not be reached', { op: logLabel('ok-waiver') })
      return { success: false, offline: true, code: null, error: APPROVALS_OFFLINE_TEXT }
    }
    if (r.status >= 200 && r.status < 300) return { success: true }
    const code = typeof r.json?.code === 'string' ? r.json.code : null
    log.warn('[approvals] answered', { op: logLabel('ok-waiver'), status: r.status, code: logAnswerCode(code) })
    return { success: false, offline: r.status >= 500, code, error: typeof r.json?.error === 'string' && r.status < 500 ? r.json.error : `サーバーでエラーが起きました（HTTP ${r.status}）。` }
  }

  return {
    okWaivers: async (companyId: string): Promise<OkWaiverListResult> => {
      if (!COMPANY.test(companyId)) return { success: false, offline: false, error: '入力が正しくありません。' }
      const r = await call(companyId, '/ok-waivers', 'GET')
      const list = r && r.status === 200 ? listOf(r.json?.data) : null
      if (!list) {
        log.warn('[approvals] ok waivers not read', { status: r?.status ?? 0 })
        return { success: false, offline: !r || r.status >= 500, error: APPROVALS_OFFLINE_TEXT }
      }
      return { success: true, list, names: await namesOf(companyId, list.waivers.map(w => w.grantedBy)) }
    },
    grantOkWaiver: (companyId: string, input: OkWaiverGrantInput) =>
      isGrant(input) ? waiverPress(companyId, '/ok-waivers', { type: input.type, rule: input.rule, range: input.range, perDay: input.perDay, how: input.how })
        : Promise.resolve<OkWaiverActResult>({ success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }),
    declineOkWaiver: (companyId: string, type: string, rule: string) =>
      typeof type === 'string' && typeof rule === 'string' ? waiverPress(companyId, '/ok-waivers/decline', { type, rule })
        : Promise.resolve<OkWaiverActResult>({ success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }),
    endOkWaiver: (companyId: string, waiverId: string) =>
      typeof waiverId === 'string' && WAIVER.test(waiverId) ? waiverPress(companyId, `/ok-waiver-ends/${waiverId}`)
        : Promise.resolve<OkWaiverActResult>({ success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }),
    stopAllOkWaivers: (companyId: string) => waiverPress(companyId, '/ok-waivers/stop-all'),
    get: (companyId: string, approvalId: string) => request(companyId, approvalId, ''),
    /** `join`: the digest of what the card said it joins (`ApprovalView.join`); null: nothing was said, nothing is joined. */
    approve: (companyId: string, approvalId: string, hash: string, reason: string, join: string | null) => {
      if (typeof hash !== 'string' || !HASH.test(hash) || typeof reason !== 'string' || (join !== null && (typeof join !== 'string' || !HASH.test(join)))) {
        return Promise.resolve<ApprovalResult>({ success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' })
      }
      return request(companyId, approvalId, '/approve', { hash, reason, ...(join !== null ? { join } : {}) })
    },
    sendBack: (companyId: string, approvalId: string, reason: string) =>
      typeof reason === 'string'
        ? request(companyId, approvalId, '/send-back', { reason })
        : Promise.resolve<ApprovalResult>({ success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }),
    withdraw: (companyId: string, approvalId: string) => request(companyId, approvalId, '/withdraw'),
    sameAs: (companyId: string, approvalId: string, recordId: string, linkMeeting: boolean) =>
      typeof recordId === 'string' && RECORD_ID_RE.test(recordId) && typeof linkMeeting === 'boolean'
        ? request(companyId, approvalId, '/same-as', { recordId, linkMeeting })
        : Promise.resolve<ApprovalResult>({ success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }),
  }
}

export function registerApprovalsIpc(ipc: IpcRegistrar, deps: ApprovalsDeps) {
  const api = createApprovalsApi(deps)
  ipc.handle('approvals:get', (_event, companyId, approvalId) => api.get(companyId, approvalId))
  ipc.handle('approvals:approve', (_event, companyId, approvalId, hash, reason, join) => api.approve(companyId, approvalId, hash, reason, join))
  ipc.handle('approvals:sendBack', (_event, companyId, approvalId, reason) => api.sendBack(companyId, approvalId, reason))
  ipc.handle('approvals:withdraw', (_event, companyId, approvalId) => api.withdraw(companyId, approvalId))
  ipc.handle('approvals:sameAs', (_event, companyId, approvalId, recordId, linkMeeting) => api.sameAs(companyId, approvalId, recordId, linkMeeting))
  ipc.handle('okWaivers:list', (_event, companyId) => api.okWaivers(companyId))
  ipc.handle('okWaivers:grant', (_event, companyId, input) => api.grantOkWaiver(companyId, input))
  ipc.handle('okWaivers:decline', (_event, companyId, type, rule) => api.declineOkWaiver(companyId, type, rule))
  ipc.handle('okWaivers:end', (_event, companyId, waiverId) => api.endOkWaiver(companyId, waiverId))
  ipc.handle('okWaivers:stopAll', (_event, companyId) => api.stopAllOkWaivers(companyId))
}
