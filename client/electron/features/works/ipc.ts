// 「任せた仕事」 (shared/core/works.ts): the 「任せる案」 card's ［任せる］ with the member's **session** — never the AI's record token,
// and no chat-server route or AI tool reaches this handler: the work is made by the member's own press, as an approval is.
//   works:start    what the card may offer now, and the work it already made → `GET /me/work-start`
//   works:create   the card as shown and the place it said → `POST /me/works` with `confirm: true` (handed over at once)
//   works:withdraw ［やめる］ after a lost answer: the same press id as a draft, then dropped → the work it made, or none for good
//   works:act      ［止める］ / ［クラウドで始める］ on that work → `POST /me/works/:id/stop` | `/confirm`
import { WORK_KINDS, WORK_PLACES, isWorkId, parseWorkInput } from '../../../../shared/core/works'
import { WORKS_NOT_READ_TEXT, WORKS_OFFLINE_TEXT, WORK_ACTS, type WorkBrief, type WorkCreateResult, type WorkStartResult, type WorkWithdrawResult } from '../../../shared/work-proposals'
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

const NOT_READ = (code: string | null = null): WorkCreateResult => ({ success: false, offline: true, code, error: WORKS_NOT_READ_TEXT })
const NOT_SUPPORTED_TEXT = 'この会社のサーバーでは、まだ仕事を任せられません（サーバーの更新が必要です）。'
/** The refusals of a hand-over (services/works): said only after no work of the press id was found. */
const NONE_MADE = new Set(['WORK_CANNOT_START', 'WORK_PLACE', 'WORK_CHECKER', 'WORK_CHECKER_PLACE', 'WORK_LIMIT'])
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The server's work, checked (null: not one). A button the server does not name is not there (a server before it). */
function workOf(v: unknown): WorkBrief | null {
  if (!isObject(v) || !isWorkId(v.id) || typeof v.state !== 'string' || typeof v.line !== 'string' || !Number.isInteger(v.version)) return null
  const can = isObject(v.can) ? v.can : {}
  return { id: v.id, state: v.state, line: v.line, version: v.version as number, can: { stop: can.stop === true, toCloud: can.toCloud === true } }
}

