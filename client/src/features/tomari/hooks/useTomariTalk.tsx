import { useCallback, useRef, useState, type ReactNode } from 'react'
import { plainPreviewText } from '../../../../shared/chat-history-summary'
import type { TurnEndReply } from '../../../../shared/inline-fix'
import { REPLY_NOT_ANSWERED_LINE, replyAnswerText, splitReply } from '../../../../shared/reply-answer'
import { defaultTomariCallKey, formatCallKey, type TomariCallKey } from '../../../../shared/tomari-settings'
import { useCommandHandler } from '../../../shared/commands/commands'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { readTomariCallKey, type TomariKeyReads } from '../api'
import { callKeyOpens, TOMARI_TALK_NO_WORDS, TOMARI_TALK_REFUSAL_TEXT, tomariShortAnswer } from '../model'
import { TomariCallStrip } from '../components/TomariCallStrip'
import { TomariTalkBox, type TalkAnswer, type TalkEditor, type TalkTurnLine } from '../components/TomariTalkBox'

const MAC = typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac')
/** How long the chat has to take a send before the box says it is not ready (and gives the words back). */
const TAKE_WITHIN_MS = 4_000

/** The chat's answer to a send (its turn's end, `inline-fix.ts` `turnEndOf`): the reply's parts, or why there are none. */
export type TomariTalkReply = TurnEndReply

/**
 * The words under the box for a reply that ended normally: its answer only (`reply-answer.ts`, the conversation's rule —
 * never a note the AI wrote between its tool calls), as the short answer; an answer without Japanese says so (D-O4b);
 * none at all points to the conversation.
 */
function shortAnswerOf(parts: Extract<TurnEndReply, { ok: true }>['parts']): string {
  const split = splitReply(parts, 'ended')
  if (split.kind === 'noAnswer' && split.reason === 'notJapanese') return REPLY_NOT_ANSWERED_LINE
  return tomariShortAnswer(replyAnswerText(parts, split), plainPreviewText) || TOMARI_TALK_NO_WORDS
}

/**
 * The member's words for とまり's pinned conversation, sent there as from its own composer: the chat asks main for the
 * person's mark at once (T4, the press that sent them is still fresh), sends, and answers when that turn ends.
 */
export interface TomariSendRequest {
  kind: 'pressedSend'
  text: string
  /** False once the box gave the words back (not taken in time): the chat then sends nothing. */
  wanted: () => boolean
  answer: (reply: TomariTalkReply) => void
}

type Place = 'inbox' | 'strip'

interface TalkInput {
  /** The account × company on screen (one とまり each); undefined = none. */
  scope: string | undefined
  /** T10's gate answered: とまり's conversation is offered to this member here. Nothing of this shows otherwise. */
  shown: boolean
  face: (size: 16 | 24) => ReactNode
  /** The app's voice input for a box (absent: no microphone). */
  mic?: (editor: TalkEditor, place: Place) => ReactNode
  /** Shows とまり's conversation in the chat (AppShell: the chat pane shown, the pinned conversation in front), at each send too. */
  onOpenConversation?: () => void
  /** Read again when it changes (AppShell: the settings opened or closed, where the key is chosen). */
  keyEpoch?: unknown
  keyReads?: TomariKeyReads
}

const isField = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

/**
 * The ways to call とまり (design §2-1, §2-2, piece T11): the box at the top of 受け箱, the strip the member's key opens,
 * and 「とまりに話しかける」 (the `tomari.talk` command ⌘K runs). One latest answer for both boxes — it is one
 * conversation — and a draft each.
 */
