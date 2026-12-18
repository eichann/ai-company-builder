import { useRef, useState, type ReactNode } from 'react'
import { ArrowCounterClockwise, CheckSquare, Square } from '@phosphor-icons/react'
import { Button, StatusBadge, type StatusBadgeVariant } from '../../../shared/ui/primitives'
import { MoreMenu } from '../../../shared/ui/MoreMenu'
import { InputDialog } from '../../../shared/ui/InputDialog'
import { CALM, NEXT_STEP } from '../../../../shared/thing-words'
import { actOnContact, contactMailStaysArchived, finishContact, restoreContactDraft, undoContactAct, undoContactFinish, type ContactActs, type ContactReads, type ContactWrites, type DraftRestores } from '../api'
import { contactLook, finishRequestOf, TIDIED_DRAFT_LINE, type ContactButton, type ContactOwnAction, type ContactTone } from '../contactModel'
import { pressAct, pressActUndo, pressFinish, pressUndo, type ContactResend, type ContactSaid } from '../contactPress'
import type { ContactUndoRequest } from '../../../../shared/contact-card'
import { SCREEN_ERA, type ContactStore, type EraPort } from '../contactStore'
import { useContacts } from '../hooks/useContacts'
import type { WorkUndoAnswer } from '../../../shared/lib/workThrough'

interface Props {
  companyId: string
  /** The contact's interaction (or a 返事のお願い of it). */
  contactId: string
  /** The inbox's store: the card and the contact's row read the same answer. */
  store: ContactStore
  /** Read again each time it changes (the card opened). */
  readKey: string
  writes?: ContactWrites
  /** A 確認待ち 来た連絡's own ［済んだ］ / ［やることにしない］ and its ［取り消す］ (the record page's channels). */
  acts?: ContactActs
  /** Whether the mail stays archived in Gmail after ［取り消す］ (the contact's ledger). */
  reads?: ContactReads
  /** ［戻す］ of a reply draft the flow put away as out of date. */
  restores?: DraftRestores
  /** A member's name (the task list's), null when not known. */
  nameOf?: (memberId: string) => string | null
  onOpenTask: (taskId: string) => void
  /** ［下書きを確かめて送る］: the draft's own card (only it sends). */
  onCheckDraft: (draftId: string) => void
  /** ［経緯を見る］: the 来た連絡's record card, where its 経緯 is (the message and the reply are on this card). */
  onOpenRecord: (recordId: string) => void
  /**
   * The message that came, read now through the member's own connection and never kept (small-fix memo 51), drawn at the
   * top — composed by AppShell (features/threads), as this feature imports no other. Absent: not drawn.
   */
  renderMessage?: (interactionId: string) => ReactNode
  /**
   * The reply box under the message (features/chat): the draft as an editable box whose ［送る］ sends it, or, with no
   * draft, an empty box the member writes the reply in. `onSent`: sent with a known result, or thrown away. Absent:
   * ［下書きを確かめて送る］ opens the draft's own card instead.
   */
  renderReply?: (interactionId: string, box: { draftId: string | null; preparing: boolean; title: string }, onSent: () => void) => ReactNode
  era?: EraPort
  /**
   * A finish here was written (both parts, or the one there was): where the card is worked through a list, the next one —
   * with ［取り消す］ of exactly that finish (the versions it answered) when there is something to take back. Absent: the
   * card says what happened and offers ［取り消す］ itself.
   */
  onFinished?: (undo: (() => Promise<WorkUndoAnswer>) | null) => void
}

const TONE: Record<ContactTone, StatusBadgeVariant> = { info: 'info', ai: 'ai', neutral: 'neutral', success: 'success' }

/**
 * 「連絡」1枚 (inbox.md "One contact", owner decision 2026-11-28 「5番」): a 来た連絡 and its 返事のお願い as one card — the state
 * in one line, the message that came, the reply (who, by when, the draft as an editable reply box whose ［送る］ is the main
 * press: small-fix memo 51), the やること made from it, and the buttons that end the reply and the contact together (both or
 * neither: the server's). Only the buttons the server says the member may press are shown.
 * Knows no frame: it is drawn wherever it is placed (the inbox's card window today, the 連絡 destination later).
 */
