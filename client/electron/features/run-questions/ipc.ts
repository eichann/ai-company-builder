// 「人に聞いて続ける」 (client/shared/run-questions.ts), from main: the member's questions, and one of them read, or pressed by the person before the main
// window. The server decides everything, with the member's session; nothing is kept here. After a press the question is
// read again: the card shows what it is, never what the press hoped for.
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { MemberQuestions } from '../../../../shared/types/run-questions'
import { questionIn, questionsOf, readQuestionPress, RUN_QUESTION_ID_RE, RUN_QUESTION_WORDS as W, type RunQuestionPress, type RunQuestionResult, type ShownQuestion } from '../../../shared/run-questions'

export interface RunQuestionsDeps {
  baseUrl: () => string
  cookies: () => string[]
  /** Something was pressed: 決めること reads again. */
  pressed: (companyId: string) => void
  fetch?: typeof fetch
  timeoutMs?: number
}

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/
type Answer = { status: number; body: { data?: unknown; error?: unknown; code?: unknown } | null } | null

const reminded = (p: { reminders?: true }) => (p.reminders ? { reminders: true } : {})
const PRESSES: { [K in Exclude<RunQuestionPress['kind'], 'read'>]: (press: Extract<RunQuestionPress, { kind: K }>) => [path: string, body: unknown] } = {
  send: p => ['press', { to: p.to, question: p.question, ...reminded(p) }],
  sendTo: p => ['ask-another', { to: { member: p.member }, question: p.question, ...reminded(p) }],
  stopReminders: () => ['stop-reminders', {}],
  answerSelf: p => ['answer-self', { text: p.text, heard: p.heard }],
  takeBack: () => ['take-back', {}],
  answer: p => ['answer', { text: p.text }],
  handBack: p => ['hand-back', { why: p.why }],
}

export function createRunQuestionsHttp(deps: RunQuestionsDeps) {
  async function call(companyId: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await (deps.fetch ?? fetch)(`${base}/api/companies/${companyId}/run-questions${path}`, {
        method, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, body: await res.json().catch(() => null) as NonNullable<Answer>['body'] }
    } catch { return null }
  }
  /** undefined: not read. */
  async function mine(companyId: string): Promise<MemberQuestions | undefined> {
    const a = await call(companyId, 'GET', '')
    return a?.status === 200 ? questionsOf(a.body?.data) : undefined
  }
  async function now(companyId: string, id: string): Promise<ShownQuestion | null | undefined> {
    const all = await mine(companyId)
    return all && questionIn(all, id)
  }

  async function card(companyId: string, id: string, press: RunQuestionPress): Promise<RunQuestionResult> {
    if (press.kind === 'read') {
      const q = await now(companyId, id)
      return q === undefined ? { ok: false, said: W.failed } : { ok: true, now: q }
    }
    const [path, body] = (PRESSES[press.kind] as (p: RunQuestionPress) => [string, unknown])(press)
    const a = await call(companyId, 'POST', `/${id}/${path}`, body)
    deps.pressed(companyId)
    const q = await now(companyId, id)
    if (a?.status === 200) {
      const used = (a.body?.data as { used?: unknown } | null | undefined)?.used
      // Not read after it: done all the same, and the card says so without the question.
      return { ok: true, now: q ?? null, ...(typeof used === 'boolean' ? { used } : {}) }
    }
    // Only what the question's own rules say (with a code) is for the member; a guard's words (`Unauthorized`…) are not.
    const refused = a && a.status >= 400 && a.status < 500 && a.status !== 401 && typeof a.body?.code === 'string' ? a.body.error : undefined
    const said = typeof refused === 'string' && refused.length <= 300 ? refused : q === undefined ? W.failed : W.unsure
    return { ok: false, said, ...(q !== undefined ? { now: q } : {}) }
  }
  return { card, mine }
}

export function registerRunQuestionsIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: ReturnType<typeof createRunQuestionsHttp> & {
  fromMainWindow: (event: E) => boolean
}): void {
  ipc.handle('runQuestions:mine', async (event, companyId): Promise<MemberQuestions | null> =>
    (typeof companyId === 'string' && COMPANY.test(companyId) && deps.fromMainWindow(event) ? await deps.mine(companyId) ?? null : null))
  ipc.handle('runQuestions:card', async (event, companyId, questionId, press): Promise<RunQuestionResult> => {
    const p = readQuestionPress(press)
    return typeof companyId === 'string' && COMPANY.test(companyId) && typeof questionId === 'string' && RUN_QUESTION_ID_RE.test(questionId) && p && deps.fromMainWindow(event)
      ? deps.card(companyId, questionId, p) : { ok: false, said: W.notHere }
  })
}
