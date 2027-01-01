/**
 * 「ブラウザ操作」's writes within frames (redesign step ⑤a; agent-browser.md "Writes within frames"). Rules:
 * services/browser-frames.ts; shapes: shared/types/browser-frames.ts. The member's session only; start, approve, permit
 * and a sure report also take this PC's key header (`X-ACB-Browser-Device`). Nothing in the app calls them yet (step ⑤b).
 *
 * Mounted at /api/companies/:companyId:
 *   POST /browser-frame-runs                    { skill } | { plan: { domain, writes } } (+ conversationId): a run and its
 *                                               frames; a waiting run's one-time `approvalToken` is answered here only.
 *                                               `attach: 1` (a plan or a draft, never a Skill): the run carries files, so
 *                                               every write of it needs the person's press and may hold one in any field
 *   GET  /browser-frame-runs/:runId             the member's own (never the approval value)
 *   POST /browser-frame-runs/:runId/approve     { planHash, approvalToken }: the person approved the plan the card showed
 *   POST /browser-frame-runs/:runId/promise     { values, binds, decisions }: the run's promise, once, before its first
 *                                               permit (this PC's key; agent-browser.md "The run's promise")
 *   POST /browser-frame-runs/:runId/promise-add { frame, fields, targets, binds }: the person's 「書いてよい」 on the card
 *   POST /browser-frame-runs/:runId/frame-add   { method, path, fields? }: one more target of a one-off plan's open run, as
 *                                               the app saw the page send to it; nothing goes to it without the person's
 *                                               press of that very write (this PC's key; never in AI_ROUTES)
 *   POST /browser-frame-runs/:runId/permit      { frame, request: { method, path, fields }, check?, press?, files? }: one
 *                                               write that fits that frame (and keeps the run's promise, when it has one; a
 *                                               `confirm: person` frame's needs `press: { seq, fingerprint }`, pressed;
 *                                               `files: { field: sha256 }` only for the fields the frame declares)
 *   POST /browser-frame-runs/:runId/presses     { frame, fingerprint }: a held write of a `confirm: person` frame, registered
 *                                               for the person's press; its one-time `pressToken` is answered here only.
 *                                               With `resend: { request }`: any frame's write another work of the record
 *                                               already sent — the press then lets that destination go once more, and the
 *                                               answer says the earlier send (`resend: { at, by, unsure }`)
 *   POST /browser-frame-runs/:runId/presses/:press/press  { pressToken, fingerprint }: the person's ［申請する］ on the
 *                                               card (this PC's key; the member's session only — never in AI_ROUTES)
 *   POST /browser-frame-runs/:runId/report      { write, result: done | not_sent | unknown | refused, reason?, created?,
 *                                               checked? }
 *   POST /browser-frame-runs/:runId/confirm     { write, answer: done | not_done }: the person's answer about a write in
 *                                               doubt, from the card (the key of any of the member's PCs; it never moves the
 *                                               write or the run)
 *   POST /browser-frame-runs/:runId/end         { stop? } the run ends; its unused frames vanish (a run under test keeps how it stopped)
 *   POST /browser-frame-runs/:runId/trial-check { frame, request, check? }: 事前テスト — the first write of a run under test
 *                                               that fits a frame, judged as a permit would be, never permitted; the run ends
 *   GET  /browser-trials?skill=                 the latest 事前テスト results for a Skill (own; owners and admins: everyone's)
 *   GET  /browser-trials?draft=                 the latest 送らない試し results of the member's own draft (own only)
 *
 * One application as one operation (services/browser-requests.ts; never in AI_ROUTES):
 *   POST /browser-requests                      { origin, capability, item, host, pages, payload, parts }: its digests
 *   GET  /browser-requests/:id
 *   POST /browser-request-presses              { requests: [{ id, version }], list?: true }: one card (`list`: the rest of a
 *                                               list, up to 50); its one-time value only here
 *   POST /browser-request-presses/press                { pressToken, requests }: the person's ［申請する］ (this PC's key)
 *   POST /browser-requests/:id/settle           { result: done | not_sent | partial }: the person's answer (this PC's key)
 *   POST /browser-frame-runs/:runId/requests/:id/admit       this run sends it (this PC's key)
 *   POST /browser-frame-runs/:runId/requests/:id/read-back   { result: same | differ } (this PC's key)
 */
