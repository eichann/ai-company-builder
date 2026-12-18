import { createContext, type ReactNode } from 'react'

/**
 * What a kept conversation draws beside one of its app lines (by the line's id; `KeptConversation.appLineExtra`: とまり's
 * rows read now — a handed consultation's name, its question, ［答える］). The line's own words stay the app's fixed
 * words; null = nothing beside any line.
 */
export const AppLineExtraContext = createContext<((messageId: string) => ReactNode) | null>(null)
