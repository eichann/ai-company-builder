/**
 * 「仕事の説明」 (services/work-stories.ts, which holds every rule).
 *
 * Mounted at /api/companies/:companyId (the person's own screens):
 *   GET  /work-stories                               those handed over that they read (the admin console's list)
 *   GET  /work-stories/:storyId                      the story, its versions, the caller's own draft
 *   GET  /work-stories/:storyId/versions/:version    one version, whole
 *   POST /work-stories/:storyId/hand-over            { requestId, recordVersion, rev, hash, assignee, to?, due? }
 *   POST /work-stories/:storyId/propose              { requestId, recordVersion, rev, hash, due? }
 *   POST /work-stories/:storyId/versions/:version/agree   { requestId, recordVersion, hash, due? }
 *   POST /work-stories/:storyId/discard-draft        { rev }
 * These four are a person's press: no AI token reaches them.
 *
 * Mounted at /api/records-ai (the member's AI in a consultation; a token bound to a run is refused, 403 NOT_IN_STEP):
 *   POST /work-stories                               begin one { story, requestId }
 *   GET  /work-stories/:storyId   GET /work-stories/:storyId/versions/:version
 *   PUT  /work-stories/:storyId/draft                { story, rev, base }
 */
import { Hono, type Context } from 'hono'
import { services } from '../composition'
import { NOT_IN_STEP } from '../services/not-in-step'
import { aiActs, aiReads, companyMember, serviceBody } from './guards'
import { aiActor, holderAgain } from './record-ai-auth'
import type { RecordTokenHolder } from '../services/record-ai-tokens'
import { answer, answerNoStore } from './respond'

const { workStories } = services

export const workStoriesRoute = new Hono()
workStoriesRoute.get('/work-stories', companyMember, c => answerNoStore(c, workStories.list(c.var.member)))
workStoriesRoute.get('/work-stories/:storyId', companyMember, c => answerNoStore(c, workStories.get(c.var.member, c.req.param('storyId'))))
workStoriesRoute.get('/work-stories/:storyId/versions/:version', companyMember, c =>
  answerNoStore(c, workStories.version(c.var.member, c.req.param('storyId'), Number(c.req.param('version')))))
workStoriesRoute.post('/work-stories/:storyId/hand-over', companyMember, serviceBody, c => answer(c, workStories.handOver(c.var.member, c.req.param('storyId'), c.var.body)))
workStoriesRoute.post('/work-stories/:storyId/propose', companyMember, serviceBody, c => answer(c, workStories.propose(c.var.member, c.req.param('storyId'), c.var.body)))
workStoriesRoute.post('/work-stories/:storyId/versions/:version/agree', companyMember, serviceBody, c =>
  answer(c, workStories.agree(c.var.member, c.req.param('storyId'), Number(c.req.param('version')), c.var.body)))
workStoriesRoute.post('/work-stories/:storyId/discard-draft', companyMember, serviceBody, c => answer(c, workStories.discardDraft(c.var.member, c.req.param('storyId'), c.var.body)))

/** The token as it is now (after the body was read), when it is a consultation's; else the refusal. */
function consultation(c: Context, holder: RecordTokenHolder, needs: 'read' | 'act'): RecordTokenHolder | Response {
  const now = holderAgain(c, holder, needs)
  if (now instanceof Response) return now
  return now.run ? c.json({ error: NOT_IN_STEP.error, code: NOT_IN_STEP.code }, 403) : now
}

export const recordsAiWorkStoriesRoute = new Hono()
recordsAiWorkStoriesRoute.post('/work-stories', aiActs, serviceBody, (c) => {
  const h = consultation(c, c.var.holder, 'act')
  return h instanceof Response ? h : answer(c, workStories.create(h.member, aiActor(c, h), c.var.body), 201)
})
recordsAiWorkStoriesRoute.get('/work-stories/:storyId', aiReads, (c) => {
  const h = consultation(c, c.var.holder, 'read')
  return h instanceof Response ? h : answerNoStore(c, workStories.get(h.member, c.req.param('storyId')))
})
recordsAiWorkStoriesRoute.get('/work-stories/:storyId/versions/:version', aiReads, (c) => {
  const h = consultation(c, c.var.holder, 'read')
  return h instanceof Response ? h : answerNoStore(c, workStories.version(h.member, c.req.param('storyId'), Number(c.req.param('version'))))
})
recordsAiWorkStoriesRoute.put('/work-stories/:storyId/draft', aiActs, serviceBody, (c) => {
  const h = consultation(c, c.var.holder, 'act')
  return h instanceof Response ? h : answer(c, workStories.saveDraft(h.member, c.req.param('storyId'), c.var.body))
})
