import type { UIMessage } from 'ai'

/**
 * 「この相談は長くなっています」 (chat UI memo 2026-12-16, item 6): when to suggest carrying the consultation on in a new
 * one with its hand-off memo. Not a meter (members cannot read one): one line once it is long. The numbers sit well past
 * where the hand-off memo starts being kept (16 exchanges or about 12,000 characters), so the memo exists by then.
 */
export const LONG_CONSULTATION_MESSAGES = 120
export const LONG_CONSULTATION_CHARS = 150_000

export function isLongConsultation(messages: readonly UIMessage[]): boolean {
  if (messages.length >= LONG_CONSULTATION_MESSAGES) return true
  let chars = 0
  for (const message of messages) {
    for (const part of message.parts) if (part.type === 'text') chars += part.text.length
    if (chars >= LONG_CONSULTATION_CHARS) return true
  }
  return false
}

/**
 * What the new consultation starts with (put in its input, the member sends it): read the old one's memo, then go on.
 * The old one is named by its id too (`read_consultation` takes it): two consultations may share a title.
 */
export function carryOnText(title: string, conversationId: string): string {
  return `前の相談「${title}」（ID: ${conversationId}）の続きです。その相談の引き継ぎメモを読んでから、続きを手伝ってください。`
}
