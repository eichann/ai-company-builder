/**
 * 自動の仕事 (scheduled jobs, `.claude/rules/jobs.md`; B PR 3a: definitions and approval; PR 3b: the
 * occurrences the clock made). Rules: services/jobs.ts. Mounted at /api/companies/:companyId.
 *
 *   GET  /jobs                         owner/admin: every job; anyone else: the jobs they are responsible for
 *   GET  /jobs/:jobId                  with every version (404 for anyone else)
 *   GET  /jobs/:jobId/occurrences      its occurrences, newest first (the same people; 404 for anyone else)
 *   POST /jobs { definition }          owner/admin → 201
 *   PUT  /jobs/:jobId { definition }   owner/admin: a new version
 *   POST /jobs/:jobId/approve          owner/admin { version, fingerprint? }
 *   POST /jobs/:jobId/pause | resume   owner/admin; the responsible person for their own
 *   POST /me/jobs/:jobId/accept        the version's responsible person { version, fingerprint? } (its own press: X-ACB-Job-Accept)
 *   POST /me/jobs/:jobId/watch         the responsible person of an event job: the next watched やること { version, recordId } (4a)
 *   PUT  /jobs-stop { stopped }        owner/admin: 「自動の仕事をすべて止める」 (its own segment: server.md "Route paths")
 *   GET  /me/job-turns                 the caller's PC-job occurrences they may claim now (B PR 5a, services/job-runs.ts)
 *   POST /job-run-claims               the responsible person's app claims one { occurrenceId, deviceId, conversationId }
 *                                      (the run core of services/ai-runs.ts; `/job-run-claims`, not `/jobs/…`: its own segment)
 *   POST /jobs/:jobId/occurrences/:occurrenceId/retry                      owner/admin: 「もう一度」 (B PR 5b, services/job-retry.ts);
 *                                                                           since 4b-1 also an event PC occurrence's responsible person (D11),
 *                                                                           and a PC time occurrence's that their PC never took (［いま動かす］)
 *   POST /jobs/:jobId/occurrences/:occurrenceId/operations/:key/reconcile  owner/admin { done }: its run's unknown outside result;
 *                                                                           since 4b-1 also the pinned responsible person of an event PC occurrence
 *   GET  /me/job-occurrences           the event PC occurrences the caller ran as responsible person (4b-1, D11)
 *   POST /me/job-occurrences/:occurrenceId/feedback { kind }   a correction of a set watch's judgement (4b-4 PR3)
 *   クラウド実行 Level 2–3 (services/jobs/cloud-handover.ts):
 *   POST /job-runs/:runId/steps { generation, key, note }    the PC's run confirms one step (one meeting's note)
 *   POST /job-runs/:runId/handover { generation }            the PC hands its `auto` job's run over to the member's cloud runner
 *   GET  /me/job-occurrences/:occurrenceId/progress         where an `auto` job's occurrence stands (its one line)
 *   GET  /cloud-limits | PUT /cloud-limits { … }           owner/admin: the company's cloud limits (defaults: today's values)
 *   GET  /me/cloud-runner                                  whether the caller's own subscription is connected to their runner
 *   DELETE /me/cloud-runner                                the caller disconnects it (the runner removes the login)
 *   POST /me/cloud-runner/connect                          the caller's one-time page to connect it (the login goes to the runner only)
 */
import { Hono, type Context } from 'hono'
import { JOB_ACCEPT_HEADER, JOB_ACCEPT_SEPARATE, JOB_NEEDS_NEWER_APP, JOB_SCHEMAS_HEADER, parseJobOccurrenceKinds, parseJobSchemasHeader } from '../../shared/core/jobs'
import { services } from '../composition'
import { refusal as respondRefusal } from './respond'
import { companyMember, serviceBody } from './guards'
import { getUsersByIds } from '../lib/auth'

