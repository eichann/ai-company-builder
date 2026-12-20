/**
 * The phone page (design 2026-12-19 §3.3): a small page the ACB server serves at `/m/`, for the member's own browser session
 * — ask for a task in plain words (a 任せた仕事 draft they then confirm), see their works' state as the plain one-liners,
 * stop one, and approve or send back the approval cards that are theirs to decide. Same permissions as the app: every read
 * and press is the server's session route, checked again each time.
 *
 * - `/m/` (+ `phone.js`, `phone.css`): three fixed files, nothing else. Without a session a browser opening the page goes
 *   to the sign-in page (`/login?redirect=/m/`); anything else is 401. The page runs only its own script and loads nothing
 *   from elsewhere (CSP), is never framed and sends no referrer.
 * - `/api/companies/:companyId/phone/ops/:name`: the phone's entrance to the business operations' one door
 *   (services/operations/door.ts `phone`; tests/unit/door-paths.test.ts). Session only: a record token or a run token is no
 *   session (401) — the AI never reaches it.
 * - Approvals are not an operation here: the page presses the same session routes as the app (`routes/approvals.ts`),
 *   because approving is the member's own act, never the AI's.
 */
import { readFile } from 'fs/promises'
import { join } from 'path'
import { fileURLToPath } from 'url'
import { Hono, type Context } from 'hono'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody, signedInElse } from './guards'

export const PHONE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

const SAFE_HEADERS = {
  'Content-Security-Policy': PHONE_CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

/** The page's three files, by the name served (nothing else is answered). */
const FILES: Record<string, { file: string; type: string }> = {
  '': { file: 'index.html', type: 'text/html; charset=utf-8' },
  'phone.js': { file: 'phone.js', type: 'text/javascript; charset=utf-8' },
  'phone.css': { file: 'phone.css', type: 'text/css; charset=utf-8' },
}
const DIR = fileURLToPath(new URL('../phone/', import.meta.url))

function safeHeaders(c: Context) {
  for (const [name, value] of Object.entries(SAFE_HEADERS)) c.header(name, value)
  c.header('Cache-Control', 'no-store')
}

function signedOut(c: Context) {
  safeHeaders(c)
  c.header('Vary', 'Accept')
  if ((c.req.header('Accept') ?? '').includes('text/html')) return c.redirect(`/login?redirect=${encodeURIComponent('/m/')}`, 302)
  return c.text('Unauthorized', 401)
}

export const phonePageRoute = new Hono()

// `/m` and `/m/` are the page (the console in front may drop the trailing slash); the page names its files absolutely.
const page = async (c: Context) => {
  // What follows `/m/` ('' for `/m` and `/m/`): only the three names of FILES are answered.
  const name = c.req.path === '/m' ? '' : c.req.path.startsWith('/m/') ? c.req.path.slice(3) : null
  const entry = name !== null && Object.hasOwn(FILES, name) ? FILES[name] : undefined
  safeHeaders(c)
  if (!entry) return c.text('Not found', 404)
  let bytes: Buffer
  try { bytes = await readFile(join(DIR, entry.file)) } catch { return c.text('Not found', 404) }
  c.header('Content-Type', entry.type)
  return c.body(new Uint8Array(bytes), 200)
}
phonePageRoute.get('/', signedInElse(signedOut), page)
phonePageRoute.get('/*', signedInElse(signedOut), page)

export const phoneOpsRoute = new Hono()
const { operationsDoor } = services

phoneOpsRoute.post('/phone/ops/:name', companyMember, serviceBody, async (c) => {
  const result = await operationsDoor.phone(c.var.member, { op: c.req.param('name'), args: c.var.body })
  if (!result.ok) return refusal(c, result)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: result.value.value }, result.value.status)
})
