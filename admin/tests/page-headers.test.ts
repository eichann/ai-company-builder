/**
 * The console's pages refuse to be framed by another page (audit 2026-12-05 中3, clickjacking), matched the
 * way Next.js matches `headers()` sources; the API's answers and the manuals (served by the API with headers
 * of their own) are left alone.
 */
import { describe, it, expect } from 'vitest'
// Next.js's own matcher for `headers()` / `rewrites()` sources.
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match'
import nextConfig from '../next.config'
import { config as proxyConfig } from '../src/proxy'

describe('the console page headers', () => {
  it('every console page refuses to be framed; /api and the manuals are not touched', async () => {
    const rules = await nextConfig.headers!()
    const headersFor = (pathname: string) => {
      const found: Record<string, string> = {}
      for (const rule of rules) {
        if (getPathMatch(rule.source, { removeUnnamedParams: true })(pathname) !== false) {
          for (const h of rule.headers) found[h.key] = h.value
        }
      }
      return found
    }
    for (const page of ['/', '/login', '/companies/c1/members', '/companies/c1/advanced/ai-safety/stop', '/invite/abc', '/apiary']) {
      const h = headersFor(page)
      expect(h['X-Frame-Options'], page).toBe('DENY')
      expect(h['Content-Security-Policy'], page).toBe("frame-ancestors 'none'")
      expect(h['X-Content-Type-Options'], page).toBe('nosniff')
      expect(h['Referrer-Policy'], page).toBe('same-origin')
    }
    for (const other of ['/api/me', '/api', '/manual', '/manual/index.html', '/manual-admin', '/manual-admin/index.html']) {
      expect(headersFor(other), other).toEqual({})
    }
    // Whatever the proxy forwards to the API is left to the API's own headers (the two lists cannot drift apart).
    for (const forwarded of proxyConfig.matcher) {
      const sample = forwarded.replace(':path*', 'x/y.html')
      expect(headersFor(sample), sample).toEqual({})
    }
  })
})
