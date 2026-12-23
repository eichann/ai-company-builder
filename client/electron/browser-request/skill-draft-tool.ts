/**
 * The consultation AI's tool for a Skill's draft (`browser_skill_draft` on the app's MCP server `acb_browser`;
 * agent-browser.md "A Skill's draft from a recording", PR 2): read and change the member's own draft made from their own
 * recordings. Given with `browser_work` (the same switch, an agent with `capabilities.browserOperator`, never an
 * unattended step: `browserInspectForTurn`). Main calls the server with the member's session; the server answers the
 * member's own drafts and recordings only and refuses a `browser.yaml` wider than the recordings gave.
 */
import { z } from 'zod'
import {
  BROWSER_SKILL_DRAFT_ACTIONS, BROWSER_SKILL_DRAFT_AI_WORDS as W, BROWSER_SKILL_DRAFT_DESCRIPTION, BROWSER_SKILL_DRAFT_TOOL,
  BROWSER_SKILL_DRAFT_TOOL_LIMITS, browserSkillDraftInput, draftDetailWords, draftsListWords, lastSendProblem,
} from '../../shared/browser-skill-drafts'
import type { BrowserSkillDraftDetail, BrowserSkillDraftsList } from '../../../shared/types/browser-skill-drafts'
import type { DraftsAnswer } from '../features/browser/skill-drafts'
import type { AppCardSink } from '../../shared/app-card'

export { BROWSER_SKILL_DRAFT_TOOL }

export const browserSkillDraftSchema = z.object({
  action: z.enum(BROWSER_SKILL_DRAFT_ACTIONS).describe('list（一覧）／ show（中身を読む）／ save（直す）／ remake（記録から作り直す）／ delete（消す）／ offer（会社で使えるようにするカードを出す）／ ask_example（やって見せてもらうカードを出して待つ）'),
  host: z.string().optional().describe('ask_example のとき：見せてもらうサイト（例：shop.example.com）。'),
  test: z.enum(['yes', 'none']).optional().describe('ask_example のとき：そのサイトに試験用の区分があるか（先にユーザーに聞く）。'),
  draft: z.string().optional().describe('下書きの id（bd_ で始まる）。show・save・delete で使う。remake では置き換える下書き。'),
  version: z.string().optional().describe('save と offer のとき：show で読んだ版（sha256: で始まる）。'),
  name: z.string().optional().describe('Skill の名前（半角の小文字・数字・-・_、64字まで）。save と remake で使える。'),
  steps: z.string().optional().describe('save のとき：SKILL.md の全文。'),
  declaration: z.string().optional().describe('save のとき：browser.yaml の全文（狭める直しだけ）。'),
  last_send: z.enum(['person', 'ai']).optional().describe('save で SKILL.md か browser.yaml を直すとき（必須）：最後の送るボタン（［申請する］など）を押す人。ユーザーに聞いた答え："person"＝毎回ご本人、"ai"＝AI も押してよい。答えが無ければ "person"。'),
  recordings: z.array(z.string()).optional().describe('remake のとき：本人の記録の id（br_ で始まる、5つまで、作った順）。'),
})

type Answer<T> = DraftsAnswer<T>

/** What the tool needs from main (features/browser/skill-drafts.ts over the member's session). */
export interface BrowserSkillDraftPlans {
  /** The switch: off = no tool this turn. */
  available(): boolean
  list(companyId: string): Promise<Answer<BrowserSkillDraftsList>>
  get(companyId: string, draftId: string): Promise<Answer<BrowserSkillDraftDetail>>
  save(companyId: string, draftId: string, body: { expectedVersion: string; name?: string; steps?: string; declaration?: string }): Promise<Answer<BrowserSkillDraftDetail>>
  remake(companyId: string, body: { recordingIds: string[]; name?: string; replaces?: string }): Promise<Answer<BrowserSkillDraftDetail>>
  remove(companyId: string, draftId: string): Promise<Answer<{ deleted: true }>>
  /**
   * 「手順ができました」's card for the member's own draft at that version (features/browser/show/company-skill.ts): drawn
   * from the server's answer into this turn's reply; the words back to the AI. Absent: no card (the action says so).
   */
  offer?(input: { companyId: string; conversationId: string | null; draftId: string; version: string; onAppCard: AppCardSink }): Promise<string>
  /**
   * 「やって見せてください」 (features/browser/show/example.ts): the card into this turn's reply, then the wait for the member;
   * the words back to the AI (the draft made from what was sent). Absent: no card (the action says so).
   */
  askExample?(input: { companyId: string; conversationId: string | null; host: string; test: 'yes' | 'none'; onAppCard: AppCardSink; signal?: AbortSignal }): Promise<string>
}

