/**
 * 「ひとこと（あなたが貼る）」: a nudge to a colleague, drafted for the member to copy (とまり design 2026-11-30 場面1, D8 stage 1,
 * piece T8). ACB sends nothing: the member copies the words (［コピーする］) and pastes them where they talk (Slack…).
 * Telling the colleague inside ACB is U2 (stage 2), not this card.
 *
 * Invariants:
 * - The card is the app's (data part `data-nudge-text`, stored with the reply as `nudgeTexts`); the AI's words are the
 *   draft only, shown as plain text and editable on the card. The colleague and the やること are held by id: the name is
 *   read with the member's session when shown, the やること opened with the member's own rights.
 * - Nothing leaves this PC through the card: ［コピーする］ writes the member's clipboard, nothing else.
 * Pure: main, the renderer and tests use it.
 */
import { appCardKind } from './app-card'
import { RECORD_ID_RE } from '../../shared/core/records'
import { MEMBER_ID_RE } from './ask-proposals'

export const NUDGE_TEXT_PART_TYPE = 'data-nudge-text'
export const NUDGE_TEXT_MAX = 1000

export interface NudgeTextCardRef {
  id: string
  companyId: string
  conversationId: string | null
  /** The colleague (a member id), or null when the AI did not name one. */
  person: string | null
  /** The やること it is about, or null. */
  recordId: string | null
  /** The draft (≤ 1000). */
  text: string
  at: string
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

export function readNudgeTextCard(data: unknown): NudgeTextCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || !str(d.at, 40) || typeof d.text !== 'string' || d.text.trim() === '' || d.text.length > NUDGE_TEXT_MAX) return undefined
  if (d.person !== null && (typeof d.person !== 'string' || !MEMBER_ID_RE.test(d.person))) return undefined
  if (d.recordId !== null && (typeof d.recordId !== 'string' || !RECORD_ID_RE.test(d.recordId))) return undefined
  return {
    id: d.id, companyId: d.companyId, conversationId: typeof d.conversationId === 'string' && d.conversationId.length <= 200 ? d.conversationId : null,
    person: d.person as string | null, recordId: d.recordId as string | null, text: d.text, at: d.at,
  }
}

export const NUDGE_TEXT_WORDS = {
  heading: (name: string | null) => name ? `${name}さんへのひとこと（あなたが貼る）` : 'ひとこと（あなたが貼る）',
  lead: 'ACB からは送りません。コピーして、Slack などにあなたが貼ってください。',
  edit: 'ひとことを直す',
  field: 'ひとこと',
  editHint: '文字を押すと、その場で直せます',
  copy: 'コピーする',
  copied: 'コピーしました。貼るのはあなたです。',
  copyFailed: 'コピーできませんでした。文章を選んでコピーしてください。',
  open: 'やることを開く',
} as const

/** 「ひとこと（あなたが貼る）」. The app's card kind (app-card.ts); nothing to answer (a copy is not an answer). */
export const NUDGE_TEXT_CARD = appCardKind({ partType: NUDGE_TEXT_PART_TYPE, idPrefix: 'nudge-text', field: 'nudgeTexts', read: readNudgeTextCard })
