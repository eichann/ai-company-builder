import type { UIMessage } from 'ai'
import type { ChatSession } from '../../../shared/chat-history'
import { sessionMessageToUIMessage } from './chatSessionMessages'

/**
 * The lines the app wrote into a kept conversation's store (`appLine`: とまり's 「終わりました」 and the like) that the tab
 * does not show yet, in the store's order, to append. Only app lines — never a reply or the member's words, which the tab
 * itself owns — and only ones missing by id, so a line is never shown twice.
 */
export function storedAppLinesToAdd(current: readonly Pick<UIMessage, 'id'>[], stored: ChatSession['messages']): UIMessage[] {
  const shown = new Set(current.map(m => m.id))
  return stored.filter(m => m.appLine === true && !shown.has(m.id)).map(sessionMessageToUIMessage)
}