export function createWorksApi(deps: WorksDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  /** One call with the member's session; null: no answer came (or no session). */
  async function call(companyId: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; data: unknown; code: string | null; error: string | null } | null> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/me/${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
        headers: { Cookie: cookies.join('; '), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const json = (await res.json().catch(() => null)) as unknown
      const j = isObject(json) ? json : {}
      const code = typeof j.code === 'string' && /^[A-Z_]{1,60}$/.test(j.code) ? j.code : null
      if (!res.ok) log.warn('[works] answered', { status: res.status, code: logAnswerCode(code) })
      // The server's own refusal is plain Japanese already (its words, never a value the card sent).
      return { status: res.status, data: j.data, code, error: typeof j.error === 'string' && j.error.length <= 300 ? j.error : null }
    } catch {
      log.warn('[works] the server could not be reached')
      return null
    }
  }
  /** The card's press as sent from here, checked for shape (null: not one). */
  const pressOf = (companyId: unknown, input: unknown) => {
    const parsed = parseWorkInput(input)
    return typeof companyId !== 'string' || !COMPANY_ID.test(companyId) || !parsed.ok || parsed.input.source !== 'chat' || !parsed.confirm || parsed.input.ref === null ? null : { companyId, input: parsed.input }
  }
  return {
    /** The card's ［任せる］: checked here for shape first (nothing else is sent); the server decides the rest. */
    async create(companyId: unknown, input: unknown): Promise<WorkCreateResult> {
      const press = pressOf(companyId, input)
      if (!press) return BAD_INPUT
      let r = await call(press.companyId, 'POST', 'works', { ...press.input, confirm: true })
      let work = r?.status === 201 ? workOf(r.data) : null
      // A draft a ［やめる］ left half way (its drop never arrived), and now ［任せる］: handed over as it is.
      if (work?.state === 'draft') {
        r = await call(press.companyId, 'POST', `works/${work.id}/confirm`, { version: work.version, place: press.input.place })
        work = r?.status === 200 ? workOf(r.data) : null
      }
      if (r === null) return OFFLINE
      if (work) return { success: true, work }
      // A server before 任せた仕事: said as such, never as an error code.
      if (r.status === 404 && r.code === null) return { success: false, offline: false, code: 'WORKS_NOT_SUPPORTED', error: NOT_SUPPORTED_TEXT }
      // An answer that does not say (a failure, a success that cannot be read): whether it was handed is not known.
      if (r.status >= 500 || r.status < 300) return { success: false, offline: true, code: r.code, error: WORKS_OFFLINE_TEXT }
      return { success: false, offline: false, code: r.code, error: r.error ?? '任せられませんでした。' }
    },

    /**
     * ［やめる］ when it is not known whether the press arrived. The same press id is sent as a draft: the server answers the work
     * that press made, or keeps the id on a draft which is then dropped — so the press, arriving late, finds it and makes nothing.
     */
    async withdraw(companyId: unknown, input: unknown): Promise<WorkWithdrawResult> {
      const press = pressOf(companyId, input)
      if (!press) return { success: false }
      const r = await call(press.companyId, 'POST', 'works', { ...press.input, confirm: false })
      // Refused in the works' own words: the server looked for the press id first, so there is none.
      if (r !== null && r.status < 500 && r.code !== null && NONE_MADE.has(r.code)) return { success: true, work: null }
      let work = r?.status === 201 ? workOf(r.data) : null
      if (work?.state === 'draft') {
        const dropped = await call(press.companyId, 'POST', `works/${work.id}/drop`, { version: work.version })
        work = dropped?.status === 200 ? workOf(dropped.data) : null
      }
      if (!work) return { success: false }
      return { success: true, work: work.state === 'dropped' ? null : work }
    },

    /** What the card may offer now, and the work it already made (nothing is made or changed). */
    async start(companyId: unknown, kind: unknown, ref: unknown): Promise<WorkStartResult> {
      if (typeof companyId !== 'string' || !COMPANY_ID.test(companyId) || !(WORK_KINDS as readonly unknown[]).includes(kind) || typeof ref !== 'string') return { success: false, error: WORKS_NOT_READ_TEXT }
      const r = await call(companyId, 'GET', `work-start?kind=${kind as string}&ref=${encodeURIComponent(ref)}`)
      // A server before this answer: it may still keep works nothing starts, so nothing is offered there.
      if (r?.status === 404) return { success: false, error: NOT_SUPPORTED_TEXT }
      if (r?.status !== 200 || !isObject(r.data) || !Array.isArray(r.data.places) || typeof r.data.text !== 'string') return { success: false, error: WORKS_NOT_READ_TEXT }
      const work = r.data.work === null ? null : workOf(r.data.work)
      if (r.data.work !== null && work === null) return { success: false, error: WORKS_NOT_READ_TEXT }
      return { success: true, places: WORK_PLACES.filter(p => (r.data as { places: unknown[] }).places.includes(p)), text: r.data.text, work }
    },

    /** The member's own ［止める］ / ［クラウドで始める］ on the work the card made. */
    async act(companyId: unknown, workId: unknown, act: unknown, version: unknown): Promise<WorkCreateResult> {
      if (typeof companyId !== 'string' || !COMPANY_ID.test(companyId) || !isWorkId(workId) || !(WORK_ACTS as readonly unknown[]).includes(act) || !Number.isInteger(version)) return BAD_INPUT
      const r = act === 'stop' ? await call(companyId, 'POST', `works/${workId}/stop`) : await call(companyId, 'POST', `works/${workId}/confirm`, { version, place: 'cloud' })
      const work = r?.status === 200 ? workOf(r.data) : null
      if (work) return { success: true, work }
      if (r === null || r.status >= 500 || r.status < 300) return NOT_READ(r?.code ?? null)
      return { success: false, offline: false, code: r.code, error: r.error ?? 'うまくいきませんでした。' }
    },
  }
}

export function registerWorksIpc(ipc: IpcRegistrar, deps: WorksDeps) {
  const api = createWorksApi(deps)
  ipc.handle('works:create', (_event, companyId, input) => api.create(companyId, input))
  ipc.handle('works:start', (_event, companyId, kind, ref) => api.start(companyId, kind, ref))
  ipc.handle('works:withdraw', (_event, companyId, input) => api.withdraw(companyId, input))
  ipc.handle('works:act', (_event, companyId, workId, act, version) => api.act(companyId, workId, act, version))
}
