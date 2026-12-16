import { createContext } from 'react'
import type { ClaudeCodeStatus } from '../../../shared/ipc-contract'

/**
 * The chat's Claude Code sign-in (useAgentAuth), for a conversation whose turn failed because Anthropic no longer
 * accepts the login: its error shows the sign-in card in place. Null outside the chat panel (the plain error shows).
 */
export interface ClaudeSignInState {
  status: ClaudeCodeStatus | null
  /** The folder the chat runs in, where the sign-in is checked and started. */
  root: string | undefined
  recheck: () => void
}

export const ClaudeSignInContext = createContext<ClaudeSignInState | null>(null)
