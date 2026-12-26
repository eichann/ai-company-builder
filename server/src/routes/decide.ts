/**
 * 「決めること」 of the new inbox (`.claude/rules/decide-list.md`). Mounted at /api/companies/:companyId; the member's
 * session only — a record token or a run token is no session (401). Rules: services/decide-list.ts; contract
 * shared/types/decide-list.ts.
 *
 *   GET /me/decide         → DecideListAnswer (the member's own, built now; writes nothing);
 *                            `?include=handed` adds the member's other tasks (頼まれごと); another type's work that
 *                            first came to the member is listed to every app (decide-list.md); `?sets=rows`: the app
 *                            draws a set's row, so a set of only a mail draft comes as a row of its own;
 *                            `?corrections=rows`: and the row of a set being corrected; `?questions=rows`: the app draws
 *                            questions (services/run-questions.ts), so they come beside the list, in no total, and the
 *                            works that wait for them are not listed as stopped ones
 *   GET /me/decide/ai-done → AiDoneAnswer (「AI が済ませたもの」: the member's own messages the AI closed; writes nothing)
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { companyMember } from './guards'
import { APPROVAL_KINDS_HEADER, approvalKindsOf } from '../../shared/types/approvals'

export const decideRoute = new Hono()
const { decideList, notifications, preparedPress, runQuestions } = services

decideRoute.get('/me/decide', companyMember, async (c) => {
  c.header('Cache-Control', 'no-store')
  // Read before the sets: a run closing in between then has its set, whose items are never held back. A failed read hides nothing.
  const preparing = await preparedPress.preparing(c.var.member).catch(() => new Set<string>())
  // The member's own sets still to press, so one set is one row (「確かめて送る（N件）」); a failed read leaves the rows as they were.
  const pending = await preparedPress.pendingSets(c.var.member).catch(() => [])
  const sets = c.req.query('corrections') === 'rows' ? pending : pending.filter(s => !s.correcting)
  for (const s of sets) if (!s.correcting) for (const id of s.itemIds) preparing.delete(id)
  const drawsQuestions = c.req.query('questions') === 'rows'
  const list = notifications.markSets(c.var.member.companyId, decideList.list(c.var.member, {
    sets, preparing, questions: drawsQuestions,
    handed: c.req.query('include') === 'handed',
    // A set's own row only for an app that draws it (`DECIDE_SET_ROWS_QUERY`).
    setRows: c.req.query('sets') === 'rows',
    // A Skill asked to be shared only for an app that shows its card (approvals.md "Skills asked to be shared").
    skillShare: approvalKindsOf(c.req.header(APPROVAL_KINDS_HEADER)).skillShare,
  }))
  const questions = drawsQuestions && list.available ? { questions: runQuestions.mine(c.var.member) } : {}
  return c.json({ success: true, data: { ...list, ...questions } }, 200)
})

decideRoute.get('/me/decide/ai-done', companyMember, (c) => {
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: decideList.aiDone(c.var.member) }, 200)
})
