// 見られる人 for the lists (records.md "Who can see it"), read with the member's **session**:
//   viewers:get     { records?, files? } → the phrase per record id / company path the member can see
//   viewers:canOpen (company path, member ids) → which of them could open that file (とまり design N19, piece U5:
//                   「人に見てもらう」 offers only them); the server answers nobody for a file the member does not read
// The server answers only what the member may read; nothing is added here.

import { VIEWERS_LIMITS } from '../../../../shared/core/viewers'
import type { CanOpenAnswer, ViewersAnswer } from '../../../../shared/types/viewers'
import { fileLinkPath } from '../../../../shared/core/records'
import { VIEWERS_OFFLINE_TEXT, type CanOpenResult, type ViewersResult } from '../../../shared/viewers'
import type { IpcRegistrar } from '../../ipc/registrar'
import { safeLog, logLabel, type SafeLog, logAnswerCode } from '../../app-log'

export interface ViewersDeps {
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  timeoutMs?: number
}

/** Ids that go into the server URL: no separators, dots or encoded characters. */
const ID = /^[A-Za-z0-9_-]{1,100}$/
const BAD_INPUT: Extract<ViewersResult, { success: false }> = { success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }

const list = (v: unknown, max: number): string[] | null => {
  if (v === undefined) return []
  return Array.isArray(v) && v.length <= max && v.every(x => typeof x === 'string' && x.length > 0 && x.length <= 1000) ? v as string[] : null
}

export function createViewersApi(deps: ViewersDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog

  /** One POST with the session: the answer's `data`, or the failure the screens show. */
  async function post<T>(what: 'get' | 'canOpen', companyId: string, route: string, body: unknown): Promise<{ success: true; data: T } | { success: false; offline: boolean; code: string | null; error: string }> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    let r: { status: number; json: Record<string, unknown> | null } | null = null
    if (base && cookies.length > 0) {
      try {
        const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/${route}`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
          headers: { Cookie: cookies.join('; '), 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        r = { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null }
      } catch {
        r = null
      }
    }
    if (r && r.status === 200 && r.json?.data && typeof r.json.data === 'object') return { success: true, data: r.json.data as T }
    if (!r) {
      log.warn('[viewers] the server could not be reached', { op: logLabel(what) })
      return { success: false, offline: true, code: null, error: VIEWERS_OFFLINE_TEXT }
    }
    const code = typeof r.json?.code === 'string' ? r.json.code : null
    log.warn('[viewers] answered', { op: logLabel(what), status: r.status, code: logAnswerCode(code) })
    return {
      success: false, offline: r.status >= 500, code,
      error: typeof r.json?.error === 'string' && r.status < 500 ? r.json.error : `サーバーでエラーが起きました（HTTP ${r.status}）。`,
    }
  }

  return {
    async get(companyId: unknown, query: unknown): Promise<ViewersResult> {
      if (typeof companyId !== 'string' || !ID.test(companyId) || !query || typeof query !== 'object') return BAD_INPUT
      const records = list((query as { records?: unknown }).records, VIEWERS_LIMITS.records)
      const files = list((query as { files?: unknown }).files, VIEWERS_LIMITS.files)
      if (!records || !files) return BAD_INPUT
      if (records.length === 0 && files.length === 0) return { success: true, answer: { records: {}, files: {} } }
      const r = await post<ViewersAnswer>('get', companyId, 'viewers', { records, files })
      return r.success ? { success: true, answer: r.data } : r
    },

    /** Which of these members could open a file of the company folder (ids only; the server decides). */
    async canOpen(companyId: unknown, companyPath: unknown, userIds: unknown): Promise<CanOpenResult> {
      if (typeof companyId !== 'string' || !ID.test(companyId) || typeof companyPath !== 'string' || fileLinkPath(companyPath) === null) return BAD_INPUT
      const ids = list(userIds, VIEWERS_LIMITS.people)
      if (!ids || !ids.every(id => ID.test(id))) return BAD_INPUT
      const r = await post<CanOpenAnswer>('canOpen', companyId, 'viewers/can-open', { path: companyPath, userIds: ids })
      if (!r.success) return r
      const d = r.data
      // Strict: only ids that were asked, and a boolean — anything else is not believed (nobody, not linkable).
      const canOpen = Array.isArray(d.canOpen) ? d.canOpen.filter((x): x is string => typeof x === 'string' && ids.includes(x)) : []
      return { success: true, canOpen, linkable: d.linkable === true }
    },
  }
}

export function registerViewersIpc(ipc: IpcRegistrar, deps: ViewersDeps) {
  const api = createViewersApi(deps)
  ipc.handle('viewers:get', (_event, companyId, query) => api.get(companyId, query))
  ipc.handle('viewers:canOpen', (_event, companyId, companyPath, userIds) => api.canOpen(companyId, companyPath, userIds))
}
