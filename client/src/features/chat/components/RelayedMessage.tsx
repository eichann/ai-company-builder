import type { UIMessage } from 'ai'
import { ChatsCircle } from '@phosphor-icons/react'
import { relayWordsOf, type RelayMark } from '../../../../shared/relay'

/** Who passed the words on, as the target consultation names them. */
const RELAY_SOURCE_WORDS: Readonly<Record<RelayMark['from'], string>> = Object.freeze({
  tomari: 'とまりが伝えました（あなたの頼み）',
})

/**
 * 「とまりが伝えました」 (shared/relay.ts): words another consultation passed here, drawn apart from the person's own
 * bubble — a framed note with who passed them, the words without the frame the AI read, and no edit.
 */
export function RelayedMessage({ message, mark }: { message: UIMessage; mark: RelayMark }) {
  const text = message.parts.filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text').map(p => p.text).join('')
  return (
    <div data-relayed-message className="rounded-card border border-[color:var(--color-border)] bg-bg px-4 py-2.5 text-body">
      <div className="mb-1 flex items-center gap-1.5 text-caption text-text-muted">
        <ChatsCircle size={12} aria-hidden />
        <span>{RELAY_SOURCE_WORDS[mark.from]}</span>
      </div>
      <div className="whitespace-pre-wrap break-words text-text">{relayWordsOf(mark.from, text)}</div>
    </div>
  )
}
