import { useState } from 'react'
import { ChatCircleText, CircleNotch, EnvelopeSimple } from '@phosphor-icons/react'
import { authorLine, incomingMessageOf, threadTimeLabel, THREAD_WORDS } from '../../../../shared/threads'
import { useRecordThread } from '../hooks/useRecordThread'
import type { ThreadReads } from '../api'
import { ChatText, Message, OutsiderMark } from './RecordThreadPanel'

/**
 * The top of a 連絡's card (small-fix memo 51): the message that came — who, when, its subject and text — read now
 * through the member's own connection (`GET …/threads/:recordId`, outbound-mail.md "Replies"); the server keeps none of
 * it and the app stores none of it. The rest of the thread opens in place. Nothing for a 連絡 the member cannot read (the
 * server's one 404); the server's sentence when it cannot be read now (not connected, turned off). The caller keys it by
 * the 連絡's id.
 */
export function ContactMessage({ companyId, interactionId, reads }: { companyId: string; interactionId: string; reads?: ThreadReads }) {
  const result = useRecordThread(companyId, interactionId, reads)
  const [all, setAll] = useState(false)
  if (result === null) return <p className="flex items-center gap-1.5 text-caption text-text-subtle"><CircleNotch size={12} className="animate-spin" aria-hidden />来た連絡を読み込んでいます...</p>
  if (!result.success) return result.none ? null : <p role="alert" className="text-small text-text-muted">{result.error}</p>
  const t = result.thread
  const chat = t.channel === 'chat'
  const m = incomingMessageOf(t.messages)
  const others = t.messages.length - (m ? 1 : 0)
  return (
    <section aria-label="来た連絡" data-contact-message className="flex flex-col gap-1">
      <h4 className="flex items-center gap-1.5 text-small font-strong text-text-muted">
        {chat ? <ChatCircleText size={13} aria-hidden /> : <EnvelopeSimple size={13} aria-hidden />}来た連絡
      </h4>
      {t.unavailable ? <p role="status" className="text-small text-text-muted">{t.unavailable.text}</p>
        : !m ? <p className="text-small text-text-muted">読めるメッセージがありません。</p>
        : all ? <>
          {t.more && <p className="text-caption text-text-subtle">{THREAD_WORDS.more}</p>}
          <ol className="flex flex-col gap-1.5">{t.messages.map(x => <Message key={x.id} m={x} chat={chat} />)}</ol>
        </> : (
          <div className="rounded-control bg-surface-sunken p-2">
            <div className="flex flex-wrap items-baseline gap-x-2 text-caption text-text-muted">
              <span className="font-strong text-text">{authorLine(m)}<OutsiderMark m={m} /></span>
              <span>{threadTimeLabel(m.at)}</span>
            </div>
            {m.subject && <p className="mt-0.5 text-caption text-text-muted">件名：{m.subject}</p>}
            <pre aria-label="来た連絡の本文" className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-small text-text">{chat ? <ChatText text={m.text} /> : m.text}</pre>
            {m.truncated && <p className="mt-0.5 text-caption text-text-subtle">{THREAD_WORDS.truncated}</p>}
          </div>
        )}
      {!t.unavailable && others > 0 && (
        <button type="button" className="self-start text-small text-link hover:text-link-hover" aria-expanded={all} onClick={() => setAll(a => !a)}>
          {all ? '来た連絡だけにする' : `ほかのやりとりも見る（${others} 件）`}
        </button>
      )}
    </section>
  )
}
