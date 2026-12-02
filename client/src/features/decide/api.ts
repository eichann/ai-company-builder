// The new 受け箱's access to the main process (src/shared/ipc/electron-api.ts): one small read port. Main reads
// 「決めること」 with the member's session on the title bar's watcher's moments, only while the switch is on here.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import { AI_DONE_NONE, DECIDE_NONE, type AiDoneState, type DecideState } from '../../../shared/decide-inbox'
import type { AiDoneItemView } from '../../../../shared/types/decide-list'

export type DecideReads = ElectronPort<'watchDecide' | 'getDecideState' | 'onDecideChanged'>

/**
 * The switch is on for this company: main reads it now and on its moments, and `listener` hears when it may have changed
 * (also once at the start). Unsubscribing tells main the switch is off (it forgets what it read).
 */
export function subscribeDecide(companyId: string, listener: () => void, reads: DecideReads = window.electronAPI): () => void {
  let active = true
  const stop = reads.onDecideChanged(change => { if (active && change.companyId === companyId) listener() })
  void Promise.resolve(reads.watchDecide(companyId)).catch(() => {}).then(() => { if (active) listener() })
  return () => {
    active = false
    stop?.()
    void Promise.resolve(reads.watchDecide(null)).catch(() => {})
  }
}

export async function getDecideState(companyId: string, reads: DecideReads = window.electronAPI): Promise<DecideState> {
  try { return (await reads.getDecideState(companyId)) ?? DECIDE_NONE } catch { return DECIDE_NONE }
}

/** 「AI が済ませたもの」: read by main with the session, only while the switch is on (`none` hides it). */
export type AiDoneReads = ElectronPort<'getDecideAiDone' | 'onDecideChanged'>

/** `listener` hears each time main read 決めること of this company (its answer carries the time, so every read), and once now. */
export function subscribeAiDone(companyId: string, listener: () => void, reads: AiDoneReads = window.electronAPI): () => void {
  let active = true
  const stop = reads.onDecideChanged(change => { if (active && change.companyId === companyId) listener() })
  void Promise.resolve().then(() => { if (active) listener() })
  return () => { active = false; stop?.() }
}

export async function getAiDone(companyId: string, reads: AiDoneReads = window.electronAPI): Promise<AiDoneState> {
  try { return (await reads.getDecideAiDone(companyId)) ?? AI_DONE_NONE } catch { return AI_DONE_NONE }
}

/**
 * 「決めることに戻す」: the type's own person action the server listed for the row (`take_up` 「やることにする」, `reopen_for_reply`
 * 「返事が要る」), at the version it listed — the server decides (who, the state, the history, the version); after it the AI may
 * not set it aside / judge it 「返事は要らない」 again.
 * 決めること is read again on main's own moments (the records signal the write brings): never `watchDecide` from here,
 * which would make a company watched again after a company change or the switch going off while the press ran (Codex).
 */
export type AiDonePutBack = ElectronPort<'actOnTask'>

export async function putBackAiDone(companyId: string, item: AiDoneItemView, writes: AiDonePutBack = window.electronAPI): Promise<string | null> {
  if (!item.putBack) return 'この連絡は戻せません。'
  try {
    const r = await writes.actOnTask(companyId, item.recordId, { action: item.putBack, expectedVersion: item.version })
    return r.success ? null : r.offline ? 'サーバーとつながっていません。もう一度お試しください。' : r.error
  } catch {
    return '戻せませんでした。もう一度お試しください。'
  }
}
