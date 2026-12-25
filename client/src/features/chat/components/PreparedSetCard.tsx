import { useCallback, useRef, useState, type ReactNode } from 'react'
import { CircleNotch, PaperPlaneTilt, Warning } from '@phosphor-icons/react'
import type { ApprovalView } from '../../../../../shared/types/approvals'
import type { OutboundMailView } from '../../../../../shared/types/outbound-mail'
import type { PreparedSetView, PreparedSlotView, PressSlotResult } from '../../../../../shared/types/prepared-press'
import { STATE_BOX } from '../../../shared/ui/stateStyles'
import { unconfirmedWrittenFirst } from '../../../../../shared/core/reply-context'
import { marksLeft } from '../../../../../shared/core/unfilled-marks'
import { earlierShown, whomShown } from '../../../../../shared/core/outbound-words'
import { awaitDayLabel, awaitReplyDefault, localDay, settledInSlackSettings } from '../../../../shared/outbound-mail'
import { PRIMARY_ACTION } from '../../../shared/ui/buttonStyles'
import { preparedSetOutbound, type PreparedSetOutbound } from '../api'
import { useOnOpen } from '../hooks/useOutboundMail'
import { runCommand } from '../../../shared/commands/commands'
import { BasisFolds, ChangeSection } from './ApprovalCardParts'
import { EarlierToSameNote, MailDraftCard, OpenSlackSettings, UnconfirmedList } from './MailDraftCard'
import { filesAllRead, withFileRead } from './filesRead'
import { MailSendButton } from './MailSendButton'

/** What a slot says once the server has said it (never before). */
const SET_WORDS = {
  title: 'AI が用意したものを、まとめて送ります',
  lead: '下の内容で、書いてある順に送ります。確かめてから押してください。',
  press: '確かめて送る',
  pressing: '送っています…',
  sent: '送りました',
  notSent: '送っていません',
  // What to do is the slot's own reason above (「少し待って…」「書き直して…」): this line never says something else.
  stopped: '送れなかったものがあったので、そこで止めました。上の「送っていません」の理由のとおりにしてから、もう一度押してください。',
  marked: (what: string) => `「要確認」の印が残っています。${what}のカードを開いて書き直してから、［読み直す］を押してください。`,
  similar: (kind: string) => `似ている${kind}があります。承認のカードを開いて、同じか別かを選んでください。別なら、そこで［別の${kind}として作る］と［承認する］まで押してから、［読み直す］を押してください。`,
  // Never 「AI にもう一度準備」: what went would be prepared and sent again. The item's own card is where it is settled.
  stoppedNoMore: '送れなかったものがあったので、そこで止めました。送れなかったものは、そのカードを開いて確かめてください。',
  openMail: 'メールのカードを開く',
  openChat: 'Slack のカードを開く',
  openApproval: '承認のカードを開く',
  awaitReply: (day: string) => `送ったあと、相手の返事を待ちます（来なければ ${day}の朝に知らせます）`,
  awaitPast: (above: boolean) => `知らせる日が過ぎているので、返事は待ちません。待つときは、${above ? '先に上の物を決めてから、' : ''}メールのカードを開いて、そこから送ってください。`,
  unknown: '届いたか分かりません。送った先で確かめてください',
  waiting: 'ほかの人の OK を待っています',
  // A slot (a mail too) resting on an OK still to come: nothing goes by itself once the OK is given — the person presses again.
  waitingAfter: 'ほかの人の OK が出てから送ります。OK が出たら、もう一度［確かめて送る］を押してください',
  held: '前のものが送れてから送ります',
  absent: '今回はありません',
  // A mail slot left empty: this press sends no mail (said as what is true of this set, not as something missing).
  noMail: 'この確かめで送るメールはありません',
  changed: '内容が変わったので、読み直しました。もう一度確かめてください',
  lost: '届いたか分かりません。いまの様子を読み直しています',
  inProgress: (at: string) => `いま送っています。終わらないままなら ${at} からもう一度押せます`,
  early: 'まだ送っていません。送る相手と内容を確かめてから、もう一度押してください。',
  reread: '読み直す',
  points: '確かめる点',
  pointsReading: 'AI が挙げた確かめる点を読み込んでいます…',
  pointsUnread: 'AI が挙げた確かめる点を読み込めませんでした。読み直してから送るのがおすすめです。',
  unread: '読み込めませんでした。少し待ってから読み直してください',
} as const

