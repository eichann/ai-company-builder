/**
 * 「伝える」's window side (chat-and-agents.md "Passing words to another consultation"): the tab that shows the target
 * answers main's offer — `relay:begin` right before it sends (main writes 「送るところ」 first; false = do not send),
 * `relay:requeue` when the chat server refused the send as busy, `relay:settle` when it knows how it went. Only from
 * the main frame of a window that shows that consultation (chat-windows `showsConsultation`), and the mouth checks
 * the relay is that consultation's: another window, another company or another relay changes nothing.
 */
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { RelayMouth } from './mouth'
import type { OwnWords } from '../../../shared/own-words'
import type { RelayCardAnswer, RelayCardStatus } from '../../../shared/relay-card'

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

/**
 * The card's side (shared/relay-card.ts): the conversation the words come from (today とまり's) reads its cards'
 * relays, and the person's ［伝える］ / ［やめる］ / ［取り消す］ on one. Only from the main frame of a window that shows that
 * conversation (`showsConsultation`); which conversations have cards, and what a press may send, is the source's
 * (`RelayCardPort`, とまり's wrapper composed by main.ts). A ［伝える］ carries a mark main issued at the person's real
 * press in that window (`chat:markOwnWords`, own-words.ts); it is redeemed here only for exactly the words the source
 * holds for that relay, in that conversation — never for words the window names.
 */
export interface RelayCardPort {
  statuses(companyId: string, sourceSessionId: string, relayIds: readonly string[]): Promise<Record<string, RelayCardStatus> | null>
  press(input: { companyId: string; sourceSessionId: string; relayId: string; redeem: (words: string) => OwnWords | null }): Promise<RelayCardAnswer>
  withdraw(companyId: string, sourceSessionId: string, relayId: string): RelayCardAnswer
}

export interface RelayCardIpcDeps<E> {
  cards: RelayCardPort
  /** The press's mark (own-words.ts `redeem`): used up, and counts only for exactly this company, conversation and text. */
  redeem: (markIds: unknown, target: { companyId: string; conversationId: string; text: string }) => OwnWords | null
  showsConsultation: (event: E, companyId: string, sessionId: string) => boolean
}

const REFUSED: RelayCardAnswer = { ok: false, reason: 'not-shown' }
const MAX_CARDS = 100

export function registerRelayCardIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: RelayCardIpcDeps<E>): void {
  const from = (event: E, companyId: unknown, sessionId: unknown): boolean =>
    isId(companyId) && isId(sessionId) && deps.showsConsultation(event, companyId, sessionId)

  ipc.handle('relay:cards', (event: E, companyId: unknown, sourceSessionId: unknown, relayIds: unknown) => {
    if (!from(event, companyId, sourceSessionId) || !Array.isArray(relayIds) || relayIds.length > MAX_CARDS || !relayIds.every(isId)) return null
    return deps.cards.statuses(companyId as string, sourceSessionId as string, relayIds as string[])
  })
  ipc.handle('relay:press', async (event: E, relayId: unknown, companyId: unknown, sourceSessionId: unknown, markId: unknown) => {
    if (!isId(markId)) return REFUSED
    let used = false
    const redeem = (words: string) => {
      used = true
      return deps.redeem([markId], { companyId: String(companyId), conversationId: String(sourceSessionId), text: words })
    }
    try {
      if (!from(event, companyId, sourceSessionId) || !isId(relayId)) return REFUSED
      return await deps.cards.press({ companyId: companyId as string, sourceSessionId: sourceSessionId as string, relayId, redeem })
    } finally {
      // A press refused before its mark was asked still uses it up (redeeming takes it whatever the text): it never
      // lingers as the person's own words for a later turn of that conversation (independent review).
      if (!used) redeem('')
    }
  })
  ipc.handle('relay:withdraw', (event: E, relayId: unknown, companyId: unknown, sourceSessionId: unknown) =>
    (from(event, companyId, sourceSessionId) && isId(relayId) ? deps.cards.withdraw(companyId as string, sourceSessionId as string, relayId) : REFUSED))
}
