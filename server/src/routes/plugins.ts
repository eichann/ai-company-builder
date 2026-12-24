/**
 * Connector plugins of a company (milestone 3, `.claude/rules/plugins.md`).
 * Mounted at /api/companies/:companyId. Contract: shared/types/plugins.ts;
 * rules: services/plugins/plugins.ts. Owner/admin only (403 for others); non-members
 * get 404 like every company route. A plugin this company may not use
 * (`available_to`) is the same 404 as one that exists nowhere.
 *
 *   GET  /plugins                              the shelf as this company sees it + its installs
 *   GET  /plugins/:pluginId                    one plugin: install, mapping in force, versions, policies, history
 *   PUT  /plugins/:pluginId                    { version, keyId } install / choose version or key
 *   PUT  /plugins/:pluginId/enabled            { enabled } on / off
 *   GET  /plugins/:pluginId/step-jobs          the steps started by `when:` and who runs each (owner / admin)
 *   PUT  /plugins/:pluginId/step-jobs/:step    { userId } who runs it (they accept it); DELETE: nobody (its job retired)
 *   PUT  /plugins/:pluginId/read-scope         { departmentIds, userIds } who may read it through the relay
 *   PUT  /plugins/:pluginId/mapping            { text } a new mapping version
 *   GET  /plugins/:pluginId/audience           who sees its records (a business plugin; owner / admin)
 *   PUT  /plugins/:pluginId/audience           { subjects, revision } choose them
 *   POST /plugins/:pluginId/audience/preview   { subjects } who would newly see how many; changes nothing
 *   GET  /plugins/:pluginId/users              who uses it: whose screens its things are on (owner / admin)
 *   PUT  /plugins/:pluginId/users              { subjects | null, revision } choose them (null: as who sees its records)
 *   GET  /me/plugin-use                        any member: the business plugins not on their screens
 *   POST /plugins/:pluginId/mapping/restore    { version } an earlier mapping as the next version
 *   POST /plugins/:pluginId/mapping/check      { text? } 「<the outside system> に聞いて確かめる」: the mapping against the outside property list
 *   POST /plugins/:pluginId/import             bring the outside objects into the company map (one run per company)
 *   POST /plugins/:pluginId/connection/renew   the outside account changed on purpose: a new connection
 *
 * Handing packages to the app (plan C2; any member, services/plugins/plugin-distribution.ts):
 *   GET  /plugins/:pluginId/package/:version   a version the member's agent policy lists now: its files (base64)
 *   GET  /plugin-trust                         the signed trust documents of the member's own company only
 *                                              (roots, its list, its freshness; services/plugins/plugin-trust.ts, plugin-trust.md "P2")
 *
 * Business roles (plan C3, services/plugins/plugin-roles.ts, plugin-roles.md):
 *   GET  /plugins/:pluginId/roles                              owner/admin: declared roles, the company's assignment, overrides, history
 *   PUT  /plugins/:pluginId/roles/:role                        owner/admin: { userIds } the company's holders
 *   PUT  /plugins/:pluginId/roles/:role/bundles/:recordId      owner/admin or the まとまり's department manager: { userIds | null }
 *
 * 「見込みの金額はまとめて承認」 (services/plugins/plugin-money-batches.ts; owner / admin):
 *   GET  /plugins/:pluginId/money-batches                      each money field and its batch setting (none = one by one)
 *   PUT  /plugins/:pluginId/money-batches/:field               { thresholdYen, window: day | week } or { setting: null }
 *
 * The company spreadsheets a plugin's sheets are copied into (services/sheet-copies.ts; owner / admin, each with their own
 * Google permission only):
 *   GET  /plugins/:pluginId/sheets                                  each declared sheet: where it is copied, ended places with rows to empty
 *   POST /plugins/:pluginId/sheets/:sheet/check                     { link } who can open the file (nothing written)
 *   POST /plugins/:pluginId/sheets/:sheet/approve                   { link, groups } add ACB's tab and copy into it
 *   POST /plugins/:pluginId/sheets/:sheet/end                       stop copying (rows written stay until emptied)
 *   POST /plugins/:pluginId/sheet-places/:destinationId/empty       「残った内容を消す」 with the pressing admin's permission
 *
 * Typed operations (P6; any member — the record, the operation's `who` and the
 * field policies decide; the member's AI uses routes/records-ai.ts):
 *   POST /plugins/:pluginId/records/:recordId/operations/:operation   { expectedVersion, fields, note?, basis?, conversationId?, proposedBy? } / {}
 *   (a field or create needing approval → 202 { outcome: 'approval-requested', approval }: routes/approvals.ts)
 *   (conversationId / proposedBy: informational provenance the app reports, never authorizing — records.md)
 *   GET  /plugins/:pluginId/operations/:operationId                   an operation record (its record's readers)
 *   POST /plugins/:pluginId/calls/:call                               a contract-3 read { part?, input?, cursor? } (`who` decides)
 *   GET  /plugins/:pluginId/access-log                                who read what through its calls (owner / admin; ?before=<next>&limit=<n>)
 *   POST /plugins/:pluginId/operations/:operationId/undo              「変更前の値を書き戻す」 (people only) { conversationId?, proposedBy? }
 *   POST /plugins/:pluginId/operations/:operationId/reconcile         read back a write whose answer was lost (a create: look it up by its correlation value)
 * Creates (milestone 4): log_meeting goes through the record route above ({ title, body?, at, outcome?, note? } on the deal);
 *   POST /plugins/:pluginId/create/:operation                         a create of a record (create_deal) { title, fields, note?, basis? } — never auto: 202 approval request
 *   POST /plugins/:pluginId/operations/:operationId/recreate          「もう一度作る」 after reconcile found nothing (people only) { confirm: true }
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import { services } from '../composition'
import { logError } from '../lib/error-log'
import type { Outcome } from '../services/outcome'
import { selfReportedProvenance } from '../services/record-engine'
import { answerNoStore, refusal } from './respond'
import { companyMember, serviceBody } from './guards'

export const pluginsRoute = new Hono()
const { plugins, pluginImport, pluginOperations, pluginMappingCheck, approvals, agentPolicy, pluginDistribution, pluginRoles, pluginTrust, pluginAudiences, pluginUse, pluginUsers, pluginMoneyBatches, stepJobs, sheetCopies } = services
/**
 * The jobs of a plugin's steps started by `when:` follow what is installed now (services/jobs/step-jobs.ts). Asked after the
 * change it follows was saved: a failure here never fails that change (logged; the next change or choice syncs them again).
 */
