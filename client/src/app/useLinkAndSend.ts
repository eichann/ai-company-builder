// ［つないで、お礼を送る］ on a meeting's card: one press for the two things the member would press one after the other
// (link the meeting to the one 〇〇 it is likely about, send the thanks prepared for it). The card is `LinkAndSend.tsx`.
import { useCallback, useRef, useState } from 'react'
import { marksLeft } from '../../../shared/core/unfilled-marks'
import type { OutboundMailView } from '../../../shared/types/outbound-mail'
import { awaitReplyDefault, localDay } from '../../shared/outbound-mail'
import { getOutboundMail, mailOutbound, onMailMayHaveChanged } from '../features/chat/api'
import { getRecordCard } from '../features/records/api'
import { linkMeetingBundle } from '../features/tasks/api'
import { useIpcEvent } from '../shared/hooks/useIpcEvent'
import { preparedFor } from './preparedNext'

interface Bundle { id: string; title: string }
export interface SendNote { tone: 'ok' | 'warn'; text: string }

const NONE_WAITING: ReadonlySet<string> = new Set()
export const LINK_AND_SEND_WORDS = {
  sent: 'お礼を送りました。',
  /** The answer was lost on the way: the mail's own card below says how it stands. */
  lost: 'お礼が送れたか確かめられませんでした。下のメールの様子を確かめてください。',
  /** A colleague's thanks for this meeting went first (the server's sentence before it). */
  already: '。このお礼は送っていません。下のメールで確かめてください。',
  notLinked: 'お礼は送っていません。',
  elsewhere: '先に別のところへつながれていました。お礼は送っていません。',
} as const

/**
 * The one mail this press may send as it stands: the member's own thanks for this very meeting, with nothing left to
 * fill, choose or attach again. Anything else keeps today's form (the question, then the mail's own card).
 */
export function sendableAsIs(d: OutboundMailView, meetingId: string, today: string): boolean {
  if (d.state !== 'draft' || d.byMe === false || d.channel !== 'email' || d.meetingId !== meetingId || d.body === null || d.first || d.sending) return false
  if ([...marksLeft(d.subject), ...marksLeft(d.body)].length > 0) return false
  if ((d.attachments ?? []).some(f => f.bytesDeleted || !!f.made?.unfilled)) return false
  const wait = awaitReplyDefault(d.awaitReply ?? null, today)
  return !wait.on || wait.day !== ''
}

/** The thanks to show, read from the server now; null when there is none, or more than one thing waits. */
async function readThanks(companyId: string, meetingId: string): Promise<OutboundMailView | null> {
  const prepared = preparedFor(await getRecordCard(companyId, meetingId), NONE_WAITING)
  if (prepared.length !== 1) return null
  const r = await getOutboundMail(companyId, prepared[0].id)
  return r.success && sendableAsIs(r.draft, meetingId, localDay()) ? r.draft : null
}

/**
 * The thanks that can go together with the link to `targetId`, read again with every reading of the notices and every
 * change of a mail. One rule for the meeting's card and for a row that asks its question (`MeetingQuestion`).
 * undefined: not known yet; null: none (also when it could not be read).
 */
export function useReadyThanks({ companyId, meetingId, targetId, waiting, onReady }: {
  companyId: string
  meetingId: string | null
  /** The one 〇〇 the meeting is likely about; null: nothing is offered. */
  targetId: string | null
  /** Made anew each time the notices were read; null: nothing is offered here. */
  waiting: ReadonlySet<string> | null
  onReady?: () => void
}): OutboundMailView | null | undefined {
  const [read, setRead] = useState<{ targetId: string; draft: OutboundMailView | null } | null>(null)
  const reads = useRef(0)
  const changes = useCallback((listener: (at: { meetingId: string | null; targetId: string | null; waiting: ReadonlySet<string> | null }) => void) => {
    const now = () => listener({ meetingId, targetId, waiting })
    now()
    return onMailMayHaveChanged(companyId, now)
  }, [companyId, meetingId, targetId, waiting])
  useIpcEvent(changes, at => {
    const mine = ++reads.current
    const { targetId: to } = at
    if (at.meetingId === null || to === null || at.waiting === null) { setRead(null); return }
    // Only the latest reading counts; one that failed offers nothing.
    void readThanks(companyId, at.meetingId).catch(() => null).then(draft => {
      if (mine !== reads.current) return
      setRead({ targetId: to, draft })
      if (draft) onReady?.()
    })
  })
  if (targetId === null || waiting === null) return null
  return read?.targetId === targetId ? read.draft : undefined
}