/** A request's item keeps the names its answer came with (who asked a similar request), as its own card draws them. */
type Item = { kind: 'mail'; draft: OutboundMailView } | { kind: 'operation'; approval: ApprovalView; names: Record<string, string> }
interface Drawn { set: PreparedSetView; items: Record<string, Item> }
const nameOf = (d: OutboundMailView) => (d.channel === 'slack' ? 'Slack' : 'メール')
/** What the card shows now, for the page around it: what the set holds, whether it can still be pressed, and whether its mail says itself what it could not confirm. */
export interface SetDrawn { ids: readonly string[]; open: boolean; unconfirmed: boolean }
/** The AI's 確かめる点 of what this set sends (`text`; null: none), read by the page around it. */
export interface SetPoints { state: 'reading' | 'read' | 'unread'; text: string | null; reread: () => void }
type Note = { tone: 'info' | 'warn'; text: string } | null

const timeOf = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** Each slot's item as its own card reads it; `false` when one does not match the hash the set holds for it. */
async function readItems(companyId: string, set: PreparedSetView, outbound: PreparedSetOutbound): Promise<Record<string, Item> | false | null> {
  const items: Record<string, Item> = {}
  for (const s of set.slots) {
    if (s.id === null) continue
    if (s.kind === 'mail') {
      const r = await outbound.getOutboundMail(companyId, s.id).catch(() => undefined)
      if (!r?.success) return null
      if (r.draft.hash !== s.hash) return false
      items[s.slot] = { kind: 'mail', draft: r.draft }
    } else {
      const r = await outbound.getApproval(companyId, s.id).catch(() => undefined)
      if (!r?.success) return null
      if (r.approval.hash !== s.hash) return false
      items[s.slot] = { kind: 'operation', approval: r.approval, names: r.names ?? {} }
    }
  }
  return items
}

/**
 * 「確かめて送る」 (design memo C; server/src/services/prepared-press.ts): what the member's own run on this task prepared
 * while nobody was there — each mail and each change to an outside system drawn in full, in the order its step declares —
 * and the one press that sends them. Nothing shows while the run still works, or when it prepared no set.
 *
 * Invariants:
 * - What is sent is what is drawn: each item is drawn only when its own hash equals the hash the set holds for its slot
 *   (else the set is read again, the button off); the press carries the set's hash and each slot's, and the server
 *   starts nothing when any differs (`changed`: read again, never pressed again by itself).
 * - Nothing goes twice: the server's one claim per set and each item's own single use; here a press counts only after
 *   the mail has been in plain sight (`MailSendButton`), and the button is off while a press is out.
 * - Never 「送りました」 before the server says so: every line is a slot state the server answered. An answer lost on the
 *   way says it is not known, reads the set again and keeps the button off until that read answers.
 */
