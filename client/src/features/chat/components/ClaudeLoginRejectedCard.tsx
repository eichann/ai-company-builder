import { useContext, useEffect } from 'react'
import { ClaudeSignInContext } from '../claudeSignInContext'
import { ClaudeSignInCard } from './ClaudeSignInCard'

/**
 * Where a turn failed because Anthropic no longer accepts the Claude login (the chat server's
 * `CLAUDE_LOGIN_REJECTED_WORDS`): the sign-in card in place, and once signed in again, the failed
 * message sent again on the member's press. Asks the chat's status again on arrival, so the
 * account shown is the one signed in now and 「AI の番」 waits instead of failing again.
 */
export function ClaudeLoginRejectedCard({ onRetry }: { onRetry: () => void }) {
  const signIn = useContext(ClaudeSignInContext)
  const recheck = signIn?.recheck
  useEffect(() => { recheck?.() }, [recheck])
  if (!signIn) return null
  return (
    <ClaudeSignInCard status={signIn.status} root={signIn.root} onRecheck={signIn.recheck} rejected
      onSignedIn={{ label: 'もう一度送る', run: onRetry }} />
  )
}