export function ContactCard({ companyId, contactId, store, readKey, writes, acts, reads, restores, nameOf, onOpenTask, onCheckDraft, onOpenRecord, renderMessage, renderReply, era, onFinished }: Props) {
  const entry = useContacts(store, companyId, [`${contactId}@${readKey}`]).get(contactId)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<ContactSaid | null>(null)
  const [asking, setAsking] = useState<Extract<ContactButton, { kind: 'finish' }> | null>(null)
  // Two clicks before the next draw are one press (the state above is the draw's).
  const pressing = useRef(false)

  if (!entry) return <p className="text-small text-text-muted">{CALM.loading}</p>
  if (entry.kind === 'gone') return <p className="text-small text-text-muted">この連絡は見つからないか、見られなくなりました。</p>
  if (entry.kind === 'failed') return <p role="alert" className="text-small text-danger-text">{entry.error}</p>
  const view = entry.view
  const look = contactLook(view, nameOf, !!renderReply)
  const reread = () => store.refresh(companyId, contactId)

  const run = async (work: () => Promise<void>) => {
    if (pressing.current) return
    pressing.current = true
    setBusy(true)
    try { await work() } finally { pressing.current = false; setBusy(false) }
  }
  const interactionId = view.interaction.id
  /** ［取り消す］ of one finish, run from the list's line once the card has moved on: its words, or the refusal's. */
  const undoFrom = (request: ContactUndoRequest) => async (): Promise<WorkUndoAnswer> => {
    let after: ContactSaid | null = null
    await pressUndo(req => undoContactFinish(companyId, interactionId, req, writes), request, {
      era, say: s => { after = s }, reread: () => store.refresh(companyId, contactId),
      // Whether Gmail keeps it only adds a line: not known is no line, never 「元に戻せませんでした」.
      stillArchived: v => contactMailStaysArchived(companyId, interactionId, v, reads).catch(() => false),
    })
    const said = after as ContactSaid | null
    if (said === null) return null
    // Not reached: the same undo again (the server answers `already` for a part taken back meanwhile).
    if (said.refused) return said.undo ? { again: said.text } : said.text
    return { done: said.text }
  }
  const send = (press: ContactResend) => run(async () => {
    setSaid(null)
    let answered: ContactSaid | null = null
    await pressFinish(req => finishContact(companyId, interactionId, req, writes), press, { era, say: s => { answered = s; setSaid(s) }, reread })
    const done = answered as ContactSaid | null
    if (onFinished && done && !done.refused && !done.resend) onFinished(done.undo ? undoFrom(done.undo) : null)
  })
  const finish = (b: Extract<ContactButton, { kind: 'finish' }>, note?: string) => {
    const request = finishRequestOf(view, b, note)
    if (!request) return
    const hadDrafts = (view.replyRequests.find(r => r.id === b.replyId)?.drafts.length ?? 0) > 0
    return send({ request, end: b.end, hadDrafts })
  }
  const undo = () => run(async () => {
    if (said?.undoEntry !== undefined) {
      const entry = said.undoEntry
      await pressActUndo(() => undoContactAct(companyId, interactionId, entry, acts), entry, { era, say: setSaid, reread })
      return
    }
    if (!said?.undo) return
    // At the versions the finish answered (`undoRequestOf`): a change made in between refuses it on the server.
    await pressUndo(req => undoContactFinish(companyId, view.interaction.id, req, writes), said.undo, {
      era, say: setSaid, reread, stillArchived: after => contactMailStaysArchived(companyId, view.interaction.id, after, reads),
    })
  })
  // The reply box's send (or its draft thrown away): the 返事のお願い moves on the server; where the card is worked through
  // a list the next row comes, as after the draft's own card (nothing to take back: a send cannot be).
  const draftDone = () => {
    reread()
    if (onFinished) onFinished(null)
  }
  // A 確認待ち 来た連絡 with no 返事のお願い of the member's: its own ［済んだ］ / ［やることにしない］, as on the record page.
  const actUndoFrom = (entry: number) => async (): Promise<WorkUndoAnswer> => {
    let after: ContactSaid | null = null
    await pressActUndo(() => undoContactAct(companyId, interactionId, entry, acts), entry, { era, say: s => { after = s }, reread })
    const said = after as ContactSaid | null
    if (said === null) return null
    // Not reached: the same undo again.
    if (said.refused) return said.undoEntry !== undefined ? { again: said.text } : said.text
    return { done: said.text }
  }
  const act = (action: ContactOwnAction) => run(async () => {
    setSaid(null)
    let answered: ContactSaid | null = null
    await pressAct(() => actOnContact(companyId, interactionId, action, view.interaction.version, acts), action, view.interaction.version,
      { era, say: s => { answered = s; setSaid(s) }, reread })
    const done = answered as ContactSaid | null
    if (onFinished && done && !done.refused) onFinished(done.undoEntry !== undefined ? actUndoFrom(done.undoEntry) : null)
  })
  // ［戻す］: the put-away draft back in 下書き (the server's checks); then the contact is read again and shows it.
  const restore = (draftId: string, version: number) => run(async () => {
    setSaid(null)
    const e = era ?? SCREEN_ERA
    const started = e.now()
    const r = await restoreContactDraft(companyId, interactionId, draftId, version, restores)
    if (!e.holds(started)) return
    setSaid(r.success ? { refused: false, undo: null, text: '下書きを戻しました' } : { refused: true, undo: null, text: r.error })
    reread()
  })
  const press = (b: ContactButton) => {
    if (b.kind === 'act') void act(b.action)
    else if (b.kind === 'checkDraft') onCheckDraft(b.draftId)
    else if (b.asksReason) setAsking(b)
    else void finish(b)
  }

  return (
    <div data-contact-card={view.interaction.id} className="flex flex-col gap-3 text-body text-text">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-title font-strong">{view.interaction.title}</h3>
        <StatusBadge variant={TONE[look.status.tone]}>{look.status.word}</StatusBadge>
      </div>

      {renderMessage?.(view.interaction.id)}

      {(look.reply || look.others.length > 0) && (
        <section aria-label="返事" className="flex flex-col gap-1">
          <h4 className="text-small font-strong text-text-muted">返事</h4>
          {look.reply && look.reply.lines.length > 0 && <p className="text-small text-text">{look.reply.lines.join('・')}</p>}
          {look.others.map(line => <p key={line} className="text-small text-text-muted">{line}</p>)}
          {look.replyBox && renderReply?.(view.interaction.id, { ...look.replyBox, title: view.interaction.title }, draftDone)}
          {look.staleLine && <p data-contact-stale className="text-small text-warning-text">{look.staleLine}</p>}
        </section>
      )}

      {look.tidied.map(d => (
        <div key={d.id} data-contact-tidied={d.id} className="flex flex-wrap items-center gap-2 text-small text-text-muted">
          <span>{TIDIED_DRAFT_LINE}</span>
          <Button size="sm" variant="ghost" disabled={busy} title="片付けた下書きを、下書きに戻します（送られはしません）" onClick={() => { void restore(d.id, d.version) }}>戻す</Button>
        </div>
      ))}

      {(look.main || look.aside || look.menu.length > 0 || said) && (
        <div className="flex flex-wrap items-center gap-2">
          {look.main && <Button variant="primary" disabled={busy} title={look.main.hint} onClick={() => press(look.main!)}>{look.main.label}</Button>}
          {look.aside && <Button variant="secondary" disabled={busy} title={look.aside.hint} onClick={() => press(look.aside!)}>{look.aside.label}</Button>}
          {look.menu.length > 0 && <MoreMenu items={look.menu.map(b => ({ label: b.label, hint: b.hint, onClick: () => { if (!busy) press(b) } }))} />}
          {(said?.undo || said?.undoEntry !== undefined) && (
            <Button variant="secondary" disabled={busy} onClick={() => { void undo() }}><ArrowCounterClockwise size={12} aria-hidden />{NEXT_STEP.undoFinish}</Button>
          )}
          {said?.resend && <Button variant="secondary" disabled={busy} onClick={() => { void send(said.resend!) }}>もう一度送る</Button>}
        </div>
      )}
      {said && <p role={said.refused ? 'alert' : 'status'} className={`text-small ${said.refused ? 'text-danger-text' : 'text-success-text'}`}>{said.text}</p>}

      {look.tasks.length > 0 && (
        <section aria-label="この連絡から生まれたやること" className="flex flex-col gap-1">
          <h4 className="text-small font-strong text-text-muted">この連絡から生まれたやること</h4>
          {look.leftWork && <p className="text-small text-text">{look.leftWork}</p>}
          <ul className="flex flex-col">
            {look.tasks.map(t => (
              <li key={t.id}>
                <button type="button" data-contact-task={t.id} onClick={() => onOpenTask(t.id)}
                  className="flex w-full items-center gap-2 rounded-control px-1.5 py-1 text-left hover:bg-surface-sunken">
                  {t.open ? <Square size={14} aria-hidden className="text-text-subtle" /> : <CheckSquare size={14} aria-hidden className="text-success-icon" />}
                  <span className={`min-w-0 flex-1 truncate ${t.open ? '' : 'text-text-muted line-through'}`}>{t.title}</span>
                  <span className="text-caption text-text-subtle">{t.state}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {look.truncated && <p className="text-caption text-text-subtle">つながっている記録が多いため、一部だけを表示しています。</p>}

      <div>
        <Button size="sm" variant="ghost" title="これまでの経緯（いつ・だれが・何をしたか）を、来た連絡のページで見ます" onClick={() => onOpenRecord(view.interaction.id)}>経緯を見る</Button>
      </div>

      {/* Only from ［わけを書いて返事をしない］: ［返事は要らなくなった］ itself asks nothing (small-fix memo 52). */}
      <InputDialog isOpen={asking !== null} title="返事をしないわけ" placeholder="例：電話で話がつきました" confirmText="返事をしない"
        onCancel={() => setAsking(null)}
        onConfirm={async note => { const b = asking; setAsking(null); if (b) await finish(b, note) }} />
    </div>
  )
}
