// とまり's hand-offs to consultations (features/tomari/handoff.ts, piece T7):
//   tomari:handedConsultations(companyId)  ⑥ 「とまりから」: the consultations とまり started for the member signed in now
//                                          (ids only, from とまり's file; the main window's main frame only — its list
//                                          shows the mark)
//   tomari:observeHandoff(companyId, sessionId, status)  today's status (state and kind, no words) of a consultation とまり
//                                          handed a request to, open in a tab this run did not start (T12's fix): the
//                                          same translation; main window's main frame only, where とまり is shown
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { TomariHandoffs } from './handoff'
import type { TomariStore } from './store'
import { parseWindowStatus, validSessionId } from '../../../shared/chat-windows'

export function registerTomariHandoffIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: {
  handoffs: Pick<TomariHandoffs, 'handedConsultations' | 'observe'>
  /** The member signed in now (the handle the status is written through). */
  store: Pick<TomariStore, 'forSignedIn'>
  /** とまり is shown to the member in this company (T10's gate): none otherwise. */
  shown: (companyId: string) => Promise<boolean>
  /** The event came from the main window's main frame (chat-windows `showsConsultation(event, companyId, null)`). */
  fromMainWindow: (event: E, companyId: string) => boolean
}): void {
  ipc.handle('tomari:handedConsultations', async (event, companyId: unknown) => {
    if (typeof companyId !== 'string' || !deps.fromMainWindow(event, companyId)) return []
    return (await deps.shown(companyId).catch(() => false)) ? deps.handoffs.handedConsultations(companyId) : []
  })
  ipc.handle('tomari:observeHandoff', async (event, companyId: unknown, sessionId: unknown, status: unknown) => {
    if (typeof companyId !== 'string' || !validSessionId(sessionId) || !deps.fromMainWindow(event, companyId)) return false
    const parsed = parseWindowStatus(status)
    if (!parsed) return false
    // The handle is taken before the gate is asked: a sign-in that changes meanwhile writes nothing.
    const handle = deps.store.forSignedIn(companyId)
    if (!handle || !(await deps.shown(companyId).catch(() => false))) return false
    return deps.handoffs.observe(handle, sessionId, { state: parsed.state, ...(parsed.kind ? { kind: parsed.kind } : {}) })
  })
}