import { Hono } from 'hono'
import { BROWSER_DEVICE_HEADER } from '../../shared/core/browser-device'
import { services } from '../composition'
import { refusal } from './respond'
import { companyMember, serviceBody } from './guards'

export const browserFramesRoute = new Hono()
const { browserFrames } = services

browserFramesRoute.post('/browser-frame-runs', companyMember, serviceBody, async (c) => {
  const r = await browserFrames.start(c.var.member, c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value }, 201)
})

browserFramesRoute.get('/browser-frame-runs/:runId', companyMember, (c) => {
  const r = browserFrames.get(c.var.member, c.req.param('runId'))
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value })
})

browserFramesRoute.post('/browser-frame-runs/:runId/approve', companyMember, serviceBody, async (c) => {
  const r = await browserFrames.approve(c.var.member, c.req.param('runId'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-frame-runs/:runId/promise', companyMember, serviceBody, (c) => {
  const r = browserFrames.promise(c.var.member, c.req.param('runId'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-frame-runs/:runId/promise-add', companyMember, serviceBody, (c) => {
  const r = browserFrames.promiseAdd(c.var.member, c.req.param('runId'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-frame-runs/:runId/frame-add', companyMember, serviceBody, (c) => {
  const r = browserFrames.frameAdd(c.var.member, c.req.param('runId'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-frame-runs/:runId/permit', companyMember, serviceBody, async (c) => {
  const r = await browserFrames.permit(c.var.member, c.req.param('runId'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value })
})

browserFramesRoute.post('/browser-frame-runs/:runId/presses', companyMember, serviceBody, async (c) => {
  const r = await browserFrames.registerPress(c.var.member, c.req.param('runId'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value }, 201)
})

browserFramesRoute.post('/browser-frame-runs/:runId/presses/:press/press', companyMember, serviceBody, async (c) => {
  const r = await browserFrames.press(c.var.member, c.req.param('runId'), c.req.param('press'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-frame-runs/:runId/report', companyMember, serviceBody, (c) => {
  const r = browserFrames.report(c.var.member, c.req.param('runId'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-frame-runs/:runId/confirm', companyMember, serviceBody, (c) => {
  const r = browserFrames.confirm(c.var.member, c.req.param('runId'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-frame-runs/:runId/end', companyMember, serviceBody, (c) => {
  // No body (an older app) is an end with nothing to say.
  const r = browserFrames.end(c.var.member, c.req.param('runId'), c.var.body ?? {})
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
browserFramesRoute.post('/browser-frame-runs/:runId/trial-check', companyMember, serviceBody, async (c) => {
  const r = await browserFrames.trialCheck(c.var.member, c.req.param('runId'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
browserFramesRoute.get('/browser-trials', companyMember, async (c) => {
  const r = await browserFrames.trialResults(c.var.member, c.req.query('skill'), c.req.query('draft'))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-requests', companyMember, serviceBody, (c) => {
  const r = browserFrames.requestDraft(c.var.member, c.var.body)
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.get('/browser-requests/:id', companyMember, (c) => {
  const r = browserFrames.requestGet(c.var.member, c.req.param('id'))
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value })
})

browserFramesRoute.post('/browser-request-presses', companyMember, serviceBody, (c) => {
  const r = browserFrames.requestRegisterPress(c.var.member, c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  if (!r.ok) return refusal(c, r)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: r.value }, 201)
})

browserFramesRoute.post('/browser-request-presses/press', companyMember, serviceBody, (c) => {
  const r = browserFrames.requestPress(c.var.member, c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-requests/:id/settle', companyMember, serviceBody, (c) => {
  const r = browserFrames.requestSettle(c.var.member, c.req.param('id'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-frame-runs/:runId/requests/:id/admit', companyMember, async (c) => {
  const r = await browserFrames.requestAdmit(c.var.member, c.req.param('runId'), c.req.param('id'), c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})

browserFramesRoute.post('/browser-frame-runs/:runId/requests/:id/read-back', companyMember, serviceBody, (c) => {
  const r = browserFrames.requestReadBack(c.var.member, c.req.param('runId'), c.req.param('id'), c.var.body, c.req.header(BROWSER_DEVICE_HEADER))
  return r.ok ? c.json({ success: true, data: r.value }) : refusal(c, r)
})