export function PreparedSetCard({ companyId, recordId, outbound = preparedSetOutbound(), onDrawn, points }: {
  companyId: string
  recordId: string
  outbound?: PreparedSetOutbound
  onDrawn?: (drawn: SetDrawn | null) => void
  points?: SetPoints
}) {
  const [drawn, keepDrawn] = useState<Drawn | null>(null)
  const setDrawn = useCallback((now: Drawn | null) => {
    keepDrawn(now)
    onDrawn?.(now && {
      ids: now.set.slots.flatMap(s => (s.id === null ? [] : [s.id])),
      open: now.set.readiness === 'ready' && now.set.slots.some(s => s.state === 'ready'),
      unconfirmed: Object.values(now.items).some(x => unconfirmedOf(x).length > 0),
    })
  }, [onDrawn])
  const [reading, setReading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)
  /** The last press's answer per slot: a slot read back as ready again still says why it did not go. */
  const [last, setLast] = useState<Record<string, PressSlotResult>>({})
  /** The last press stopped on a slot that did not go: said with what can be done next (below). */
  const [stopped, setStopped] = useState(false)
  /** The mail's files (sha256) whose pages are shown, or cannot be (`MailAttachmentPages`): the press waits for each. */
  const [filesRead, setFilesRead] = useState<ReadonlySet<string>>(new Set())
  /** A set was drawn here: a read failing after that is said (a task that never had one stays quiet offline). */
  const shown = useRef(false)
  /** The set was drawn here with something still open: what becomes of it stays on screen. */
  const seenOpen = useRef(false)

  /** The set as the server holds it now; `again` once more when an item changed between the two reads. */
  const read = useCallback(async (): Promise<void> => {
    setReading(true)
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        // No answer at all (the call failed on the way): said once a set was shown here, else nothing.
        const r = await outbound.getPreparedSet(companyId, recordId).catch(() => undefined)
        if (!r) { if (shown.current) setNote({ tone: 'warn', text: SET_WORDS.unread }); setDrawn(null); return }
        if (!r.success) { if (shown.current) setNote(n => ({ tone: 'warn', text: n?.text === SET_WORDS.lost ? n.text : r.error })); setDrawn(null); return }
        if (r.prepared === null) { setNote(null); setDrawn(null); return }
        const items = await readItems(companyId, r.prepared, outbound)
        if (items === null) { if (shown.current) setNote({ tone: 'warn', text: SET_WORDS.unread }); setDrawn(null); return }
        if (items === false) { if (attempt === 0) continue; setNote({ tone: 'warn', text: SET_WORDS.changed }); setDrawn(null); return }
        shown.current = true
        if (stillOpen(r.prepared) || r.prepared.pressing) seenOpen.current = true
        setDrawn({ set: r.prepared, items })
        return
      }
    } finally {
      setReading(false)
    }
  }, [companyId, recordId, outbound, setDrawn])
  // Read once as the task opens (the caller keys it by the task); again only after a press or ［読み直す］.
  useOnOpen(() => { void read() })

  if (!drawn) {
    // Not read (offline, or changed twice while reading): said, with the way to read again — never a button to press.
    if (note) return <Frame><p role="status" className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>{note.text}</p><RereadButton busy={reading} onRead={() => { setNote(null); void read() }} /></Frame>
    return null
  }
  const { set, items } = drawn
  if (set.readiness === 'preparing' || set.readiness === 'stopped') return null
  // Only a set with something still to go, to wait for or not known: one that is over (sent, or broken by a request taken
  // back or a mail sent by hand) is not offered again each time the record opens — what went would be prepared twice. The
  // answer of a press made here stays.
  // A set seen open here keeps showing what became of it (a press made here, or one elsewhere read again here).
  if (!stillOpen(set) && !seenOpen.current && Object.keys(last).length === 0 && !set.pressing) return null
  const toGo = set.slots.filter(s => s.state === 'ready')
  const pressing = set.pressing ?? null
  const mail = toGo.map(s => items[s.slot]).find((x): x is Extract<Item, { kind: 'mail' }> => x?.kind === 'mail' && x.draft.state === 'draft')
  // What this card cannot settle itself: said, and pressing waits until it is settled on its own card below.
  const marked = mail ? [...marksLeft(mail.draft.subject), ...marksLeft(mail.draft.body ?? '')].length > 0 : false
  const similar = toGo.map(s => items[s.slot]).find((x): x is Extract<Item, { kind: 'operation' }> => x?.kind === 'operation' && (x.approval.similar?.items.length ?? 0) > 0)
  // A first Slack message: the press names the colleague this card draws; with nobody to draw, `MailSendButton` stays off.
  const whom = mail ? whomShown(mail.draft) : undefined
  const earlier = mail ? earlierShown(mail.draft) : undefined
  const blocked = marked ? SET_WORDS.marked(nameOf(mail!.draft)) : similar ? SET_WORDS.similar(similar.approval.similar!.typeLabel) : null
  // Where it is settled: the item's own card (opened in the middle, wherever this card stands), never 「下のカード」.
  const blockedItem: Item | undefined = marked ? mail : similar
  // 「返事を待つ」 as the mail's own card would first show it (one rule: awaitReplyDefault).
  const offer = mail && mail.draft.channel !== 'slack' ? mail.draft.awaitReply ?? null : null
  const wait = offer ? awaitReplyDefault(offer, localDay()) : null
  const awaitReply = wait?.on && wait.day ? { until: wait.day } : null
  const canPress = set.readiness === 'ready' && toGo.length > 0 && !pressing && !busy && !reading && blocked === null
    && filesAllRead(mail?.draft.attachments, filesRead)
    // The points to check are read first (for as long as their read may take): never a press that shows them after it.
    && points?.state !== 'reading'
  const unconfirmed = set.slots.flatMap(s => unconfirmedOf(items[s.slot]))
  const reread = () => { setNote(null); void read() }

  const press = async () => {
    setBusy(true)
    setNote(null)
    setStopped(false)
    try {
      const r = await outbound.pressPreparedSet(companyId, set.runId, {
        hash: set.hash, slots: set.slots.map(s => ({ slot: s.slot, hash: s.hash })),
        ...(mail?.draft.attachments?.length ? { attachmentsShown: mail.draft.attachments.map(f => f.sha256) } : {}),
        ...(whom ? { recipientsShown: whom } : {}),
        ...(earlier !== undefined ? { earlierShown: earlier } : {}),
        ...(awaitReply ? { awaitReply } : {}),
      }).catch(() => undefined)
      if (r?.success) {
        setLast(Object.fromEntries(r.press.slots.map((x: PressSlotResult) => [x.slot, x])))
        if (r.press.outcome === 'changed') setNote({ tone: 'warn', text: SET_WORDS.changed })
        setStopped(r.press.outcome === 'stopped')
      } else {
        // Refused before anything (not ready, a press already out) or lost on the way: what the server holds says which.
        // Lost on the way (no answer, offline, or no code) or refused before anything: what the server holds says which.
        setNote({ tone: 'warn', text: !r || r.offline || r.code === null ? SET_WORDS.lost : r.error })
      }
      await read()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Frame>
      <p className="text-small text-text-muted">{SET_WORDS.lead}</p>
      <ol className="space-y-3">
        {set.slots.map((s, i) => <li key={s.slot} data-slot={s.slot} className="rounded-control border border-ai-border bg-surface-raised p-2">
          <SlotItem n={i + 1} slot={s} item={items[s.slot]} companyId={companyId} onResolved={reread} onFileRead={(sha256, ready) => setFilesRead(was => withFileRead(was, sha256, ready))} />
          <SlotLine slot={s} last={last[s.slot]} item={items[s.slot]} />
        </li>)}
      </ol>
      {blocked && toGo.length > 0 && <div className="flex flex-wrap items-center gap-2">
        <p role="note" data-set-blocked className={`w-full rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>{blocked}</p>
        {blockedItem && <OpenCardButton item={blockedItem} />}
        <RereadButton busy={reading} onRead={reread} />
      </div>}
      {wait?.on && toGo.length > 0 && <div className="flex flex-wrap items-center gap-2">
        <p data-await-reply className="text-small text-text-muted">{awaitReply ? SET_WORDS.awaitReply(awaitDayLabel(awaitReply.until)) : SET_WORDS.awaitPast(items[toGo[0].slot] !== mail)}</p>
        {!awaitReply && mail && <OpenCardButton item={mail} />}
      </div>}
      {stopped && <p role="status" data-set-stopped className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>{toGo.length > 0 ? SET_WORDS.stopped : SET_WORDS.stoppedNoMore}</p>}
      {note && <p role="status" className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX[note.tone]}`}>{note.text}</p>}
      {/* A press out elsewhere (another window, or one that never finished): its time is the server's, read again here. */}
      {pressing && <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="text-small text-text-muted">{SET_WORDS.inProgress(timeOf(pressing.pressAgainAt))}</p>
        <RereadButton busy={reading} onRead={reread} />
      </div>}
      <EarlierToSameNote earlier={mail?.draft.earlierToSame} />
      <UnconfirmedList lines={unconfirmed} />
      {toGo.length > 0 && points && <PointsToCheck points={points} />}
      {toGo.length > 0 && set.readiness === 'ready' && <div className="flex flex-wrap items-center gap-2">
        {mail
          ? <MailSendButton key={`${set.hash}:${mail.draft.id}:${mail.draft.hash}:${earlier ?? ''}`} draft={mail.draft} disabled={!canPress} onSend={() => void press()}
            onEarly={() => setNote({ tone: 'info', text: SET_WORDS.early })}>{busy ? SET_WORDS.pressing : SET_WORDS.press}</MailSendButton>
          : <button type="button" data-set-press disabled={!canPress} onClick={e => { if (e.detail <= 1) void press() }}
            className={`rounded-control px-3 py-1.5 text-small font-medium ${PRIMARY_ACTION}`}>{busy ? SET_WORDS.pressing : SET_WORDS.press}</button>}
        {reading && <CircleNotch size={14} className="animate-spin text-text-muted" aria-hidden />}
      </div>}
    </Frame>
  )
}