function resyncStepJobs(member: Parameters<typeof stepJobs.refresh>[0]): void {
  try { stepJobs.refresh(member) } catch (error) { logError('step-jobs', 'syncing the jobs of timed steps failed', error) }
}
/** A call with the member's session is the member's own (their AI calls with a record token: records-ai.ts). */
const HUMAN = { kind: 'human' } as const

/** An operation's answer: 202 when it became an approval request (`{ outcome: 'approval-requested', approval }`). */
function accepted(c: Context, result: Outcome<unknown>) {
  if (!result.ok) return refusal(c, result)
  c.header('Cache-Control', 'no-store')
  const requested = typeof result.value === 'object' && result.value !== null && (result.value as { outcome?: unknown }).outcome === 'approval-requested'
  return c.json({ success: true, data: result.value }, requested ? 202 : 200)
}

pluginsRoute.get('/plugins', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await plugins.list(member))
})

pluginsRoute.get('/plugins/:pluginId', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await plugins.get(member, c.req.param('pluginId')))
})

pluginsRoute.put('/plugins/:pluginId', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  const result = await plugins.install(member, c.req.param('pluginId'), c.var.body)
  // Another version changes what the members' apps keep (their agent policy, plan C2), and the jobs of its timed steps.
  if (result.ok) { agentPolicy.announce(member.companyId); resyncStepJobs(member) }
  return answerNoStore(c, result)
})

pluginsRoute.put('/plugins/:pluginId/enabled', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  const result = await plugins.setEnabled(member, c.req.param('pluginId'), c.var.body)
  if (result.ok) { agentPolicy.announce(member.companyId); resyncStepJobs(member) }
  return answerNoStore(c, result)
})

