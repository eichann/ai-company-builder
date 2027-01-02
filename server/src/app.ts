/**
 * The HTTP application: middleware and every route, mounted in one place.
 * src/index.ts starts it (database, repositories, listener);
 * tests/integration/permission-matrix.test.ts walks its routes.
 */
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { ClosedAtWrite } from './services/record-engine/refusals'
import { refusal } from './routes/respond'
import { KekUnavailableError } from './ports/secret-cipher'
import { auth, authDb } from './lib/auth'
import { crossSiteRefused, serverAuthSettings } from './lib/auth-settings'
import { meRoute } from './routes/me'
import { privateHoldingRoute } from './routes/private-holding'
import { companiesRoute } from './routes/companies'
import { departmentsRoute } from './routes/departments'
import { folderSizesRoute } from './routes/folder-sizes'
import { companyFilesRoute } from './routes/company-files'
import { gitRoute } from './routes/git'
import { gitHttpRoute } from './routes/git-http'
import { invitationsRoute } from './routes/invitations'
import { permissionsRoute } from './routes/permissions'
import { permissionRulesRoute } from './routes/permission-rules'
import { skillEditorsRoute } from './routes/skill-editors'
import { groupsRoute } from './routes/groups'
import { jobsRoute } from './routes/jobs'
import { jobProposalsAiRoute, jobProposalsRoute } from './routes/job-proposals'
import { worksRoute } from './routes/works'
import { phoneOpsRoute, phonePageRoute } from './routes/phone'
import { privateFoldersRoute } from './routes/private-folders'
import { holdingReviewRoute } from './routes/holding-review'
import { clientActivityMiddleware } from './routes/client-activity-middleware'
import { appVersionGate } from './routes/app-version-gate'
import { agentEventsRoute } from './routes/agent-events'
import { agentSandboxRoute } from './routes/agent-sandbox'
import { agentBrowserRoute } from './routes/agent-browser'
import { browserBlockedHostsRoute } from './routes/browser-blocked-hosts'
import { browserReadSendsRoute } from './routes/browser-read-sends'
import { secondOpinionRoute } from './routes/second-opinion'
import { mailVisibilityRoute } from './routes/mail-visibility'
import { taskSettingsRoute } from './routes/task-settings'
import { adminHomeRoute } from './routes/admin-home'
import { securityAlertsRoute } from './routes/security-alerts'
import { absencesRoute } from './routes/absences'
import { viewersRoute } from './routes/viewers'
import { recordsRoute } from './routes/records'
import { aiRunsRoute } from './routes/ai-runs'
import { cloudRunnerRoute } from './routes/cloud-runner'
import { skillUsesRoute } from './routes/skill-uses'
import { insightsRoute } from './routes/insights'
import { decideRoute } from './routes/decide'
import { tomariRoute } from './routes/tomari'
import { skillShelfRoute } from './routes/skill-shelf'
import { recordsAiRoute } from './routes/records-ai'
import { googleDriveAiRoute, googleDriveRoute, googlePickerPageRoute } from './routes/google-drive'
import { outboundMailRoute } from './routes/outbound-mail'
import { pluginsRoute } from './routes/plugins'
import { approvalsRoute } from './routes/approvals'
import { skillAsksRoute } from './routes/skill-asks'
import { agentStopsRoute } from './routes/agent-stops'
import { keyBrokerRoute } from './routes/key-broker'
import { brokerRelayRoute } from './routes/broker-relay'
import { googleRoute } from './routes/google'
import { minutesRoute } from './routes/minutes'
import { notificationsRoute } from './routes/notifications'
import { calendarRoute, recordsAiCalendarRoute } from './routes/calendar'
import { oauthRoute } from './routes/oauth'
import { manualAdminRoute, manualRoute } from './routes/manual'
// Lanes (server.md "Lane markers"): add only right under your lane's ▼.
// lane A ▼
import { coreConnectorsRoute } from './routes/core-connectors'
import { slackEventsRoute, slackRoute } from './routes/slack-connection'
import { SLACK_EVENTS_REQUESTS_PER_MINUTE, slackEventsFailureScope } from './routes/slack'
import { recordsAiThreadsRoute, threadsRoute } from './routes/threads'
import { writingSamplesRoute } from './routes/writing-samples'
import { webhookRoute, webhookEndpointsRoute, webhookFailureScope } from './routes/webhooks'
import { addressLimit, trustedProxyList, withClientAddress } from './lib/address-limit'
import { trustedProxies, webhookAddressLimits } from './lib/config'
// lane A ▲
// lane B ▼
import { identitiesRoute } from './routes/identities'
import { recordsAiIdentitiesRoute } from './routes/records-ai-identities'
import { inboxRoute } from './routes/inbox'
import { recordsAiInboxRoute } from './routes/records-ai-inbox'
import { recordsAiOpsRoute } from './routes/records-ai-ops'
import { pluginBridgeRoute } from './routes/plugin-bridge'
// lane B ▲
// lane C ▼
import { pluginStepsRoute } from './routes/plugin-steps'
import { browserPlansRoute, browserReportRoute } from './routes/browser-plans'
import { browserLineReportRoute, browserLinesRoute } from './routes/browser-lines'
import { browserRunsRoute } from './routes/browser-runs'
import { browserDevicesRoute } from './routes/browser-devices'
import { entrustedRemindersRoute } from './routes/entrusted-reminders'
import { siteWatchesRoute } from './routes/site-watches'
import { browserRecordingsRoute } from './routes/browser-recordings'
import { browserSkillDraftsRoute } from './routes/browser-skill-drafts'
import { browserAccessRequestsRoute } from './routes/browser-access-requests'
import { runQuestionsRoute } from './routes/run-questions'
import { recordsAiWorkStoriesRoute, workStoriesRoute } from './routes/work-stories'
import { browserSkillRequestsRoute } from './routes/browser-skill-requests'
import { browserSkillsRoute } from './routes/browser-skills'
import { browserFramesRoute } from './routes/browser-frames'
import { browserReadinessRoute } from './routes/browser-readiness'
import { outsideWorksRoute, recordsAiOutsideWorksRoute } from './routes/outside-works'
import { recordsAiArrivalRoute, stepArrivalsRoute } from './routes/step-arrivals'
// lane C ▲
import { requestLog } from './lib/request-log'
import { appDownloadUrl } from './lib/config'
import { logError } from './lib/error-log'
import { KEY_VAULT_BUSY } from '../shared/core/vault-words'
import { services } from './composition'

