import { createContext } from 'react'

/**
 * A kept conversation (`KeptConversation.onCardAnswered`) that wants to know when the member answered one of its cards —
 * pressed it or declined it. Bookkeeping only (とまり's 「まだ押していないカード」): the card decides and acts as before.
 * Every kind marked `awaitsAnswer` (client/shared/app-card.ts) calls it with its card's id on both answers; a kind that
 * forgot would stay counted as not pressed (seen, never a silent 「済みました」).
 */
export const CardAnsweredContext = createContext<((cardId: string) => void) | null>(null)
