import { createContext } from 'react'
import type { RelayMark } from '../../../shared/relay'

/**
 * Opens the conversation words came from (「とまりが伝えました」 → とまり's, pinned in the chat panel). The panel provides it
 * only while that conversation is there for the member (T10's gate); null = the bubble is not pressable.
 */
export const OpenRelaySourceContext = createContext<((mark: RelayMark) => void) | null>(null)