export const app = new Hono()

// Middleware
// One line per request: method, route pattern, status, duration, request id
// (X-Request-Id), company and user ids — never the URL, its query or a path
// a member sent (lib/request-log.ts).
app.use('*', requestLog())
// The same origins sign-in trusts (lib/auth-settings.ts): PUBLIC_URL and the desktop app, plus
// the dev servers outside production.
app.use('*', cors({
  origin: serverAuthSettings().trustedOrigins,
  credentials: true,
}))

// A change sent with the sign-in cookie from a page sign-in does not trust is refused before any route
// (server.md "Requests from another page", audit 2026-12-05 中2): SameSite=Lax still sends the cookie with a
// form post from another subdomain of the same site.
export const CROSS_SITE_REFUSED = {
  error: 'このページの住所からの操作は受け付けていません。サーバーに登録した住所（PUBLIC_URL）で管理画面を開き直してください。',
  code: 'CROSS_SITE_REFUSED',
} as const
app.use('/api/*', async (c, next) => {
  const refused = crossSiteRefused(
    { method: c.req.method, origin: c.req.header('origin'), cookie: c.req.header('cookie') },
    serverAuthSettings().trustedOrigins,
  )
  if (refused) return c.json(CROSS_SITE_REFUSED, 403)
  await next()
})

// Record the desktop-app build (X-ACB-Client-Version) per member and company.
app.use('/api/*', clientActivityMiddleware)
// The minimum app version (server.md "The minimum app version"): after the activity record, so a refused app's
// version still shows on the admin's members page.
app.use('/api/*', appVersionGate)