// A step started by `when:` (owner / admin): who runs it (services/jobs/step-jobs.ts); the chosen person accepts it.
pluginsRoute.get('/plugins/:pluginId/step-jobs', companyMember, async (c) => answerNoStore(c, stepJobs.list(c.var.member, c.req.param('pluginId'))))
pluginsRoute.put('/plugins/:pluginId/step-jobs/:step', companyMember, serviceBody, async (c) => {
  return answerNoStore(c, stepJobs.choose(c.var.member, c.req.param('pluginId'), c.req.param('step'), c.var.body))
})
pluginsRoute.delete('/plugins/:pluginId/step-jobs/:step', companyMember, async (c) => answerNoStore(c, stepJobs.clear(c.var.member, c.req.param('pluginId'), c.req.param('step'))))

pluginsRoute.get('/plugins/:pluginId/roles', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, pluginRoles.roles(member, c.req.param('pluginId')))
})

pluginsRoute.put('/plugins/:pluginId/roles/:role', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, pluginRoles.assign(member, c.req.param('pluginId'), c.req.param('role'), c.var.body))
})

pluginsRoute.put('/plugins/:pluginId/roles/:role/bundles/:recordId', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, pluginRoles.setBundleOverride(member, c.req.param('pluginId'), c.req.param('role'), c.req.param('recordId'), c.var.body))
})

// 「見込みの金額はまとめて承認」 (owner / admin): per money field, the threshold and window of its batch card.
pluginsRoute.get('/plugins/:pluginId/money-batches', companyMember, async (c) => {
  return answerNoStore(c, pluginMoneyBatches.get(c.var.member, c.req.param('pluginId')))
})

pluginsRoute.put('/plugins/:pluginId/money-batches/:field', companyMember, serviceBody, async (c) => {
  return answerNoStore(c, pluginMoneyBatches.update(c.var.member, c.req.param('pluginId'), c.req.param('field'), c.var.body))
})

pluginsRoute.get('/plugins/:pluginId/sheets', companyMember, async (c) =>
  answerNoStore(c, await sheetCopies.sheetsView(c.var.member, c.req.param('pluginId'))))

pluginsRoute.post('/plugins/:pluginId/sheets/:sheet/check', companyMember, serviceBody, async (c) => {
  const link = (c.var.body as { link?: unknown } | null)?.link
  // Without a link: the file the sheet is copied into now.
  return answerNoStore(c, await (link === undefined ? sheetCopies.openers(c.var.member, c.req.param('pluginId'), c.req.param('sheet'))
    : sheetCopies.checkFile(c.var.member, c.req.param('pluginId'), c.req.param('sheet'), link)))
})

pluginsRoute.post('/plugins/:pluginId/sheets/:sheet/approve', companyMember, serviceBody, async (c) => {
  const body = c.var.body as { link?: unknown; groups?: unknown; viewers?: unknown } | null
  // Without a link: only whether the place approved already also takes the records its business's viewers read.
  if (body?.link === undefined && body?.viewers !== undefined) return answerNoStore(c, await sheetCopies.chooseViewers(c.var.member, c.req.param('pluginId'), c.req.param('sheet'), body.viewers))
  return answerNoStore(c, await sheetCopies.approve(c.var.member, c.req.param('pluginId'), c.req.param('sheet'), body?.link, body?.groups ?? [], body?.viewers))
})

pluginsRoute.post('/plugins/:pluginId/sheets/:sheet/end', companyMember, async (c) =>
  answerNoStore(c, await sheetCopies.end(c.var.member, c.req.param('pluginId'), c.req.param('sheet'))))

pluginsRoute.post('/plugins/:pluginId/sheet-places/:destinationId/empty', companyMember, async (c) =>
  answerNoStore(c, await sheetCopies.emptyNow(c.var.member, c.req.param('pluginId'), c.req.param('destinationId'))))

// Any member: their company's signed plugin trust documents (P2; another company's never — the company is the member's).
pluginsRoute.get('/plugin-trust', companyMember, async (c) => answerNoStore(c, await pluginTrust.documentsFor(c.var.member)))

// Any member: a package their app keeps (plan C2; only a version their agent policy lists now).
pluginsRoute.get('/plugins/:pluginId/package/:version', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await pluginDistribution.packageFor(member, c.req.param('pluginId'), c.req.param('version')))
})

