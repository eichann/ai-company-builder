// The mail card keeps its view / edit steps (and the reply box's confirm step) in one component: they share the draft
// shown and the hash the send carries, and splitting them would pass that state around.
import { memo, useCallback, useImperativeHandle, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { FilePdf, LinkSimple, Warning } from '@phosphor-icons/react'
import {
  DOCUMENT_CHANGED, SEND_RESULT_LOST, SEND_RESULT_LOST_TEXT, SEND_SETTLES_MS, UNFILLED_LEFT, MAIL_STATE_LABELS, MAIL_WORDS, awaitDayLabel, awaitReplyDefault, localDay, fileSizeLabel, recipientLine, replyNeedsConfirm, settledInSlackSettings, sourceLabel, whomTitled, type MailConsent, type MailDraftCard as Card, type OutboundMailResult,
} from '../../../../shared/outbound-mail'
import { linksIn, RESEND_REASON_MAX } from '../../../../../shared/core/mail'
import { bodyGoneText, earlierShown, outboundWords, sendNamesWhomShown, unknownText, whomShown, type EarlierToSame } from '../../../../../shared/core/outbound-words'
import { fillMarks, marksLeft } from '../../../../../shared/core/unfilled-marks'
import { BASIS_KIND_WORDS, basisCare, basisLine, unconfirmedWrittenFirst, type DraftBasisView } from '../../../../../shared/core/reply-context'

import type { MailAlreadySent, MailAttachmentView, MailRecipientView, OutboundMailView } from '../../../../../shared/types/outbound-mail'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { mailOutbound, onMailMayHaveChanged, type MailOutbound } from '../api'
import { useInView } from '../../../shared/hooks/useInView'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { MailAttachmentPages } from './MailAttachmentPages'
import { filesAllRead, withFileRead } from './filesRead'
import { MailBody } from './MailBody'
import { MailSendButton } from './MailSendButton'
import { STATE_BOX } from '../../../shared/ui/stateStyles'
import { Button } from '../../../shared/ui/primitives'
import { Facts, InfoCard, KeyValues, MoreSection, type InfoCardState, type InfoValue } from '../../../shared/ui/InfoCard'
import { UnfilledNote, UnfilledText } from './UnfilledText'
import { keepUnsentReply, unsentReplyOf } from '../unsentReplies'
import { useOnOpen } from '../hooks/useOutboundMail'

type Step = 'view' | 'edit' | 'confirm'
// Offline and "the next step is in the browser" are information (grey), not warnings (amber).
interface Notice { tone: 'ok' | 'warn' | 'error' | 'info'; text: string }

const NOTICE_CLASS = STATE_BOX
const CONSENT_WORDS: Record<MailConsent, { note: string; button: string }> = {
  mail: { note: MAIL_WORDS.consentNote, button: MAIL_WORDS.consent },
  inbox: { note: MAIL_WORDS.consentInboxNote, button: MAIL_WORDS.consentInbox },
  minutes: { note: MAIL_WORDS.consentMinutesNote, button: MAIL_WORDS.consentMinutes },
}
/** What a line says beyond the title it stands under. */
const belowTitle = (text: string, title: string) => (text.startsWith(`${title}。`) ? text.slice(title.length + 1) : text)
const FIELD = 'mt-0.5 w-full rounded-small border border-border-control bg-bg px-2 py-1 text-body text-text focus:border-focus-border'

/** One a line: the name, the address, and what the member must know of it: never written to before, or typed in by hand. The rest of where it came from is behind ［くわしく］. */
function RecipientList({ label, list }: { label: string; list: MailRecipientView[] }) {
  return (
    <ul aria-label={label}>
      {list.map(r => <li key={r.ref}>
        <span className="font-strong">{r.name ?? r.email}</span>
        {r.name && <span className="ml-1.5 text-small text-text-muted">{r.email}</span>}
        {r.source === 'typed' && <span className="ml-1.5 text-small text-text-muted">（{sourceLabel(r.source)}）</span>}
        {r.firstTime && <span className="ml-1.5 whitespace-nowrap rounded-small bg-warning-bg px-1 text-small font-medium text-warning-text">{MAIL_WORDS.firstTime}</span>}
      </li>)}
    </ul>
  )
}

/** Beside 「…許可が要ります（設定 → Slack）」: the way there, where this window has it (a set's line of a Slack send too). */
export function OpenSlackSettings() {
  return useCommandAvailable('settings.openSlack')
    ? <Button onClick={() => void runCommand('settings.openSlack', {})}>{MAIL_WORDS.openSlackSettings}</Button> : null
}

/** To the record whose card has everything prepared with this message, in its order. */
function OpenSetButton({ recordId }: { recordId: string }) {
  return useCommandAvailable('record.open')
    ? <Button variant="primary" onClick={() => void runCommand('record.open', { recordId })}>{MAIL_WORDS.openSet}</Button> : null
}

/** Does a document attached here still show a place marked 「要確認」 (as far as this computer made its PDF)? */
const showsUnfilled = (draft: OutboundMailView) => draft.attachments?.some(f => !!f.made?.unfilled) === true

/**
 * The PDFs that go with the mail: each one's name and size, 「開いて確かめる」 (the very bytes that
 * will be sent, opened in the computer's viewer) and, on a draft, 「外す」 (a new version).
 */
function AttachmentList({ files, unsent, busy, onOpen, onRemove, pagesOf }: {
  files: readonly MailAttachmentView[]; unsent: boolean; busy: boolean; onOpen: (f: MailAttachmentView) => void; onRemove: ((f: MailAttachmentView) => void) | null
  /** What a file says, under its line. */
  pagesOf?: ((f: MailAttachmentView, onLarge?: () => void) => ReactNode) | null
}) {
  // The first file is read large; the others stand small side by side until one is pressed.
  const [large, setLarge] = useState<ReadonlySet<string>>(new Set())
  if (files.length === 0) return null
  const showLarge = (sha: string, on: boolean) => setLarge(s => { const n = new Set(s); if (on) n.add(sha); else n.delete(sha); return n })
  return (
    <div className="mt-3">
      <p className="text-small text-text-muted">{MAIL_WORDS.attachments}</p>
      <ul aria-label={MAIL_WORDS.attachments} className="mt-1 grid grid-cols-2 gap-3">
        {files.map((f, i) => { const small = !!pagesOf && i > 0 && !large.has(f.sha256); return <li key={f.sha256} className={`flex min-w-0 flex-wrap content-start items-center gap-2 text-body ${small ? '' : 'col-span-2'}`}>
          <FilePdf size={16} aria-hidden className="text-text-muted" />
          <span className="min-w-0 break-words font-medium text-text">{f.name}</span>
          <span className="text-small text-text-muted">{fileSizeLabel(f.size)}</span>
          {f.bytesDeleted
            ? <span className="text-small text-warning-text">{f.bytesDeletedText ?? MAIL_WORDS.attachmentGone}</span>
            : <Button size="sm" disabled={busy} aria-label={`${f.name}を${MAIL_WORDS.openAttachment}`} onClick={() => onOpen(f)}>{MAIL_WORDS.openAttachment}</Button>}
          {onRemove && <Button size="sm" disabled={busy} aria-label={`${f.name}を${MAIL_WORDS.removeAttachment}`} onClick={() => onRemove(f)}>{MAIL_WORDS.removeAttachment}</Button>}
          {f.made && <p className={`w-full text-small ${f.made.asOf ? 'text-warning-text' : 'text-text-muted'}`}>{MAIL_WORDS.attachmentMade(f.made)}</p>}
          {unsent && !!f.made?.unfilled && <p className="w-full text-small text-warning-text">{MAIL_WORDS.attachmentUnfilled(f.made.unfilled)}</p>}
          {f.record && <p className={`w-full text-small ${f.record.changed || f.record.notRenewed ? 'text-warning-text' : 'text-text-muted'}`}>{f.record.notRenewed ? MAIL_WORDS.attachmentNotRenewed : f.record.changed ? MAIL_WORDS.attachmentRecordChanged : MAIL_WORDS.attachmentOfRecord}</p>}
          {f.origin && <p className="w-full text-small text-text-muted">{MAIL_WORDS.attachmentOrigin[f.origin]}</p>}
          {i > 0 && !small && pagesOf && <Button size="sm" variant="ghost" onClick={() => showLarge(f.sha256, false)}>{MAIL_WORDS.seeSmall}</Button>}
          {!f.bytesDeleted && pagesOf?.(f, small ? () => showLarge(f.sha256, true) : undefined)}
        </li> })}
      </ul>
    </div>
  )
}

/** What the person typed into the 「（要確認：…）」 places of one version's text (`of`), by their order in it. */
/** A longer subject reads as a sentence: not as large. */
const SUBJECT_LARGE = 24

interface Fills { of: string; subject: readonly string[]; body: readonly string[] }
/** Who a draft goes to, for telling that it changed. */
const recipientsKey = (d: OutboundMailView) => JSON.stringify([d.to, d.cc].map(l => l.map(r => r.email).sort()))
const textOf = (d: OutboundMailView) => `${d.subject}\n${d.body ?? ''}`

/**
 * The subject, large; to whom; the whole body. The member's own address and where the others came from are behind
 * ［くわしく］. `whomRef`: the element that lists whom it goes to, for the press (`MailSendButton`). `body`: drawn in the body's place instead (the reply box's editable text). `fills`: the places its AI left
 * open, filled in where they stand. Once it is over the body is behind ［くわしく］ too (`MailMore`).
 */
function MailContent({ row, draft, body, fills, onFill, busy, whomRef }: { row: boolean; whomRef: (el: HTMLElement | null) => void; draft: OutboundMailView; body?: ReactNode; fills: Fills; onFill?: (f: Fills) => void; busy: boolean }) {
  const slack = draft.channel === 'slack'
  const mine = draft.byMe !== false
  const where = sendNamesWhomShown(draft) ? (mine ? MAIL_WORDS.chatWhere : MAIL_WORDS.chatWhereOthers) : mine ? MAIL_WORDS.slackWhere : MAIL_WORDS.slackWhereOthers
  const open = draft.state === 'draft' || draft.state === 'unknown'
  const values: InfoValue[] = [
    ...(!slack && !mine ? [{ label: MAIL_WORDS.from, value: draft.from }] : []),
    ...(draft.to.length > 0 ? [{ label: '宛先', value: <RecipientList label="宛先" list={draft.to} /> }] : []),
    ...(draft.cc.length > 0 ? [{ label: 'CC', value: <RecipientList label="CC" list={draft.cc} /> }] : []),
    ...(slack ? [{ label: MAIL_WORDS.where, value: where }] : []),
  ]
  return (
    <>
      {!slack && !row && <KeyValues values={[{ label: '件名', value: <span className={draft.subject.length > SUBJECT_LARGE ? 'text-title' : ''}><UnfilledText text={draft.subject} values={fills.subject} disabled={busy} onFill={onFill && (v => onFill({ ...fills, subject: v }))} /></span> }]} />}
      <div ref={whomRef}><Facts values={values} /></div>
      {body ?? (draft.body === null
        ? <p className="mt-2 text-small text-text-muted">{bodyGoneText(draft, draft.state)}</p>
        : open && <MailBody text={draft.body}><UnfilledText text={draft.body} values={fills.body} disabled={busy} onFill={onFill && (v => onFill({ ...fills, body: v }))} /></MailBody>)}
      {draft.state === 'draft' && !slack && draft.linkCount > 0 && <div className="mt-2 text-small text-warning-text">
        <p className="flex items-center gap-1"><LinkSimple size={13} aria-hidden />{MAIL_WORDS.links(draft.linkCount)}</p>
        <ul aria-label="リンク" className="pl-4">{linksIn(draft.body ?? '').map((url, i) => <li key={i} className="break-all">{url}</li>)}</ul>
      </div>}
      {draft.state === 'draft' && draft.schedule && <p className="mt-2 text-small text-text-muted">{MAIL_WORDS.schedule(draft.schedule, draft.scheduleOnCalendar)}</p>}
      {draft.state === 'draft' && draft.answerRead && <p data-answer-read className="mt-2 text-small text-text-muted">{MAIL_WORDS.answerRead}</p>}
      {!row && <AfterSentNote draft={draft} />}
    </>
  )
}

/** The record this mail's sending moves; once sent, that it did not move (the server says neither when it moved). */
export function AfterSentNote({ draft }: { draft: Pick<OutboundMailView, 'state' | 'afterSent'> | undefined }) {
  if (!draft?.afterSent) return null
  if (draft.state === 'draft' || draft.state === 'unknown') return <p data-after-sent className="mt-3 break-words text-small text-text-muted">{MAIL_WORDS[draft.state === 'draft' ? 'afterSent' : 'afterKnownSent'](draft.afterSent)}</p>
  if (draft.state !== 'sent') return null
  return <p role="status" data-not-moved className="mt-3 break-words rounded-control bg-warning-bg px-3 py-2 text-body font-medium text-warning-text">{MAIL_WORDS.notMoved(draft.afterSent)}</p>
}

/** Behind ［くわしく］: what needs no eye before the press. Null: nothing. */
function mailMore(draft: OutboundMailView, awaiting: boolean): ReactNode {
  const over = draft.state === 'sent' || draft.state === 'discarded'
  const from = draft.channel === 'email' && draft.byMe !== false
  const sources = [...draft.to, ...draft.cc]
  if (!from && !awaiting && !(over && draft.body !== null) && sources.length === 0 && !draft.basis) return null
  return <>
    {over && draft.body !== null && <MailBody text={draft.body}>{draft.body}</MailBody>}
    {draft.basis && <Basis basis={draft.basis} />}
    {sources.length > 0 && <MoreSection title={MAIL_WORDS.recipientSources}>{sources.map(recipientLine).join('\n')}</MoreSection>}
    {from && <MoreSection title={MAIL_WORDS.from}>{draft.from}</MoreSection>}
    {awaiting && <MoreSection title={MAIL_WORDS.awaitReplyTitle}>{MAIL_WORDS.awaitReplyNote}</MoreSection>}
  </>
}

/** 「調べたこと：…」 (owner decision 2026-12-18): what the AI looked up before writing, for whoever wants it; sending never needs it. */
function Basis({ basis }: { basis: DraftBasisView }) {
  return (
    <div data-basis>
      <p className="font-strong text-text">{basisLine(basis)}</p>
      <ul aria-label="調べた記録" className="mt-0.5 space-y-0.5">
        {basis.sources.map(s => <li key={s.id}>{BASIS_KIND_WORDS[s.kind]}：{s.title}</li>)}
        {basis.unconfirmed.map(u => <li key={`u:${u}`}>確かめられなかったこと：{u}</li>)}
        {basis.leftOut.map(l => <li key={`l:${l}`}>書かなかったこと：{l}</li>)}
      </ul>
    </div>
  )
}

/** What of it the member sees without opening: nothing looked up, not confirmed (unless `said` beside the button), left out on purpose. */
function BasisOnCard({ basis, said }: { basis: DraftBasisView; said: boolean }) {
  const care = basisCare(said ? { ...basis, unconfirmed: [] } : basis)
  return <>
    {care && <p data-basis-care className="mt-3 break-words text-small text-warning-text">{care}</p>}
    {basis.leftOut.length > 0 && <p data-basis-left-out className="mt-3 break-words text-small text-text-muted">{MAIL_WORDS.leftOut(basis.leftOut)}</p>}
  </>
}

/**
 * 「確かめられなかったこと」 just above the send button, open: one press sends, so what the AI did not know (and may have
 * guessed) is read without opening anything. Nothing to press on it.
 */
export function UnconfirmedList({ lines }: { lines: readonly string[] }) {
  if (lines.length === 0) return null
  return (
    <div data-unconfirmed className="mt-3 rounded-control bg-warning-bg px-3 py-2 text-body">
      <p className="flex items-center gap-1 font-medium text-warning-text"><Warning size={13} weight="bold" aria-hidden className="shrink-0 text-warning-icon" />{MAIL_WORDS.unconfirmed}</p>
      <ul aria-label={MAIL_WORDS.unconfirmed} className="mt-0.5 list-disc space-y-0.5 pl-5 text-text">{lines.map(u => <li key={u} className="break-words">{u}</li>)}</ul>
    </div>
  )
}

/**
 * A message that already went to the same colleague about the same やること, just above the send button: read, not answered
 * (催促 is written again on purpose), so nothing is added to press. The send says which one stood here.
 */
export function EarlierToSameNote({ earlier }: { earlier: EarlierToSame | undefined }) {
  const canOpen = useCommandAvailable('record.open')
  if (!earlier) return null
  return (
    <div role="note" data-earlier-to-same className="mt-3 flex flex-wrap items-center gap-2 rounded-control bg-warning-bg px-3 py-2 text-body text-text">
      <Warning size={13} weight="bold" aria-hidden className="shrink-0 text-warning-icon" />{earlier.message}
      {canOpen && <Button onClick={() => void runCommand('record.open', { recordId: earlier.messageId })}>{MAIL_WORDS.alreadySentOpen}</Button>}
    </div>
  )
}

/**
 * A mail on the same meeting / 連絡 / 件 that someone (or the member) already sent — only one the
 * member may see (outbound-mail.md "One send per source"): ［開く］ its card, then send anyway with
 * a reason, or not at all.
 */
function EarlierSend({ earlier, reason, onReason, busy }: { earlier: MailAlreadySent; reason: string; onReason: (v: string) => void; busy: boolean }) {
  const canOpen = useCommandAvailable('record.open')
  return (
    <div role="group" aria-label="先に送られたメール" className="mt-3 rounded-control bg-warning-bg px-3 py-2 text-body">
      <p className="flex flex-wrap items-center gap-2 font-medium text-text">
        <Warning size={15} weight="bold" aria-hidden className="text-warning-icon" />{earlier.message}
        {canOpen && earlier.messageId && <Button size="sm" onClick={() => { if (earlier.messageId) void runCommand('record.open', { recordId: earlier.messageId }) }}>{MAIL_WORDS.alreadySentOpen}</Button>}
      </p>
      <p className="mt-1 text-text">{earlier.hidden ? MAIL_WORDS.alreadySentAskHidden : MAIL_WORDS.alreadySentAsk}</p>
      <label className="mt-1 block text-text">{MAIL_WORDS.resendReason}
        <input value={reason} disabled={busy} maxLength={RESEND_REASON_MAX} onChange={e => onReason(e.target.value)} placeholder={MAIL_WORDS.resendReasonPlaceholder} className={FIELD} />
      </label>
    </div>
  )
}

/**
 * The reply box's ［送る］, pressed for the card from outside: a reply the member wrote on a 連絡's card is made a draft
 * first (`ContactReply`), and that same press sends it through this card — the draft named by id and hash, or nothing.
 * `linksBefore`: the links the member saw before (a new reply: none, so a link typed in goes through the confirm step).
 */
export interface ReplyBoxHandle { send(intent: { draftId: string; hash: string; linksBefore: number }): Promise<void> }

/**
 * A mail draft the member's AI made (client/shared/outbound-mail.ts), drawn by the app. Every
 * button is the person's own, sent with their session. The card shows everything that goes out — from, recipients with
 * their source, subject, the whole body, the files, 「返事を待つ」 — so ［この内容で送る］ on it is the one press: it sends the
 * hash of exactly what is shown, and a draft changed meanwhile is refused and shown, never sent unseen. A press counts only
 * for a text that has been on screen a moment, with whom it goes to beside the button (`MailSendButton`); what needs an eye — an address written to for the first
 * time, links, files, more text below — is marked where it stands. (A second step
 * repeating the same content was dropped 2026-12-23: it added a press, not a check. The reply box, whose text is typed in
 * the card, keeps its confirm step for what it warns of: `replyNeedsConfirm`.)
 */
export const MailDraftCard = memo(function MailDraftCard({ card, outbound = mailOutbound(), onDone, onResolved, replyBox = false, handle, justRead = false, inSet = false, row = false, onFileRead }: {
  /** Whether this file's pages are shown here, or cannot be (`MailAttachmentPages`): a set waits for each before its one press. */
  onFileRead?: (sha256: string, ready: boolean) => void
  /** 「届いていた / 届いていなかった」 recorded here: where the card stands in a set, the set reads itself again. */
  onResolved?: () => void
  card: Card
  /**
   * Drawn in a set that one press sends (`PreparedSetCard`): shown as it will go, with none of its own buttons — no send,
   * no change, nothing taken off — so what is pressed is what is drawn. The caller keys it by the draft's id, version and hash.
   */
  inSet?: boolean
  /** Under a row that says whom it goes to, its subject and its state (the set's card): neither is said again, nor what could not be confirmed (it stands beside that card's press), and there is no frame. */
  row?: boolean
  /** `card.draft` was read from the server for this drawing: not read again as the card opens. */
  justRead?: boolean
  /** The reply box pressed from outside (`ReplyBoxHandle`); only with `replyBox`. */
  handle?: MutableRefObject<ReplyBoxHandle | null>
  outbound?: MailOutbound
  /**
   * The reply box under a 連絡 (small-fix memo 51; outbound-mail.md "Replies"): the body is edited where it is shown and
   * ［送る］ sends what the box holds — saved as a new version first when it was changed, then sent with that version's
   * hash (the server's checks unchanged). Where everything is on the card already, no second step shows it again.
   */
  replyBox?: boolean
  /** Sent (its result known) or thrown away here: where the card is worked through a list, the next one. */
  onDone?: (how: 'sent' | 'discarded') => void
}) {
  const [draft, setDraft] = useState(card.draft)
  // The reply box as the member left it (`unsentReplies.ts`): their text over the draft as it was read now.
  const [unsent] = useState(() => {
    const kept = replyBox && card.draft.state === 'draft' ? unsentReplyOf(card.companyId, card.draft.id) : null
    return kept && kept.text !== (card.draft.body ?? '') ? { text: kept.text, moved: kept.from !== (card.draft.body ?? '') } : null
  })
  const [step, setStep] = useState<Step>('view')
  const [busy, drawBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(unsent?.moved ? { tone: 'warn', text: MAIL_WORDS.replyBoxChangedKept } : null)
  // The draft as it is now, changed under what the member is writing: said, and shown when they ask for it.
  const [newer, setNewer] = useState<OutboundMailView | null>(null)
  const [needsConsent, setNeedsConsent] = useState<MailConsent | null>(null)
  const [needsSlack, setNeedsSlack] = useState(false)
  // Edit step.
  const [subject, setSubject] = useState(draft.subject)
  const [body, setBody] = useState(unsent?.text ?? draft.body ?? '')
  const [choices, setChoices] = useState<MailRecipientView[]>([])
  const [to, setTo] = useState<string[]>([])
  const [cc, setCc] = useState<string[]>([])
  const [typed, setTyped] = useState('')
  // 「返事を待つ」 as the member set it (a new mail only); null: as the AI marked the draft.
  const [awaitPick, setAwaitPick] = useState<{ on: boolean; day: string } | null>(null)
  // An earlier send on the same source (the server's 409): shown above the send, with a reason box.
  const [earlier, setEarlier] = useState<MailAlreadySent | null>(null)
  const [resendReason, setResendReason] = useState('')
  // The draft being read with its files, which may take a PDF's making: said on the card.
  const [checking, setChecking] = useState(false)
  // The files (sha256) whose pages were shown here, or cannot be: the send waits for each.
  const [filesRead, setFilesRead] = useState<ReadonlySet<string>>(new Set())
  // The places the AI left open: what is typed into them (for the version shown only), and the second yes asked for the rest.
  const [typedFills, setFills] = useState<Fills>({ of: '', subject: [], body: [] })
  // The hash it was asked for: another version is asked about anew.
  const [askedFor, setAskedFor] = useState<string | null>(null)
  // A send whose answer never came: nothing is sent from here until the draft was read again (`readAfterLost`).
  const [lost, setLost] = useState(false)
  const lostAt = useRef(0)
  const root = useRef<HTMLElement | null>(null)
  // Following the draft (`look`): whether the card is on screen, one reading at a time, and whether one is owed.
  const following = useRef({ inView: false, busy: false, looking: false, owed: false, opened: false, again: () => {} })
  const setBusy = (on: boolean) => {
    following.current.busy = on
    drawBusy(on)
    if (!on && following.current.owed) following.current.again()
  }
  // The reply box: the saved body its text started from, so a change of the member's is told from one made elsewhere. A
  // ref, as a press reads it again after its own awaits.
  const boxFrom = useRef(draft.body ?? '')
  // Kept for the box's next drawing while it is not in the saved draft (`unsentReplies.ts`); null: nothing of theirs is left in it.
  const keepBox = (text: string | null) => { if (replyBox) keepUnsentReply(card.companyId, draft.id, text === null || text === boxFrom.current ? null : { text, from: boxFrom.current }) }
  const write = (text: string) => { setBody(text); keepBox(text) }

  /** `box`: what the reply box held when ［送る］ was pressed and the saved body it started from (else as drawn now). */
  const failed = (r: Extract<OutboundMailResult, { success: false }>, box: { typed: string; from: string } = { typed: body, from: boxFrom.current }) => {
    if (r.draft) setDraft(r.draft)
    // Whom it goes to is what a person least expects to have changed: said by name, whatever else the refusal says.
    const toMoved = r.draft?.state === 'draft' && recipientsKey(r.draft) !== recipientsKey(draft)
    // Sent, thrown away or being settled elsewhere: no form stays open on it (its buttons would only be refused again).
    if (r.draft && r.draft.state !== 'draft') setStep('view')
    // The draft changed elsewhere (the AI, another window; Codex review): an untouched box shows the new text, so a second
    // press never sends the old one unseen; the member's own edit is kept and they are told what ［送る］ will send.
    if (replyBox && r.draft && r.draft.state === 'draft' && (r.draft.body ?? '') !== box.from) {
      const fresh = r.draft.body ?? ''
      const kept = box.typed !== box.from
      if (!kept) setBody(fresh)
      boxFrom.current = fresh
      keepBox(kept ? box.typed : null)
      if (kept) { setNotice({ tone: 'warn', text: `${toMoved ? MAIL_WORDS.recipientsChanged : ''}${MAIL_WORDS.replyBoxChangedKept}` }); return }
    }
    // Something in its set comes first: the card says so where the send button was (`draft.first`).
    if (r.draft?.first) { setStep('view'); return }
    if (r.needsGoogleConsent) setNeedsConsent(r.needsGoogleConsent)
    setNeedsSlack(settledInSlackSettings(r.code))
    // ATTACHMENT_GONE: back to the draft, whose list (read again) says which file to attach again.
    if (r.code === 'CONTENT_CHANGED' || r.code === 'ATTACHMENT_GONE') setStep('view')
    // One press sends, so a text that took the shown one's place says so (and `MailSendButton` waits anew).
    if (r.code === 'CONTENT_CHANGED' && r.draft && r.draft.hash !== draft.hash) { setNotice({ tone: 'warn', text: toMoved ? MAIL_WORDS.recipientsChangedShown : MAIL_WORDS.changedShown }); return }
    // The reply box itself has no room for the earlier send and its reason box: they are shown in its confirm step.
    if (r.alreadySent) { setEarlier(r.alreadySent); if (replyBox) setStep('confirm'); return }
    // A permission to read is asked by the button below: the server's sentence sends older apps to the settings.
    if (r.needsGoogleConsent && r.needsGoogleConsent !== 'mail') { setNotice(null); return }
    setNotice(toMoved ? { tone: 'warn', text: `${MAIL_WORDS.recipientsChanged}${r.error}` } : { tone: r.offline ? 'info' : 'error', text: r.error })
  }
  const asOfShown = (list: readonly MailAttachmentView[] = []) => list.filter(f => f.made?.asOf).map(f => f.sha256)
  const readNow = async () => {
    setChecking(true)
    try { return await outbound.getOutboundMail(card.companyId, draft.id) } catch { return null } finally { setChecking(false) }
  }
  const show = (fresh: OutboundMailView) => {
    setDraft(fresh)
    setBody(fresh.body ?? '')
    boxFrom.current = fresh.body ?? ''
    keepBox(null)
    setFills({ of: '', subject: [], body: [] })
    setResendReason('')
    setNewer(null)
    setNotice(null)
    if (step === 'edit' || fresh.state !== 'draft') setStep('view')
  }
  const sendNow = (...args: Parameters<typeof outbound.sendOutboundMail>): Promise<OutboundMailResult> =>
    outbound.sendOutboundMail(...args).catch(() => ({ success: false, offline: true, code: SEND_RESULT_LOST, error: SEND_RESULT_LOST_TEXT }))
  /**
   * The draft read after a lost answer. Sent, or not known: the card shows that. Still a draft right after the press says
   * nothing yet (the send may be on its way): only the member's own ［読み直す］ (`asked`) makes it pressable again.
   */
  const readAfterLost = async (asked: boolean) => {
    const now = await readNow()
    const fresh = now?.success ? now.draft : null
    if (fresh) show(fresh)
    if (fresh && fresh.state !== 'draft') {
      setLost(false)
      setNotice(fresh.state === 'sent' ? { tone: 'ok', text: outboundWords(fresh).sent } : null)
      if (fresh.state === 'sent') onDone?.('sent')
    } else if (asked) {
      // No record yet is no answer while the send may still be on its way there (the server says `sending` once it has it).
      const soon = fresh !== null && !fresh.sending && Date.now() - lostAt.current < SEND_SETTLES_MS
      const settled = fresh !== null && !fresh.sending && !soon
      if (settled) setLost(false)
      setNotice(settled ? { tone: 'info', text: MAIL_WORDS.lostNotSent } : { tone: 'warn', text: soon ? MAIL_WORDS.lostTooSoon : MAIL_WORDS.lostStill })
    }
  }
  const answerLost = async () => {
    lostAt.current = Date.now()
    setLost(true)
    setStep('view')
    await readAfterLost(false)
  }
  const readAgain = async () => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    try { await readAfterLost(true) } finally { setBusy(false) }
  }
  const run = async (fn: () => Promise<OutboundMailResult>, onOk: (r: Extract<OutboundMailResult, { success: true }>) => void) => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    try {
      const r = await fn()
      if (r.success) onOk(r)
      else if (r.code === SEND_RESULT_LOST) await answerLost()
      // Refused because the draft moved elsewhere (sent, thrown away, being sent — from the consultation or from とまり's
      // list, stage 2c) without the draft in the answer: the card reads it as the server holds it now, so it never
      // keeps offering a press on a copy that is no longer true.
      // (Not a stale edit, VERSION_CONFLICT: taking the newer version under the member's open form would let 保存 replace
      // a change made elsewhere unseen.)
      // ATTACHMENT_GONE: a file's copy was removed meanwhile (a draft unchanged for 90 days) — the list shows which.
      else if (!r.draft && (r.code === 'NOT_DRAFT' || r.code === 'SEND_IN_PROGRESS' || r.code === 'NOT_UNKNOWN' || r.code === 'ATTACHMENT_GONE' || r.code === DOCUMENT_CHANGED)) {
        // DOCUMENT_CHANGED: this reading makes the new PDF; what it gives is looked at before another press.
        if (r.code === DOCUMENT_CHANGED) setStep('view')
        const now = await readNow()
        failed(now?.success ? { ...r, draft: now.draft } : r)
      } else {
        // The draft moved on: read as soon as this press is over, what is typed kept (`take`).
        if (r.code === 'VERSION_CONFLICT') following.current.owed = true
        failed(r)
      }
    } finally {
      setBusy(false)
    }
  }

  // A consultation keeps the card as it was drawn: with files on it, opening it reads the draft as it is now (a PDF whose
  // document changed is made again there). Nothing can be pressed meanwhile; unreadable, the card stays as it was.
  const readsFilesFirst = !justRead && draft.state === 'draft' && draft.byMe !== false && !!draft.attachments?.length
  const [draftRead, setDraftRead] = useState(!readsFilesFirst)
  useOnOpen(() => {
    if (!readsFilesFirst) return
    setBusy(true)
    void readNow().then(now => { if (now?.success) setDraft(now.draft) }).finally(() => { setDraftRead(true); setBusy(false) })
  })

  // Why nothing is sent from this card now, whatever step it is in (the server refuses each too); null: nothing.
  const held = draft.state !== 'draft' || inSet ? null : lost ? 'lost' : draft.sending ? 'sending' : draft.first ? 'first' : null
  const slack = draft.channel === 'slack'
  const fills: Fills = typedFills.of === textOf(draft) ? typedFills : { of: textOf(draft), subject: [], body: [] }
  const filled = { subject: fillMarks(draft.subject, fills.subject), body: fillMarks(draft.body ?? '', fills.body) }
  const left = [...marksLeft(filled.subject), ...marksLeft(filled.body)]
  // A document attached as its PDF may show such places too: they are filled in the document, not here.
  const filesLeft = showsUnfilled(draft)
  const askUnfilled = askedFor === draft.hash && (left.length > 0 || filesLeft)

  // The open card follows the draft: read again as it comes on screen and when the company's records changed (the AI
  // rewrote it, another window). Nothing typed: the draft of now takes its place. What the member typed is never dropped by it.
  const sameContent = (a: OutboundMailView, b: OutboundMailView) => a.state === b.state && textOf(a) === textOf(b) && recipientsKey(a) === recipientsKey(b)
  const written = [...fills.subject, ...fills.body].some(v => v?.trim()) || (replyBox && body !== boxFrom.current) || resendReason.trim() !== ''
  const typing = step === 'edit' || written
  // Another set of files, unless each new one's own line says that it was made again.
  const filesToSay = (fresh: OutboundMailView) => {
    const [was, is] = [draft.attachments ?? [], fresh.attachments ?? []]
    const added = is.filter(f => !was.some(o => o.sha256 === f.sha256))
    return (added.length > 0 || is.length !== was.length) && !(is.length === was.length && added.every(f => f.record?.changed || f.made?.remade))
  }
  const moved = newer && draft.state === 'draft' && newer.version >= draft.version && !sameContent(newer, draft) ? newer : null
  const take = useLatestRef((fresh: OutboundMailView, opening: boolean) => {
    // Pressed or settled here while it was read: that answer is the newer one.
    if (following.current.busy) { following.current.owed = true; return }
    if (draft.state !== 'draft' || fresh.version < draft.version) return
    // Only its files, or nothing: what is typed stands on the version of now.
    if (sameContent(fresh, draft)) {
      setDraft(fresh)
      if (!opening && filesToSay(fresh)) setNotice({ tone: 'warn', text: MAIL_WORDS.filesMoved })
      return
    }
    if (typing) { setNewer(fresh); return }
    show(fresh)
    if (!opening && fresh.state === 'draft') setNotice({ tone: recipientsKey(fresh) !== recipientsKey(draft) ? 'warn' : 'info', text: `${recipientsKey(fresh) !== recipientsKey(draft) ? MAIL_WORDS.recipientsChanged : ''}${MAIL_WORDS.movedShown(fresh.lastChangedBy === 'ai')}` })
  })
  const look = useLatestRef(async (opening = false) => {
    const f = following.current
    // In a set the set reads its items together, checked against its own hashes: the card never reads itself.
    if (inSet || draft.state !== 'draft' || draft.byMe === false) return
    if (!f.inView || f.busy || f.looking) { f.owed = true; return }
    f.owed = false
    f.looking = true
    const now = await outbound.getOutboundMail(card.companyId, draft.id).catch(() => null)
    f.looking = false
    if (now?.success) take.current(now.draft, opening)
    if (f.owed) void look.current()
  })
  following.current.again = () => { void look.current() }
  // Whom it goes to, as the card lists it: while all of it is on screen the send button need not say it again.
  const whomEl = useRef<HTMLElement | null>(null)
  const [whomInView, setWhomInView] = useState(true)
  const watchWhom = useInView<HTMLElement>(setWhomInView, true)
  const whomRef = useCallback((el: HTMLElement | null) => { whomEl.current = el; watchWhom(el) }, [watchWhom])
  const whom = { el: () => whomEl.current, inView: whomInView }
  const watch = useInView<HTMLElement>(inView => {
    const f = following.current
    f.inView = inView
    if (!inView) return
    const opening = !f.opened
    f.opened = true
    // Read for this very opening already, and nothing heard since.
    if (opening && (justRead || readsFilesFirst) && !f.owed) return
    void look.current(opening)
  })
  const rootRef = useCallback((el: HTMLElement | null) => { root.current = el; watch(el) }, [watch])
  const changes = useCallback((listener: (change: undefined) => void) => onMailMayHaveChanged(card.companyId, () => listener(undefined)), [card.companyId])
  useIpcEvent(changes, () => { void look.current() })
  const startEdit = () => (slack ? Promise.resolve().then(() => { setBody(filled.body); setStep('edit') }) : run(() => outbound.getOutboundMailRecipients(card.companyId, draft.id), r => {
    setChoices(r.recipients?.recipients ?? [])
    setTo(draft.to.map(x => x.ref))
    setCc(draft.cc.map(x => x.ref))
    setSubject(filled.subject)
    // The reply box keeps what the member typed in it: the edit step shows that text, not the saved one.
    if (!replyBox) setBody(filled.body)
    setStep('edit')
  }))
  const addTyped = () => run(() => outbound.addOutboundMailRecipient(card.companyId, draft.id, typed.trim()), r => {
    if (r.recipient) {
      const added = r.recipient
      setChoices(c => (c.some(x => x.ref === added.ref) ? c : [...c, added]))
      setTo(t => (t.includes(added.ref) ? t : [...t, added.ref]))
    }
    setTyped('')
  })
  // A Slack reply has a body only (it goes into its thread).
  const edit = slack ? { expectedVersion: draft.version, body } : { expectedVersion: draft.version, toRefs: to, ccRefs: cc, subject, body }
  const save = () => run(() => outbound.updateOutboundMail(card.companyId, draft.id, edit, card.conversationId ?? undefined), r => {
    setDraft(r.draft)
    boxFrom.current = r.draft.body ?? ''
    keepBox(null)
    setStep('view')
    // Whether something comes before it is said by a reading only (`draft.first`).
    following.current.owed = true
    setNotice({ tone: 'ok', text: '下書きを保存しました。' })
  })
  const offer = !slack && draft.awaitReply ? draft.awaitReply : null
  const today = localDay()
  // A card shown again days later: a default already past is not offered (the member picks a day).
  const { on: awaitOn, day: awaitDay } = awaitPick ?? awaitReplyDefault(offer, today)
  const waitChoice = offer && awaitOn ? { until: awaitDay } : null
  const files = draft.attachments ?? []
  // A file whose copy was removed cannot be sent: its line says to attach it again (the server refuses too).
  const cannotSend = files.some(f => f.bytesDeleted) || !filesAllRead(files, filesRead) || (!!waitChoice && !awaitDay) || (!!earlier && resendReason.trim() === '')
  // The files this card shows go with the send, so the server knows the person saw them.
  const sent = (r: Extract<OutboundMailResult, { success: true }>) => {
    setEarlier(null)
    setDraft(r.draft)
    keepBox(null)
    setStep('view')
    setNotice(r.outcome === 'unknown' ? { tone: 'warn', text: r.message ?? outboundWords(r.draft).unknown } : { tone: 'ok', text: outboundWords(r.draft).sent })
    // A send whose result nobody knows stays on screen: the member must read what to do about it.
    if (r.outcome !== 'unknown') onDone?.('sent')
  }
  // Places filled in are saved first (a new version, on the version shown) and that version's hash is what the send carries,
  // as for the reply box. `leaveUnfilled`: the second yes.
  const send = (leaveUnfilled = false) => run(async () => {
    let shown = draft
    if (filled.subject !== draft.subject || filled.body !== (draft.body ?? '')) {
      const saved = await outbound.updateOutboundMail(card.companyId, draft.id, { expectedVersion: draft.version, ...(slack ? {} : { subject: filled.subject }), body: filled.body }, card.conversationId ?? undefined)
      // Changed elsewhere meanwhile (VERSION_CONFLICT): nothing sent, what was filled in stays, and the change is said (`run`).
      if (!saved.success) return saved
      shown = saved.draft
      setDraft(shown)
      setBody(shown.body ?? '')
      boxFrom.current = shown.body ?? ''
    }
    const r = await sendNow(card.companyId, shown.id, shown.hash, waitChoice, files.map(f => f.sha256), earlier ? resendReason.trim() : null, leaveUnfilled, asOfShown(files), whomShown(draft), earlierShown(draft))
    if (!r.success && r.code === UNFILLED_LEFT) setAskedFor(shown.hash)
    return r
  }, sent)
  const pressSend = () => { if (left.length > 0 || filesLeft) setAskedFor(draft.hash); else void send() }
  // To the first box; a mark written another way has none, and is rewritten in the form.
  const goFill = () => {
    setAskedFor(null)
    if (left.length === 0) return
    if (left.some(m => m.box)) root.current?.querySelector<HTMLInputElement>('input[data-unfilled]')?.focus()
    else void startEdit()
  }
  // The reply box's ［送る］: what the box holds is what goes — a changed body is saved first (a new version, on the version
  // shown), and that version's hash is what the send carries; the server refuses anything else (CONTENT_CHANGED).
  // Two presses before the next draw are one (a send cannot be taken back; `busy` is the draw's).
  const pressing = useRef(false)
  const sendBox = async (linksBefore?: number) => {
    if (busy || pressing.current || held) return
    pressing.current = true
    setBusy(true)
    setNotice(null)
    const box = { typed: body, from: boxFrom.current }
    // The server answers a stale version (VERSION_CONFLICT) without the draft: the card reads the draft as it is now, so
    // a change made elsewhere is shown (independent review of #1077); an unreadable one leaves the refusal as it is.
    const refused = async (r: Extract<OutboundMailResult, { success: false }>) => {
      if (r.code === 'VERSION_CONFLICT' && !r.draft) {
        const now = await outbound.getOutboundMail(card.companyId, draft.id)
        if (now.success) { failed({ ...r, draft: now.draft }, box); return }
      }
      failed(r, box)
    }
    try {
      const before = draft
      let shown = draft
      if (box.typed !== box.from || box.typed !== (draft.body ?? '')) {
        const saved = await outbound.updateOutboundMail(card.companyId, draft.id, { expectedVersion: draft.version, body: box.typed }, card.conversationId ?? undefined)
        if (!saved.success) { await refused(saved); return }
        shown = saved.draft
        setDraft(shown)
        boxFrom.current = shown.body ?? ''
        keepBox(null)
      }
      // What the confirm step warns of goes through it (independent review of #1077): a new mail that may wait for an answer,
      // more links than before, files, an address written to for the first time, a place still marked 要確認. Otherwise one press.
      const open = marksLeft(shown.subject).length + marksLeft(shown.body ?? '').length > 0 || showsUnfilled(shown)
      if (open || replyNeedsConfirm(linksBefore === undefined ? before : { linkCount: linksBefore }, shown)) {
        setAwaitPick(null)
        setAskedFor(open ? shown.hash : null)
        setStep('confirm')
        return
      }
      const r = await sendNow(card.companyId, shown.id, shown.hash, null, (shown.attachments ?? []).map(f => f.sha256), null, false, asOfShown(draft.attachments))
      if (r.success) sent(r)
      else if (r.code === SEND_RESULT_LOST) await answerLost()
      else {
        if (r.code === UNFILLED_LEFT) { setAskedFor(shown.hash); setStep('confirm') }
        await refused(r)
      }
    } finally {
      pressing.current = false
      setBusy(false)
    }
  }
  useImperativeHandle(replyBox ? handle : undefined, () => ({
    send: intent => (intent.draftId === draft.id && intent.hash === draft.hash ? sendBox(intent.linksBefore) : Promise.resolve()),
  }))
  const resolve = (sent: boolean) => run(() => outbound.resolveOutboundMail(card.companyId, draft.id, sent), r => {
    setDraft(r.draft)
    onResolved?.()
    setNotice(sent ? { tone: 'ok', text: '送られていたと記録しました。' } : { tone: 'ok', text: '下書きに戻しました。送るときは、もう一度送るボタンを押してください。' })
  })
  const discard = () => run(() => outbound.discardOutboundMail(card.companyId, draft.id), r => { setDraft(r.draft); keepBox(null); onDone?.('discarded') })
  const openFile = async (f: MailAttachmentView) => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    try {
      const r = await outbound.openOutboundMailAttachment(card.companyId, draft.id, f.sha256)
      // Its copy was removed since this card was drawn: back to the draft, read again (no send offered on it).
      // (Not under the open form: what is typed there stays.)
      if (!r.success && r.code === 'ATTACHMENT_GONE' && step !== 'edit') {
        const now = await outbound.getOutboundMail(card.companyId, draft.id).catch(() => null)
        if (now?.success) setDraft(now.draft)
        setStep('view')
      }
      setNotice(r.success ? { tone: 'ok', text: MAIL_WORDS.attachmentOpened } : { tone: r.offline ? 'info' : 'error', text: r.error })
    } finally {
      setBusy(false)
    }
  }
  // On the member's own unsent draft, once it is read: another's file is not theirs to read, a sent one has nothing to press.
  const pagesOf = draftRead && draft.state === 'draft' && draft.byMe !== false
    ? (f: MailAttachmentView, onLarge?: () => void) => <MailAttachmentPages onLarge={onLarge} key={`${draft.id}:${f.sha256}`} file={f} read={() => outbound.readOutboundMailAttachmentPages(card.companyId, draft.id, f.sha256)}
      onRead={ready => { setFilesRead(was => withFileRead(was, f.sha256, ready)); onFileRead?.(f.sha256, ready) }} onNotTheSame={() => { if (inSet) onResolved?.(); else void look.current() }} />
    : null
  const removeFile = (f: MailAttachmentView) => run(() => outbound.removeOutboundMailAttachment(card.companyId, draft.id, f.sha256, draft.version), r => {
    setDraft(r.draft)
    setNotice({ tone: 'ok', text: `「${f.name}」を外しました。` })
  })
  const consent = async (feature: MailConsent) => {
    setBusy(true)
    try {
      const r = await outbound.connectGoogle(card.companyId, [feature])
      if (!r.success) { setNotice({ tone: 'error', text: r.error }); return }
      setNotice({ tone: 'info', text: 'ブラウザで Google の画面を開きました。許可したら、もう一度送るボタンを押してください。' })
      setNeedsConsent(null)
    } finally {
      setBusy(false)
    }
  }

  // Said, unless a line already says why nothing went.
  const pressedEarly = () => setNotice(n => (n?.tone === 'warn' || n?.tone === 'error' ? n : { tone: 'warn', text: MAIL_WORDS.pressedEarly }))
  // With the earlier message drawn above it: one that has just appeared is read before a press counts.
  const shownKey = `${draft.id}:${draft.hash}:${draft.earlierToSame?.sendId ?? ''}`

  // Where the send is pressed: the card itself; for the reply box, its confirm step.
  const atSend = !inSet && draft.state === 'draft' && held === null && (step === 'confirm' || (step === 'view' && !replyBox))

  // Said once: beside the send button while there is one, else in the folded line.
  const unconfirmed = atSend || (replyBox && draft.state === 'draft' && step === 'view')
    ? unconfirmedWrittenFirst(draft.basis?.unconfirmed ?? [], [textOf(draft), ...files.map(f => f.name)].join('\n')) : []

  const toggle = (list: string[], set: (v: string[]) => void, ref: string) => set(list.includes(ref) ? list.filter(r => r !== ref) : [...list, ref])
  const slackName = sendNamesWhomShown(draft) ? MAIL_WORDS.chatDraft : MAIL_WORDS.slackDraft
  const titled = whomTitled(draft)
  const mayGo = !inSet && held === null && step !== 'edit' && draft.byMe !== false
  const heading = draft.state === 'sent' && titled ? MAIL_WORDS.sentTo(titled)
    : draft.state !== 'draft' ? MAIL_STATE_LABELS[draft.state]
      : titled ? (mayGo ? MAIL_WORDS.willSend(titled, slack) : MAIL_WORDS.draftTo(titled, slack))
        : mayGo && slack && whomShown(draft) === undefined ? MAIL_WORDS.willReplyInThread : slack ? slackName : 'メールの下書き'

  const boxShown = replyBox && draft.state === 'draft' && step === 'view' && draft.body !== null
  const canFill = !inSet && draft.state === 'draft' && draft.byMe !== false && !boxShown

  const state: InfoCardState = draft.state === 'sent' ? 'done' : draft.state === 'unknown' ? 'attention' : draft.state === 'draft' && !inSet && draft.byMe !== false ? 'ask' : 'plain'
  const quiet = <>
    <Button disabled={busy} onClick={() => void startEdit()}>{MAIL_WORDS.edit}</Button>
    <Button variant="ghost" disabled={busy} onClick={() => void discard()}>{MAIL_WORDS.discard}</Button>
  </>
  const sending = '送っています…'
  // The one press of this step, with whom it goes to above it, and what stands beside it.
  const [primary, others, note]: [ReactNode, ReactNode, ReactNode] = step === 'edit'
    ? [<Button key="save" variant="primary" disabled={busy} onClick={() => void save()}>{MAIL_WORDS.save}</Button>,
      <Button key="leave" disabled={busy} onClick={() => { if (moved && !written) show(moved); else setStep('view') }}>やめる</Button>, null]
    : held !== null
    ? [held === 'first' ? <OpenSetButton recordId={draft.first!.recordId} /> : <Button variant="primary" disabled={busy} onClick={() => void readAgain()}>{MAIL_WORDS.readAgain}</Button>,
      // What the set's card cannot settle is still put right here (a place marked 要確認), or thrown away.
      held === 'first' ? quiet : null, null]
    : !inSet && replyBox && draft.state === 'draft' && step === 'view'
      ? [<MailSendButton whom={whom} key={shownKey} draft={draft} disabled={busy || draft.body === null || body.trim() === ''} onSend={() => void sendBox()} onEarly={pressedEarly}>{busy ? sending : MAIL_WORDS.sendNow}</MailSendButton>,
        <>
          {draft.channel === 'email' && <Button disabled={busy} onClick={() => void startEdit()}>{MAIL_WORDS.editRecipients}</Button>}
          <Button variant="ghost" disabled={busy} onClick={() => void discard()}>{MAIL_WORDS.discard}</Button>
        </>, outboundWords(draft).confirm]
      : atSend
        ? [askUnfilled
          ? <>
            {/* The question stands where the send button was, so a second click of a double click lands on it and never sends. */}
            <span role="alert" className="w-full text-body font-medium text-warning-text">{MAIL_WORDS.unfilledAsk}</span>
            <MailSendButton whom={whom} key={`${shownKey}:unfilled`} draft={draft} quiet disabled={busy || cannotSend}
              lead={<Button variant="primary" disabled={busy} onClick={goFill}>{left.length === 0 ? MAIL_WORDS.dontSend : left.some(m => m.box) ? MAIL_WORDS.unfilledFill : MAIL_WORDS.edit}</Button>}
              onSend={() => void send(true)} onEarly={pressedEarly}>{busy ? sending : MAIL_WORDS.unfilledSend}</MailSendButton>
          </>
          : <MailSendButton whom={whom} key={shownKey} draft={draft} disabled={busy || cannotSend} onSend={pressSend} onEarly={pressedEarly}>
            {busy && !checking ? sending : earlier ? MAIL_WORDS.resendButton : MAIL_WORDS.confirmSend}
          </MailSendButton>,
        step === 'confirm' || earlier
          ? <Button disabled={busy} onClick={() => { setStep('view'); if (!replyBox) { setEarlier(null); setResendReason('') } }}>{earlier ? MAIL_WORDS.dontSend : 'やめる'}</Button>
          : quiet, outboundWords(draft).confirm]
        // Only its sender answers whether it went (the server refuses anyone else).
        : draft.state === 'unknown' && draft.byMe !== false
          ? [null, <>
            <Button disabled={busy} onClick={() => void resolve(true)}>{MAIL_WORDS.wasSent}</Button>
            <Button disabled={busy} onClick={() => void resolve(false)}>{MAIL_WORDS.wasNotSent}</Button>
          </>, null]
          : [null, null, null]

  return (
    <InfoCard part={row} cardRef={rootRef} label={slack ? slackName : `メール：${draft.subject}`} data={{ 'data-state': draft.state }} state={state} title={step === 'confirm' ? MAIL_WORDS.confirmTitle : heading}
      where={draft.lastChangedBy === 'ai' ? MAIL_WORDS.byAi : undefined}
      alerts={draft.state === 'unknown' && !notice ? [belowTitle(unknownText(draft, draft.byMe !== false), heading)] : []}
      primary={primary} note={note}
      // A newer draft is said on a line of its own below the buttons: one that appeared above or beside them would push the send button under the pointer.
      others={moved ? <>{others}<span role="status" data-draft-moved className="order-last flex w-full flex-wrap items-center gap-2 rounded-control bg-warning-bg px-3 py-2 text-body text-text">
        {MAIL_WORDS.movedKept(moved.lastChangedBy === 'ai')}
        <Button size="sm" disabled={busy} onClick={() => show(moved)}>{MAIL_WORDS.seeMoved}</Button>
      </span></> : others}
      more={step === 'edit' ? undefined : mailMore(draft, atSend && !!offer && awaitOn)}>
      {step === 'edit' ? (
        <div className="mt-3 space-y-3 text-body">
          {!slack && <fieldset>
            <legend className="text-text-muted">宛先・CC（確かめた宛先から選びます）</legend>
            <ul className="mt-1 space-y-1">
              {choices.map(r => <li key={r.ref} className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1"><input type="checkbox" checked={to.includes(r.ref)} onChange={() => toggle(to, setTo, r.ref)} />宛先</label>
                <label className="flex items-center gap-1"><input type="checkbox" checked={cc.includes(r.ref)} onChange={() => toggle(cc, setCc, r.ref)} />CC</label>
                <span>{recipientLine(r)}</span>
              </li>)}
            </ul>
            <div className="mt-1 flex gap-2">
              <input aria-label="宛先を入力" type="email" value={typed} onChange={e => setTyped(e.target.value)} placeholder="name@example.com"
                className="min-w-0 flex-1 rounded-small border border-border-control bg-bg px-2 py-1 text-text" />
              <Button size="sm" disabled={busy || typed.trim() === ''} onClick={() => void addTyped()}>入力した宛先を足す</Button>
            </div>
          </fieldset>}
          {!slack && <label className="block text-text-muted">件名<input value={subject} onChange={e => setSubject(e.target.value)} className={FIELD} /></label>}
          <label className="block text-text-muted">本文<textarea value={body} onChange={e => write(e.target.value)} rows={10} className={`${FIELD} font-sans`} /></label>
          {/* Saving says the words were written beside these files: what changed of them is said here too. */}
          <AttachmentList files={files} unsent={draft.state === 'draft'} busy={busy} onOpen={f => void openFile(f)} onRemove={null} />
        </div>
      ) : (
        <>
          <MailContent row={row} whomRef={whomRef} draft={draft} fills={fills} onFill={canFill ? setFills : undefined} busy={busy} body={boxShown
            ? <label className="mt-3 block text-small text-text-muted">{MAIL_WORDS.replyBoxLabel}
              <textarea aria-label={MAIL_WORDS.replyBoxName} value={body} disabled={busy} onChange={e => write(e.target.value)} rows={8} className={`${FIELD} font-sans`} />
            </label>
            : undefined} />
          {draft.state === 'draft' && <UnfilledNote left={boxShown ? [...marksLeft(draft.subject), ...marksLeft(body)] : left} reply={boxShown} />}
          <AttachmentList files={files} unsent={draft.state === 'draft'} busy={busy} onOpen={f => void openFile(f)} onRemove={!inSet && draft.state === 'draft' && step === 'view' ? f => void removeFile(f) : null} pagesOf={pagesOf} />
        </>
      )}
      {draft.basis && (draft.state === 'draft' || draft.state === 'unknown') && <BasisOnCard basis={draft.basis} said={unconfirmed.length > 0 || row} />}

      {atSend && offer && <fieldset className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-body text-text">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={awaitOn} onChange={e => setAwaitPick({ on: e.target.checked, day: awaitDay })} />
          {MAIL_WORDS.awaitReply(awaitDay ? awaitDayLabel(awaitDay) : '選んだ日')}
        </label>
        {awaitOn && <label className="flex items-center gap-1.5 text-small text-text-muted">{MAIL_WORDS.awaitReplyDay}
          <input type="date" value={awaitDay} min={today} onChange={e => setAwaitPick({ on: awaitOn, day: e.target.value })} className="rounded-small border border-border-control bg-bg px-1.5 py-0.5 text-text" />
        </label>}
        {awaitOn && !awaitDay && <p className="w-full text-small text-warning-text">{MAIL_WORDS.awaitReplyPickDay}</p>}
      </fieldset>}
      {atSend && earlier && <EarlierSend earlier={earlier} reason={resendReason} onReason={setResendReason} busy={busy} />}
      {atSend && <EarlierToSameNote earlier={draft.earlierToSame} />}
      <UnconfirmedList lines={unconfirmed} />

      {checking && files.length > 0 && <p role="status" className="mt-3 text-small text-text-muted">{MAIL_WORDS.attachmentsChecking}</p>}
      {notice && <div role="status" className={`mt-3 text-body ${notice.tone === 'warn' || notice.tone === 'error' ? `rounded-control border px-3 py-2 ${NOTICE_CLASS[notice.tone]}` : 'text-text-muted'}`}>{notice.text}</div>}
      {draft.state === 'sent' && draft.awaitReply?.chosenUntil && <p className="mt-2 text-body text-text-muted">{MAIL_WORDS.waitingReply(awaitDayLabel(draft.awaitReply.chosenUntil))}</p>}
      {held !== null && step !== 'edit' && <p role="status" data-send-held={held} className="mt-3 rounded-control bg-warning-bg px-3 py-2 text-body font-medium text-warning-text">
        {held === 'lost' ? SEND_RESULT_LOST_TEXT : held === 'sending' ? MAIL_WORDS.sendingNow : draft.first!.waitsFor !== undefined ? MAIL_WORDS.setWaits(draft.first!.waitsFor) : MAIL_WORDS.setFirst}
      </p>}
      {needsConsent && <div className="mt-3 flex flex-wrap items-center gap-2 text-body text-text">
        <span>{CONSENT_WORDS[needsConsent].note}</span>
        <Button disabled={busy} onClick={() => void consent(needsConsent)}>{CONSENT_WORDS[needsConsent].button}</Button>
      </div>}
      {needsSlack && draft.state === 'draft' && <div className="mt-3"><OpenSlackSettings /></div>}
    </InfoCard>
  )
}, (prev, next) => prev.card.id === next.card.id)