function refusedWords(a: Exclude<Answer<unknown>, { kind: 'ok' }>): string {
  if (a.kind === 'no-answer') return W.failed
  if (a.code === 'BROWSER_SKILL_DRAFT_CHANGED' && a.extra.version) return W.changed(a.extra.version)
  if (a.code === 'BROWSER_SKILL_DRAFT_WIDER') return W.wider(a.extra.problem ?? 'not-covered', a.extra.write ?? null)
  return W.refused(a.error ?? W.failed)
}

/** The tool for one turn of one company. Never throws for the AI. */
export function createBrowserSkillDraftTool(plans: BrowserSkillDraftPlans, companyId: string, turn: { conversationId: string | null; onAppCard?: AppCardSink; signal?: AbortSignal } = { conversationId: null }): { description: string; execute(args: unknown): Promise<string> } {
  let calls = 0
  return {
    description: BROWSER_SKILL_DRAFT_DESCRIPTION,
    async execute(args) {
      if (calls >= BROWSER_SKILL_DRAFT_TOOL_LIMITS.callsPerTurn) return W.tooMany
      const input = browserSkillDraftInput(args)
      if (!input) return W.badInput
      calls++
      try {
        switch (input.action) {
          case 'list': {
            const a = await plans.list(companyId)
            return a.kind === 'ok' ? draftsListWords(a.value) : refusedWords(a)
          }
          case 'show': {
            const a = await plans.get(companyId, input.draft)
            return a.kind === 'ok' ? draftDetailWords(a.value) : refusedWords(a)
          }
          case 'save': {
            const change = {
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.steps !== undefined ? { steps: input.steps } : {}),
              ...(input.declaration !== undefined ? { declaration: input.declaration } : {}),
            }
            // Who presses the last send: asked once among the questions, never assumed (no answer = the person).
            if (input.steps !== undefined || input.declaration !== undefined) {
              let declaration = input.declaration
              if (declaration === undefined && input.lastSend === 'person') {
                const now = await plans.get(companyId, input.draft)
                if (now.kind !== 'ok') return refusedWords(now)
                declaration = now.value.declaration
              }
              const problem = lastSendProblem(input.lastSend, declaration ?? '')
              if (problem) return problem === 'missing' ? W.lastSendMissing : W.lastSendNotPerson
            }
            const a = await plans.save(companyId, input.draft, { expectedVersion: input.version, ...change })
            return a.kind === 'ok' ? `${W.saved(a.value.version)}\n\n${draftDetailWords(a.value)}` : refusedWords(a)
          }
          case 'remake': {
            const a = await plans.remake(companyId, {
              recordingIds: input.recordings, ...(input.name !== undefined ? { name: input.name } : {}), ...(input.replaces !== undefined ? { replaces: input.replaces } : {}),
            })
            return a.kind === 'ok' ? draftDetailWords(a.value) : refusedWords(a)
          }
          case 'offer': {
            if (!plans.offer || !turn.onAppCard) return W.noOffer
            return await plans.offer({ companyId, conversationId: turn.conversationId, draftId: input.draft, version: input.version, onAppCard: turn.onAppCard })
          }
          case 'ask_example': {
            if (!plans.askExample || !turn.onAppCard) return W.noExample
            // The turn's signal: stopping or closing the consultation ends the wait at once (never a 10-minute 「使用中」).
            return await plans.askExample({ companyId, conversationId: turn.conversationId, host: input.host, test: input.test, onAppCard: turn.onAppCard, ...(turn.signal ? { signal: turn.signal } : {}) })
          }
          case 'delete': {
            const a = await plans.remove(companyId, input.draft)
            return a.kind === 'ok' ? W.deleted : refusedWords(a)
          }
        }
      } catch {
        return W.failed
      }
    },
  }
}
