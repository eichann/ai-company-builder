// これを外すと起きる事故：練習用のつなぎ先に、本物のお客さんの鍵が送られる（#1280）
/**
 * Staging only (milestones 3, 4): requests sent to a redirected host
 * (`api.hubapi.com`; Google's hosts) connect to the practice copy instead
 * (the fake HubSpot / fake Google on this machine, `lib/config.ts` `practiceUpstreamsFrom`,
 * which decides whether this applies at all — never in production). Every
 * other host goes to the real way out unchanged. The request keeps naming the
 * real host, so the relay's destination rules and redirect rewriting are the
 * same as with the real service.
 *
 * Nothing is logged here (no header, no body, no key). A request whose key
 * is not a practice key (`pat-fake-…`) is not sent at all
 * (`practice-real-secret`): a real secret never reaches the practice copy.
 * Like the real way out, a request without a `user-agent` gets ACB's.
 */
import { request as httpRequest, type IncomingMessage } from 'http'
import { request as httpsRequest } from 'https'
import type { PracticeUpstream } from '../lib/config'
import { isPracticeSecret } from '../../shared/core/key-broker'
import { isPracticeGoogleSecret } from '../../shared/core/google'
import { isPracticeSlackSecret } from '../../shared/core/slack'
import { practiceRequestProblem, rememberPlacedKeys } from '../ports/opened-secret'
import type { UpstreamClient } from '../ports/upstream'
import { withUserAgent } from './upstream-https'

/** Headers that carry a key (the built-in services' and the usual ones). */
const CREDENTIAL_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key']

export function practiceUpstream(real: UpstreamClient, upstreams: readonly PracticeUpstream[]): UpstreamClient {
  if (upstreams.length === 0) return real
  // Staging: keys put into any request are remembered, so one whose record was dropped is still recognised here.
  rememberPlacedKeys()
  const byHost = new Map(upstreams.map(u => [u.host, u]))
  return {
    async send(req) {
      const upstream = byHost.get(req.host)
      if (!upstream) return real.send(req)
      const target = upstream.target
      // A real secret never goes to the practice copy (review §5.8): only practice keys pass,
      // each service's own kind (HubSpot `pat-fake-…`, Google `ya29.fake-…`, Slack `xoxp-fake-…` / `xoxb-fake-…`).
      // (Registration refuses them too; this holds even for a key saved before the redirect was on.)
      const service = upstream.service === 'google' ? 'google' : upstream.service === 'slack' ? 'slack' : 'broker'
      // Every credential the caller put in, wherever it went: written down by the function that put it there
      // (ports/opened-secret.ts), so a header of a new name is checked like any other (#1280). And a placed key copied
      // into another header, or a record not made by that function, is refused too.
      if (practiceRequestProblem(req.secrets, service, req.headers)) return { ok: false, reason: 'practice-real-secret' }
      // The usual headers also hold only practice keys (a key that did not come through the vault: the relay's caller's own headers).
      const practiceValue = service === 'google' ? isPracticeGoogleSecret : service === 'slack' ? isPracticeSlackSecret : isPracticeSecret
      const valueOf = (name: string) => Object.entries(req.headers).filter(([h]) => h.toLowerCase() === name).map(([, v]) => v)
      if (CREDENTIAL_HEADERS.some(h => valueOf(h).some(v => !practiceValue(v)))) {
        return { ok: false, reason: 'practice-real-secret' }
      }
      if (req.beforeRequest?.() ?? null) return { ok: false, reason: 'stopped' }
      return new Promise(resolve => {
        let settled = false
        const done = (v: Awaited<ReturnType<UpstreamClient['send']>>) => { if (!settled) { settled = true; resolve(v) } }
        const request = target.protocol === 'https:' ? httpsRequest : httpRequest
        const outgoing = request({
          host: target.hostname === '[::1]' ? '::1' : target.hostname,
          port: target.port,
          method: req.method,
          path: req.path,
          headers: { ...withUserAgent(req.headers), host: `${target.hostname}:${target.port}` },
          agent: false,
          signal: req.signal,
        }, (res: IncomingMessage) => {
          clearTimeout(timer)
          const headers: Array<[string, string]> = []
          for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) headers.push([res.rawHeaders[i].toLowerCase(), res.rawHeaders[i + 1]])
          done({ ok: true, response: { status: res.statusCode ?? 502, headers, body: res, viaPrivateAddress: false } })
        })
        const timer = setTimeout(() => outgoing.destroy(Object.assign(new Error('practice upstream headers timeout'), { code: 'ETIMEDOUT' })), req.headersTimeoutMs)
        outgoing.on('error', (error: Error & { code?: string }) => {
          clearTimeout(timer)
          done({ ok: false, reason: error.name === 'AbortError' ? 'aborted' : error.code === 'ETIMEDOUT' ? 'timeout' : 'connect' })
        })
        if (!req.body) { outgoing.end(); return }
        void (async () => {
          try {
            for await (const chunk of req.body!) {
              if (outgoing.destroyed) return
              if (!outgoing.write(chunk)) await new Promise(r => { outgoing.once('drain', r); outgoing.once('close', r) })
            }
            outgoing.end()
          } catch (error) {
            outgoing.destroy(error as Error)
          }
        })()
      })
    },
  }
}
