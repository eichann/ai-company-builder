import { useCallback, useRef, useState, type ReactNode } from 'react'
import { CircleNotch, PaperPlaneTilt } from '@phosphor-icons/react'
import type { ApprovalView } from '../../../../../shared/types/approvals'
import type { OutboundMailView } from '../../../../../shared/types/outbound-mail'
import type { PreparedSetView, PreparedSlotView, PressSlotResult } from '../../../../../shared/types/prepared-press'
import { STATE_BOX } from '../../../shared/ui/stateStyles'
import { PRIMARY_ACTION } from '../../../shared/ui/buttonStyles'
import { preparedSetOutbound, type PreparedSetOutbound } from '../api'
import { useOnOpen } from '../hooks/useOutboundMail'
import { ChangeSection } from './ApprovalCardParts'
import { MailDraftCard } from './MailDraftCard'
import { MailSendButton } from './MailSendButton'

/** What a slot says once the server has said it (never before). */
const SET_WORDS = {
  title: 'AI が用意したものを、まとめて送ります',
  lead: '下の内容で、書いてある順に送ります。確かめてから押してください。',
  press: '確かめて送る',
  pressing: '送っています…',
  sent: '送りました',
  notSent: '送っていません',
  unknown: '届いたか分かりません。送った先で確かめてください',
  waiting: 'ほかの人の OK を待っています',
  held: '前のものが送れてから送ります',
  absent: '今回はありません',
  changed: '内容が変わったので、読み直しました。もう一度確かめてください',
  lost: '届いたか分かりません。いまの様子を読み直しています',
  inProgress: (at: string) => `いま送っています。終わらないままなら ${at} からもう一度押せます`,
  early: 'まだ送っていません。送る相手と内容を確かめてから、もう一度押してください。',
  reread: '読み直す',
  unread: '読み込めませんでした。少し待ってから読み直してください',
} as const

