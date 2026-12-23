// 「クラウドで動かす」 (client/shared/cloud-runner.ts): the member's own subscription connected to their own cloud runner.
//   cloudRunner:status   GET  /me/cloud-runner           whether it is connected (never the login)
//   cloudRunner:connect  POST /me/cloud-runner/connect   the runner's one-time page, opened in the system browser here
//   cloudRunner:disconnect  DELETE /me/cloud-runner     the runner removes the login; done only once it said so
// The URL (its one-time pass) never reaches the renderer, which learns the result by asking cloudRunner:status. The session
// cookie stays here; the renderer gets the server's view or a sentence built from the status and codes only. Logged: the
// method and the status.
import {
  CLOUD_RUNNER_OFFLINE_TEXT, cloudRunnerErrorText, isCloudRunnerConnectUrl, readMyCloudRunner,
  CLOUD_RUNNER_DISCONNECT, type CloudRunnerConnectResult, type CloudRunnerDisconnectResult, type CloudRunnerStatusResult,
} from '../../../shared/cloud-runner'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { DesktopShell } from '../ports'
import { safeLog, logCode, type SafeLog } from '../../app-log'

export interface CloudRunnerDeps {
  baseUrl: () => string
  cookies: () => string[]
  shell: Pick<DesktopShell, 'openExternal'>
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  timeoutMs?: number
}

const COMPANY_ID = /^[A-Za-z0-9_-]{1,100}$/
const offline = { success: false, offline: true, error: CLOUD_RUNNER_OFFLINE_TEXT } as const
const invalid = { success: false, offline: false, error: '入力が正しくありません。' } as const

export function createCloudRunnerApi(deps: CloudRunnerDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog

  async function send(companyId: string, method: 'GET' | 'POST' | 'DELETE', rest: string): Promise<{ res: Response; json: unknown } | null> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/me/cloud-runner${rest}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000), headers: { Cookie: cookies.join('; ') },
      })
      return { res, json: await res.json().catch(() => null) }
    } catch {
      log.warn('[cloud-runner] the server could not be reached', { method: logCode(method) })
      return null
    }
  }

  return {
    async status(companyId: string): Promise<CloudRunnerStatusResult> {
      const r = await send(companyId, 'GET', '')
      if (!r) return offline
      const data = readMyCloudRunner((r.json as { data?: unknown } | null)?.data)
      if (r.res.ok && data) return { success: true, data }
      log.warn('[cloud-runner] status answered', { status: r.res.status })
      const unanswered = (r.json as { code?: unknown } | null)?.code === 'RUNNER_NOT_ANSWERED'
      return { success: false, offline: r.res.status >= 500 && r.res.status !== 503, error: cloudRunnerErrorText(r.res.status, r.json), ...(unanswered ? { unanswered } : {}) }
    },

    async disconnect(companyId: string): Promise<CloudRunnerDisconnectResult> {
      const r = await send(companyId, 'DELETE', '')
      if (!r) return offline
      const removed = (r.json as { data?: { removed?: unknown } } | null)?.data?.removed
      if (r.res.ok && typeof removed === 'boolean') return { success: true, removed }
      log.warn('[cloud-runner] disconnect answered', { status: r.res.status })
      return { success: false, offline: false, error: r.res.status === 404 ? CLOUD_RUNNER_DISCONNECT.serverOld : cloudRunnerErrorText(r.res.status, r.json) }
    },

    async connect(companyId: string): Promise<CloudRunnerConnectResult> {
      const r = await send(companyId, 'POST', '/connect')
      if (!r) return offline
      const url = (r.json as { data?: { url?: unknown } } | null)?.data?.url
      if (!r.res.ok || !isCloudRunnerConnectUrl(url)) {
        log.warn('[cloud-runner] connect answered', { status: r.res.status })
        return { success: false, offline: false, error: r.res.ok ? 'クラウドの画面を開けませんでした。' : cloudRunnerErrorText(r.res.status, r.json) }
      }
      try {
        await deps.shell.openExternal(url)
      } catch {
        log.warn('[cloud-runner] the browser could not be opened')
        return { success: false, offline: false, error: 'ブラウザを開けませんでした。' }
      }
      return { success: true }
    },
  }
}

export function registerCloudRunnerIpc(ipc: IpcRegistrar, deps: CloudRunnerDeps) {
  const api = createCloudRunnerApi(deps)
  const valid = (companyId: unknown): companyId is string => typeof companyId === 'string' && COMPANY_ID.test(companyId)
  ipc.handle('cloudRunner:status', async (_, companyId: unknown) => (valid(companyId) ? api.status(companyId) : invalid))
  ipc.handle('cloudRunner:disconnect', async (_, companyId: unknown) => (valid(companyId) ? api.disconnect(companyId) : invalid))
  ipc.handle('cloudRunner:connect', async (_, companyId: unknown) => (valid(companyId) ? api.connect(companyId) : invalid))
}
