/**
 * 「伝える」's window side (chat-and-agents.md "Passing words to another consultation"): the tab that shows the target
 * answers main's offer — `relay:begin` right before it sends (main writes 「送るところ」 first; false = do not send),
 * `relay:requeue` when the chat server refused the send as busy, `relay:settle` when it knows how it went. Only from
 * the main frame of a window that shows that consultation (chat-windows `showsConsultation`), and the mouth checks
 * the relay is that consultation's: another window, another company or another relay changes nothing.
 */
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { RelayMouth } from './mouth'

export interface RelayIpcDeps<E> {
  mouth: Pick<RelayMouth, 'begin' | 'requeue' | 'settle' | 'waiting'>
  showsConsultation: (event: E, companyId: string, sessionId: string) => boolean
}

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200

export function registerRelayIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: RelayIpcDeps<E>): void {
  const from = (event: E, companyId: unknown, sessionId: unknown) =>
    isId(companyId) && isId(sessionId) && deps.showsConsultation(event, companyId, sessionId)

  // `wait`: not now, but still this tab's to send later (「送るところ」 could not be written); otherwise refused for good.
  ipc.handle('relay:begin', (event: E, relayId: unknown, companyId: unknown, sessionId: unknown) => {
    if (!from(event, companyId, sessionId)) return { ok: false }
    if (deps.mouth.begin(relayId, companyId, sessionId)) return { ok: true }
    return deps.mouth.waiting(relayId, companyId, sessionId) ? { ok: false, wait: true } : { ok: false }
  })
  ipc.handle('relay:requeue', (event: E, relayId: unknown, companyId: unknown, sessionId: unknown) =>
    ({ ok: from(event, companyId, sessionId) && deps.mouth.requeue(relayId, companyId, sessionId) }))
  ipc.handle('relay:settle', (event: E, relayId: unknown, companyId: unknown, sessionId: unknown, outcome: unknown) =>
    ({ ok: from(event, companyId, sessionId) && deps.mouth.settle(relayId, companyId, sessionId, outcome) }))
}
