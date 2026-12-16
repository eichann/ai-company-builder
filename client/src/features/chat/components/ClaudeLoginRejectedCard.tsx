import { useContext } from 'react'
import { ClaudeSignInContext } from '../claudeSignInContext'
import { ClaudeSignInCard } from './ClaudeSignInCard'

/**
 * Where a turn failed because Anthropic no longer accepts the Claude login (the chat server's
 * `CLAUDE_LOGIN_REJECTED_WORDS`): the sign-in card in place, and once signed in again, the failed
 * message sent again on the member's press (the conversation asks the chat's status again when
 * the error arrives, so the account shown is the one signed in now).
 */
export function ClaudeLoginRejectedCard({ onRetry }: { onRetry?: () => void }) {
  const signIn = useContext(ClaudeSignInContext)
  if (!signIn) return null
  return (
    <ClaudeSignInCard status={signIn.status} root={signIn.root} onRecheck={signIn.recheck} rejected
      onSignedIn={onRetry && { label: 'もう一度送る', run: onRetry }} />
  )
}