export const jobsRoute = new Hono()
const { jobs, jobRuns, jobRetry, aiRuns, cloudHandover, cloudRunnerConnection } = services

/** The definition schemas the caller reads (jobs.md "Shapes this build does not know"; absent = schema 1). */
const reads = (c: Context) => parseJobSchemasHeader(c.req.header(JOB_SCHEMAS_HEADER))

/** The desktop app (every build sends `X-ACB-Client-Version`). */
const appCaller = (c: Context) => typeof c.req.header('X-ACB-Client-Version') === 'string'

/**
 * The caller's 「受け取る」 is a press of its own, not part of an approval's (owner decision 2026-11-18): a screen that
 * says so (`X-ACB-Job-Accept: separate`), or the desktop app, whose 「受け取る」 always was its own press. An admin
 * console from before the split sends neither (its only acceptance was part of an approval's press) — refused.
 */
const separatePress = (c: Context) => c.req.header(JOB_ACCEPT_HEADER) === JOB_ACCEPT_SEPARATE || appCaller(c)

/**
 * A refusal as the caller reads it: the desktop app (every build sends `X-ACB-Client-Version`) is told to update the
 * app, not to reload a screen (stage 4a; the code stays `JOB_NEEDS_NEWER_SCREEN`).
 */
const refusal: typeof respondRefusal = (c, r) => {
  if (appCaller(c) && r.body.code === 'JOB_NEEDS_NEWER_SCREEN') return respondRefusal(c, { ...r, body: { ...r.body, error: `${JOB_NEEDS_NEWER_APP}。` } })
  return respondRefusal(c, r)
}

jobsRoute.get('/jobs', companyMember, async (c) => {
  const result = jobs.list(c.var.member, reads(c))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

// 「自動の仕事」 with each one's 準備の答え (design memo 12-23 §4): read only, uncached.
jobsRoute.get('/automations', companyMember, async (c) => {
  const result = jobs.automations(c.var.member)
  if (!result.ok) return refusal(c, result)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: result.value })
})

