// 気づき's access to the main process (src/shared/ipc/electron-api.ts; notifications.md "気づき in the app"): small
// ports, each function taking its port last (default window.electronAPI). Main reads with the member's session and
// decides when (the company on screen, the window's focus, the review window, a change the title bar found); the
// panel (stage 1 PR 1-2) only reads what main holds and asks again when it opens.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import { NO_INSIGHTS, type InsightMarkInput, type InsightMarkResult, type InsightsState } from '../../../shared/insights'

export type InsightsReads = ElectronPort<'getInsightsState' | 'refreshInsights' | 'onInsightsChanged'>
export type InsightsWrites = ElectronPort<'markInsight'>

/** `listener` hears when this company's 気づき may have changed. Unsubscribing stops it. */
export function subscribeInsights(companyId: string, listener: () => void, reads: InsightsReads = window.electronAPI): () => void {
  let active = true
  const stop = reads.onInsightsChanged(change => { if (active && change.companyId === companyId) listener() })
  return () => { active = false; stop?.() }
}

export async function getInsightsState(companyId: string, reads: InsightsReads = window.electronAPI): Promise<InsightsState> {
  try { return (await reads.getInsightsState(companyId)) ?? NO_INSIGHTS } catch { return NO_INSIGHTS }
}

/** The panel opens: main reads again when its answer is older than a minute, and answers what it holds then. */
export async function refreshInsights(companyId: string, reads: InsightsReads = window.electronAPI): Promise<InsightsState> {
  try { return (await reads.refreshInsights(companyId)) ?? NO_INSIGHTS } catch { return NO_INSIGHTS }
}

/** A card's press (後回し / 要らない / which button opened something); the server keeps it for the member. */
export async function markInsight(companyId: string, key: string, input: InsightMarkInput, writes: InsightsWrites = window.electronAPI): Promise<InsightMarkResult> {
  try {
    return await writes.markInsight(companyId, key, input)
  } catch {
    return { success: false, code: null, error: '気づきの印を付けられませんでした。' }
  }
}