export function useTomariTalk({ scope, shown, face, mic, onOpenConversation, keyEpoch, keyReads }: TalkInput) {
  const live = shown && !!scope
  // Per account × company: what the member wrote, とまり's last answer, the strip (another company never shows them).
  const [drafts, setDrafts] = useState<Readonly<Record<string, Readonly<Record<Place, string>>>>>({})
  const [answers, setAnswers] = useState<Readonly<Record<string, TalkAnswer>>>({})
  const [request, setRequest] = useState<{ scope: string; value: TomariSendRequest } | null>(null)
  const [stripScope, setStripScope] = useState<string | null>(null)
  const stripOpen = !!scope && stripScope === scope
  // Where the focus goes back when the strip closes: what had it when the strip was called.
  const [returnTo, setReturnTo] = useState<Element | null>(null)
  const openStrip = useCallback(() => { setReturnTo(document.activeElement); setStripScope(scope ?? null) }, [scope])
  const closeStrip = useCallback(() => setStripScope(null), [])
  const [callKey, setCallKey] = useState<TomariCallKey | null>(null)
  const taken = useRef<WeakSet<TomariSendRequest>>(new WeakSet())
  const requestRef = useLatestRef(request)

  const shownDrafts = (scope && drafts[scope]) || { inbox: '', strip: '' }
  const shownAnswer = scope ? answers[scope] ?? null : null
  const waiting = shownAnswer?.state === 'waiting'
  const setAnswer = useCallback((s: string, value: TalkAnswer) => setAnswers(a => ({ ...a, [s]: value })), [])

  // The member's key (T14), read when とまり comes on screen and whenever the settings open or close.
  // A new subscription at each moment the key may have changed: that subscription reads it once.
  const keyMoment = `${scope ?? ''}|${String(keyEpoch)}`
  const readKey = useCallback((listener: (payload: string) => void) => { listener(keyMoment) }, [keyMoment])
  useIpcEvent(readKey, () => { void readTomariCallKey(keyReads).then(setCallKey) }, live)
  const key = callKey ?? defaultTomariCallKey(MAC)

  const setDraftOf = useCallback((s: string, place: Place, text: string) =>
    setDrafts(d => ({ ...d, [s]: { ...(d[s] ?? { inbox: '', strip: '' }), [place]: text } })), [])
  const setDraft = useCallback((place: Place, text: string) => { if (scope) setDraftOf(scope, place, text) }, [scope, setDraftOf])
  const setInbox = useCallback((text: string) => setDraft('inbox', text), [setDraft])
  const setStrip = useCallback((text: string) => setDraft('strip', text), [setDraft])

  const send = (place: Place, text: string) => {
    if (!live || !scope || !text.trim()) return
    const s = scope
    // One turn at a time: the words stay in the box until とまり has answered.
    if (waiting) { setAnswer(s, { state: 'refused', text: TOMARI_TALK_REFUSAL_TEXT.busy }); return }
    setDraftOf(s, place, '')
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (value: TalkAnswer, giveBack: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // Kept for the company it was sent in, even when another is on screen now (back there, the box is free again).
      setAnswer(s, value)
      // Never lost: words the chat did not take go back to the box they came from (unless something new is there).
      if (giveBack) setDrafts(d => (d[s]?.[place].trim() ? d : { ...d, [s]: { ...(d[s] ?? { inbox: '', strip: '' }), [place]: text } }))
    }
    const value: TomariSendRequest = {
      kind: 'pressedSend', text,
      wanted: () => !settled,
      answer: reply => reply.ok
        ? finish({ state: 'answered', text: shortAnswerOf(reply.parts) }, false)
        : finish({ state: 'refused', text: TOMARI_TALK_REFUSAL_TEXT[reply.reason] }, reply.reason !== 'stopped'),
    }
    timer = setTimeout(() => {
      if (taken.current.has(value)) return
      setRequest(r => (r?.value === value ? null : r))
      finish({ state: 'refused', text: TOMARI_TALK_REFUSAL_TEXT.notReady }, true)
    }, TAKE_WITHIN_MS)
    setAnswer(s, { state: 'waiting' })
    setRequest({ scope: s, value })
    // The member sees where the answer comes (owner FB 2026-12-01): the panel shows とまり; the focus stays where it is.
    onOpenConversation?.()
  }
  /** The chat took the request (it answers through `answer`). */
  const takeRequest = useCallback(() => {
    // Marked at once (the timer may fire before the next render).
    if (requestRef.current) taken.current.add(requestRef.current.value)
    setRequest(null)
  }, [requestRef])

  useCommandHandler('tomari.talk', () => { if (live && !stripOpen) openStrip() })
  // The call key, window-wide like the voice key (commands.md); read after everything else had the press.
  useEventListener<KeyboardEvent>(window, 'keydown', e => {
    const dialogOpen = !!document.querySelector('[role="dialog"]:not([data-tomari-strip]), [role="alertdialog"]')
    if (!callKeyOpens(e, key, { dialogOpen, inField: isField(e.target) })) return
    e.preventDefault()
    if (stripOpen) closeStrip()
    else openStrip()
  }, { enabled: live })

  const openConversation = () => { closeStrip(); onOpenConversation?.() }
  // 「あなたの番です：…［開く］」: fed by 「頼んだこと」 (T12) through T1's rules; nothing before then.
  const turn: TalkTurnLine | null = null
  const boxProps = { answer: shownAnswer, turn, onOpenConversation: openConversation }

  // 気づき's character (D15: 「ACB に聞く」 became とまり): the caret goes into this box, nothing else happens.
  const inboxEditor = useRef<TalkEditor | null>(null)
  const focusBox = useCallback(() => { inboxEditor.current?.focus?.() }, [])
  const box = live ? (
    <div data-tomari-inbox className="px-3 pb-2 pt-1">
      <TomariTalkBox place="inbox" handle={inboxEditor} draft={shownDrafts.inbox} onDraft={setInbox} onSend={text => send('inbox', text)} face={face(16)}
        mic={mic ? editor => mic(editor, 'inbox') : undefined} {...boxProps} />
    </div>
  ) : null
  const strip = live && stripOpen ? (
    <TomariCallStrip keyName={formatCallKey(key, MAC)} returnTo={returnTo} onClose={closeStrip}>
      <TomariTalkBox place="strip" draft={shownDrafts.strip} onDraft={setStrip} onSend={text => send('strip', text)} face={face(16)} autoFocus
        mic={mic ? editor => mic(editor, 'strip') : undefined} {...boxProps} />
    </TomariCallStrip>
  ) : null

  return {
    /** For the pinned conversation: the send waiting for the chat to take it (this account × company only). */
    request: live && request?.scope === scope ? request.value : null,
    takeRequest,
    box,
    strip,
    focusBox,
  }
}