pluginsRoute.put('/plugins/:pluginId/read-scope', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await plugins.setReadScope(member, c.req.param('pluginId'), c.var.body))
})

pluginsRoute.get('/plugins/:pluginId/audience', companyMember, (c) => answerNoStore(c, pluginAudiences.get(c.var.member, c.req.param('pluginId'))))

pluginsRoute.put('/plugins/:pluginId/audience', companyMember, serviceBody, (c) =>
  answerNoStore(c, pluginAudiences.save(c.var.member, c.req.param('pluginId'), c.var.body)))

pluginsRoute.post('/plugins/:pluginId/audience/preview', companyMember, serviceBody, (c) =>
  answerNoStore(c, pluginAudiences.preview(c.var.member, c.req.param('pluginId'), c.var.body)))

pluginsRoute.get('/plugins/:pluginId/users', companyMember, (c) => answerNoStore(c, pluginUsers.get(c.var.member, c.req.param('pluginId'))))

pluginsRoute.put('/plugins/:pluginId/users', companyMember, serviceBody, (c) =>
  answerNoStore(c, pluginUsers.save(c.var.member, c.req.param('pluginId'), c.var.body)))

pluginsRoute.get('/me/plugin-use', companyMember, (c) => answerNoStore(c, pluginUse.mine(c.var.member)))

pluginsRoute.put('/plugins/:pluginId/mapping', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await plugins.saveMapping(member, c.req.param('pluginId'), c.var.body))
})

pluginsRoute.post('/plugins/:pluginId/mapping/restore', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await plugins.restoreMapping(member, c.req.param('pluginId'), c.var.body))
})

pluginsRoute.post('/plugins/:pluginId/mapping/check', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await pluginMappingCheck.check(member, c.req.param('pluginId'), c.var.body))
})

pluginsRoute.post('/plugins/:pluginId/import', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await pluginImport.run(member, c.req.param('pluginId')))
})

pluginsRoute.post('/plugins/:pluginId/connection/renew', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, pluginImport.renewConnection(member, c.req.param('pluginId')))
})

pluginsRoute.post('/plugins/:pluginId/records/:recordId/operations/:operation', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  const body = c.var.body
  // A field or create that needs approval makes an approval request instead (202; approvals.md).
  return accepted(c, await approvals.runOrRequest(member, { ...HUMAN, ...selfReportedProvenance(body) }, c.req.param('pluginId'), c.req.param('recordId'), c.req.param('operation'), body))
})

// A contract-3 connector's read, by a person (plugins.md "Contract 3"): `who` decides; every read is logged.
pluginsRoute.post('/plugins/:pluginId/calls/:call', companyMember, serviceBody, async (c) => {
  const body = c.var.body
  return answerNoStore(c, await services.pluginCalls.read(c.var.member, { ...HUMAN, ...selfReportedProvenance(body) }, c.req.param('pluginId'), c.req.param('call'), body))
})

pluginsRoute.get('/plugins/:pluginId/access-log', companyMember, (c) => answerNoStore(c, services.pluginCalls.accessLog(c.var.member, c.req.param('pluginId'), { before: c.req.query('before'), limit: c.req.query('limit') })))

pluginsRoute.post('/plugins/:pluginId/create/:operation', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  const body = c.var.body
  // Never auto: it becomes an approval request (202; approvals.md).
  return accepted(c, await approvals.createOrRequest(member, { ...HUMAN, ...selfReportedProvenance(body) }, c.req.param('pluginId'), c.req.param('operation'), body))
})

pluginsRoute.post('/plugins/:pluginId/operations/:operationId/recreate', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await pluginOperations.recreate(member, c.req.param('pluginId'), c.req.param('operationId'), c.var.body))
})

pluginsRoute.get('/plugins/:pluginId/operations/:operationId', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await pluginOperations.get(member, c.req.param('pluginId'), c.req.param('operationId')))
})

pluginsRoute.post('/plugins/:pluginId/operations/:operationId/undo', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await pluginOperations.undo(member, c.req.param('pluginId'), c.req.param('operationId'), selfReportedProvenance(c.var.body)))
})

pluginsRoute.post('/plugins/:pluginId/operations/:operationId/reconcile', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await pluginOperations.reconcile(member, c.req.param('pluginId'), c.req.param('operationId')))
})
