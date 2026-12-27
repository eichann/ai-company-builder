/**
 * 「人に聞いて続ける」: the question a waiting work asks a person, for the two who press on it — the work's own person and the
 * one asked. Rules: services/run-questions.ts; shapes: shared/types/run-questions.ts. A person's session only: no AI token
 * reaches these routes, so an AI can neither send a question nor answer one.
 *
 * Mounted at /api/companies/:companyId:
 *   GET  /run-questions                             MemberQuestions
 *   POST /run-questions/:questionId/press           { to, question, reminders? } as on screen (the work's person)
 *   POST /run-questions/:questionId/ask-another     { to: { member }, question, reminders? }  (the work's person)
 *   POST /run-questions/:questionId/stop-reminders                                (the work's person)
 *   POST /run-questions/:questionId/answer-self     { text, heard? }              (the work's person)
 *   POST /run-questions/:questionId/take-back                                     (the work's person)
 *   POST /run-questions/:questionId/answer          { text }                      (the one asked)
 *   POST /run-questions/:questionId/hand-back       { why: 'unknown' | 'not_mine' } (the one asked)
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { answer, answerNoStore } from './respond'
import { companyMember, serviceBody } from './guards'

export const runQuestionsRoute = new Hono()
const { runQuestions } = services
/** The routes' guard lets only a signed-in person's session through. */
const BY = { kind: 'human' } as const

runQuestionsRoute.get('/run-questions', companyMember, c => answerNoStore(c, { ok: true, value: runQuestions.mine(c.var.member) }))
runQuestionsRoute.post('/run-questions/:questionId/press', companyMember, serviceBody, c => answer(c, runQuestions.press(c.var.member, BY, c.req.param('questionId'), c.var.body)))
runQuestionsRoute.post('/run-questions/:questionId/ask-another', companyMember, serviceBody, c => answer(c, runQuestions.askAnother(c.var.member, BY, c.req.param('questionId'), c.var.body)))
runQuestionsRoute.post('/run-questions/:questionId/stop-reminders', companyMember, c => answer(c, runQuestions.stopReminders(c.var.member, BY, c.req.param('questionId'))))
runQuestionsRoute.post('/run-questions/:questionId/answer-self', companyMember, serviceBody, c => answer(c, runQuestions.answerSelf(c.var.member, BY, c.req.param('questionId'), c.var.body)))
runQuestionsRoute.post('/run-questions/:questionId/take-back', companyMember, c => answer(c, runQuestions.takeBack(c.var.member, BY, c.req.param('questionId'))))
runQuestionsRoute.post('/run-questions/:questionId/answer', companyMember, serviceBody, c => answer(c, runQuestions.answer(c.var.member, BY, c.req.param('questionId'), c.var.body)))
runQuestionsRoute.post('/run-questions/:questionId/hand-back', companyMember, serviceBody, c => answer(c, runQuestions.handBack(c.var.member, BY, c.req.param('questionId'), (c.var.body as { why?: unknown } | null)?.why)))
