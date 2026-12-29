import { useState } from 'react'
import { Button, Callout } from '../../../shared/ui/primitives'
import { BROWSER_STOP_ANSWER_LIMITS, BROWSER_STOP_ANSWER_WORDS as AW, type OperatorQuestion } from '../../../../shared/browser-stop-answer'
import { replyToOperator, type OperatorQuestionPort } from '../api'

/**
 * The question of the AI at work on a site, with the page left open, and the member's reply straight to it (design
 * 「操作するAIと直接話す」, stage 2). Its box stands where the consultation's input is, and is another thing: what is written
 * here is kept nowhere, is no message of the consultation, and is dropped with the question. The question and its options
 * are outside text (an AI that reads pages wrote them): plain text only.
 */
export function OperatorReply({ question: q, companyId, conversationId, replying, setAside, port }: {
  question: OperatorQuestion; companyId: string; conversationId: string; replying: boolean; setAside: (aside: boolean) => void; port?: OperatorQuestionPort
}) {
  const [text, setText] = useState('')
  const [state, setState] = useState<'open' | 'pending' | 'sent'>('open')
  const [problem, setProblem] = useState<string | null>(null)
  const send = (reply: string) => {
    if (state !== 'open' || reply.trim() === '') return
    setState('pending')
    void (port ? replyToOperator(companyId, conversationId, q.id, reply, port) : replyToOperator(companyId, conversationId, q.id, reply))
      .catch(() => ({ ok: false as const, message: AW.replyGone }))
      .then((r) => { setState(r.ok ? 'sent' : 'open'); setProblem(r.ok ? null : r.message) })
  }
  const busy = state !== 'open'
  return (
    <section aria-label={AW.who} data-operator-question className="px-3 pt-1 pb-3">
      <Callout tone="awaiting" title={`${AW.who}（${q.host}）`}>
        <p className="mt-1 break-words font-medium">{q.question}</p>
        <p className="mt-1 text-small text-text-muted">{`${q.nothingSent ? AW.nothingSent : ''}${AW.openHeld}`}</p>
        {q.options.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {q.options.map(o => <Button key={o} disabled={busy} onClick={() => send(o)} className="break-words">{o}</Button>)}
          </div>
        )}
        {!replying && <Button className="mt-2" onClick={() => setAside(false)}>{AW.backToReply}</Button>}
        {problem && <p role="alert" className="mt-2 text-small">{problem}</p>}
      </Callout>
      {replying && (
        <form className="mt-2" onSubmit={(e) => { e.preventDefault(); send(text) }}>
          <p className="text-small text-selected-text">{AW.toOperator}</p>
          <div className="mt-1 flex gap-2">
            <input type="text" aria-label={AW.toOperator} placeholder={AW.replyPlaceholder} value={text} maxLength={BROWSER_STOP_ANSWER_LIMITS.answer} disabled={busy} onChange={e => setText(e.target.value)}
              className="min-w-0 flex-1 rounded-control border border-border bg-surface px-2 py-1 text-body text-text focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring" />
            <Button variant="primary" type="submit" disabled={busy || text.trim() === ''}>{AW.reply}</Button>
          </div>
          <div className="mt-1 flex flex-wrap items-start justify-between gap-2">
            <p className="min-w-0 flex-1 text-small text-text-muted">{AW.note}</p>
            <Button size="sm" onClick={() => setAside(true)}>{AW.toConsultation}</Button>
          </div>
        </form>
      )}
    </section>
  )
}
