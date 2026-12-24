import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ChatCircleDots, CircleNotch } from '@phosphor-icons/react'
import { MAIL_WORDS, recipientLine, replyDefaults } from '../../../../shared/outbound-mail'
import type { OutboundMailView } from '../../../../../shared/types/outbound-mail'
import { Button } from '../../../shared/ui/primitives'
import { STATE_BOX } from '../../../shared/ui/stateStyles'
import { createReplyDraft } from '../api'
import { useReplyTarget } from '../hooks/useReplyTarget'
import { keepUnsentReply, unsentReplyOf } from '../unsentReplies'
import { MailDraftCard, type ReplyBoxHandle } from './MailDraftCard'
import { PreparedMailCard } from './PreparedMailCard'

/**
 * A 連絡's reply box (inbox.md "The message and the reply on the card"; small-fix memo 51, owner 2026-12-02: a 返事が要る
 * card without the AI's draft had no way to reply). With a draft: the draft as the editable box (#1077). Without one —
 * the AI still preparing, failed or never asked — an empty box where the member writes; ［送る］ makes their own draft
 * (`POST /outbound { interactionId }`, the route the AI's drafts take) and that same press sends it through the mail
 * card, so every send guard is the draft's. The caller keys it by the 連絡's id, so text typed survives a draft arriving;
 * leaving the card keeps it too (`unsentReplies.ts`).
 */
export function ContactReply({ companyId, interactionId, draftId, preparing, onDone, onAskAi }: {
  companyId: string
  interactionId: string
  /** The draft the contact lists for this reply (the AI's, or one made here earlier), else null. */
  draftId: string | null
  /** The 返事のお願い is the AI's (it may still bring a draft). */
  preparing: boolean
  /** Sent with a known result, or thrown away. */
  onDone: () => void
  /** ［AI に相談する］: the consultation about this 連絡 opens, or a new one waits for the member's words (nothing sent). Absent: not offered. */
  onAskAi?: () => void
}) {
  const [typed, drawTyped] = useState(() => unsentReplyOf(companyId, interactionId)?.text ?? '')
  const [created, setCreated] = useState<OutboundMailView | null>(null)
  const [useDraft, setUseDraft] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Mail: the 宛先 ticked (null = the defaults, until the member changes them).
  const [ticked, drawTicked] = useState<string[] | null>(() => unsentReplyOf(companyId, interactionId)?.ticked ?? null)
  const keep = (text: string, to: string[] | null) => keepUnsentReply(companyId, interactionId, text === '' ? null : { text, ticked: to })
  const setTyped = (text: string) => { drawTyped(text); keep(text, ticked) }
  const setTicked = (to: string[]) => { drawTicked(to); keep(typed, to) }
  const pressing = useRef(false)
  const card = useRef<ReplyBoxHandle | null>(null)

  // A draft made here: the mail card is the box from now on (a refused or confirm-step send stays on it).
  if (created) {
    return <MailDraftCard card={{ id: `reply-${created.id}`, companyId, conversationId: null, draft: created, byAi: false, at: created.updatedAt }} onDone={onDone} replyBox handle={card} />
  }
  // The contact's draft as the box (#1077) — unless the member already wrote here: their text is kept and they choose.
  if (draftId && !busy && (typed === '' || useDraft)) {
    return <PreparedMailCard key={draftId} companyId={companyId} messageId={draftId} onDone={onDone} replyBox />
  }
  return <ReplyComposer {...{ companyId, interactionId, preparing, onAskAi, typed, setTyped, busy, error, ticked, setTicked }}
    draftArrived={!!draftId} onUseDraft={() => { setTyped(''); setUseDraft(true) }}
    onSend={async reply => {
      if (pressing.current) return
      pressing.current = true
      setBusy(true)
      setError(null)
      try {
        const r = await createReplyDraft(companyId, interactionId, reply)
        if (!r.success) { setError(r.error); return }
        // The text is the draft's from here on.
        keepUnsentReply(companyId, interactionId, null)
        // The same press sends it: the mail card drawn now, then asked to send exactly this draft (its id and hash).
        flushSync(() => setCreated(r.draft))
        await card.current?.send({ draftId: r.draft.id, hash: r.draft.hash, linksBefore: 0 })
      } finally {
        pressing.current = false
        setBusy(false)
      }
    }} />
}