type Item = { kind: 'mail'; draft: OutboundMailView } | { kind: 'operation'; approval: ApprovalView }
interface Drawn { set: PreparedSetView; items: Record<string, Item> }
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
      const r = await outbound.getOutboundMail(companyId, s.id)
      if (!r.success) return null
      if (r.draft.hash !== s.hash) return false
      items[s.slot] = { kind: 'mail', draft: r.draft }
    } else {
      const r = await outbound.getApproval(companyId, s.id)
      if (!r.success) return null
      if (r.approval.hash !== s.hash) return false
      items[s.slot] = { kind: 'operation', approval: r.approval }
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
export function PreparedSetCard({ companyId, recordId, outbound = preparedSetOutbound() }: { companyId: string; recordId: string; outbound?: PreparedSetOutbound }) {
  const [drawn, setDrawn] = useState<Drawn | null>(null)
  const [reading, setReading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)
  const [codes, setCodes] = useState<Record<string, string | null>>({})
  /** A set was drawn here: a read failing after that is said (a task that never had one stays quiet offline). */
  const shown = useRef(false)

  /** The set as the server holds it now; `again` once more when an item changed between the two reads. */
  const read = useCallback(async (): Promise<void> => {
    setReading(true)
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await outbound.getPreparedSet(companyId, recordId)
        if (!r.success) { if (shown.current) setNote(n => ({ tone: 'warn', text: n?.text === SET_WORDS.lost ? n.text : r.error })); setDrawn(null); return }
        if (r.prepared === null) { setNote(null); setDrawn(null); return }
        const items = await readItems(companyId, r.prepared, outbound)
        if (items === null) { if (shown.current) setNote({ tone: 'warn', text: SET_WORDS.unread }); setDrawn(null); return }
        if (items === false) { if (attempt === 0) continue; setNote({ tone: 'warn', text: SET_WORDS.changed }); setDrawn(null); return }
        shown.current = true
        setDrawn({ set: r.prepared, items })
        return
      }
    } finally {
      setReading(false)
    }
  }, [companyId, recordId, outbound])
  // Read once as the task opens (the caller keys it by the task); again only after a press or ［読み直す］.
  useOnOpen(() => { void read() })

  if (!drawn) {
    // Not read (offline, or changed twice while reading): said, with the way to read again — never a button to press.
    if (note) return <Frame><p role="status" className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>{note.text}</p><RereadButton busy={reading} onRead={() => { setNote(null); void read() }} /></Frame>
    return null
  }
  const { set, items } = drawn
  if (set.readiness === 'preparing' || set.readiness === 'stopped') return null
  const toGo = set.slots.filter(s => s.state === 'ready')
  const pressing = set.pressing ?? null
  const mail = set.slots.map(s => items[s.slot]).find((x): x is Extract<Item, { kind: 'mail' }> => x?.kind === 'mail' && x.draft.state === 'draft')
  const canPress = set.readiness === 'ready' && toGo.length > 0 && !pressing && !busy && !reading

  const press = async () => {
    setBusy(true)
    setNote(null)
    try {
      const r = await outbound.pressPreparedSet(companyId, set.runId, {
        hash: set.hash, slots: set.slots.map(s => ({ slot: s.slot, hash: s.hash })),
        ...(mail?.draft.attachments?.length ? { attachmentsShown: mail.draft.attachments.map(f => f.sha256) } : {}),
      })
      if (r.success) {
        setCodes(Object.fromEntries(r.press.slots.map((x: PressSlotResult) => [x.slot, x.code])))
        if (r.press.outcome === 'changed') setNote({ tone: 'warn', text: SET_WORDS.changed })
      } else {
        // Refused before anything (not ready, a press already out) or lost on the way: what the server holds says which.
        setNote({ tone: 'warn', text: r.offline || r.code === null ? SET_WORDS.lost : r.error })
      }
      await read()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Frame>
      <p className="text-small text-text-muted">{SET_WORDS.lead}</p>
      {set.readiness === 'incomplete' && <p role="note" className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>準備したものが、送るものとそろっていません。AI にもう一度準備してもらってください。</p>}
      <ol className="space-y-3">
        {set.slots.map((s, i) => <li key={s.slot} data-slot={s.slot} className="rounded-control border border-ai-border bg-surface-raised p-2">
          <SlotItem n={i + 1} slot={s} item={items[s.slot]} companyId={companyId} />
          <SlotLine slot={s} code={codes[s.slot] ?? null} />
        </li>)}
      </ol>
      {note && <p role="status" className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX[note.tone]}`}>{note.text}</p>}
      {/* A press out elsewhere (another window, or one that never finished): its time is the server's, read again here. */}
      {pressing && <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="text-small text-text-muted">{SET_WORDS.inProgress(timeOf(pressing.pressAgainAt))}</p>
        <RereadButton busy={reading} onRead={() => { setNote(null); void read() }} />
      </div>}
      {toGo.length > 0 && set.readiness === 'ready' && <div className="flex flex-wrap items-center gap-2">
        {mail
          ? <MailSendButton key={`${set.hash}:${mail.draft.id}:${mail.draft.hash}`} draft={mail.draft} disabled={!canPress} onSend={() => void press()}
            onEarly={() => setNote({ tone: 'info', text: SET_WORDS.early })}>{busy ? SET_WORDS.pressing : SET_WORDS.press}</MailSendButton>
          : <button type="button" data-set-press disabled={!canPress} onClick={e => { if (e.detail <= 1) void press() }}
            className={`rounded-control px-3 py-1.5 text-small font-medium ${PRIMARY_ACTION}`}>{busy ? SET_WORDS.pressing : SET_WORDS.press}</button>}
        {reading && <CircleNotch size={14} className="animate-spin text-text-muted" aria-hidden />}
      </div>}
    </Frame>
  )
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

function SlotItem({ n, slot, item, companyId }: { n: number; slot: PreparedSlotView; item: Item | undefined; companyId: string }) {
  if (!item) return <p className="text-small text-text-muted">{n}. {SET_WORDS.absent}</p>
  if (item.kind === 'operation') {
    const a = item.approval
    return <div>
      <p className="text-small font-strong text-text">{n}. {a.systemLabel}：{a.operationLabel}</p>
      <ChangeSection view={a} unfolded />
    </div>
  }
  const d = item.draft
  // Keyed by what is drawn: a newer version or text is a new card (MailDraftCard keeps its own copy of the draft).
  return <div>
    <p className="text-small font-strong text-text">{n}. メール</p>
    <MailDraftCard key={`${d.id}:${d.version}:${d.hash}:${slot.slot}`} card={{ id: `set-${d.id}`, companyId, conversationId: null, draft: d, byAi: true, at: d.updatedAt }} justRead inSet />
  </div>
}

/** The slot's state as the server said it; nothing for one still to go. */
function SlotLine({ slot, code }: { slot: PreparedSlotView; code: string | null }) {
  const s = slot.state
  if (s === 'ready') return null
  const text = s === 'sent' ? SET_WORDS.sent : s === 'not-sent' ? SET_WORDS.notSent : s === 'unknown' ? SET_WORDS.unknown
    : s === 'waiting' ? SET_WORDS.waiting : s === 'held' ? SET_WORDS.held : null
  if (text === null) return null
  const tone = s === 'sent' ? 'ok' : s === 'waiting' || s === 'held' ? 'info' : 'warn'
  return <p role="status" data-slot-state={s} data-code={code ?? undefined} className={`mt-2 rounded-control border px-2 py-1 text-small ${STATE_BOX[tone]}`}>{text}</p>
}
