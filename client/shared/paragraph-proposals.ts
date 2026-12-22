/**
 * 「段落の書き換え案」 (法人営業 段10): the consultation's AI proposes new words for one paragraph of a file a plugin's step made
 * for a record (the member's own, in `.personal/`). The AI writes nothing: its tool (`records_propose_paragraph`) checks the
 * file and paragraph and draws this card; main keeps what the card stands for (`features/plugins/paragraph-rewrites.ts`).
 * The member's ［この段落を書き換える］ changes that one paragraph, after keeping the file's version in the backup history;
 * ［元に戻す］ puts it back while nothing else changed it.
 *
 * Invariants:
 * - The card carries only what it shows (the file's name, the paragraph before and after) and its id; the press sends the id
 *   alone, so what is written is what main bound to the card, never words the screen sends.
 * - Nothing of the paragraph goes to the server or the log: the card is stored with the member's own conversation on this PC.
 * Pure: main, the renderer and tests use it.
 */
import { appCardKind } from './app-card'

export const PARAGRAPH_PROPOSAL_PART_TYPE = 'data-paragraph-proposal'
/** The new words: one paragraph, at most this long. */
export const PARAGRAPH_TEXT_MAX = 4000
/** The paragraph rewritten: at most this long (a longer one is not proposed). */
export const PARAGRAPH_BEFORE_MAX = 8000

export interface ParagraphProposalCardRef {
  id: string
  companyId: string
  conversationId: string | null
  /** The file's name (its last part only). */
  fileName: string
  before: string
  after: string
  at: string
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

export function readParagraphProposalCard(data: unknown): ParagraphProposalCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || !str(d.at, 40) || !str(d.fileName, 255) || !str(d.before, PARAGRAPH_BEFORE_MAX) || !str(d.after, PARAGRAPH_TEXT_MAX)) return undefined
  return {
    id: d.id, companyId: d.companyId, conversationId: typeof d.conversationId === 'string' && d.conversationId.length <= 200 ? d.conversationId : null,
    fileName: d.fileName, before: d.before, after: d.after, at: d.at,
  }
}

/**
 * The new words as one paragraph: line ends as line feeds, no blank line inside, the line ends around it dropped. Null: not
 * one paragraph (empty, a blank line inside, too long).
 */
export function oneParagraph(text: string): string | null {
  const t = text.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '')
  if (t.trim() === '' || /\n[ \t]*\n/.test(t) || t.length > PARAGRAPH_TEXT_MAX) return null
  return t
}

/** What a press answered (main → the card). */
export type ParagraphRewriteOutcome =
  | { kind: 'done' } | { kind: 'undone' } | { kind: 'already' } | { kind: 'changed' } | { kind: 'gone' } | { kind: 'not-kept' } | { kind: 'cannot' } | { kind: 'failed' }

export const PARAGRAPH_PROPOSAL_WORDS = {
  heading: '段落の書き換え案',
  lead: 'まだ書き換えていません。［この段落を書き換える］を押すと、この段落だけを書き換えます（今の内容はバックアップ履歴に残します）。',
  file: 'ファイル',
  before: '今の段落',
  after: '書き換えた段落',
  press: 'この段落を書き換える',
  pressing: '書き換えています…',
  decline: 'やめる',
  declined: '書き換えませんでした。',
  undo: '元に戻す',
  undoing: '戻しています…',
  done: 'この段落を書き換えました。前の内容はバックアップ履歴に残しています。',
  undone: '元に戻しました。',
  already: 'この案は、もう使いました。前の内容はバックアップ履歴から戻せます。',
  changed: 'ファイルがこの案の後で変わっているので、書き換えませんでした。もう一度 AI に頼んでください。',
  changedSinceDone: '書き換えたあとでファイルが変わっているので、戻しませんでした。前の内容はバックアップ履歴から戻せます。',
  gone: 'この案はもう使えません（アプリを開き直したか、ファイルが見つかりません）。もう一度 AI に頼んでください。',
  goneUndo: 'ここからは戻せなくなりました。前の内容はバックアップ履歴から戻せます。',
  notKept: '今の内容をバックアップ履歴に残せなかったので、書き換えませんでした。PC の空きを確かめて、もう一度押してください。',
  cannot: 'このファイルは、ここからは書き換えられません。',
  error: 'うまくいきませんでした。もう一度押してください。',
} as const

/** 「段落の書き換え案」. The app's card kind (app-card.ts): it waits for the member's press or ［やめる］. */
export const PARAGRAPH_PROPOSAL_CARD = appCardKind({ partType: PARAGRAPH_PROPOSAL_PART_TYPE, idPrefix: 'paragraph-proposal', field: 'paragraphProposals', read: readParagraphProposalCard, awaitsAnswer: true, askedName: '段落の書き換え案' })
