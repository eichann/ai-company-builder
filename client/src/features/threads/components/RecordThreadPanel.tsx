import type { ReactNode } from 'react'
import { ChatCircleText, CircleNotch, EnvelopeSimple } from '@phosphor-icons/react'
import { authorLine, isOutsider, chatTextRuns, threadTimeLabel, THREAD_WORDS, type ThreadMessageView } from '../../../../shared/threads'
import { useRecordThread } from '../hooks/useRecordThread'
import type { ThreadReads } from '../api'

/** A chat message's text: Slack's `*bold*` drawn bold, the rest as plain text (React escapes it; never HTML). */
export function ChatText({ text }: { text: string }) {
  return <>{chatTextRuns(text).map((r, i) => (r.bold ? <strong key={i} className="font-semibold">{r.text}</strong> : <span key={i}>{r.text}</span>))}</>
}

/**
 * 「（社外）」 after the sender's name when the server judged them outside the company (from their workspace or
 * address, never their name): someone outside may have chosen a colleague's name. Its own element, so a name that
 * spells 「（社外）」 is never mistaken for it (`data-outsider` only here).
 */
export function OutsiderMark({ m }: { m: ThreadMessageView }) {
  return isOutsider(m) ? <span data-outsider className="ml-0.5 font-strong text-warning-text">{THREAD_WORDS.outsider}</span> : null
}

export function Message({ m, chat }: { m: ThreadMessageView; chat: boolean }) {
  return (
    <li className={`rounded-control p-2 text-xs ${m.mine ? 'bg-blue-50 dark:bg-blue-950/30' : 'bg-gray-50 dark:bg-zinc-900'}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 text-caption font-normal text-gray-500 dark:text-zinc-400">
        <span className="font-medium text-gray-800 dark:text-zinc-200">{authorLine(m)}<OutsiderMark m={m} /></span>
        <span>{threadTimeLabel(m.at)}</span>
      </div>
      {m.subject && <p className="mt-0.5 text-caption font-normal text-gray-600 dark:text-zinc-300">件名：{m.subject}</p>}
      <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-gray-800 dark:text-zinc-200">{chat ? <ChatText text={m.text} /> : m.text}</pre>
      {m.truncated && <p className="mt-0.5 text-caption font-normal text-gray-500">{THREAD_WORDS.truncated}</p>}
    </li>
  )
}

/**
 * The card's 元のスレッド: the original mail or Slack thread of a record that came from outside,
 * read now (the server keeps none of it), and the member's reply drafts drawn by `renderReply`
 * (the mail card: 「この内容で送る」). Nothing for a record without an original 連絡 the member sees.
 * `inBox`: the draft 「連絡」1枚's reply box under the thread shows (`app/recordSource.tsx`): not listed here a second time.
 */
export function RecordThreadPanel({ companyId, recordId, renderReply, reads, inBox = null }: {
  companyId: string
  recordId: string
  renderReply: (draftId: string) => ReactNode
  reads?: ThreadReads
  inBox?: string | null
}) {
  const result = useRecordThread(companyId, recordId, reads)
  if (result === null) return <p className="flex items-center gap-1.5 text-caption font-normal text-gray-400"><CircleNotch size={12} className="animate-spin" />元の連絡を読み込んでいます...</p>
  if (!result.success) return result.none ? null : <p role="alert" className="text-caption font-normal text-gray-500">{result.error}</p>
  const t = result.thread
  const replies = t.replies.filter(r => r.id !== inBox)
  return (
    <section aria-label={THREAD_WORDS.title[t.channel]} className="mt-2">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-gray-700 dark:text-zinc-300">
        {t.channel === 'email' ? <EnvelopeSimple size={13} aria-hidden /> : <ChatCircleText size={13} aria-hidden />}
        {THREAD_WORDS.title[t.channel]}
      </h4>
      {t.unavailable
        ? <p role="status" className="mt-1 text-xs text-gray-600 dark:text-zinc-400">{t.unavailable.text}</p>
        : <>
          {t.more && <p className="mt-1 text-caption font-normal text-gray-500">{THREAD_WORDS.more}</p>}
          <ol className="mt-1 space-y-1.5">{t.messages.map(m => <Message key={m.id} m={m} chat={t.channel === 'chat'} />)}</ol>
        </>}
      {replies.length > 0 && <div className="mt-2">
        <h4 className="text-xs font-medium text-gray-700 dark:text-zinc-300">{THREAD_WORDS.replies}</h4>
        {replies.map(r => <div key={r.id}>{renderReply(r.id)}</div>)}
      </div>}
    </section>
  )
}
