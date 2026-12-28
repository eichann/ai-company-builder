/**
 * A business plugin's steps (plan C5, `.claude/rules/plugin-steps.md`).
 * Mounted at /api/companies/:companyId. Contract: shared/types/plugins.ts;
 * rules: services/plugins/plugin-steps.ts. Non-members get 404 like every company
 * route; another company's record or plugin is the same 404 as none.
 *
 *   GET  /plugins/:pluginId/step-skills                             owner/admin: each step, overridable, the company's Skill
 *   PUT  /plugins/:pluginId/step-skills/:step                       owner/admin: { skill: name | null } (overridable steps only)
 *   PUT  /plugins/:pluginId/step-settings/:step                     owner/admin: { autoStart?, deliverableFolder? } (how the company runs it)
 *   GET  /me/plugin-step-turns                                      the member's records waiting at a `start: ai_turn` step
 *   GET  /me/plugin-steps/records/:recordId                         the steps at the record's state (its card)
 *   POST /me/plugin-steps/records/:recordId/:pluginId/:step/start   a `start: person` step: pins the work's procedure, answers it
 *   GET  /me/plugin-steps/records/:recordId/made-files              the files a step's run made for the member on the record
 *                                                               (any plugin's; their own `.personal/` files they read now)
 *   GET  /me/plugin-steps/meetings/:recordId                    { notStarted }: a read meeting's まとまり did not move on
 *   POST /me/plugin-steps/meetings/:recordId/start              ［もう一度］: move it, once: { notStarted, started }
 *   POST /me/plugin-steps/consultations                         { conversationId, recordId, pluginId, step }: that consultation's
 *                                                               plugin power is the step's, for good (the C4 gate)
 *   POST /me/plugin-steps/results                               { conversationId, runId, result }: how the consultation's work on
 *                                                               a site ended (the app's word, never the AI's: no AI route): `on_result`
 *   GET  /me/plugin-steps/consultations/:conversationId         the step a consultation is bound to + its deliverable folder (or null)
 *
 * The automatic steps are claimed through POST /ai-run-claims (routes/ai-runs.ts)
 * as `<pluginId>__<step>`.
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { logError } from '../lib/error-log'
import { companyMember, serviceBody } from './guards'
import { answerNoStore } from './respond'

export const pluginStepsRoute = new Hono()
const { pluginSteps, stepArrivals, stepJobs } = services

pluginStepsRoute.get('/plugins/:pluginId/step-skills', companyMember, (c) =>
  answerNoStore(c, pluginSteps.stepSkills(c.var.member, c.req.param('pluginId'))))

/**
 * The jobs of a plugin's steps started by `when:` follow what is installed now (services/jobs/step-jobs.ts). Asked after the
 * change it follows was saved: a failure here never fails that change (logged; the next change or choice syncs them again).
 */
function resyncStepJobs(member: Parameters<typeof stepJobs.refresh>[0]): void {
  try { stepJobs.refresh(member) } catch (error) { logError('step-jobs', 'syncing the jobs of timed steps failed', error) }
}

// The role is checked before the body (a member's 403, not 400): the service reads its own input.
pluginStepsRoute.put('/plugins/:pluginId/step-skills/:step', companyMember, serviceBody, async (c) => {
  const result = await pluginSteps.setStepSkill(c.var.member, c.req.param('pluginId'), c.req.param('step'), c.var.body)
  // A step started by `when:` given a company Skill stops running until it is taken off (step-jobs.ts: not offered yet).
  if (result.ok) resyncStepJobs(c.var.member)
  return answerNoStore(c, result)
})

pluginStepsRoute.put('/plugins/:pluginId/step-settings/:step', companyMember, serviceBody, (c) =>
  answerNoStore(c, pluginSteps.setStepSettings(c.var.member, c.req.param('pluginId'), c.req.param('step'), c.var.body)))

// `arrivals`, `settled`, `replies`: the member's steps started by what happened for a record (step-arrivals.ts), each under a key an older app does not read.
pluginStepsRoute.get('/me/plugin-step-turns', companyMember, async (c) => {
  const waiting = pluginSteps.turns(c.var.member)
  return answerNoStore(c, waiting.ok ? { ok: true as const, value: { ...waiting.value, ...await stepArrivals.turns(c.var.member) } } : waiting)
})

pluginStepsRoute.get('/me/plugin-steps/records/:recordId', companyMember, (c) =>
  answerNoStore(c, pluginSteps.stepsOn(c.var.member, c.req.param('recordId'))))

pluginStepsRoute.get('/me/plugin-steps/records/:recordId/made-files', companyMember, (c) => {
  const made = pluginSteps.madeFiles(c.var.member, c.req.param('recordId'), null)
  return answerNoStore(c, { ok: true as const, value: { files: made?.files ?? [] } })
})

pluginStepsRoute.post('/me/plugin-steps/records/:recordId/:pluginId/:step/start', companyMember, async (c) =>
  answerNoStore(c, await pluginSteps.startPerson(c.var.member, c.req.param('recordId'), c.req.param('pluginId'), c.req.param('step'))))

pluginStepsRoute.get('/me/plugin-steps/meetings/:recordId', companyMember, async (c) =>
  answerNoStore(c, await pluginSteps.afterMeeting(c.var.member, c.req.param('recordId'))))

pluginStepsRoute.post('/me/plugin-steps/meetings/:recordId/start', companyMember, async (c) =>
  answerNoStore(c, await pluginSteps.startAfterMeetingAgain(c.var.member, c.req.param('recordId'))))

pluginStepsRoute.get('/me/plugin-steps/consultations/:conversationId', companyMember, (c) =>
  answerNoStore(c, pluginSteps.consultationOf(c.var.member, c.req.param('conversationId'))))

pluginStepsRoute.post('/me/plugin-steps/consultations', companyMember, serviceBody, (c) =>
  answerNoStore(c, pluginSteps.bindConsultation(c.var.member, c.var.body)))

pluginStepsRoute.post('/me/plugin-steps/results', companyMember, serviceBody, async (c) =>
  answerNoStore(c, await pluginSteps.moveOnResult(c.var.member, c.var.body)))
