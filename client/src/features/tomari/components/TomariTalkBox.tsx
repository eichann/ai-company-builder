import { useCallback, useImperativeHandle, useMemo, useRef, type ReactNode, type Ref } from 'react'
import { ChatCircleText, PaperPlaneRight } from '@phosphor-icons/react'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { isTalkSendKey, TOMARI_TALK_LABEL, TOMARI_TALK_WAITING } from '../model'
import { keyHints } from '../../../shared/lib/keyHints'

/** What the box shows under itself: the turn under way, the reply's head, or why nothing was answered. */
export type TalkAnswer = { state: 'waiting' } | { state: 'answered'; text: string } | { state: 'refused'; text: string }

/** Where the voice input puts its words (the chat's `VoiceEditor` shape: the app hands the microphone in). */
export interface TalkEditor {
  focus?: () => void
  captureInsertion: () => (text: string) => boolean
}

/**
 * 「あなたの番です：…［開く］」 under the answer (design §2-2): a card the reply left for the member, pointed to in one line.
 * Its words and state come from 「頼んだこと」's rules (T1 `tomariRequestState`, fed by T12): nothing fills it before then.
 */
export interface TalkTurnLine { text: string; onOpen: () => void }

interface Props {
  /** `inbox`: the box at the top of 受け箱; `strip`: the one the call key opens. */
  place: 'inbox' | 'strip'
  draft: string
  onDraft: (text: string) => void
  /** The member's press (⌘Enter, or the send button): the words go to とまり as theirs. */
  onSend: (text: string) => void
  answer: TalkAnswer | null
  turn?: TalkTurnLine | null
  onOpenConversation: () => void
  face: ReactNode
  /** The app's voice input for this box (absent: no microphone). */
  mic?: (editor: TalkEditor) => ReactNode
  hint?: ReactNode
  autoFocus?: boolean
  /** The box's editor for its owner (the inbox box: 気づき's character puts the caret here, D15). */
  handle?: Ref<TalkEditor>
}

const MAX_LINES = 8

/** About three lines at first, growing with the words up to about eight, then it scrolls (owner 11/30). */
function grow(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  const three = el.clientHeight
  // Not laid out (mounted in a closed panel): keep its three rows rather than fix a height of 0.
  if (!three) return
  el.style.height = `${Math.min(el.scrollHeight, Math.round((three * MAX_LINES) / 3))}px`
}

/**
 * The box that speaks to とまり (design §2-1, §2-3 row 2): several lines, Enter a new line, ⌘Enter sends (never while a
 * word is being composed), the microphone and the send button inside; under it the short answer (2–3 lines) with
 * ［会話を開く］. Cards are never drawn here: the conversation is where they are pressed.
 */
export function TomariTalkBox({ place, draft, onDraft, onSend, answer, turn, onOpenConversation, face, mic, hint, autoFocus, handle }: Props) {
  const area = useRef<HTMLTextAreaElement | null>(null)
  const draftRef = useLatestRef(draft)
  const send = () => {
    if (!draft.trim()) return
    onSend(draft)
    requestAnimationFrame(() => grow(area.current))
  }
  const setArea = useCallback((el: HTMLTextAreaElement | null) => { area.current = el; grow(el) }, [])
  const editor = useMemo<TalkEditor>(() => ({
    focus: () => area.current?.focus(),
    captureInsertion: () => {
      const el = area.current
      const start = el?.selectionStart ?? draftRef.current.length
      const end = el?.selectionEnd ?? start
      return text => {
        const now = draftRef.current
        const at = Math.min(start, now.length)
        onDraft(now.slice(0, at) + text + now.slice(Math.min(end, now.length)))
        requestAnimationFrame(() => grow(area.current))
        return true
      }
    },
  }), [draftRef, onDraft])
  useImperativeHandle(handle, () => editor, [editor])

  return (
    <div data-tomari-talk={place}>
      <div className="rounded-control border border-border-control bg-surface-raised px-2 pb-1 pt-1.5 focus-within:border-focus-border">
        <div className="flex items-start gap-1.5">
          <span aria-hidden className="mt-0.5 flex-shrink-0">{face}</span>
          <textarea ref={setArea} aria-label={TOMARI_TALK_LABEL} value={draft} rows={3} autoFocus={autoFocus}
            placeholder={keyHints(`${TOMARI_TALK_LABEL}…（⌘Enter で送る）`)}
            onChange={e => { onDraft(e.target.value); grow(e.target) }}
            onKeyDown={e => {
              if (!isTalkSendKey({ ...e, isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode })) return
              e.preventDefault()
              send()
            }}
            className="min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-body leading-relaxed text-text outline-none placeholder:text-text-subtle" />
        </div>
        <div className="flex items-center justify-end gap-1">
          {hint && <span className="mr-auto truncate text-caption font-normal text-text-subtle">{hint}</span>}
          {mic?.(editor)}
          <button type="button" aria-label="送る" title={keyHints('送る（⌘Enter）')} disabled={!draft.trim()} onClick={send}
            className="rounded-control p-1 text-text-muted hover:bg-surface-sunken hover:text-text disabled:opacity-disabled">
            <PaperPlaneRight size={15} />
          </button>
        </div>
      </div>
      {answer && (
        <div data-tomari-answer={answer.state} aria-live="polite" className="mt-1.5 rounded-control bg-surface-sunken px-2.5 py-1.5 text-small text-text">
          <p className={`line-clamp-3 whitespace-pre-wrap ${answer.state === 'refused' ? 'text-warning-text' : answer.state === 'waiting' ? 'text-text-muted' : ''}`}>
            {answer.state === 'waiting' ? TOMARI_TALK_WAITING : answer.text}
          </p>
          {turn && (
            <p data-tomari-turn className="mt-0.5 flex items-center gap-1 text-warning-text">
              <span className="min-w-0 truncate">{turn.text}</span>
              <button type="button" onClick={turn.onOpen} className="flex-shrink-0 text-link hover:text-link-hover">開く</button>
            </p>
          )}
          <button type="button" onClick={onOpenConversation} className="mt-0.5 inline-flex items-center gap-1 text-link hover:text-link-hover">
            <ChatCircleText size={13} aria-hidden />会話を開く
          </button>
        </div>
      )}
    </div>
  )
}
