/**
 * The company's task settings (stage 2 S6, .claude/rules/tasks.md). Mounted at
 * /api/companies/:companyId. Shapes: shared/types/task-settings.ts; rules:
 * services/task-settings.ts.
 *
 *   GET  /task-settings   any member: the settings in force (+ canEdit)
 *   PUT  /task-settings   owner/admin: the whole document
 *   GET  /features        any member: the company's 「使う機能」 (+ canEdit)
 *   PUT  /features        owner/admin: one switch { feature, on } (shared/core/features.ts)
 *   GET|PUT /me/record-switches       any member, their own 「画面に出す物」 { switch, value } (shared/types/record-switches.ts)
 *   GET  /me/affiliation               any member, their own 所属 and what it decides (shared/types/task-settings.ts MyAffiliation)
 *   GET  /record-switch-defaults      any member: what a member who never chose starts with (+ canEdit)
 *   PUT  /record-switch-defaults      owner/admin: one switch { switch, value }
 *   PUT  /record-use                  owner/admin: one kind's choice { switch, use } — its feature and 最初の値 together
 *   GET|PUT /required-work            owner/admin: 会社が必須にする仕事 { kind, id, required } (services/record-switch-work.ts)
 *
 * Department membership (所属する部署) is under the departments:
 * GET|PUT /departments/:id/members (routes/departments.ts); all of it at once:
 *   GET  /department-memberships    any member: every member's departments (+ 所属のない人, owner/admin)
 *   PUT  /department-memberships/:userId { add, remove, force? }   owner/admin: one person in / out of the departments named
 *   PUT  /without-department-ok { userId }   owner/admin: 「このままでよい」 from 「部署」 (answers the memberships, not the home)
 * Non-members get 404 like every company route.
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { companyMember, serviceBody } from './guards'
import { refusal } from './respond'

export const taskSettingsRoute = new Hono()
const { taskSettings } = services

taskSettingsRoute.get('/task-settings', companyMember, (c) => {
  return c.json({ success: true, data: taskSettings.get(c.var.member) })
})

taskSettingsRoute.get('/department-memberships', companyMember, (c) => {
  return c.json({ success: true, data: taskSettings.departmentMemberships(c.var.member) })
})

taskSettingsRoute.put('/department-memberships/:userId', companyMember, serviceBody, (c) => {
  const result = taskSettings.setBelonging(c.var.member, c.req.param('userId') ?? '', c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

taskSettingsRoute.put('/without-department-ok', companyMember, serviceBody, (c) => {
  const result = taskSettings.keepWithoutDepartment(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

taskSettingsRoute.put('/task-settings', companyMember, serviceBody, (c) => {
  const result = taskSettings.update(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

// Each member's own switches (自分の設定: 受信を読む, AI が自動で進める; shared/types/work-switches.ts).
//   GET  /me/work-switches                  any member: their own, with the company's 使ってよいか / 初めの値
//   PUT  /me/work-switches { switch, on }   any member, their own only (409 WORK_SWITCH_COMPANY_OFF)
taskSettingsRoute.get('/me/work-switches', companyMember, async (c) => {
  return c.json({ success: true, data: await services.workSwitches.my(c.var.member) })
})

taskSettingsRoute.put('/me/work-switches', companyMember, serviceBody, async (c) => {
  const result = await services.workSwitches.set(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

// 所属 in place of the department tab (tasks.md "Each member's affiliation"; services/affiliation.ts).
taskSettingsRoute.get('/me/affiliation', companyMember, (c) => {
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: services.affiliation.mine(c.var.member) })
})

// 「画面に出す物」 (tasks.md "Each member's record switches"; services/record-switches.ts).
taskSettingsRoute.get('/me/record-switches', companyMember, (c) => {
  return c.json({ success: true, data: services.recordSwitches.mine(c.var.member) })
})

taskSettingsRoute.put('/me/record-switches', companyMember, serviceBody, (c) => {
  const result = services.recordSwitches.setMine(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

taskSettingsRoute.get('/record-switch-defaults', companyMember, (c) => {
  return c.json({ success: true, data: services.recordSwitches.defaults(c.var.member) })
})

taskSettingsRoute.put('/record-switch-defaults', companyMember, serviceBody, (c) => {
  const result = services.recordSwitches.setDefault(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

// 会社が必須にする仕事 (F20, owner decision 2026-12-17; services/record-switch-work.ts): runs for a member whose switch is off.
taskSettingsRoute.get('/required-work', companyMember, (c) => {
  const result = services.recordSwitchWork.list(c.var.member)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

taskSettingsRoute.put('/required-work', companyMember, serviceBody, (c) => {
  const result = services.recordSwitchWork.set(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

// 「使う機能」 › 画面に出す物: one choice writes the feature and the 最初の値 together (services/record-use.ts).
taskSettingsRoute.put('/record-use', companyMember, serviceBody, (c) => {
  const result = services.recordUse.choose(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})

// 「使う機能」 (records.md "Features on and off"; services/features.ts).
taskSettingsRoute.get('/features', companyMember, (c) => {
  return c.json({ success: true, data: services.features.get(c.var.member) })
})

taskSettingsRoute.put('/features', companyMember, serviceBody, (c) => {
  const result = services.features.set(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: result.value })
})
