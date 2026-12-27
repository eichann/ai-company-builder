// 「AI の番」 run automatically (stage 2 S10, .claude/rules/ai-turns.md):
//   aiTurns:settings  the company's 「自動で進める」 and its limits
//   aiTurns:stopConfirmed  the stop policy is confirmed by the server (else nothing starts by itself)
//   aiTurns:claim     take a record's AI turn for a hidden consultation (one PC wins)
//   aiTurns:settle    after the turn: done / failed / put back to 「AI の番」
//   aiTurns:stopCorrection  ［直すのをやめる］ of ［AI に直してもらう］ (correction-runs.ts; any window: the member's press)
//   aiTurns:retry     「もう一度」: the server's run held for a person goes back to the AI (S10b)
//   aiTurns:pluginTurns  the member's records at a business plugin's ai_turn step (C5, plugin-steps.md)
//   aiTurns:jobTurns  the member's scheduled jobs' occurrences this app can run (jobs.md, B PR 5a-2)
//   aiTurns:outsideWorkTurns  the member's event-started outside works this app can run (server outside-works.md)
//   aiTurns:jobContinuable  the 「自動」 job runs this app holds now (クラウド実行 Level 2: ［クラウドで続ける］ is offered for them)
//   aiTurns:jobHandOver     ［クラウドで続ける］: hand one to the member's own cloud runner (any window of the app: the member's press)
// Only the main window runs AI turns: other windows are refused.

import { MAX_STEP_SITE_READS } from '../../../../shared/core/step-site-reads'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { PathGuard } from '../ports'
import type { AiTurnClaims } from './claims'

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200

/** What the member asked to be corrected (its length is the claim's to judge). */
const isCorrection = (v: unknown): v is { words: string; run: string | null } => {
  const c = typeof v === 'object' && v !== null ? v as { words?: unknown; run?: unknown } : {}
  return typeof c.words === 'string' && (c.run === null || str(c.run))
}

export function registerAiTurnsIpc(ipc: IpcRegistrar, deps: { claims: AiTurnClaims; isMainWindow: (senderId: number) => boolean; paths: PathGuard }): void {
  const { claims, isMainWindow, paths } = deps
  ipc.handle('aiTurns:settings', (_event, companyId) => claims.settings(str(companyId) ? companyId : ''))
  ipc.handle('aiTurns:stopConfirmed', (event, companyId) =>
    isMainWindow(event.sender.id) && str(companyId) ? claims.stopPolicyConfirmed(companyId) : false)
  ipc.handle('aiTurns:claim', (event, companyId, recordId, expectedVersion, conversationId, companyRoot, correction, siteWindows) => {
    // The company folder: where a company Skill pinned as a plugin step's procedure is read (plugin-steps.md).
    let root: string | null = null
    if (companyRoot !== undefined && companyRoot !== null) {
      try { root = paths.validate(String(companyRoot)) } catch { return { claimed: false, reason: 'not-allowed' } as const }
    }
    if (!isMainWindow(event.sender.id) || !str(companyId) || !str(recordId) || typeof expectedVersion !== 'number' || !str(conversationId)) {
      return { claimed: false, reason: 'not-allowed' } as const
    }
    return claims.claim(companyId, recordId, expectedVersion, conversationId, root, isCorrection(correction) ? { words: correction.words, run: correction.run } : null,
      Array.isArray(siteWindows) ? siteWindows.filter(str).slice(0, MAX_STEP_SITE_READS) : [])
  })
  ipc.handle('aiTurns:stopCorrection', (_event, companyId, key, runId) =>
    str(companyId) && str(key) && (runId === null || str(runId)) ? claims.stopCorrection(companyId, key, runId) : { ok: false as const, error: '入力が正しくありません。' })
  ipc.handle('aiTurns:settle', (event, companyId, recordId) =>
    isMainWindow(event.sender.id) && str(companyId) && str(recordId) ? claims.settle(companyId, recordId) : { outcome: 'unknown' } as const)
  ipc.handle('aiTurns:retry', (event, companyId, recordId) =>
    isMainWindow(event.sender.id) && str(companyId) && str(recordId) ? claims.retry(companyId, recordId) : { ok: false })
  ipc.handle('aiTurns:pluginTurns', (event, companyId) =>
    isMainWindow(event.sender.id) && str(companyId) ? claims.pluginTurns(companyId) : [])
  ipc.handle('aiTurns:jobTurns', (event, companyId) =>
    isMainWindow(event.sender.id) && str(companyId) ? claims.jobTurns(companyId) : [])
  ipc.handle('aiTurns:outsideWorkTurns', (event, companyId) =>
    isMainWindow(event.sender.id) && str(companyId) ? claims.outsideWorkTurns(companyId) : [])
  ipc.handle('aiTurns:jobContinuable', (_event, companyId) => (str(companyId) ? claims.jobContinuable(companyId) : []))
  ipc.handle('aiTurns:jobHandOver', (_event, companyId, occurrenceId) =>
    str(companyId) && str(occurrenceId) ? claims.jobHandOver(companyId, occurrenceId) : { ok: false, reason: 'この仕事は、いまこの PC で進めていません。' })
}