/** The empty box: where the reply goes, the text, ［送る］. */
function ReplyComposer({ companyId, interactionId, preparing, onAskAi, typed, setTyped, busy, error, ticked, setTicked, draftArrived, onUseDraft, onSend }: {
  companyId: string; interactionId: string; preparing: boolean; onAskAi?: () => void
  typed: string; setTyped: (v: string) => void; busy: boolean; error: string | null
  ticked: string[] | null; setTicked: (v: string[]) => void
  draftArrived: boolean; onUseDraft: () => void
  onSend: (reply: { body: string; toRefs?: string[]; subject?: string }) => Promise<void>
}) {
  const target = useReplyTarget(companyId, interactionId)
  if (target === null) return <p className="flex items-center gap-1.5 text-caption text-text-subtle"><CircleNotch size={12} className="animate-spin" aria-hidden />{MAIL_WORDS.replyLoading}</p>
  const t = target.thread
  // Not the member's to read (the server's one 404): no box, as the message above draws nothing.
  if (!t.success) return t.none ? null : <p role="alert" className="text-small text-text-muted">{t.error}</p>
  const slack = t.thread.channel === 'chat'
  const offered = target.recipients?.success ? target.recipients.recipients ?? null : null
  const mail = slack ? null : replyDefaults(t.thread, offered)
  // A mail reply needs the thread's people (the server reads them again at the send); not readable → say so, no box.
  if (mail && mail.choices.length === 0) {
    const why = t.thread.unavailable?.text ?? (target.recipients && !target.recipients.success ? target.recipients.error : MAIL_WORDS.replyNoRecipients)
    return <p role="status" className="text-small text-text-muted">{why}</p>
  }
  const to = ticked ?? mail?.to ?? []
  const canSend = !busy && typed.trim() !== '' && (slack || to.length > 0)

  return (
    <div role="group" aria-label={MAIL_WORDS.replyWriteLabel} data-reply-composer className="flex flex-col gap-1.5">
      {preparing && !draftArrived && <p className="text-small text-text-muted">{MAIL_WORDS.replyPreparing}</p>}
      {draftArrived && <div role="status" className={`flex flex-wrap items-center gap-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>
        <span className="w-full">{MAIL_WORDS.draftExists}</span>
        <Button size="sm" variant="secondary" disabled={busy} onClick={onUseDraft}>{MAIL_WORDS.useDraft}</Button>
      </div>}
      {slack ? <p className="text-small text-text-muted">{MAIL_WORDS.slackWhere}</p> : mail && <>
        <fieldset className="text-small">
          <legend className="text-text-muted">{MAIL_WORDS.replyTo}</legend>
          <ul className="flex flex-col gap-0.5">
            {mail.choices.map(r => <li key={r.ref}>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={to.includes(r.ref)} disabled={busy}
                  onChange={() => setTicked(to.includes(r.ref) ? to.filter(x => x !== r.ref) : [...to, r.ref])} />
                {recipientLine(r)}
                {r.firstTime && <span className="text-caption text-warning-text">{MAIL_WORDS.firstTime}</span>}
              </label>
            </li>)}
          </ul>
          {to.length === 0 && <p className="text-caption text-text-muted">{MAIL_WORDS.replyPickTo}</p>}
        </fieldset>
        <p className="text-small"><span className="text-text-muted">件名：</span><span className="font-strong">{mail.subject}</span></p>
      </>}
      <label className="block text-small text-text-muted">{MAIL_WORDS.replyWriteLabel}
        <textarea aria-label={MAIL_WORDS.replyBoxName} value={typed} disabled={busy} onChange={e => setTyped(e.target.value)} rows={6} placeholder={MAIL_WORDS.replyWritePlaceholder}
          className="mt-0.5 w-full rounded-small border border-border-control bg-bg px-2 py-1 font-sans text-small text-text focus:border-focus-border" />
      </label>
      {error && <p role="alert" className="text-small text-danger-text">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-full text-caption text-text-muted">{slack ? MAIL_WORDS.replyBoxNoUndo : MAIL_WORDS.replyBoxNoUndoMail}</span>
        <Button size="sm" variant="primary" disabled={!canSend}
          onClick={() => void onSend(slack ? { body: typed } : { body: typed, toRefs: to, subject: mail!.subject })}>
          {busy ? '送っています…' : MAIL_WORDS.sendNow}
        </Button>
        {onAskAi && <Button size="sm" variant="ghost" title={MAIL_WORDS.askAiHint} disabled={busy} onClick={onAskAi}>
          <ChatCircleDots size={13} aria-hidden />{MAIL_WORDS.askAi}
        </Button>}
      </div>
    </div>
  )
}
