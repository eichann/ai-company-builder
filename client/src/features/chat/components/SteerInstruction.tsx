import { memo } from 'react'
import { ArrowBendDownRight, ChatsCircle } from '@phosphor-icons/react'
import { STEER_LABEL, STEERED_RELAY_LABEL, type SteerRecord } from '../../../../shared/steer'
import { relayWordsOf, steeredRelayMark } from '../../../../shared/relay'

/**
 * An instruction the member sent while the AI was working (shared/steer.ts),
 * shown as the member's message where the AI received it in the reply.
 * Words とまり pushed in at the member's explicit request (`relayMaySteer`, the record's id is the relay's) are never
 * drawn as the member's typing: a framed note 「とまりから（あなたの頼み）」 with the words without the frame the AI read.
 */
export const SteerInstructionView = memo(function SteerInstructionView({ record }: { record: SteerRecord }) {
  const relay = steeredRelayMark(record)
  if (relay) {
    return (
      <div data-steered-relay className="my-2 rounded-card border border-[color:var(--color-border)] bg-bg px-4 py-2.5 text-body animate-fade-in">
        <span className="mb-1 flex items-center gap-1.5 text-caption text-text-muted">
          <ChatsCircle size={12} aria-hidden />
          <span>{STEERED_RELAY_LABEL}</span>
        </span>
        <span className="block whitespace-pre-wrap break-words text-text">{relayWordsOf(relay.from, record.text)}</span>
      </div>
    )
  }
  return (
    <div className="my-2 flex flex-col items-end animate-fade-in">
      <div className="mb-1 flex items-center gap-1 text-caption font-normal text-gray-500 dark:text-zinc-400">
        <ArrowBendDownRight size={12} weight="bold" aria-hidden="true" />
        <span>{STEER_LABEL}</span>
      </div>
      <div aria-label={STEER_LABEL} className="max-w-[85%] rounded-2xl rounded-br-md px-4 py-2.5 text-[14px] leading-relaxed bg-primary text-on-primary whitespace-pre-wrap break-words">
        {record.text}
      </div>
    </div>
  )
}, (a, b) => a.record.id === b.record.id && a.record.text === b.record.text)
