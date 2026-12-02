// The new 受け箱's access to the main process (src/shared/ipc/electron-api.ts): one small read port. Main reads
// 「決めること」 with the member's session on the title bar's watcher's moments, only while the switch is on here.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import { DECIDE_NONE, type DecideState } from '../../../shared/decide-inbox'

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