// What no route handled. A handler that throws gets one fixed answer: an error's message can hold
// a git command line, a path, a private folder's name or what the member sent, so neither the
// answer nor the log line carries it (logError prints the kind, the request id — which ties it to
// the request line — and code locations). Routes keep answering their own errors as before; this
// replaces Hono's default (plain "Internal Server Error" and console.error of the whole error).
// An HTTPException keeps the answer it carries, as with the default handler.
export const INTERNAL_ERROR = { error: 'サーバーでエラーが起きました', code: 'INTERNAL' } as const
export const NOT_FOUND = { error: 'Not found', code: 'NOT_FOUND' } as const
// A service's key could not be opened: the key-encryption key does not answer now, or refuses.
const VAULT_STOPPED = { error: '鍵の金庫が使えなくなっています。管理者に相談してください。', code: 'KEY_VAULT_STOPPED' } as const

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse()
  // The closed-type gate refused a write inside its transaction (records.md "Retired types"): nothing was written;
  // the answer is the refusal it carries (409 TYPE_RETIRED / TYPE_MIGRATING / TYPE_MIGRATION_WITHDRAWN).
  if (err instanceof ClosedAtWrite) return refusal(c, err.refusal)
  // What is sealed cannot be opened now (ports/secret-cipher.ts): the operator reads the code, the member what to do.
  if (err instanceof KekUnavailableError) {
    logError('http', 'the key-encryption key cannot be used', err)
    return c.json(err.code === 'KEK_UNREACHABLE' ? KEY_VAULT_BUSY : VAULT_STOPPED, 503)
  }
  logError('http', 'Unhandled error in a request', err)
  return c.json(INTERNAL_ERROR, 500)
})
app.notFound((c) => c.json(NOT_FOUND, 404))

// Health check
app.get('/', (c) => {
  return c.json({ status: 'ok', name: 'AI Company Builder API' })
})

// Public config endpoint (no auth required) - used by Electron client to validate server URL
app.get('/api/config', (c) => {
  const result = authDb.prepare('SELECT COUNT(*) as count FROM user').get() as { count: number }

  return c.json({
    success: true,
    data: {
      name: 'AI Company Builder',
      version: '1.0.0',
      setupComplete: result.count > 0,
      // The invitation page's 「アプリをダウンロード（Mac）」 (null: the page says to get the app from the admin).
      appDownloadUrl: appDownloadUrl(),
    },
  })
})

// Sign-in's per-address limit counts the client the server sees (lib/address-limit.ts withClientAddress), never a
// forwarded header as the client sent it (audit #10).
const AUTH_TRUSTED_PROXIES = trustedProxyList(trustedProxies()).list

// Better Auth routes (with signup restriction)
app.on(['GET', 'POST'], '/api/auth/**', async (c) => {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  const req = withClientAddress(c.req.raw, env?.incoming?.socket?.remoteAddress, AUTH_TRUSTED_PROXIES)
  // Block signup after initial setup (first user created)
  if (c.req.method === 'POST' && c.req.path === '/api/auth/sign-up/email') {
    const result = authDb.prepare('SELECT COUNT(*) as count FROM user').get() as { count: number }

    if (result.count > 0) {
      // Allow signup only with valid invitation token
      // (single-use: the sign-up claims it — services/invitations.ts)
      const invitationToken = c.req.header('X-Invitation-Token')
      if (invitationToken) {
        const res = await services.invitations.signUp(invitationToken, () => auth.handler(req))
        if (res) return res
      }
      return c.json({ error: 'Signup is disabled. Please use an invitation link.' }, 403)
    }
  }

  // 「気になる動き」 (security-alerts.md): wrong passwords per account. Only the address is read
  // (a copy of the body; the password is never looked at) and only after Better Auth answered.
  if (c.req.method === 'POST' && c.req.path === '/api/auth/sign-in/email') {
    const email = await signInEmail(req)
    const res = await auth.handler(req)
    if (email !== null && (res.ok || res.status === 401)) services.securityAlerts.signInAttempt(email, res.ok)
    return res
  }

  return auth.handler(req)
})

/** The e-mail address of a password sign-in request, from a copy of its body (null: none). */
async function signInEmail(req: Request): Promise<string | null> {
  try {
    const body: unknown = await req.clone().json()
    const email = body && typeof body === 'object' ? (body as { email?: unknown }).email : undefined
    return typeof email === 'string' ? email : null
  } catch {
    return null
  }
}

