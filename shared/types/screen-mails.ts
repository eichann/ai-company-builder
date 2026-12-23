/**
 * What a business plugin's screen reads of the member's own mails about a record (`records.mails`, bridge 4; v3 段15):
 * enough to show the draft the AI made and that it went — never what sending needs (the content's hash, the From, the
 * addresses) nor what the AI looked up. Sending stays the member's press in ACB's own window (`ui.open_mail`).
 */
import type { OutboundChannel, OutboundMailState } from '../core/outbound-words'

export interface ScreenMail {
  /** The 送るもの's id (`ui.open_mail` opens it in ACB's window). */
  id: string
  state: OutboundMailState
  channel: OutboundChannel
  subject: string
  /** Null once deleted (30 days after it was sent). */
  body: string | null
  /** The recipients by name only (null: none known); how many are in CC. */
  to: Array<{ name: string | null }>
  ccCount: number
  /** The files that go with it, by name and size. */
  attachments: Array<{ name: string; size: number; bytesDeleted: boolean }>
  sentAt: string | null
  updatedAt: string
  /** The member wrote the latest version, or their AI. */
  lastChangedBy: 'human' | 'ai'
}

export interface ScreenMails {
  /** Newest first, at most 20: the member's own (drafts and sent), never one thrown away. */
  mails: ScreenMail[]
}
