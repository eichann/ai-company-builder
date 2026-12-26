/**
 * Execution runs of 「AI の番」 (stage 2 S10b, `.claude/rules/records.md`
 * "Execution runs"). Mounted at /api/companies/:companyId; the member's
 * session only (their app's main process claims, renews and finishes; the
 * member presses 「もう一度」 and reconciles). Contract: shared/types/ai-runs.ts;
 * rules: services/ai-runs.ts. A run is its member's: anyone else, another
 * company's id and a missing one get the same 404. Non-members get 404 like
 * every company route.
 *
 *   GET  /ai-runs                                    the member's open runs
 *   POST /ai-run-claims                              claim (or re-claim) a record's AI step
 *   GET  /ai-runs/:runId
 *   POST /ai-runs/:runId/renew                       { generation }
 *   POST /ai-runs/:runId/finish                      { generation, outcome, failure? }
 *   POST /ai-runs/:runId/retry                       「もう一度」
 *   POST /ai-runs/:runId/operations/:key/reconcile   { done }
 *   POST /ai-runs/:runId/question                    { generation, to, question, soFar }  the run's AI asks a colleague and stops
 *   GET  /prepared-sets?record=<id>                  the member's latest run on a record that prepares a set (its id)
 *   GET  /ai-runs/:runId/prepared                    what the run prepared (services/prepared-press.ts)
 *   POST /ai-runs/:runId/prepared/press              { items: [{ id, hash, … }] }  「確かめて1回押す」
 *
 *   POST /ai-runs/:runId/correct                      { deviceId, conversationId }  「直す」
 *   POST /ai-runs/:runId/stop-correcting              ［やめる］ of a correction
 *
 * `/ai-run-claims`, not `/ai-runs/claim`: a static segment next to `:runId`
 * makes Hono change routers (records.md).
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { answer, answerNoStore } from './respond'
import { companyMember, serviceBody } from './guards'
import { meetsMinimumAppVersion } from '../../shared/core/client-version'
import { OK_REASONS_APP_VERSION } from '../../shared/core/approvals'
import { CLIENT_VERSION_HEADER } from '../lib/client-activity'

export const aiRunsRoute = new Hono()
const { aiRuns, preparedPress, runQuestions } = services

aiRunsRoute.get('/ai-runs', companyMember, async (c) => {
  const m = c.var.member
  return answer(c, aiRuns.list(m))
})

aiRunsRoute.post('/ai-run-claims', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  // The app build that claims (the header every app request carries): part of the run's procedure.
  const r = await aiRuns.claim(m, c.var.body, c.req.header('X-ACB-Client-Version') ?? null)
  return answer(c, r, r.ok && r.value.created ? 201 : 200)
})

aiRunsRoute.get('/ai-runs/:runId', companyMember, async (c) => {
  const m = c.var.member
  return answer(c, aiRuns.get(m, c.req.param('runId')))
})

aiRunsRoute.post('/ai-runs/:runId/renew', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  return answer(c, aiRuns.renew(m, c.req.param('runId'), c.var.body))
})

aiRunsRoute.post('/ai-runs/:runId/finish', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  return answer(c, aiRuns.finish(m, c.req.param('runId'), c.var.body))
})

// Written by the app holding the run, for its AI: it goes to nobody before a person presses (routes/run-questions.ts).
aiRunsRoute.post('/ai-runs/:runId/question', companyMember, serviceBody, async (c) => {
  const { generation, ...asked } = (c.var.body ?? {}) as Record<string, unknown>
  return answer(c, runQuestions.ask(c.var.member, { id: c.req.param('runId'), generation: typeof generation === 'number' ? generation : -1 }, asked), 201)
})

aiRunsRoute.post('/ai-runs/:runId/retry', companyMember, async (c) => {
  const m = c.var.member
  return answer(c, aiRuns.retry(m, c.req.param('runId')))
})

aiRunsRoute.post('/ai-runs/:runId/operations/:key/reconcile', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  return answer(c, aiRuns.reconcile(m, c.req.param('runId'), c.req.param('key'), c.var.body))
})

aiRunsRoute.get('/prepared-sets', companyMember, async (c) => {
  const m = c.var.member
  return answerNoStore(c, await preparedPress.ofRecord(m, c.req.query('record') ?? ''))
})

aiRunsRoute.get('/ai-runs/:runId/prepared', companyMember, async (c) => {
  const m = c.var.member
  return answerNoStore(c, await preparedPress.view(m, c.req.param('runId')))
})

aiRunsRoute.post('/ai-runs/:runId/correct', companyMember, serviceBody, async (c) => {
  const r = await preparedPress.startCorrection(c.var.member, c.req.param('runId'), c.var.body, c.req.header('X-ACB-Client-Version') ?? null)
  return answer(c, r, r.ok && r.value.created ? 201 : 200)
})

aiRunsRoute.post('/ai-runs/:runId/stop-correcting', companyMember, async (c) => {
  return answer(c, aiRuns.stopCorrection(c.var.member, c.req.param('runId')))
})

aiRunsRoute.post('/ai-runs/:runId/prepared/press', companyMember, serviceBody, async (c) => {
  const m = c.var.member
  // An OK (`ok_by`) is given only from an app whose card shows why it is asked (as the approvals route judges it).
  const showsOkReasons = meetsMinimumAppVersion(c.req.header(CLIENT_VERSION_HEADER) ?? null, OK_REASONS_APP_VERSION)
  return answer(c, await preparedPress.press(m, c.req.param('runId'), c.var.body, { showsOkReasons }))
})