/**
 * Invariants:
 * - The link comes first; without it nothing is sent. The link is asked only while the meeting has none, so it never
 *   replaces what someone chose meanwhile; already linked to this very 〇〇 (another PC, an answer lost) counts as linked.
 * - What is sent is what is drawn: the send carries the hash of the draft on screen, and the server refuses another.
 * - Never sent twice, never again by itself: one press at a time here, one send per draft on the server.
 * Each result is told by itself: the link stands though the mail did not go, and then the mail's own card has the button.
 */
export function useLinkAndSend({ companyId, meetingId, target, waiting, onReady, onLinked, onElsewhere }: {
  companyId: string
  meetingId: string
  /** The one 〇〇 the server suggests, with who sees it known; null: this press is not offered. */
  target: Bundle | null
  /** Made anew each time the notices were read: the draft is then read again. */
  waiting: ReadonlySet<string> | null
  /** The press is offered now. */
  onReady: () => void
  onLinked: (bundle: Bundle) => void
  /** Linked to another one meanwhile: the card is to be read again. */
  onElsewhere: () => void
}) {
  const draft = useReadyThanks({ companyId, meetingId, targetId: target?.id ?? null, waiting, onReady })
  // What the press was for stays drawn while it is out, though the card is read again under it.
  const [out, setOut] = useState<{ target: Bundle; draft: OutboundMailView } | null>(null)
  const [note, setNote] = useState<SendNote | null>(null)
  const [sentId, setSentId] = useState<string | null>(null)
  const pressing = useRef(false)

  const press = async (to: Bundle, shown: OutboundMailView) => {
    if (pressing.current) return
    pressing.current = true
    setOut({ target: to, draft: shown })
    setNote(null)
    try {
      const link = await linkMeetingBundle(companyId, meetingId, to.id, { onlyWhileUnlinked: true }).catch(() => null)
      if (!link?.success) {
        const card = await getRecordCard(companyId, meetingId).catch(() => null)
        const now = card?.success ? card.card.links.find(l => l.bundle && l.record)?.record?.id : undefined
        if (now !== to.id) {
          setNote({ tone: 'warn', text: now ? LINK_AND_SEND_WORDS.elsewhere : `${link?.error ?? 'つなげたか確かめられませんでした。'}${LINK_AND_SEND_WORDS.notLinked}` })
          if (now) onElsewhere()
          return
        }
      }
      const wait = awaitReplyDefault(shown.awaitReply ?? null, localDay())
      const files = shown.attachments ?? []
      const r = await mailOutbound().sendOutboundMail(companyId, shown.id, shown.hash, wait.on ? { until: wait.day } : null, files.map(f => f.sha256), null, false,
        files.filter(f => f.made?.asOf).map(f => f.sha256)).catch(() => null)
      // No answer: the server is asked how the mail stands, never told to send again.
      const lost = !r || (!r.success && r.offline)
      const stands = lost ? await getOutboundMail(companyId, shown.id).catch(() => null) : null
      if ((r?.success && r.outcome !== 'unknown') || (stands?.success && stands.draft.state === 'sent')) { setSentId(shown.id); setNote({ tone: 'ok', text: LINK_AND_SEND_WORDS.sent }) }
      else if (r?.success) setNote(null) // 届いたか分かりません: the mail's own card says it, with what to do.
      else setNote({ tone: 'warn', text: lost ? LINK_AND_SEND_WORDS.lost : r.alreadySent ? `${r.alreadySent.message}${LINK_AND_SEND_WORDS.already}` : r.error })
      onLinked(to)
    } finally {
      pressing.current = false
      setOut(null)
    }
  }

  const shown = out ?? (target && draft ? { target, draft } : null)
  return { shown, reading: target !== null && draft === undefined && out === null, busy: out !== null, note, setNote, sentId, press: () => { if (shown) void press(shown.target, shown.draft) } }
}
