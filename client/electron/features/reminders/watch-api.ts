// The server's doors of 見守り (server/src/routes/site-watches.ts), with the member's session; the AI's tokens open none.
import type { SiteWatchPlan, WatchSeen } from '../../../../shared/core/site-watches'
import type { Answered } from './api'

/** The server's view, as far as this app reads it. */
export interface WatchView {
  id: string; recordId: string; title: string | null; until: string | null; site: string | null; keys: string[] | null; due: string | null
  checkedAt: string | null; state: 'done' | 'not_yet' | 'unsure' | null; nextAt: string | null; endedAt: string | null; endReason: string | null
}

export interface WatchHttp {
  /** `code` 'NOT_THERE': the server has no such door. */
  list(companyId: string): Promise<Answered<WatchView[]>>
  register(companyId: string, press: { pressId: string; plan: SiteWatchPlan }): Promise<Answered<WatchView>>
  stop(companyId: string, id: string): Promise<Answered<WatchView>>
  begin(companyId: string, id: string): Promise<string | null>
  answer(companyId: string, id: string, lookId: string, seen: WatchSeen): Promise<boolean>
}

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
/** One view read; one of a shape this app does not know is left out (it is then neither shown nor looked at). */
export function watchViewOf(v: unknown): WatchView | null {
  const w = (v ?? {}) as Record<string, unknown>
  if (w.kind !== 'watch' || typeof w.id !== 'string' || typeof w.recordId !== 'string') return null
  return {
    id: w.id, recordId: w.recordId, title: text(w.title), until: text(w.until), site: text(w.site),
    keys: Array.isArray(w.keys) && w.keys.every(k => typeof k === 'string') ? w.keys as string[] : null,
    due: text(w.due), checkedAt: text(w.checkedAt), state: w.state === 'done' || w.state === 'not_yet' || w.state === 'unsure' ? w.state : null,
    nextAt: text(w.nextAt), endedAt: text(w.endedAt), endReason: text(w.endReason),
  }
}

export function createWatchHttp(deps: { baseUrl: () => string; cookies: () => string[]; fetch?: typeof fetch }): WatchHttp {
  const enc = encodeURIComponent
  async function call<T>(companyId: string, method: 'GET' | 'POST', path: string, read: (data: unknown) => T | null, body?: unknown): Promise<Answered<T>> {
    const none = { ok: false as const, code: null, say: null }
    const base = deps.baseUrl().replace(/\/+$/, ''), cookies = deps.cookies()
    if (!base || cookies.length === 0) return none
    try {
      const res = await (deps.fetch ?? fetch)(`${base}/api/companies/${enc(companyId)}/site-watches${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      const json = await res.json().catch(() => null) as { data?: unknown; code?: unknown; error?: unknown } | null
      if (res.ok) { const value = read(json?.data); return value === null ? none : { ok: true, value } }
      const code = text(json?.code)
      // A door the server does not have answers 404 with no code of its own; ours always say `WATCH_…`.
      if (res.status === 404 && (code === null || code === 'NOT_FOUND')) return { ok: false, code: 'NOT_THERE', say: null }
      return { ok: false, code, say: code ? text(json?.error) : null }
    } catch { return none }
  }
  return {
    list: companyId => call(companyId, 'GET', '', d => {
      const all = (d as { watches?: unknown } | null)?.watches
      return Array.isArray(all) ? all.flatMap(w => watchViewOf(w) ?? []) : null
    }),
    register: (companyId, press) => call(companyId, 'POST', '', watchViewOf, press),
    stop: (companyId, id) => call(companyId, 'POST', `/${enc(id)}/stop`, watchViewOf),
    async begin(companyId, id) {
      const a = await call(companyId, 'POST', `/${enc(id)}/looks`, d => text((d as { lookId?: unknown } | null)?.lookId))
      return a.ok ? a.value : null
    },
    answer: async (companyId, id, lookId, seen) => (await call(companyId, 'POST', `/${enc(id)}/looks/${enc(lookId)}/answer`, d => d ?? null, seen)).ok,
  }
}
