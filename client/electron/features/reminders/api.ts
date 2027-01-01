// The server's doors of 任せた催促 the member's own screen uses (server/src/routes/entrusted-reminders.ts), with their session.
// Looking at the site and answering what was seen is another door (features/browser/reminder-looks.ts). Nothing is sent from here.
import { isCalendarDate } from '../../../../shared/core/business-days'
import type { RecordDetail, RecordTypeView } from '../../../../shared/types/records'
import type { Preview, ReminderPlan, ReminderView } from './plan'

/** `code` null: no answer came, so whether it was done is not known. */
export type Answered<T> = { ok: true; value: T } | { ok: false; code: string | null; say: string | null }
const NO_ANSWER = { ok: false as const, code: null, say: null }

export interface RemindersHttp {
  preview(companyId: string, plan: ReminderPlan): Promise<Answered<Preview>>
  entrust(companyId: string, press: { plan: ReminderPlan; shownHash: string; pressId: string }): Promise<Answered<ReminderView>>
  /** `[]` also from a server that has none. */
  list(companyId: string): Promise<Answered<ReminderView[]>>
  subject(companyId: string, id: string, subject: string): Promise<Answered<ReminderView>>
  stop(companyId: string, id: string): Promise<Answered<ReminderView>>
  record(companyId: string, recordId: string): Promise<RecordDetail['record'] | null>
  /** An ordinary やること, made by the member's own press. */
  createTask(companyId: string, input: { type: 'task'; title: string; personal: true; fields: { assignee: string } }): Promise<Answered<unknown>>
  types(companyId: string): Promise<RecordTypeView[] | null>
  members(companyId: string): Promise<Array<{ id: string; name: string }> | null>
  holidays(companyId: string): Promise<string[]>
}

export function createRemindersHttp(deps: { baseUrl: () => string; cookies: () => string[]; fetch?: typeof fetch; timeoutMs?: number }): RemindersHttp {
  const enc = encodeURIComponent
  async function call<T>(companyId: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answered<T>> {
    const base = deps.baseUrl().replace(/\/+$/, ''), cookies = deps.cookies()
    if (!base || cookies.length === 0) return NO_ANSWER
    try {
      const res = await (deps.fetch ?? fetch)(`${base}/api/companies/${enc(companyId)}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      const json = await res.json().catch(() => null) as { data?: unknown; error?: unknown; code?: unknown } | null
      if (res.ok && json?.data !== undefined) return { ok: true, value: json.data as T }
      return { ok: false, code: typeof json?.code === 'string' ? json.code : `HTTP_${res.status}`, say: typeof json?.error === 'string' ? json.error : null }
    } catch { return NO_ANSWER }
  }
  return {
    preview: (companyId, plan) => call(companyId, 'POST', '/entrusted-reminders-preview', plan),
    entrust: (companyId, press) => call(companyId, 'POST', '/entrusted-reminders', press),
    async list(companyId) {
      const a = await call<{ reminders: ReminderView[] }>(companyId, 'GET', '/entrusted-reminders')
      if (a.ok) return Array.isArray(a.value.reminders) ? { ok: true, value: a.value.reminders } : NO_ANSWER
      return a.code === 'HTTP_404' || a.code === 'NOT_FOUND' ? { ok: true, value: [] } : a
    },
    subject: (companyId, id, subject) => call(companyId, 'POST', `/entrusted-reminders/${enc(id)}/subject`, { subject }),
    stop: (companyId, id) => call(companyId, 'POST', `/entrusted-reminders/${enc(id)}/stop`),
    createTask: (companyId, input) => call(companyId, 'POST', '/records/item', input),
    async record(companyId, recordId) {
      const a = await call<RecordDetail>(companyId, 'GET', `/records/item/${enc(recordId)}`)
      return a.ok ? a.value.record : null
    },
    async types(companyId) {
      const a = await call<{ types: RecordTypeView[] }>(companyId, 'GET', '/records/types')
      return a.ok ? a.value.types : null
    },
    async members(companyId) {
      const a = await call<Array<{ userId?: unknown; name?: unknown }>>(companyId, 'GET', '/members')
      if (!a.ok || !Array.isArray(a.value)) return null
      return a.value.flatMap(m => (typeof m.userId === 'string' && typeof m.name === 'string' && m.name.trim() !== '' ? [{ id: m.userId, name: m.name.trim() }] : []))
    },
    async holidays(companyId) {
      const a = await call<{ settings?: { companyHolidays?: Array<{ date?: unknown }> } }>(companyId, 'GET', '/task-settings')
      const list = a.ok ? a.value.settings?.companyHolidays : null
      return Array.isArray(list) ? list.map(h => h?.date).filter((d): d is string => isCalendarDate(d)) : []
    },
  }
}