// Routes
app.route('/api/me', meRoute)
// The holding place, the member's upload (signed in, no membership: private-folders.md "Holding: the member's upload").
app.route('/api/me/holding', privateHoldingRoute)
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId/departments', departmentsRoute)
app.route('/api/companies/:companyId/folder-sizes', folderSizesRoute)
app.route('/api/companies/:companyId/files', companyFilesRoute)
app.route('/api/companies/:companyId', permissionsRoute)
app.route('/api/companies/:companyId', permissionRulesRoute)
app.route('/api/companies/:companyId', skillEditorsRoute)
app.route('/api/companies/:companyId', groupsRoute)
// 自動の仕事 (jobs.md): definitions and approval only.
app.route('/api/companies/:companyId', jobsRoute)
// A member's proposal of a time job (jobs.md "Member proposals"): the session's routes.
app.route('/api/companies/:companyId', jobProposalsRoute)
// 「任せた仕事」 (routes/works.ts): the member's session only.
app.route('/api/companies/:companyId', worksRoute)
// The phone page (routes/phone.ts): its three files and its one door to the 任せた仕事 operations, session only.
app.route('/api/companies/:companyId', phoneOpsRoute)
app.route('/m', phonePageRoute)
app.route('/api/companies/:companyId', privateFoldersRoute)
// The holding place, the review (private-folders.md "Holding: review"): the folder's managers take in or discard.
app.route('/api/companies/:companyId', holdingReviewRoute)
app.route('/api/companies/:companyId', agentEventsRoute)
app.route('/api/companies/:companyId', agentSandboxRoute)
app.route('/api/companies/:companyId', agentBrowserRoute)
app.route('/api/companies/:companyId', browserBlockedHostsRoute)
app.route('/api/companies/:companyId', browserReadSendsRoute)
app.route('/api/companies/:companyId', secondOpinionRoute)
app.route('/api/companies/:companyId', mailVisibilityRoute)
app.route('/api/companies/:companyId', taskSettingsRoute)
app.route('/api/companies/:companyId', adminHomeRoute)
app.route('/api/companies/:companyId', securityAlertsRoute)
app.route('/api/companies/:companyId', absencesRoute)
app.route('/api/companies/:companyId', viewersRoute)
app.route('/api/companies/:companyId', agentStopsRoute)
app.route('/api/companies/:companyId', keyBrokerRoute)
app.route('/api/companies/:companyId', recordsRoute)
app.route('/api/companies/:companyId', aiRunsRoute)
app.route('/api/companies/:companyId', skillUsesRoute)
// 気づき, the watch (notifications.md "気づき"): the member's own, session only.
app.route('/api/companies/:companyId', insightsRoute)
app.route('/api/companies/:companyId', tomariRoute)
// 「決めること」 of the new inbox (decide-list.md): the member's own, session only.
app.route('/api/companies/:companyId', decideRoute)
app.route('/api/companies/:companyId', skillShelfRoute)
app.route('/api/companies/:companyId', outboundMailRoute)
app.route('/api/companies/:companyId', pluginsRoute)
app.route('/api/companies/:companyId', googleRoute)
// Google Drive through the Google connection (google-drive.md).
app.route('/api/companies/:companyId', googleDriveRoute)
app.route('/api/companies/:companyId', minutesRoute)
// The member's notices (知らせ, notifications.md).
app.route('/api/companies/:companyId', notificationsRoute)
app.route('/api/companies/:companyId', calendarRoute)
// Google sends the browser back here (public: the state finds the company; google-connector.md).
app.route('/api/oauth', oauthRoute)
// Approval requests: a person's session only (no AI or admin-API route; approvals.md).
app.route('/api/companies/:companyId', approvalsRoute)
app.route('/api/companies/:companyId', skillAsksRoute)
app.route('/api/records-ai/google/drive', googleDriveAiRoute)
// The member's AI asks when the member is taken (calendar.md "Free slots for the AI"): times only, never an event.
app.route('/api/records-ai/calendar', recordsAiCalendarRoute)
// The member's AI makes a candidate of a time job (jobs.md "Member proposals"; never from a run-bound token).
app.route('/api/records-ai/job-proposals-ai', jobProposalsAiRoute)
app.route('/api/records-ai', recordsAiRoute)
app.route('/api/google-picker', googlePickerPageRoute)
app.route('/api/broker', brokerRelayRoute)
// The cloud runner's own route (クラウド実行 Level 1): not under a company — its pass names the delivery.
app.route('/api/cloud-runner', cloudRunnerRoute)
app.route('/api/git', gitRoute)
app.route('/api/git-http', gitHttpRoute)
app.route('/api', invitationsRoute)
// The user manual (取説, server.md "The user manual"): static pages built into the image, for signed-in accounts only.
app.route('/manual', manualRoute)
// The administrator guide (管理者・FDE の手引き, server.md "The administrator guide"): owners and admins of any company only.
app.route('/manual-admin', manualAdminRoute)
// Lanes (server.md "Lane markers"): add only right under your lane's ▼.
// lane A ▼
// 「つないでいるサービス」: the core connectors and the roles they serve (connector-roles.md).
app.route('/api/companies/:companyId', coreConnectorsRoute)
// The Slack connection (slack-connector.md): the company's app, a member's own permission.
app.route('/api/companies/:companyId', slackRoute)
// Slack's events (public: the company's own signing secret is the proof; the URL never changes). Before the body is
// read: the per-client-address limit of the webhook intake (its own buckets; a company's failures counted apart, so
// one company's broken app behind Slack's shared addresses does not use up another's — audit #10).
// Requests are not capped per address here: Slack sends every workspace's events from the same addresses (up to
// 30,000 an hour each), so one shared request budget would hold one company's events behind another's.
app.use('/api/slack/events/*', addressLimit({ ...webhookAddressLimits(), requestsPerMinute: SLACK_EVENTS_REQUESTS_PER_MINUTE, failureScope: slackEventsFailureScope }))
app.route('/api/slack', slackEventsRoute)
// The card's 元のスレッド (outbound-mail.md "Replies"): read now with the caller's own permission, never stored.
app.route('/api/companies/:companyId', threadsRoute)
app.route('/api/records-ai/threads', recordsAiThreadsRoute)
// 「返事の下書きを、わたしの書き方に合わせる」: the member's own sent messages, handed to their PC (nothing kept).
app.route('/api/companies/:companyId', writingSamplesRoute)
// Webhooks (webhooks.md): events an outside service signs with its endpoint's secret; owners / admins manage the endpoints.
// Before the body is read or anything looked up: a per-client-address limit (webhooks.md "The address limit").
app.use('/api/webhooks/*', addressLimit({ ...webhookAddressLimits(), failureScope: webhookFailureScope }))
app.route('/api/webhooks', webhookRoute)
app.route('/api/companies/:companyId', webhookEndpointsRoute)
// lane A ▲
// lane B ▼
// Matching people and companies (名寄せ, identity.md): members decide, the AI only proposes.
app.route('/api/companies/:companyId', identitiesRoute)
app.route('/api/records-ai/identities', recordsAiIdentitiesRoute)
// Messages that came in (来た連絡, inbox.md): a member's own; the AI judges by its record token.
app.route('/api/companies/:companyId', inboxRoute)
app.route('/api/records-ai/inbox', recordsAiInboxRoute)
// A plugin screen's bridge (plugin-frame.md): the member's session, the overlap of their rights, the company's grant and the op's scope.
app.route('/api/companies/:companyId', pluginBridgeRoute)
// The member's AI at the same door: a plugin's 業務の関数, by the record token and the step gate.
app.route('/api/records-ai/plugins', recordsAiOpsRoute)
// lane B ▲
// lane C ▼
app.route('/api/companies/:companyId', pluginStepsRoute)
app.route('/api/companies/:companyId', browserPlansRoute)
app.route('/api', browserReportRoute)
app.route('/api/companies/:companyId', browserLinesRoute)
app.route('/api/companies/:companyId', browserDevicesRoute)
app.route('/api/companies/:companyId', browserRecordingsRoute)
app.route('/api/companies/:companyId', browserSkillDraftsRoute)
app.route('/api/companies/:companyId', browserSkillRequestsRoute)
app.route('/api/companies/:companyId', browserAccessRequestsRoute)
app.route('/api/companies/:companyId', runQuestionsRoute)
app.route('/api/companies/:companyId', workStoriesRoute)
app.route('/api/companies/:companyId', browserSkillsRoute)
app.route('/api', browserLineReportRoute)
app.route('/api/companies/:companyId', browserRunsRoute)
app.route('/api/companies/:companyId', browserFramesRoute)
app.route('/api/companies/:companyId', browserReadinessRoute)
// 任せた催促: a member entrusts, sees and stops their own.
app.route('/api/companies/:companyId', entrustedRemindersRoute)
app.route('/api/companies/:companyId', siteWatchesRoute)
// Outside works (outside-works.md): a read and one draft pinned to one outside subject.
app.route('/api/companies/:companyId', outsideWorksRoute)
app.route('/api/companies/:companyId', stepArrivalsRoute)
app.route('/api/records-ai/outside-works', recordsAiOutsideWorksRoute)
app.route('/api/records-ai/arrival', recordsAiArrivalRoute)
app.route('/api/records-ai', recordsAiWorkStoriesRoute)
// lane C ▲
