// 「画面に出す物」 (shared/core/record-switches.ts; design 「左レールと記録のオンオフ」 §4): the member's own record switches, read
// and changed with the member's **session**.
//   recordSwitches:get   the member's switches (each with show / runs, the company's 最初の値)
//   recordSwitches:set   one switch to a value { switch, value }
// An older server has no such path (404 NOT_FOUND): `unsupported`, and the app shows everything.

import { isRecordSwitch, isRecordSwitchValue } from '../../../../shared/core/record-switches'
import type { MyRecordSwitches } from '../../../../shared/types/record-switches'
import { RECORD_SWITCHES_OFFLINE_TEXT, RECORD_SWITCHES_UNSUPPORTED_TEXT, type RecordSwitchesFailure, type RecordSwitchesResult } from '../../../shared/record-switches'
import type { IpcRegistrar } from '../../ipc/registrar'
import { safeLog, logLabel, type SafeLog, type Fixed, logAnswerCode } from '../../app-log'

export interface RecordSwitchesDeps {
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  timeoutMs?: number
}

/** Ids that go into the server URL: no separators, dots or encoded characters. */
const ID = /^[A-Za-z0-9_-]{1,100}$/
const BAD_INPUT: RecordSwitchesFailure = { success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }
const OFFLINE: RecordSwitchesFailure = { success: false, offline: true, code: null, error: RECORD_SWITCHES_OFFLINE_TEXT }

type Answer = { status: number; json: Record<string, unknown> | null }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * The server's answer as the screen reads it: each switch it names has a value that switch takes and boolean
 * `show` / `runs`. Anything else is not taken (a failure: the app shows everything, never hides by a misread value);
 * a switch an older or newer server leaves out or adds is fine.
 */
const isSwitches = (data: unknown): data is MyRecordSwitches => {
  if (!isObject(data) || !isObject(data.switches)) return false
  return Object.entries(data.switches).every(([which, state]) => !isRecordSwitch(which)
    || (isObject(state) && isRecordSwitchValue(which, state.value) && typeof state.show === 'boolean' && typeof state.runs === 'boolean'))
}

export function createRecordSwitchesApi(deps: RecordSwitchesDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog

  async function call(companyId: string, method: 'GET' | 'PUT', body?: unknown): Promise<Answer | null> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/me/record-switches`, {
        method, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null }
    } catch {
      return null
    }
  }

  function answer<W extends string>(what: Fixed<W>, r: Answer | null): RecordSwitchesResult {
    if (r && r.status === 200 && isSwitches(r.json?.data)) return { success: true, switches: r.json.data }
    if (!r) {
      log.warn('[record-switches] the server could not be reached', { op: logLabel(what) })
      return OFFLINE
    }
    const code = typeof r.json?.code === 'string' ? r.json.code : null
    log.warn('[record-switches] answered', { op: logLabel(what), status: r.status, code: logAnswerCode(code) })
    // An older server: the path is not there (its 404 for an unknown path).
    if (r.status === 404 && (code === 'NOT_FOUND' || code === null)) return { success: false, offline: false, code, error: RECORD_SWITCHES_UNSUPPORTED_TEXT, unsupported: true }
    return {
      success: false, offline: r.status >= 500, code,
      error: typeof r.json?.error === 'string' && r.status < 500 ? r.json.error : `サーバーでエラーが起きました（HTTP ${r.status}）。`,
    }
  }

  return {
    async get(companyId: unknown): Promise<RecordSwitchesResult> {
      if (typeof companyId !== 'string' || !ID.test(companyId)) return BAD_INPUT
      return answer('get', await call(companyId, 'GET'))
    },
    async set(companyId: unknown, which: unknown, value: unknown): Promise<RecordSwitchesResult> {
      if (typeof companyId !== 'string' || !ID.test(companyId) || !isRecordSwitch(which) || !isRecordSwitchValue(which, value)) return BAD_INPUT
      return answer('set', await call(companyId, 'PUT', { switch: which, value }))
    },
  }
}

export function registerRecordSwitchesIpc(ipc: IpcRegistrar, deps: RecordSwitchesDeps) {
  const api = createRecordSwitchesApi(deps)
  ipc.handle('recordSwitches:get', (_event, companyId) => api.get(companyId))
  ipc.handle('recordSwitches:set', (_event, companyId, which, value) => api.set(companyId, which, value))
}
