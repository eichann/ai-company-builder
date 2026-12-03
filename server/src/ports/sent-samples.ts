/**
 * The optional role capability 本人が送った文を読む (`sent_samples` of the roles `mail` and `chat`,
 * shared/core/connector-roles.ts): what a connector gives the core for 「返事の下書きを、わたしの書き方に
 * 合わせる」 (shared/core/writing-style.ts). Provider-neutral: the core asks the connector that serves the
 * role, never a service by name; each connector implements it in its own module and registers it under its id.
 *
 * Two operations, both with the member's own permission and only while the role's reading is on for them:
 * the member's newest sent messages in one fixed shape, and whether a thread's other side is inside the
 * company or not. Nothing is stored and nothing of a message is logged: the text goes to the member's PC,
 * which keeps only a summary.
 */
import type { WritingAudience, WritingSample } from '../../shared/core/writing-style'

export type SentSamplesFailure = 'not-allowed' | 'unavailable'
export type SentSamplesRead = { ok: true; samples: WritingSample[] } | { ok: false; reason: SentSamplesFailure }

/** One message of a thread as the core read it (the role's thread), for telling 身内 from よそ. */
export interface ThreadParty {
  /** The member wrote it. */
  mine: boolean
  /** Mail: the sender's address (lower case); chat: null. */
  fromAddress: string | null
  /** Mail: To / CC addresses. */
  to: readonly string[]
  cc: readonly string[]
  /** Chat: the sender is of another organisation (a shared channel's guest); absent = not known. */
  external?: boolean
}

/**
 * One message ACB itself sent as the member through a role (a reply or a mail confirmed with 「確かめて送る」), or may
 * have sent (`sending`, `unknown`, or `sent` settled by the person without the provider's id): it is never a sample —
 * AI text would become "the member's style". Pointers only, never content.
 */
export interface AcbSend {
  /** The provider's id of the message (a mail's or a chat message's own id); null when not known. */
  id: string | null
  /** The conversation it went into (a mail thread, a chat channel); null when not known. */
  place: string | null
  /** When the send started (ISO 8601). */
  startedAt: string
}

/** Every send ACB made as the member through `role` that started at or after `sinceMs` (oldest first). */
export type AcbSendsOf = (companyId: string, userId: string, sinceMs: number) => AcbSend[]

export interface SentSamplesReader {
  /** Whether the member's own permission lets this read now (decided locally where possible). */
  readable(companyId: string, userId: string): Promise<boolean>
  /** The member's newest sent messages (newest first, at most `max`), each with whom it went to. */
  recentSent(companyId: string, userId: string, max: number): Promise<SentSamplesRead>
  /** Whether the other side of a thread is all inside the company; null when it cannot tell. */
  audienceOf(companyId: string, userId: string, thread: readonly ThreadParty[]): WritingAudience | null
}
