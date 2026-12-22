// Tells the server the 「外部の読み込み先」 a site's window refused (`POST /api/companies/:id/agent-browser/blocked-hosts`,
// server/src/routes/browser-blocked-hosts.ts) for an owner / admin to decide one by one. The member's session (cookies);
// the body is the core's report alone (the registered domain and each refused host with its kind: never a path, a query
// or anything the page showed). Once, no retry: the next refusal of a host in a later app run tells it again.
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import { parseBrowserBlockedReport, type BrowserBlockedReport } from '../../../../shared/core/browser-blocked-hosts'
import { safeLog, logAmount, logErrorKind, type SafeLog } from '../../app-log'

export interface BrowserBlockedHttpDeps {
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  timeoutMs?: number
  log?: Pick<SafeLog, 'warn'>
}

/** The report sender the controller is given (`reportBlocked`). Never throws; a failure is logged by its kind only. */
export function createBrowserBlockedHttp(deps: BrowserBlockedHttpDeps): (companyId: string, report: BrowserBlockedReport) => void {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  return (companyId, report) => {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    // The same rule as the server's, against the one domain it names (a registered domain is never another's part).
    if (!base || cookies.length === 0 || !BROWSER_COMPANY_ID_RE.test(companyId) || 'error' in parseBrowserBlockedReport(report, [report.site])) return
    void doFetch(`${base}/api/companies/${companyId}/agent-browser/blocked-hosts`, {
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Cookie: cookies.join('; ') },
      body: JSON.stringify({ site: report.site, found: report.found }),
      signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
    }).then(
      res => { if (!res.ok) log.warn('[browser] refused loads were not taken', { status: logAmount(res.status, '') }) },
      error => log.warn('[browser] refused loads could not be told', { error: logErrorKind(error) }),
    )
  }
}
