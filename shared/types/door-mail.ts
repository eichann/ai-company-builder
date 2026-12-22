/**
 * What the door's mail operations answer (`mail.messages`, `mail.thread`; design 「共通の口」 12/22 §4-2): the member's
 * own mail with the counterparts of one record they read, read now with their own permission. Nothing of it is kept.
 */

export interface DoorMailAddress {
  /** Lower case. */
  email: string
  name: string
}

/** One message's header facts (no body). */
export interface DoorMailSummary {
  /** The provider's message id (opaque). */
  id: string
  /** The provider's conversation id (opaque): `mail.thread` reads it. */
  threadId: string
  /** `received`: in the member's inbox; `sent`: one they sent. */
  direction: 'received' | 'sent'
  from: DoorMailAddress | null
  to: DoorMailAddress[]
  cc: DoorMailAddress[]
  subject: string
  /** ISO 8601, null when unknown. */
  receivedAt: string | null
}

export interface DoorMailMessages {
  /**
   * Newest first within the page. The received and the sent lists are read side by side, so a later page may still
   * hold a message newer than some on an earlier one: read every page before telling what came last.
   */
  messages: DoorMailSummary[]
  /** For the next page (the same record and days); null: no more. */
  cursor: string | null
}

/**
 * A message of a thread, with its text. A thread is read as one conversation, so whether the member sent a message is
 * not known here: `fromCounterpart` says whether one of the record's counterparts wrote it.
 */
export interface DoorMailMessage extends Omit<DoorMailSummary, 'direction'> {
  fromCounterpart: boolean
  text: string
  /** True when the text was cut at the reader's limit. */
  truncated: boolean
}

export interface DoorMailThread {
  /** Only the thread's messages with the record's counterparts in From, To or Cc; oldest first. */
  messages: DoorMailMessage[]
  /** True when messages were left out: earlier ones the reader did not read, or ones without the counterparts. */
  more: boolean
}
