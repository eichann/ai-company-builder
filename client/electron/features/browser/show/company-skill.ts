// 「手順ができました」 → ［会社で使えるようにする］ (client/shared/browser-show/company-skill-card.ts), from main:
//   - `offer`: the consultation AI's ask to show the card (`browser_skill_draft` action `offer`). Main reads the member's own
//     draft again with their session and draws the card from what the server answered — never from the AI's words. A draft
//     without steps gets no card.
//   - `browserShow:makeCompanySkill`: the person's press, from a window showing a consultation of that company →
//     `POST /browser-skill-drafts/:draftId/company { expectedVersion }` with their session. The server decides (an owner /
//     admin's press writes and approves; anyone else's asks the owners and admins once).
//   - `browserShow:companySkillState`: the card drawn again reads its request's state (the member's own requests only).
// The AI has no path to the press: its tool only draws the card; the server's endpoint takes a person's session only.
// Part of the browser show/ module (ブラウザの「初回の見本から2周目の自動まで」): the one place this flow lives in main.
import { browserSkillWriteLine, parseBrowserSkillDeclaration } from '../../../../../shared/core/browser-skill'
import type { BrowserSkillRequestsView, BrowserSkillRequestView } from '../../../../../shared/types/browser-skill-requests'
import type { BrowserSkillDraftDetail } from '../../../../../shared/types/browser-skill-drafts'
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../../ipc/registrar'
import { appCardPart, type AppCardSink } from '../../../../shared/app-card'
import { BROWSER_COMPANY_ID_RE } from '../../../../shared/browser-plans'
import {
  COMPANY_SKILL_CARD, COMPANY_SKILL_WORDS as W, companySkillTitleOf, DRAFT_ID_RE, readCompanySkillTrial, type CompanySkillCardRef, type CompanySkillPressResult, type CompanySkillState,
  type CompanySkillTrial,
} from '../../../../shared/browser-show/company-skill-card'

const VERSION_RE = /^sha256:[0-9a-f]{64}$/
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export interface CompanySkillDeps {
  baseUrl: () => string
  cookies: () => string[]
  /** The member's own draft (features/browser/skill-drafts.ts), as the server answers it now. */
  draft(companyId: string, draftId: string): Promise<{ kind: 'ok'; value: BrowserSkillDraftDetail } | { kind: 'refused'; error: string | null } | { kind: 'no-answer' }>
  newId: () => string
  now: () => string
  fetch?: typeof fetch
  timeoutMs?: number
}

type Answer<T> = { kind: 'ok'; value: T } | { kind: 'refused'; error: string | null } | { kind: 'no-answer' }

/** What `offer` tells the AI (fixed words; the server's own sentence passed on when it refused). */
export const COMPANY_SKILL_AI_WORDS = Object.freeze({
  shown: (name: string) => `「${name}」の［会社で使えるようにする］のカードを出しました。押すのはユーザー本人です（あなたは押せません）。押したかどうかは、カードに出ます。`,
  noSteps: 'まだ SKILL.md がありません。先に手順を書いて save してから、offer してください。',
  changed: (version: string) => `下書きが直されていました（いまの版：${version}）。show で読み直してから、その版で offer してください。`,
  refused: (text: string) => `カードを出せませんでした：${text}`,
  failed: '下書きを読めませんでした（サーバーに届きませんでした）。少しあとで、もう一度お試しください。',
})

