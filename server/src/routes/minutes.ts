/**
 * The minutes intake (milestone 4 G7, `.claude/rules/minutes.md`), mounted at
 * /api/companies/:companyId. Contract: shared/types/minutes.ts; rules:
 * services/minutes.ts. The member's AI has its twins in routes/records-ai.ts.
 *
 *   GET|PUT /google/minutes-folder          owner/admin: kept for older admin consoles ({ folder?,
 *                                            meetings?, bundleQuestionDays? }); since meetings are seen
 *                                            by their attendees only, folder and meetings change nothing
 *   POST    /me/minutes/check               any member: look at my calendar now (older apps call it;
 *                                            the server clock finds meetings by itself)
 *   GET     /me/minutes/arrivals            any member: my meetings of the last 3 days (「議事録が届きました」)
 *   GET|PUT /me/minutes/auto-read           any member: my own 「届いた議事録を AI が自動で読む」 { mode }
 *   POST    /me/minutes/item/:recordId/read-request  one of the meeting's people: ［AI に読ませる］ { expectedVersion? }
 *   POST    /me/minutes/item/:recordId/skip          one of the meeting's people: ［読まない］ { expectedVersion? }
 *   PUT     /me/minutes/item/:recordId/auto-series   one of the meeting's people: { auto: true | false | null } (「この定例は次から自動で読む／読まない」, their own)
 *   GET     /me/minutes/item/:recordId/text      the assignee or an attendee: the minutes as outside
 *                                            text, read now from Google with my own permission
 *   GET     /me/minutes/item/:recordId/findings  one of the meeting's people: 「会議で分かったこと」 (who said it: only those
 *                                            who attended)
 *   POST    /me/minutes/item/:recordId/findings/hide      someone who attended: { version, finding: id | 'all' }
 *   POST    /me/minutes/item/:recordId/findings/put-back  the one who hid them: the same
 *   POST    /me/minutes/item/:recordId/bundle    the assignee or an admin: { bundleId, expectedVersion? }
 *                                            (which まとまり the meeting belongs to)
 *   POST    /me/minutes/item/:recordId/no-bundle the assignee or an admin: { expectedVersion? }
 *                                            (「まとまりはない」: the question closed for good)
 *   GET     /me/minutes/item/:recordId/bundle-question   a reader of the meeting: may a まとまり be chosen
 *   GET     /me/minutes/bundle-questions        any member: my 「どのまとまりの会議ですか？」 items
 *
 * The text is never stored whole, logged or cached: `Cache-Control: no-store`.
 * Non-members get 404 like every company route.
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { answerNoStore } from './respond'
import { companyMember, serviceBody, sessionMemberNow } from './guards'

export const minutesRoute = new Hono()
const { minutes } = services

minutesRoute.get('/google/minutes-folder', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.folderSetting(member))
})

minutesRoute.put('/google/minutes-folder', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.setFolder(member, c.var.body))
})

minutesRoute.post('/me/minutes/check', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await minutes.check(member))
})

minutesRoute.get('/me/minutes/arrivals', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.arrivals(member))
})

minutesRoute.get('/me/minutes/auto-read', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.autoRead(member))
})

minutesRoute.put('/me/minutes/auto-read', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.setAutoRead(member, c.var.body))
})

minutesRoute.post('/me/minutes/item/:recordId/read-request', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await minutes.requestReading(member, c.req.param('recordId'), c.var.body))
})

minutesRoute.post('/me/minutes/item/:recordId/skip', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.skipReading(member, c.req.param('recordId'), c.var.body))
})

minutesRoute.put('/me/minutes/item/:recordId/auto-series', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.setAutoSeries(member, c.req.param('recordId'), c.var.body))
})

minutesRoute.get('/me/minutes/item/:recordId/text', companyMember, async (c) => {
  const member = c.var.member
  // The session and the membership read again after Google answered (signed out, removed or their role changed meanwhile).
  return answerNoStore(c, await minutes.text(member, c.req.param('recordId'), { current: () => sessionMemberNow(c, member) }))
})

minutesRoute.get('/me/minutes/item/:recordId/findings', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.findings(member, c.req.param('recordId')))
})

minutesRoute.post('/me/minutes/item/:recordId/findings/hide', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.hideFindings(member, c.req.param('recordId'), c.var.body))
})

minutesRoute.post('/me/minutes/item/:recordId/findings/put-back', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.putBackFindings(member, c.req.param('recordId'), c.var.body))
})

minutesRoute.post('/me/minutes/item/:recordId/bundle', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await minutes.linkBundle(member, { kind: 'human', source: null }, c.req.param('recordId'), c.var.body))
})

minutesRoute.post('/me/minutes/item/:recordId/no-bundle', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.noBundle(member, { kind: 'human', source: null }, c.req.param('recordId'), c.var.body))
})

minutesRoute.get('/me/minutes/item/:recordId/bundle-question', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.bundleQuestion(member, c.req.param('recordId')))
})

minutesRoute.get('/me/minutes/bundle-questions', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, minutes.bundleQuestions(member))
})
