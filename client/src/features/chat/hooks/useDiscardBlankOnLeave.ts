import { useEffect, useRef } from 'react'
import { deleteChatSessionIfBlank } from '../api'
import { isBlankWhenLeft, type LeftConversation } from '../model'

export interface DiscardBlankOptions {
  isShown: boolean
  companyId: string | undefined
  /** This conversation's id in the history store. */
  sessionId: string | null
  /** The tab's live state, read when the member leaves it. */
  readLeft: () => LeftConversation
  /** Closes this conversation's tab (the panel keeps at least one tab). */
  close: () => void
}

/**
 * A conversation the member opened and left for another without typing
 * anything goes away like a closed empty one: its tab closes and its stored
 * copy, if any, is deleted. Only a switch to another conversation makes a
 * mounted tab inactive (quitting, other panels and company switches unmount
 * or leave it active), so this runs exactly on that. Called after
 * useChatHistory: its synchronous save on leaving lands before the check.
 */
export function useDiscardBlankOnLeave({ isShown, companyId, sessionId, readLeft, close }: DiscardBlankOptions) {
  const shownRef = useRef(isShown)
  const wasShownRef = useRef(isShown)
  const latest = useRef({ companyId, sessionId, readLeft, close })
  latest.current = { companyId, sessionId, readLeft, close }
  shownRef.current = isShown

  useEffect(() => {
    const wasShown = wasShownRef.current
    wasShownRef.current = isShown
    if (isShown || !wasShown) return
    const { companyId, sessionId, readLeft } = latest.current
    if (!companyId || !isBlankWhenLeft(readLeft())) return
    let alive = true
    const closeIfStillLeft = () => {
      // The member may have come back or started typing meanwhile.
      if (alive && !shownRef.current && isBlankWhenLeft(latest.current.readLeft())) latest.current.close()
    }
    if (!sessionId) { closeIfStillLeft(); return () => { alive = false } }
    // Renamed, pinned or put away is known only to main, which decides on the stored copy (archive memo P5: one put
    // away is never "not listed, so blank"); a failure keeps the conversation.
    void deleteChatSessionIfBlank(companyId, sessionId).then(result => {
      if (result !== 'kept') closeIfStillLeft()
    }).catch(() => {})
    return () => { alive = false }
  }, [isShown])
}
