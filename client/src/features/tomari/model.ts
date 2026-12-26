// とまり's conversation screen (piece T10), pure: the words of 「ここで覚え直しました」 and of 「とまりが覚えていること」.
import type { ConsultationTopic } from '../../../shared/consultation-topics'
import type { TomariScreenView } from '../../../shared/tomari-screen'
import { WATCH_NAME } from '../../../shared/thing-words'
import { keyHints } from '../../shared/lib/keyHints'

export const TOMARI_EMPTY_HINT = 'ちょっと聞きたいこと、頼みたいことを書いてください。とまりは前の話を覚えています。'
export const TOMARI_PLACEHOLDER = keyHints('とまりに話しかける（⌘Enter で送る）')
/** The pinned row's line while nothing asked of とまり waits (with something waiting: `tomariAskedSummary`). */
export const TOMARI_ROW_IDLE = 'いつでも話しかけられます'
export const TOMARI_STRIP_LINE = 'あなたの とまり（このパソコンの中だけ）'
export const TOMARI_MEMORY_TITLE = 'とまりが覚えていること'

const at = (ms: number) => {
  const d = new Date(ms)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 「ここで覚え直しました」 after the member's message of each re-summary ('' = before the first message); one per place. */
export function compactionLines(view: Pick<TomariScreenView, 'compactions'> | null): ReadonlyMap<string, string> {
  const lines = new Map<string, string>()
  for (const c of view?.compactions ?? []) lines.set(c.afterMessageId ?? '', `ここで覚え直しました（${at(c.at)}）`)
  return lines
}

export interface MemoRow {
  id: string
  text: string
  /** Its records as the member reads them now (titles read again, never kept by とまり). */
  records: Array<{ id: string; title: string }>
}

/**
 * The memo as shown: each line with the titles of its records the member can read now; records no longer readable are
 * only counted (「見られなくなった記録が N 件」, never a title). `titles` undefined = not read yet (nothing counted).
 */
export function memoRows(view: Pick<TomariScreenView, 'memo'> | null, titles: Record<string, ConsultationTopic | null> | undefined): { rows: MemoRow[]; unreadable: number } {
  let unreadable = 0
  const seen = new Set<string>()
  const rows = (view?.memo ?? []).map(line => ({
    id: line.id,
    text: line.text,
    records: line.recordIds.flatMap(id => {
      const topic = titles?.[id]
      const look = topic?.own ?? topic?.bundle ?? null
      if (titles && id in titles && !look && !seen.has(id)) { seen.add(id); unreadable++ }
      return look ? [{ id, title: look.title }] : []
    }),
  }))
  return { rows, unreadable }
}

/** Every record id the memo names (to read their titles once). */
export const memoRecordIds = (view: Pick<TomariScreenView, 'memo'> | null): string[] => [...new Set((view?.memo ?? []).flatMap(l => l.recordIds))]

// ── The ways to call とまり (design §2-1, §2-2, piece T11) ──────────────────────────────────────────────────────────

export const TOMARI_TALK_LABEL = 'とまりに話しかける'
/** What ⌘K finds 「とまりに話しかける」 by, besides its title. */
export const TOMARI_TALK_WORDS: readonly string[] = [WATCH_NAME, 'tomari', '話しかける', 'はなしかける', '頼む', 'たのむ']
export const TOMARI_TALK_WAITING = 'とまりが考えています…'

/** Why a send from the box or the strip got no answer (the chat's answer, or nobody took it). */
export type TomariTalkRefusal = 'busy' | 'failed' | 'stopped' | 'notReady'
export const TOMARI_TALK_REFUSAL_TEXT: Readonly<Record<TomariTalkRefusal, string>> = Object.freeze({
  busy: 'とまりはいま前のお話に答えています。答え終わってから、もう一度送ってください。',
  failed: 'うまく答えられませんでした。言葉は欄に戻しました。［会話を開く］で確かめてから送ってください。',
  stopped: '止めました。',
  notReady: 'とまりと話す準備ができていません。右の相談の欄を確かめてから、もう一度送ってください。',
})
/** A reply with no words of its own (only cards or tools): the box points to the conversation. */
export const TOMARI_TALK_NO_WORDS = '答えました。続きは会話で見てください。'
/** Longest short answer under the box (drawn on three lines at most there). */
export const TOMARI_SHORT_ANSWER_CHARS = 200

/**
 * The short answer under the box (design §2-2: 「AI の最後の答えの頭だけ」): the reply as plain words — the consultation
 * list's rule, handed in as `plain` (no Markdown, no slide or diagram blocks, no tags) — cut at
 * `TOMARI_SHORT_ANSWER_CHARS`. Cards are never drawn here; '' = the reply had no words.
 */
export function tomariShortAnswer(reply: string, plain: (text: string) => string): string {
  const words = plain(reply)
  return words.length > TOMARI_SHORT_ANSWER_CHARS ? `${words.slice(0, TOMARI_SHORT_ANSWER_CHARS)}…` : words
}

/** A key press as the box and the call key read it (a DOM `KeyboardEvent`, loosely). */
export interface TalkKeyInput {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat?: boolean
  isComposing?: boolean
  /** 229: a key the IME is handling (reported on the Enter that confirms a conversion). */
  keyCode?: number
  defaultPrevented?: boolean
}

/**
 * The box's send, as the chat's composer (design §2-1): ⌘Enter / Ctrl+Enter, never while a word is being composed — the
 * Enter that confirms a Japanese conversion sends nothing. Plain Enter is a new line. Main counts the same press as the
 * person's own (`own-words.ts` `isSendPress`), so the words go to とまり marked as theirs (T4).
 */
export function isTalkSendKey(input: TalkKeyInput): boolean {
  return input.key === 'Enter' && (input.metaKey || input.ctrlKey) && !input.isComposing && input.keyCode !== 229 && !input.repeat
}

type CallKey = { code: string; meta: boolean; ctrl: boolean; alt: boolean; shift: boolean }

/**
 * Whether the call key (T14's choice, by its physical place) opens the strip now — 「アプリのどこにいても」 (design §2-1),
 * yet never taking what belongs to the person's typing:
 * - a word being composed (an IME's keys) or a held key repeating;
 * - a press something else already took (`defaultPrevented`: a field, the editor or a shortcut handled it first);
 * - Ctrl+Alt in a field: on Windows that is AltGr, which types a character there;
 * - while another dialog is open (the settings catching a new key, a confirmation): the key stays with it.
 */
export function callKeyOpens(input: TalkKeyInput, key: CallKey, where: { dialogOpen: boolean; inField: boolean }): boolean {
  if (input.isComposing || input.keyCode === 229 || input.repeat || input.defaultPrevented) return false
  if (input.code !== key.code || input.metaKey !== key.meta || input.ctrlKey !== key.ctrl || input.altKey !== key.alt || input.shiftKey !== key.shift) return false
  if (where.inField && input.ctrlKey && input.altKey) return false
  return !where.dialogOpen
}
/** ⑥ The tag on a consultation とまり started, in 「AIへの相談」 (piece T12). */
export const TOMARI_FROM_TAG = 'とまりから'

/** ② ⌘K 「次のあなたの番へ」: the 「頼んだこと」 that has waited longest for the member (piece T12). */
export const TOMARI_NEXT_YOUR_TURN_ACTION = { id: 'tomariNextYourTurn', title: '次のあなたの番へ', kindName: WATCH_NAME, words: ['次', 'つぎ', 'あなたの番', '番', '待って', '頼んだこと', WATCH_NAME] as readonly string[] }
