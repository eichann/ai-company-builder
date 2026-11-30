/**
 * `chat:markOwnWords` (chat-and-agents.md "The person's own words"): the renderer asks, at the person's press, for a
 * mark for the words it is sending. Main gives one only from a window that shows that consultation (its main frame),
 * and only when the shell saw a real Enter or click on that very window a moment ago (`own-words.ts`). The answer is
 * the mark's id or null — never a reason the renderer could use to try again another way.
 */
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { OwnWordsMarks } from './own-words'

/** What the handler reads of the event: the sending window, for the press and for `showsConsultation`. */
type SenderEvent = IpcInvokeEvent & { sender: { id: number } }

export interface OwnWordsIpcDeps<E> {
  marks: Pick<OwnWordsMarks, 'issue'>
  /** The event came from the main frame of a window that shows this consultation (chat-windows `showsConsultation`). */
  showsConsultation: (event: E, companyId: string, sessionId: string) => boolean
}

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

export function registerOwnWordsIpc<E extends SenderEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: OwnWordsIpcDeps<E>): void {
  ipc.handle('chat:markOwnWords', (event: E, companyId: unknown, conversationId: unknown, text: unknown) => {
    if (!isText(companyId, 100) || !isText(conversationId, 100) || typeof text !== 'string') return { mark: null }
    if (!deps.showsConsultation(event, companyId, conversationId)) return { mark: null }
    return { mark: deps.marks.issue(event.sender.id, { companyId, conversationId, text }) }
  })
}
