// とまり's hand-offs to consultations (features/tomari/handoff.ts, piece T7):
//   tomari:handedConsultations(companyId)  ⑥ 「とまりから」: the consultations とまり started for the member signed in now
//                                          (ids only, from とまり's file; the main window's main frame only — its list
//                                          shows the mark)
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { TomariHandoffs } from './handoff'

export function registerTomariHandoffIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: {
  handoffs: Pick<TomariHandoffs, 'handedConsultations'>
  /** とまり is shown to the member in this company (T10's gate): none otherwise. */
  shown: (companyId: string) => Promise<boolean>
  /** The event came from the main window's main frame (chat-windows `showsConsultation(event, companyId, null)`). */
  fromMainWindow: (event: E, companyId: string) => boolean
}): void {
  ipc.handle('tomari:handedConsultations', async (event, companyId: unknown) => {
    if (typeof companyId !== 'string' || !deps.fromMainWindow(event, companyId)) return []
    return (await deps.shown(companyId).catch(() => false)) ? deps.handoffs.handedConsultations(companyId) : []
  })
}
