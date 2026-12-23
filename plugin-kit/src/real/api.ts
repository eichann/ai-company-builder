import { OK_REASONS_APP_VERSION } from '../contract'

/** One person's way into the test company's server: their session, as the app and the admin console send it. */

export interface Answer {
  status: number
  /** The body's `data` when the server wraps it, else the body. */
  data: any // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The whole body (refusals carry `error`, `code`). */
  body: any // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface Session { cookie: string; token: string; userId: string }

/**
 * What an approve sends as the app's version: the server takes an `ok_by` OK only from an app whose card shows why it
 * is asked (`OK_REASONS_APP_VERSION`), and the kit approves as that app does.
 */
export const APPROVING_APP = { 'X-ACB-Client-Version': OK_REASONS_APP_VERSION }

export function client(base: string, session: Session | null) {
  return async function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
    const res = await fetch(base + path, {
      method,
      headers: {
        origin: base,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(session ? { cookie: session.cookie } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let json: unknown = null
    try { json = text ? JSON.parse(text) : null } catch { json = text }
    const data = json && typeof json === 'object' && 'data' in (json as object) ? (json as { data: unknown }).data : json
    return { status: res.status, data, body: json }
  }
}
export type Req = ReturnType<typeof client>

/** Sign up or in by e-mail; the session comes back as cookies. */
export async function signIn(base: string, kind: 'sign-up' | 'sign-in', body: Record<string, string>, headers: Record<string, string> = {}): Promise<Session> {
  const res = await fetch(`${base}/api/auth/${kind}/email`, {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => null) as { token?: string; user?: { id?: string } } | null
  if (!res.ok || !json?.user?.id) throw new Error(`${kind} ${body.email}: HTTP ${res.status}`)
  return { cookie: res.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), token: json.token ?? '', userId: json.user.id }
}

export function must(r: Answer, what: string): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (r.status >= 400) throw new Error(`${what}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`)
  return r.data
}