export function createCompanySkill(deps: CompanySkillDeps) {
  const doFetch = deps.fetch ?? fetch
  async function call<T>(companyId: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer<T>> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0 || !BROWSER_COMPANY_ID_RE.test(companyId)) return { kind: 'no-answer' }
    const headers: Record<string, string> = { Cookie: cookies.join('; ') }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    try {
      const res = await doFetch(`${base}/api/companies/${companyId}${path}`, {
        method, redirect: 'error', cache: 'no-store', headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(deps.timeoutMs ?? 120_000),
      })
      const json = await res.json().catch(() => null) as Record<string, unknown> | null
      if (res.status >= 200 && res.status < 300 && isMap(json) && isMap(json.data)) return { kind: 'ok', value: json.data as T }
      if (res.status >= 400 && res.status < 500) {
        // The server's sentence is plain Japanese for the member; anything else is not passed on.
        return { kind: 'refused', error: typeof json?.error === 'string' && json.error.length <= 300 ? json.error : null }
      }
      return { kind: 'no-answer' }
    } catch {
      return { kind: 'no-answer' }
    }
  }

  return {
    /** The AI's `offer`: the card for the member's own draft at `version`, drawn from the server's answer (or why not). */
    async offer(input: { companyId: string; conversationId: string | null; draftId: string; version: string; onAppCard: AppCardSink }): Promise<string> {
      if (!DRAFT_ID_RE.test(input.draftId) || !VERSION_RE.test(input.version)) return COMPANY_SKILL_AI_WORDS.failed
      const got = await deps.draft(input.companyId, input.draftId)
      if (got.kind === 'no-answer') return COMPANY_SKILL_AI_WORDS.failed
      if (got.kind === 'refused') return COMPANY_SKILL_AI_WORDS.refused(got.error ?? W.failed)
      const d = got.value
      if (d.version !== input.version) return COMPANY_SKILL_AI_WORDS.changed(d.version)
      if (d.steps.trim() === '') return COMPANY_SKILL_AI_WORDS.noSteps
      const parsed = parseBrowserSkillDeclaration(d.declaration)
      const card: CompanySkillCardRef = {
        id: deps.newId(), companyId: input.companyId, conversationId: input.conversationId, draftId: d.id, version: d.version,
        name: d.name, title: companySkillTitleOf(d.steps), domain: d.domain, writes: parsed.ok ? parsed.declaration.writes.slice(0, 20).map(browserSkillWriteLine) : [], at: deps.now(),
      }
      input.onAppCard(appCardPart(COMPANY_SKILL_CARD, card))
      return COMPANY_SKILL_AI_WORDS.shown(d.name)
    },

    /** The person's press. */
    async press(companyId: string, draftId: string, version: string): Promise<CompanySkillPressResult> {
      if (!DRAFT_ID_RE.test(draftId) || !VERSION_RE.test(version)) return { kind: 'refused', text: W.failed }
      const a = await call<BrowserSkillRequestView>(companyId, 'POST', `/browser-skill-drafts/${draftId}/company`, { expectedVersion: version })
      if (a.kind === 'ok') return a.value.state === 'approved' ? { kind: 'approved', name: a.value.name } : { kind: 'asked', name: a.value.name }
      return { kind: 'refused', text: a.kind === 'refused' && a.error ? a.error : W.failed }
    },

    /**
     * The latest of the member's own requests made from this draft (none: not asked yet, or cannot tell), and the latest
     * 送らない試し of it (`GET /browser-trials?draft=`: the member's own results only; null when none or not read).
     */
    async state(companyId: string, draftId: string): Promise<CompanySkillState> {
      if (!DRAFT_ID_RE.test(draftId)) return { kind: 'none', trial: null }
      const [a, t] = await Promise.all([
        call<BrowserSkillRequestsView>(companyId, 'GET', '/browser-skill-requests'),
        call<{ results?: unknown }>(companyId, 'GET', `/browser-trials?draft=${draftId}`),
      ])
      // null only when read and there is none; a result not read, malformed or another draft's says nothing (left out): the
      // card never says 「まだ試していません」 when it cannot tell.
      const results = t.kind === 'ok' && Array.isArray(t.value.results) ? t.value.results : undefined
      const read = results === undefined || results.length === 0 ? null : readCompanySkillTrial(results[0])
      const trial: CompanySkillTrial | null | undefined = results === undefined ? undefined
        : results.length === 0 ? null
          : read && read.draftId === draftId ? read : undefined
      const withTrial = trial === undefined ? {} : { trial }
      if (a.kind !== 'ok' || !Array.isArray(a.value.requests)) return { kind: 'none', ...withTrial }
      const mine = a.value.requests.filter(r => r.mine && r.draftId === draftId).sort((x, y) => (x.requestedAt < y.requestedAt ? 1 : -1))[0]
      return mine ? { kind: 'state', state: mine.state, mine: true, ...withTrial } : { kind: 'none', ...withTrial }
    },
  }
}
export type CompanySkill = ReturnType<typeof createCompanySkill>

const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200

export function registerCompanySkillIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: {
  companySkill: Pick<CompanySkill, 'press' | 'state'>
  /**
   * The event comes from the window showing that consultation of that company, or the main window (chat-windows' one
   * rule; a card without its conversation: the main window only). An app before 12-23 sent no conversation (undefined).
   */
  showsConsultation: (event: E, companyId: string, conversationId: string | null) => boolean
}): void {
  const conv = (v: unknown): string | null | false => (v === undefined || v === null ? null : id(v) ? v : false)
  ipc.handle('browserShow:makeCompanySkill', async (event, companyId, draftId, version, conversationId): Promise<CompanySkillPressResult> => {
    const c = conv(conversationId)
    return id(companyId) && id(draftId) && id(version) && c !== false && deps.showsConsultation(event, companyId, c)
      ? deps.companySkill.press(companyId, draftId, version)
      : { kind: 'refused', text: W.failed }
  })
  ipc.handle('browserShow:companySkillState', async (event, companyId, draftId, conversationId): Promise<CompanySkillState> => {
    const c = conv(conversationId)
    return id(companyId) && id(draftId) && c !== false && deps.showsConsultation(event, companyId, c) ? deps.companySkill.state(companyId, draftId) : { kind: 'none' }
  })
}
