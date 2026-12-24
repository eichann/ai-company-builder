import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { UIMessage } from 'ai'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { useInView } from '../../../shared/hooks/useInView'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'

export interface ChatAutoScrollOptions {
  isShown: boolean
  isRestoringSession: boolean
  messages: UIMessage[]
  status: string
  /** The member is writing in the composer (its text would be lost sight of if the list moved). */
  isTyping: () => boolean
}

/**
 * Keeps the newest message in view while it streams — unless the member
 * scrolled up to read (more than 120 px from the bottom), and not during IME
 * composition (a scroll there moves the candidate window; it is done 180 ms
 * after composition ends). Opening a conversation (tab shown, history
 * restored) always starts at the bottom.
 *
 * A card that waits for the member's press comes first (`onCardWaits`): it is brought into view when it appears or the
 * conversation is opened — unless the member scrolled up to read or is writing; then `waitingAway` says it is out of view
 * (`showWaiting` goes there). While it is shown so, new words below do not move the list.
 *
 * All refs: scroll position and composition change constantly and nothing
 * renders from them (`waitingAway` alone changes with a card).
 */
export function useChatAutoScroll({ isShown, isRestoringSession, messages, status, isTyping }: ChatAutoScrollOptions) {
  // Composition state for auto-scroll
  const isInputComposingRef = useRef(false)
  const compositionEndTimerRef = useRef<number | null>(null)
  const pendingAutoScrollRef = useRef(false)

  // Auto-scroll refs
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  const shouldAutoScrollRef = useRef(true)
  const isShownRef = useLatestRef(isShown)

  // The part of a card that waits for the member, and whether the list stays at it.
  const waitingRef = useRef<HTMLElement | null>(null)
  const atWaitingRef = useRef(false)
  const [waitingAway, setWaitingAway] = useState(false)
  const watchWaiting = useInView<HTMLElement>(inView => setWaitingAway(!inView && waitingRef.current !== null))
  const showWaiting = useCallback(() => {
    const el = waitingRef.current
    if (!el) return
    atWaitingRef.current = true
    ;(el.closest('section') ?? el).scrollIntoView({ block: 'start' })
  }, [])
  const isTypingRef = useLatestRef(isTyping)
  const onCardWaits = useCallback((el: HTMLElement, waits: boolean) => {
    if (waits) {
      waitingRef.current = el
      watchWaiting(el)
      if (isShownRef.current && shouldAutoScrollRef.current && !isInputComposingRef.current && !isTypingRef.current()) showWaiting()
    } else if (waitingRef.current === el) {
      waitingRef.current = null
      watchWaiting(null)
      // Answered (or its time passed) where the list stood: what the AI does next is followed again.
      if (atWaitingRef.current) shouldAutoScrollRef.current = true
      atWaitingRef.current = false
    }
  }, [isShownRef, isTypingRef, showWaiting, watchWaiting])

  // History content mounts after restoration; hidden tabs have no layout.
  // Reset only on opening a chat, so reading older messages stays possible.
  useLayoutEffect(() => {
    if (!isShown || isRestoringSession) return
    shouldAutoScrollRef.current = true
    pendingAutoScrollRef.current = false
    const container = messagesContainerRef.current
    if (container) container.scrollTop = container.scrollHeight
    showWaiting()
  }, [isShown, isRestoringSession, showWaiting])

  // Attach after the message list actually mounts, not while the spinner is shown.
  // Only a move up stops following: the browser's own scroll anchoring moves the
  // view down a little when a reply grows, and that is not the member reading.
  const lastScrollTopRef = useRef(0)
  const container = useCallback(() => messagesContainerRef.current, [])
  useEventListener(container, 'scroll', () => {
    const element = messagesContainerRef.current
    if (!element) return
    const top = element.scrollTop
    if (element.scrollHeight - top - element.clientHeight < 120) shouldAutoScrollRef.current = true
    else if (top < lastScrollTopRef.current) shouldAutoScrollRef.current = false
    lastScrollTopRef.current = top
  }, { passive: true, enabled: isShown && !isRestoringSession })

  // Auto-scroll when messages change
  useEffect(() => {
    if (!isShown || isRestoringSession) return
    if (isInputComposingRef.current) {
      pendingAutoScrollRef.current = true
      return
    }
    // The member's own new message is followed, whatever waits.
    if (messages[messages.length - 1]?.role === 'user') atWaitingRef.current = false
    if (!shouldAutoScrollRef.current || atWaitingRef.current) return
    pendingAutoScrollRef.current = false
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto' })
  }, [messages, status, isShown, isRestoringSession])

  // Content that grew after its render (a rich reply's frame, ChatFollowContext): the same rule as new messages.
  const followIfFollowing = useCallback(() => {
    if (!isShownRef.current || isInputComposingRef.current || !shouldAutoScrollRef.current || atWaitingRef.current) return
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto' })
  }, [isShownRef])

  // Composition handling
  const flushAfterComposition = useCallback(() => {
    if (pendingAutoScrollRef.current) {
      pendingAutoScrollRef.current = false
      if (shouldAutoScrollRef.current && !atWaitingRef.current) {
        messagesEndRef.current?.scrollIntoView({ behavior: 'auto' })
      }
    }
  }, [])

  const onCompositionStateChange = useCallback((isComposing: boolean) => {
    if (isComposing) {
      if (compositionEndTimerRef.current != null) {
        window.clearTimeout(compositionEndTimerRef.current)
        compositionEndTimerRef.current = null
      }
      isInputComposingRef.current = true
      return
    }

    if (compositionEndTimerRef.current != null) {
      window.clearTimeout(compositionEndTimerRef.current)
    }
    compositionEndTimerRef.current = window.setTimeout(() => {
      compositionEndTimerRef.current = null
      isInputComposingRef.current = false
      flushAfterComposition()
    }, 180)
  }, [flushAfterComposition])

  // A pending composition-end timer must not fire after the tab closed.
  useLayoutEffect(() => () => {
    if (compositionEndTimerRef.current != null) {
      window.clearTimeout(compositionEndTimerRef.current)
    }
  }, [])

  return { messagesEndRef, messagesContainerRef, onCompositionStateChange, followIfFollowing, onCardWaits, waitingAway, showWaiting }
}
