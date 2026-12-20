// 「任せた仕事」 (shared/core/works.ts): the 「任せる案」 card's ［任せる］ with the member's **session** — never the AI's record token,
// and no chat-server route or AI tool reaches this handler: the work is made by the member's own press, as an approval is.
//   works:create   the card as shown and the place chosen → `POST /me/works` with `confirm: true` (handed over at once)
import { parseWorkInput } from '../../../../shared/core/works'
import { WORKS_OFFLINE_TEXT, type WorkCreateResult } from '../../../shared/work-proposals'
import type { IpcRegistrar } from '../../ipc/registrar'
import { safeLog, logAnswerCode, type SafeLog } from '../../app-log'

export interface WorksDeps {
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  timeoutMs?: number
}

const COMPANY_ID = /^[A-Za-z0-9_-]{1,100}$/
const BAD_INPUT: WorkCreateResult = { success: false, offline: false, code: 'BAD_WORK', error: '任せる内容に正しくないところがあります。AI にもう一度頼んでください。' }
const OFFLINE: WorkCreateResult = { success: false, offline: true, code: null, error: WORKS_OFFLINE_TEXT }

export function createWorksApi(deps: WorksDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  return {
    /** The card's ［任せる］: checked here for shape first (nothing else is sent); the server decides the rest. */
    async create(companyId: unknown, input: unknown): Promise<WorkCreateResult> {
      const parsed = parseWorkInput(input)
      if (typeof companyId !== 'string' || !COMPANY_ID.test(companyId) || !parsed.ok || parsed.input.source !== 'chat' || !parsed.confirm || parsed.input.ref === null) return BAD_INPUT
      const base = deps.baseUrl().replace(/\/+$/, '')
      const cookies = deps.cookies()
      if (!base || cookies.length === 0) return OFFLINE
      let status: number
      let json: Record<string, unknown> | null
      try {
        const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/me/works`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
          headers: { Cookie: cookies.join('; '), 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...parsed.input, confirm: true }),
        })
        status = res.status
        json = (await res.json().catch(() => null)) as Record<string, unknown> | null
      } catch {
        log.warn('[works] the server could not be reached')
        return OFFLINE
      }
      const data = json?.data as { id?: unknown; state?: unknown; line?: unknown } | undefined
      if (status === 201 && data && typeof data.id === 'string' && typeof data.state === 'string' && typeof data.line === 'string') {
        return { success: true, work: { id: data.id, state: data.state, line: data.line } }
      }
      const code = typeof json?.code === 'string' && /^[A-Z_]{1,60}$/.test(json.code) ? json.code : null
      log.warn('[works] answered', { status, code: logAnswerCode(code) })
      // A server before 任せた仕事: said as such, never as an error code.
      if (status === 404 && code === null) return { success: false, offline: false, code: 'WORKS_NOT_SUPPORTED', error: 'この会社のサーバーでは、まだ仕事を任せられません（サーバーの更新が必要です）。' }
      if (status >= 500) return { success: false, offline: true, code, error: WORKS_OFFLINE_TEXT }
      // The server's own refusal is plain Japanese already (its words, never a value the card sent).
      const error = typeof json?.error === 'string' && json.error.length <= 300 ? json.error : '任せられませんでした。'
      return { success: false, offline: false, code, error }
    },
  }
}

export function registerWorksIpc(ipc: IpcRegistrar, deps: WorksDeps) {
  const api = createWorksApi(deps)
  ipc.handle('works:create', (_event, companyId, input) => api.create(companyId, input))
}
