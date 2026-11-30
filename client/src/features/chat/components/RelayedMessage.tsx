import { useContext } from 'react'
import type { UIMessage } from 'ai'
import { ChatsCircle } from '@phosphor-icons/react'
import { relayWordsOf, type RelayMark } from '../../../../shared/relay'
import { OpenRelaySourceContext } from '../relay-source-context'

/** Who passed the words on, as the target consultation names them. */
const RELAY_SOURCE_WORDS: Readonly<Record<RelayMark['from'], string>> = Object.freeze({
  tomari: 'とまりが伝えました（あなたの頼み）',
})

/** What pressing the bubble does, said on its tooltip. */
const RELAY_OPEN_SOURCE: Readonly<Record<RelayMark['from'], string>> = Object.freeze({
  tomari: '押すと、とまりの会話が開きます',
})

/**
 * 「とまりが伝えました」 (shared/relay.ts): words another consultation passed here, drawn apart from the person's own
 * bubble — a framed note with who passed them, the words without the frame the AI read, and no edit. Pressing it
 * opens the conversation they came from, where the panel has it (`OpenRelaySourceContext`).
 */
export function RelayedMessage({ message, mark }: { message: UIMessage; mark: RelayMark }) {
  const openSource = useContext(OpenRelaySourceContext)
  const text = message.parts.filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text').map(p => p.text).join('')
  const body = (
    <>
      <span className="mb-1 flex items-center gap-1.5 text-caption text-text-muted">
        <ChatsCircle size={12} aria-hidden />
        <span>{RELAY_SOURCE_WORDS[mark.from]}</span>
      </span>
      <span className="block whitespace-pre-wrap break-words text-text">{relayWordsOf(mark.from, text)}</span>
    </>
  )
  const frame = 'rounded-card border border-[color:var(--color-border)] bg-bg px-4 py-2.5 text-body'
  if (!openSource) return <div data-relayed-message className={frame}>{body}</div>
  return (
    <button type="button" data-relayed-message title={RELAY_OPEN_SOURCE[mark.from]} onClick={() => openSource(mark)}
      className={`${frame} block w-full text-left hover:border-selected-border focus-visible:outline-focus-ring`}>
      {body}
    </button>
  )
}