/** 確かめられなかったこと of a mail still to go (a sent one, a change to an outside system: none). */
function unconfirmedOf(item: Item | undefined): string[] {
  if (item?.kind !== 'mail' || item.draft.state !== 'draft') return []
  const d = item.draft
  return unconfirmedWrittenFirst(d.basis?.unconfirmed ?? [], [d.subject, d.body ?? '', ...(d.attachments ?? []).map(f => f.name)].join('\n'))
}

/** The AI's 確かめる点, just above the press that rests on them. */
function PointsToCheck({ points }: { points: SetPoints }) {
  if (points.state === 'reading') return <p role="status" className="text-small text-text-muted">{SET_WORDS.pointsReading}</p>
  if (points.state === 'unread') return <div className="flex flex-wrap items-center gap-2">
    <p role="status" data-points-unread className={`w-full rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>{SET_WORDS.pointsUnread}</p>
    <RereadButton busy={false} onRead={points.reread} />
  </div>
  if (points.text === null) return null
  return <section aria-label={SET_WORDS.points} className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>
    <p className="flex items-center gap-1 font-medium text-warning-text"><Warning size={13} weight="bold" aria-hidden className="shrink-0 text-warning-icon" />{SET_WORDS.points}</p>
    <p className="mt-0.5 whitespace-pre-wrap break-words text-text">{points.text}</p>
  </section>
}

/** Something still to go, to wait for, or not known (a set over or broken has none). */
function stillOpen(set: PreparedSetView): boolean {
  return set.slots.some(s => s.state === 'unknown' || (set.readiness === 'ready' && (s.state === 'ready' || s.state === 'waiting')))
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <section aria-label={SET_WORDS.title} data-prepared-set className="mx-5 mt-5 space-y-2 rounded-card border border-ai-border bg-ai-bg p-3">
      <h2 className="flex items-center gap-1.5 text-small font-semibold text-text"><PaperPlaneTilt size={13} weight="fill" className="text-ai-icon" />{SET_WORDS.title}</h2>
      {children}
    </section>
  )
}

function RereadButton({ busy, onRead }: { busy: boolean; onRead: () => void }) {
  return <button type="button" disabled={busy} onClick={onRead} className="rounded-control border border-border-control px-3 py-1.5 text-small text-text hover:bg-surface-sunken disabled:opacity-disabled">{SET_WORDS.reread}</button>
}

function SlotItem({ n, slot, item, companyId, onResolved, onFileRead }: { n: number; slot: PreparedSlotView; item: Item | undefined; companyId: string; onResolved: () => void; onFileRead: (sha256: string, ready: boolean) => void }) {
  if (!item) {
    const text = slot.kind === 'mail' ? SET_WORDS.noMail : SET_WORDS.absent
    return <p data-slot-absent className="text-small text-text-muted">{n}. {text}</p>
  }
  if (item.kind === 'operation') {
    const a = item.approval
    // What the change rests on, as the request's own card shows it (根拠・前例・似ているお願い), folded.
    return <div>
      <p className="text-small font-strong text-text">{n}. {a.systemLabel}：{a.operationLabel}</p>
      <ChangeSection view={a} unfolded />
      <BasisFolds view={a} names={item.names} openShort />
    </div>
  }
  const d = item.draft
  // Keyed by what is drawn: a newer version or text is a new card (MailDraftCard keeps its own copy of the draft).
  return <div>
    <p className="text-small font-strong text-text">{n}. {nameOf(d)}</p>
    <MailDraftCard key={`${d.id}:${d.version}:${d.hash}:${slot.slot}`} card={{ id: `set-${d.id}`, companyId, conversationId: null, draft: d, byAi: true, at: d.updatedAt }} justRead inSet onResolved={onResolved} onFileRead={onFileRead} />
  </div>
}

/**
 * The slot's state as the server said it; nothing for one still to go — unless the last press tried it and it did not go
 * (read back as ready again): then why, in the refusal's own words, and where to put it right.
 */
function SlotLine({ slot, last, item }: { slot: PreparedSlotView; last: PressSlotResult | undefined; item: Item | undefined }) {
  // The last press said it did not go; read back as ready again, or as 分からない (a used request whose write is not
  // found), what that press was told still stands.
  const s = last?.state === 'not-sent' && (slot.state === 'ready' || slot.state === 'unknown') ? 'not-sent' : slot.state
  if (s === 'ready') return null
  const text = s === 'sent' ? SET_WORDS.sent : s === 'not-sent' ? SET_WORDS.notSent : s === 'unknown' ? SET_WORDS.unknown
    : s === 'waiting' ? (slot.kind === 'mail' ? SET_WORDS.waitingAfter : SET_WORDS.waiting) : s === 'held' ? SET_WORDS.held : null
  if (text === null) return null
  const tone = s === 'sent' ? 'ok' : s === 'waiting' || s === 'held' ? 'info' : 'warn'
  const why = s === 'not-sent' && last?.state === 'not-sent' ? last.error ?? null : null
  const line = <p role="status" data-slot-state={s} data-code={last?.code ?? undefined} className={`mt-2 rounded-control border px-2 py-1 text-small ${STATE_BOX[tone]}`}>
    {why ? `${text}：${why}` : text}
  </p>
  // What did not go is settled on its own card: the way there is beside what it says.
  return s === 'not-sent' && item ? <div className="flex flex-wrap items-center gap-2">{line}{settledInSlackSettings(last?.code) && <OpenSlackSettings />}<OpenCardButton item={item} /></div> : line
}

/** Opens the item's own card (`card.open`): every press there is that card's own (fill, send, 同じ／別, approve). */
function OpenCardButton({ item }: { item: Item }) {
  const label = item.kind === 'operation' ? SET_WORDS.openApproval : item.draft.channel === 'slack' ? SET_WORDS.openChat : SET_WORDS.openMail
  const open = () => void runCommand('card.open', item.kind === 'operation' ? { kind: 'approval', id: item.approval.id } : { kind: 'mail', id: item.draft.id })
  return <button type="button" data-open-card onClick={open} className="rounded-control border border-border-control px-3 py-1.5 text-small text-text hover:bg-surface-sunken">{label}</button>
}
