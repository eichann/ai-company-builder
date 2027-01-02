/**
 * The AI of a step something started asks a person, over HTTP: the same for whatever started it (step-arrivals, step-settled,
 * step-reply tests), which is what they check with it.
 */
import { expect } from 'vitest'
import { RUN_QUESTIONS_APP_VERSION } from '../../../shared/core/run-questions'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
type Call = (user: string, method: string, path: string, body?: unknown) => Promise<{ status: number; body: Json }>

export const ASKED = 'この前は、だれが立ち会いましたか？'
export const SO_FAR = '前の回の記録まで見た'

export function stepAsks({ call, db, company, to }: { call: Call; db: Json; company: string; to: string }) {
  const path = (p: string) => `/api/companies/${company}${p}`
  const run = (id: string) => db.prepare('SELECT * FROM ai_runs WHERE id = ?').get(id) as Json
  return {
    run,
    /** Its AI writes the question; it is with nobody yet. */
    async ask(user: string, of: { id: string; generation: number }) {
      const r = await call(user, 'POST', path(`/ai-runs/${of.id}/question`), { generation: of.generation, to: { member: to }, question: ASKED, soFar: SO_FAR })
      return { status: r.status, code: r.body?.code as string | undefined, id: r.body?.data?.id as string }
    },
    /** ［聞く］ by the work's person. */
    async press(user: string, id: string) {
      db.prepare(`INSERT INTO client_activity (user_id, company_id, client_version, last_seen_at, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET client_version = excluded.client_version`).run(to, company, RUN_QUESTIONS_APP_VERSION, new Date().toISOString(), new Date().toISOString())
      const r = await call(user, 'POST', path(`/run-questions/${id}/press`), { to: { member: to }, question: ASKED })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
    },
    takeBack: async (user: string, id: string) => (await call(user, 'POST', path(`/run-questions/${id}/take-back`), {})).status,
    /** What the one asked still has to answer. */
    withThem: async () => ((await call(to, 'GET', path('/run-questions'))).body.data.asked as Json[]).map(q => q.question as string),
    /** Whether the work goes on by it. */
    answer: async (id: string, text: string) => (await call(to, 'POST', path(`/run-questions/${id}/answer`), { text })).body?.data?.used as boolean | undefined,
    claim: (user: string, arrivalId: string, more: Json = { continues: true }) =>
      call(user, 'POST', path('/step-arrival-claims'), { arrivalId, deviceId: 'device-goes-on-0001', conversationId: `conv-goes-on-${arrivalId}`, ...more }),
  }
}
