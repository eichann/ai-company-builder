/**
 * The operator's runs of 「ブラウザ操作」 (redesign step ④; agent-browser.md "The operator's window tools"). Rules:
 * services/browser-runs.ts; shapes: shared/types/browser-runs.ts. A person's session only.
 *
 * Mounted at /api/companies/:companyId:
 *   POST /browser-runs                     { host, conversationId? } + this PC's key header: the gate, the company × domain lock
 *   GET  /browser-runs-left-behind          this server's time, taken by an app before it starts any run
 *   POST /browser-runs-left-behind          { before } + this PC's key header: the runs an earlier process of this PC left
 *   POST /browser-runs/:runId/continue     + this PC's key header: before each step, the gate again; the lease renewed
 *                                          ({ wait: true }: while the person answers a card, the lease without a step)
 *   POST /browser-runs/:runId/finish       { outcome, reason?, steps, stepsLeftOut?, writes? }: the run's log (no value), the lock released
 *   POST /browser-runs/:runId/login-wait   no body: the member has not come back to this run's sign-in; they alone are told, once
 *                                          (services/browser-runs.ts `loginWaits`)
 *   GET  /browser-runs ?user=&host=&from=&to=  the member's own runs; owner / admin: everyone's, narrowed; those with a send
 *                                          nobody knows the end of, apart and whatever their age
 */
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { BROWSER_DEVICE_HEADER } from '../../shared/core/browser-device'
import { BROWSER_RUN_LIMITS } from '../../shared/core/browser-run-log'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody, type CompanyEnv } from './guards'

export const browserRunsRoute = new Hono()
const { browserRuns } = services

/** A log too large to read is no log: the service refuses it as one (null: nothing of it reached the service). */
const finishBodyLimit = bodyLimit({
  maxSize: BROWSER_RUN_LIMITS.finishBytes,
  onError: (c: Context<CompanyEnv>) => {
    const r = browserRuns.finish(c.var.member, c.req.param('runId') ?? '', null)
    return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
  },
})

browserRunsRoute.post('/browser-runs', companyMember, serviceBody, (c) => {
  const r = browserRuns.start(c.var.member, c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }, 201) : refusal(c, r)
})

// Not under `/browser-runs/`: a fixed segment beside `:runId` moves Hono off the router that `/api/auth/**` needs (sign-in
// answered 404; permission-matrix.test.ts holds it).
browserRunsRoute.get('/browser-runs-left-behind', companyMember, (c) => {
  const r = browserRuns.leftBehind.asOf()
  c.header('Cache-Control', 'no-store')
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserRunsRoute.post('/browser-runs-left-behind', companyMember, serviceBody, (c) => {
  const r = browserRuns.leftBehind.end(c.var.member, c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserRunsRoute.post('/browser-runs/:runId/continue', companyMember, serviceBody, (c) => {
  const r = browserRuns.continue(c.var.member, c.req.param('runId'), c.req.header(BROWSER_DEVICE_HEADER), c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserRunsRoute.post('/browser-runs/:runId/finish', companyMember, finishBodyLimit, serviceBody, (c) => {
  const r = browserRuns.finish(c.var.member, c.req.param('runId'), c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserRunsRoute.post('/browser-runs/:runId/login-wait', companyMember, (c) => {
  const r = browserRuns.loginWaits.tell(c.var.member, c.req.param('runId'))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserRunsRoute.get('/browser-runs', companyMember, (c) => {
  const r = browserRuns.list(c.var.member, { user: c.req.query('user'), host: c.req.query('host'), from: c.req.query('from'), to: c.req.query('to') })
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value })
})
