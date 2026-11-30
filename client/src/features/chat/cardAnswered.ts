import { createContext } from 'react'

/**
 * A kept conversation (`KeptConversation.onCardAnswered`) that wants to know when the member answered one of its cards —
 * pressed it or declined it. Bookkeeping only (とまり's 「まだ押していないカード」): the card decides and acts as before.
 */
export const CardAnsweredContext = createContext<((cardId: string) => void) | null>(null)
