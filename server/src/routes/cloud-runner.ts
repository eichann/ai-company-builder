/**
 * The cloud runner's own route (クラウド実行 Level 1; the contract: shared/types/cloud-runner.ts; the rules:
 * services/jobs/cloud-runs.ts). Mounted at /api/cloud-runner — not under a company: the server finds the company, the member
 * and the occurrence from the pass the runner holds. No member session is read here, and no member route takes the runner's
 * pass. Every route is in `CLOUD_RUNNER_ROUTES` and nothing else (tests/integration/cloud-runner.test.ts lists them).
 *
 *   POST /claim                 the delivery's occurrence, once (the one-time pass) → run, turn, the run's own pass
 *   GET  /stop                  the stop in force (the server's judgement)
 *   POST /renew                 { generation }
 *   GET  /skill                 the pinned shelf Skill's files at its version
 *   GET  /minutes/:meetingId    a meeting the turn named, read now
 *   POST /finish                { generation, outcome, … } once
 *   GET  /run                   the run, after a finish whose answer was lost
 *   POST /quota-wait            { generation, until? } the subscription's limit is used up: wait, never a paid road
 *   POST /steps                 { generation, key, note } a continuation's confirmed step (クラウド実行 Level 2–3)
 *   GET  /files?path=&depth=    a 任せた仕事's runner: a folder the work names, as the member reads it now
 *   GET  /file?path=&offset=    the same: one file's text (lines from `offset`)
 */
import { Hono, type Context } from 'hono'
import { CLOUD_RUNNER_HEADERS } from '../../shared/types/cloud-runner'
import { services } from '../composition'
import { answer, answerNoStore } from './respond'
import { serviceBody } from './guards'
import { ownCredential } from './guard-tags'

export const cloudRunnerRoute = new Hono()
const { cloudRuns } = services

/** The runner's identity as it came (checked by the service only). */
const credentials = (c: Context) => ({
  key: c.req.header(CLOUD_RUNNER_HEADERS.key) ?? null,
  runnerId: c.req.header(CLOUD_RUNNER_HEADERS.runner) ?? null,
  authorization: c.req.header(CLOUD_RUNNER_HEADERS.authorization) ?? null,
})
const RUNNER = ownCredential('the cloud runner: no session — its key, its id and its pass, checked by services/jobs/cloud-runs.ts')

cloudRunnerRoute.post('/claim', RUNNER, async (c) => {
  const r = await cloudRuns.claim(credentials(c))
  c.header('Cache-Control', 'no-store')
  return answer(c, r, r.ok && r.value.created ? 201 : 200)
})

cloudRunnerRoute.get('/stop', RUNNER, (c) => answer(c, cloudRuns.stop(credentials(c))))

cloudRunnerRoute.post('/renew', RUNNER, serviceBody, (c) => answer(c, cloudRuns.renew(credentials(c), c.var.body)))

cloudRunnerRoute.get('/skill', RUNNER, (c) => answerNoStore(c, cloudRuns.skill(credentials(c))))

cloudRunnerRoute.get('/minutes/:meetingId', RUNNER, async (c) => answerNoStore(c, await cloudRuns.minutes(credentials(c), c.req.param('meetingId'))))

cloudRunnerRoute.post('/finish', RUNNER, serviceBody, (c) => answer(c, cloudRuns.finish(credentials(c), c.var.body)))

cloudRunnerRoute.get('/run', RUNNER, (c) => answer(c, cloudRuns.run(credentials(c))))

cloudRunnerRoute.post('/quota-wait', RUNNER, serviceBody, (c) => answer(c, cloudRuns.quotaWait(credentials(c), c.var.body)))

cloudRunnerRoute.post('/steps', RUNNER, serviceBody, (c) => answer(c, cloudRuns.steps(credentials(c), c.var.body)))

cloudRunnerRoute.get('/files', RUNNER, async (c) => answerNoStore(c, await cloudRuns.workFiles(credentials(c), 'tree', c.req.query('path'), Number(c.req.query('depth') ?? '2') || 2)))

cloudRunnerRoute.get('/file', RUNNER, async (c) => answerNoStore(c, await cloudRuns.workFiles(credentials(c), 'content', c.req.query('path'), Number(c.req.query('offset') ?? '1') || 1)))