jobsRoute.get('/jobs/:jobId', companyMember, async (c) => {
  const result = jobs.get(c.var.member, c.req.param('jobId'), reads(c))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.get('/jobs/:jobId/occurrences', companyMember, async (c) => {
  const result = jobs.occurrences(c.var.member, c.req.param('jobId'))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

// Stage 4b-1 (D11): the event occurrences run by the PC the caller ran as responsible person, also after a hand-over.
jobsRoute.get('/me/job-occurrences', companyMember, async (c) => {
  const result = jobRetry.mine(c.var.member)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

// 4b-4 PR3: a correction of a set watch's judgement (its responsible person, while the occurrence is theirs to see).
jobsRoute.post('/me/job-occurrences/:occurrenceId/feedback', companyMember, serviceBody, async (c) => {
  const result = jobRetry.feedback(c.var.member, c.req.param('occurrenceId'), c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value }, result.value.recorded ? 201 : 200)
})

jobsRoute.post('/jobs/:jobId/occurrences/:occurrenceId/retry', companyMember, async (c) => {
  const result = jobRetry.retry(c.var.member, c.req.param('jobId'), c.req.param('occurrenceId'))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.post('/jobs/:jobId/occurrences/:occurrenceId/operations/:key/reconcile', companyMember, serviceBody, async (c) => {
  const result = jobRetry.reconcile(c.var.member, c.req.param('jobId'), c.req.param('occurrenceId'), c.req.param('key'), c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.post('/jobs', companyMember, serviceBody, async (c) => {
  const result = await jobs.create(c.var.member, c.var.body, reads(c))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value }, 201)
})

jobsRoute.put('/jobs/:jobId', companyMember, serviceBody, async (c) => {
  const result = await jobs.update(c.var.member, c.req.param('jobId'), c.var.body, reads(c))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.post('/jobs/:jobId/approve', companyMember, serviceBody, async (c) => {
  const result = await jobs.approve(c.var.member, c.req.param('jobId'), c.var.body, reads(c))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.post('/jobs/:jobId/pause', companyMember, async (c) => {
  const result = jobs.pause(c.var.member, c.req.param('jobId'), reads(c))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.post('/jobs/:jobId/resume', companyMember, async (c) => {
  const result = await jobs.resume(c.var.member, c.req.param('jobId'), reads(c))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.post('/me/jobs/:jobId/accept', companyMember, serviceBody, async (c) => {
  const result = await jobs.accept(c.var.member, c.req.param('jobId'), c.var.body, reads(c), separatePress(c))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

// Stage 4a, owner decision ①: the responsible person chooses the next watched やること of their event job.
jobsRoute.post('/me/jobs/:jobId/watch', companyMember, serviceBody, async (c) => {
  const result = await jobs.rewatch(c.var.member, c.req.param('jobId'), c.var.body, reads(c))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.put('/jobs-stop', companyMember, serviceBody, async (c) => {
  const result = jobs.setStopped(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.get('/me/job-turns', companyMember, async (c) => {
  // The occurrence kinds the app runs (`?kinds=time,event`; absent = time, every app before stage 4-0).
  const kinds = parseJobOccurrenceKinds(c.req.query('kinds'))
  if (kinds === null) return c.json({ error: 'kinds is a list of occurrence kinds', code: 'BAD_REQUEST' }, 400)
  // The checks the app runs (`?checks=matched_record`, 4b-4 PR2): a set watch's turn only for an app that names its check.
  const checks = (c.req.query('checks') ?? '').split(',').map(s => s.trim()).filter(s => /^[a-z_]{1,30}$/.test(s)).slice(0, 10)
  const result = jobRuns.turns(c.var.member, kinds, checks)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.post('/job-run-claims', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  // The app build that claims (the header every app request carries): part of the run's procedure.
  const result = await aiRuns.claimOccurrence(m, c.var.body, c.req.header('X-ACB-Client-Version') ?? null)
  if (!result.ok) return refusal(c, result)
  const turn = jobRuns.turnOf(m, result.value.run.subject?.id ?? '')
  return c.json({ success: true, data: { ...result.value, turn } }, result.value.created ? 201 : 200)
})

jobsRoute.post('/job-runs/:runId/steps', companyMember, serviceBody, async (c) => {
  const result = cloudHandover.writeStep(c.var.member, c.req.param('runId'), c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value }, result.value.created ? 201 : 200)
})

jobsRoute.post('/job-runs/:runId/handover', companyMember, serviceBody, async (c) => {
  const result = cloudHandover.handOver(c.var.member, c.req.param('runId'), c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.get('/me/job-occurrences/:occurrenceId/progress', companyMember, async (c) => {
  const result = cloudHandover.progress(c.var.member, c.req.param('occurrenceId'))
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.get('/cloud-limits', companyMember, async (c) => {
  const result = cloudHandover.viewLimits(c.var.member)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.put('/cloud-limits', companyMember, serviceBody, async (c) => {
  const result = cloudHandover.setLimits(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.get('/me/cloud-runner', companyMember, async (c) => {
  const result = await cloudRunnerConnection.status(c.var.member)
  if (!result.ok) return refusal(c, result)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: result.value })
})

jobsRoute.delete('/me/cloud-runner', companyMember, async (c) => {
  const result = await cloudRunnerConnection.disconnect(c.var.member)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

jobsRoute.post('/me/cloud-runner/connect', companyMember, async (c) => {
  const m = c.var.member
  // The member's own name on the runner's page: a forwarded link shows whose runner it is before anyone pastes a login.
  const user = getUsersByIds([m.userId]).get(m.userId)
  const result = await cloudRunnerConnection.connectLink(m, user?.name ?? user?.email ?? 'あなた')
  if (!result.ok) return refusal(c, result)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: result.value })
})
