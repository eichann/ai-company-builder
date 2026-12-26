// 「決めること」 (`GET /me/decide`, the new 受け箱: notifications.md "The new 受け箱") asked once for everyone in the app that
// needs it at the same moment (`ipc-and-main-process.md` "Shared reads"): one small role reader over the shared
// `InFlightReads` — per server × session × company, numbered, an answer whose scope changed meanwhile `discarded`. The
// session stays here (Cookie header); nothing is kept once a read has settled.

import type { InFlightReads, SharedRead } from './in-flight-reads'
import type { DecideRead } from '../../shared/decide-inbox'
import { APPROVAL_KINDS_HEADER, APPROVAL_KIND_SKILL_SHARE } from '../../../shared/types/approvals'
import { DECIDE_QUESTIONS_QUERY, DECIDE_SET_ROWS_QUERY } from '../../../shared/types/decide-list'

const DRAWN = `${DECIDE_SET_ROWS_QUERY}&${DECIDE_QUESTIONS_QUERY}`

export interface DecideReads {
  /**
   * `GET /me/decide` of the company, shared with whoever asks it at the same time (null value: no answer at all);
   * `handed`: `?include=handed`, 頼まれごと too (a read of its own: the two answers are never shared). Both say the app draws
   * a set's row (`DECIDE_SET_ROWS_QUERY`) and the questions of 「人に聞いて続ける」 (`DECIDE_QUESTIONS_QUERY`).
   */
  decide(companyId: string, handed?: boolean): Promise<SharedRead<DecideRead>>
  /** `GET /me/decide/ai-done` (「AI が済ませたもの」), shared the same way. */
  aiDone(companyId: string): Promise<SharedRead<DecideRead>>
}

export interface DecideReadsDeps {
  baseUrl: () => string
  cookies: () => string[]
  reads: InFlightReads
  fetch?: typeof fetch
  timeoutMs?: number
}

export function createDecideReads(deps: DecideReadsDeps): DecideReads {
  async function get(companyId: string, path = '/me/decide'): Promise<DecideRead> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await (deps.fetch ?? fetch)(`${base}/api/companies/${encodeURIComponent(companyId)}${path}`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000),
        // 決めること holds a Skill asked to be shared only for an app that shows its card (approvals.md).
        headers: { Cookie: cookies.join('; '), [APPROVAL_KINDS_HEADER]: APPROVAL_KIND_SKILL_SHARE },
      })
      return { status: res.status, json: await res.json().catch(() => null) as NonNullable<DecideRead>['json'] }
    } catch {
      return null
    }
  }
  return {
    decide: (companyId, handed) => handed === true
      ? deps.reads.read(companyId, 'decideHanded', () => get(companyId, `/me/decide?include=handed&${DRAWN}`))
      : deps.reads.read(companyId, 'decide', () => get(companyId, `/me/decide?${DRAWN}`)),
    aiDone: companyId => deps.reads.read(companyId, 'decideAiDone', () => get(companyId, '/me/decide/ai-done')),
  }
}
