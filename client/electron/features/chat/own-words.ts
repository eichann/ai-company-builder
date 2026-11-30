/**
 * Main's marks for 「本人の頼み」 (client/shared/own-words.ts; chat-and-agents.md "The person's own words").
 *
 * The shell tells this store about the person's real presses on an app window (`before-input-event` /
 * `input-event`: only input from the OS reaches them — a page's synthetic event, a script's click() or an agent never
 * does). At such a press the renderer asks for a mark for the words it is sending (`chat:markOwnWords`); one press
 * gives one mark, bound to the company, the conversation and the exact text. The chat server redeems it once, for the
 * turn that carries exactly that text, and the mark is gone: the next turn, a retry, a resume or a re-delivery has
 * none unless the person pressed again. No Electron here: the harness and tests run it under plain Node.
 */
import {
  OWN_WORDS_MARK_TTL_MS, OWN_WORDS_MAX_CHARS, OWN_WORDS_MAX_MARKS, OWN_WORDS_PRESS_MS, QUEUED_SENDS_SEPARATOR,
  type OwnWords,
} from '../../../shared/own-words'

/** What the shell hands over of one input event on an app window (Electron's `Input` / `InputEvent`, loosely). */
export interface WindowInput {
  type: string
  key?: string
  isAutoRepeat?: boolean
  meta?: boolean
  control?: boolean
  isComposing?: boolean
}

/**
 * The presses that send a message: ⌘Enter / Ctrl+Enter held down once outside an IME's composition (the composer's and
 * the edit box's only send keys), or a pointer press (the send button, 「やり直す」). Plain Enter and Space — which
 * confirm every IME conversion and separate words — typing, moving the mouse or a held key repeating are no press.
 */
export function isSendPress(input: WindowInput): boolean {
  if (input.type === 'keyDown' || input.type === 'rawKeyDown') {
    return input.key === 'Enter' && (input.meta === true || input.control === true) && input.isAutoRepeat !== true && input.isComposing !== true
  }
  return input.type === 'mouseDown' || input.type === 'touchStart' || input.type === 'gestureTap'
}

export interface OwnWordsTarget { companyId: string; conversationId: string; text: string }

interface Mark { windowId: number; companyId: string; conversationId: string; text: string; expiresAt: number }

export interface OwnWordsMarks {
  /** The shell saw an input event on app window `windowId` (its webContents id). */
  noteInput(windowId: number, input: WindowInput): void
  /** A mark for these words, at a press on this window not used yet; null without one. Uses the press up. */
  issue(windowId: number, target: OwnWordsTarget): string | null
  /**
   * The turn's own words: every named mark is used up (whatever the outcome); they count only when each is live and
   * of this company and conversation and their texts, joined as waiting messages are, are exactly `target.text`.
   */
  redeem(markIds: unknown, target: OwnWordsTarget): OwnWords | null
  /** The window is gone: its press and its marks with it. */
  forgetWindow(windowId: number): void
}

const MAX_LIVE_MARKS = 200
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 100
const isTarget = (t: OwnWordsTarget) => isId(t.companyId) && isId(t.conversationId) && typeof t.text === 'string'
  && t.text.trim() !== '' && t.text.length <= OWN_WORDS_MAX_CHARS

export function createOwnWordsMarks(deps: { now?: () => number; newId?: () => string } = {}): OwnWordsMarks {
  // A clock that never goes back (a wall clock set back would refuse every press, or keep a mark alive).
  const now = deps.now ?? (() => performance.now())
  const newId = deps.newId ?? (() => crypto.randomUUID())
  /** The latest send press per window not used for a mark yet. */
  const presses = new Map<number, number>()
  const marks = new Map<string, Mark>()

  const prune = (at: number) => {
    for (const [id, mark] of marks) if (mark.expiresAt <= at) marks.delete(id)
    // Oldest first (insertion order): a flood of marks never grows without bound.
    while (marks.size > MAX_LIVE_MARKS) marks.delete(marks.keys().next().value as string)
  }

  return {
    noteInput(windowId, input) {
      if (isSendPress(input)) presses.set(windowId, now())
    },
    issue(windowId, target) {
      const at = now()
      const pressedAt = presses.get(windowId)
      if (pressedAt === undefined || at - pressedAt > OWN_WORDS_PRESS_MS || at < pressedAt) return null
      if (!isTarget(target)) return null
      // One press, one mark: a second ask at the same press gets none.
      presses.delete(windowId)
      prune(at)
      const id = newId()
      marks.set(id, { windowId, companyId: target.companyId, conversationId: target.conversationId, text: target.text, expiresAt: at + OWN_WORDS_MARK_TTL_MS })
      prune(at)
      return id
    },
    redeem(markIds, target) {
      if (!Array.isArray(markIds) || markIds.length === 0 || markIds.length > OWN_WORDS_MAX_MARKS || !markIds.every(isId)) return null
      const at = now()
      const found = markIds.map(id => {
        const mark = marks.get(id)
        marks.delete(id)
        return mark
      })
      if (!isTarget(target)) return null
      if (new Set(markIds).size !== markIds.length) return null
      const texts: string[] = []
      for (const mark of found) {
        if (!mark || mark.expiresAt <= at) return null
        if (mark.companyId !== target.companyId || mark.conversationId !== target.conversationId) return null
        texts.push(mark.text)
      }
      if (texts.join(QUEUED_SENDS_SEPARATOR) !== target.text) return null
      return { kind: 'own-words', texts }
    },
    forgetWindow(windowId) {
      presses.delete(windowId)
      for (const [id, mark] of marks) if (mark.windowId === windowId) marks.delete(id)
    },
  }
}
