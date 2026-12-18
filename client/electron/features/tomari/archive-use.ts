// What とまり tells the putting away of consultations (features/chat-history/auto-archive.ts, archive memo stage B):
// whether its hand-off to a consultation is still under way (never put away meanwhile), and whether とまり started it
// (an app-started consultation). Read from the signed-in member's とまり; unreadable → both throw (the caller is unsure).
import type { ConsultationUse } from '../chat-history/auto-archive'
import type { TomariHandoffStatus } from '../../../shared/tomari-requests'

/** とまり's hand-off is not over: it still works, waits for the member, or waits its turn. */
const TOMARI_UNDERWAY: ReadonlySet<TomariHandoffStatus> = new Set(['queued', 'working', 'needsYou'])

/** The とまり facts, from the signed-in member's とまり (null: it cannot be read now → unsure, so both throw). */
export function tomariConsultationUse(read: (companyId: string) => { health: 'ok' | 'restored' | 'unreadable'; state: { requests: ReadonlyArray<{ handoff?: { sessionId: string; status: TomariHandoffStatus } | null }> } } | null): Pick<ConsultationUse, 'tomariWorking' | 'tomariStarted'> {
  const handoffs = (companyId: string) => {
    const view = read(companyId)
    // Put back from its backup or unreadable: it may lack the newest hand-off (as `startedByTomariAnywhere` counts it).
    if (!view || view.health !== 'ok') throw new Error('とまりの記録を読めません。')
    return view.state.requests.flatMap(r => r.handoff ? [r.handoff] : [])
  }
  return {
    tomariWorking: (companyId, sessionId) => handoffs(companyId).some(h => h.sessionId === sessionId && TOMARI_UNDERWAY.has(h.status)),
    tomariStarted: (companyId, sessionId) => handoffs(companyId).some(h => h.sessionId === sessionId),
  }
}
