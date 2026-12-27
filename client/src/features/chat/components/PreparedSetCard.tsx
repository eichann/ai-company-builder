import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { CaretRight, CheckCircle, Warning } from '@phosphor-icons/react'
import type { ApprovalView } from '../../../../../shared/types/approvals'
import type { OutboundMailView } from '../../../../../shared/types/outbound-mail'
import type { PreparedProposalView, PreparedSetView, PreparedSlotView, PressOvertaken, PressSlotResult } from '../../../../../shared/types/prepared-press'
import { companyDayText, parseCompanyDay } from '../../../../../shared/core/company-day'
import { unconfirmedWrittenFirst } from '../../../../../shared/core/reply-context'
import { marksLeft } from '../../../../../shared/core/unfilled-marks'
import { earlierShown, outboundWords, whomShown } from '../../../../../shared/core/outbound-words'
import { awaitDayLabel, awaitReplyDefault, localDay, settledInSlackSettings, whomTitled } from '../../../../shared/outbound-mail'
import { MAX_ADOPT } from '../../../../shared/tasks'
import { InfoCard, type InfoCardState } from '../../../shared/ui/InfoCard'
import { Button } from '../../../shared/ui/primitives'
import { preparedSetOutbound, type PreparedSetOutbound } from '../api'
import { allSaid } from '../correctionChanges'
import { correctedButLacking, correctionAlerts, correctionLine, maySendCorrected, otherRecords } from '../correctionStage'
import { useCorrection } from '../hooks/useCorrection'
import { useOnOpen } from '../hooks/useOutboundMail'
import { runCommand } from '../../../shared/commands/commands'
import { BasisFolds, ChangeSection } from './ApprovalCardParts'
import { AfterSentNote, EarlierToSameNote, MailDraftCard, OpenSlackSettings, UnconfirmedList } from './MailDraftCard'
import { filesAllRead, withFileRead } from './filesRead'
import { MailSendButton } from './MailSendButton'
import { CorrectionButtons, CorrectionChanges, CorrectionField } from './PreparedCorrection'

/** What a slot says once the server has said it (never before). */
const SET_WORDS = {
  title: 'AI が用意したものを、まとめて送ります',
  willSend: (n: number) => (n === 1 ? 'この1件を送ります' : `この${n}件を、まとめて送ります`),
  allSent: (n: number) => `${n}件を送りました`,
  /** Neither all of it to go nor all gone: each row says its own. */
  partly: 'まとめて送るもの',
  byAi: 'AI が用意',
  fromMeeting: (day: string) => `${day} の会議をもとに AI が用意しました`,
  inOrder: '上から順に送ります。',
  to: (whom: string, chat: boolean) => `${whom}への${chat ? ' Slack の文' : 'メール'}`,
  proposals: '会議で出た宿題も、やることに足します',
  proposalsLeft: '外した物は、案のまま残ります。',
  adopted: (n: number) => `やることに${n}件足しました。`,
  already: (n: number) => `${n}件は、もうやることに入っていました。`,
  assigneeUnread: '担当の名前を読めません',
  notAdopted: (title: string, why: string) => `「${title}」は、やることに足せませんでした。${why}${why === '' || why.endsWith('。') ? '' : '。'}`,
  stillProposal: '案のまま残っています。',
  openProposal: '案を開く',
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
  /** A change overtaken since it was prepared: its one line, and behind ［くわしく］ what became of each field. */
  overtaken: '用意した変更',
  keptMine: 'あなたが先に変えた内容のままにしました',
  keptSame: 'もう同じ内容になっています',
  leftOver: (labels: readonly string[]) => `送っていません。残り：${labels.slice(0, 2).join('・')}${labels.length > 2 ? `、ほか${labels.length - 2}つ` : ''}`,
  isMine: (labels: string) => `あなたが先に変えた内容のまま：${labels}`,
  isSame: (labels: string) => `もう同じ内容：${labels}`,
  isLeft: (labels: string) => `この案では変えていません：${labels}。要るときは、ご自分で変えるか、AI に頼んでください`,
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
interface Drawn { set: PreparedSetView; items: Record<string, Item>; names: Record<string, string> }
const nameOf = (d: OutboundMailView) => (d.channel === 'slack' ? 'Slack' : 'メール')
/** What the card shows now, for the page around it: what the set holds, whether it can still be pressed, and whether its mail says itself what it could not confirm. */
export interface SetDrawn { ids: readonly string[]; open: boolean; unconfirmed: boolean; /** The one meeting its things name as theirs; null: none, or more than one. */ meetingId: string | null }
/** The record the set was prepared on, in the company's own words, and its meeting's day (「12/22」) when known: read by the page around it. */
export interface SetAbout { typeLabel: string; title: string; meetingDay: string | null }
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
 * - Nothing is sent while ［AI に直してもらう］ is being written, waits, runs or was left halfway; a corrected set is pressed
 *   from the card that shows what changed and what did not (`correctionShown`).
 */
export function PreparedSetCard({ companyId, recordId, outbound = preparedSetOutbound(), onDrawn, points, about }: {
  companyId: string
  recordId: string
  outbound?: PreparedSetOutbound
  onDrawn?: (drawn: SetDrawn | null) => void
  points?: SetPoints
  about?: SetAbout
}) {
  const [drawn, keepDrawn] = useState<Drawn | null>(null)
  const setDrawn = useCallback((now: Drawn | null) => {
    keepDrawn(now)
    onDrawn?.(now && {
      ids: now.set.slots.flatMap(s => (s.id === null ? [] : [s.id])),
      open: now.set.readiness === 'ready' && now.set.slots.some(s => s.state === 'ready'),
      unconfirmed: Object.values(now.items).some(x => unconfirmedOf(x).length > 0),
      meetingId: meetingOf(now),
    })
  }, [onDrawn])
  const [reading, setReading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)
  /** The last press's answer per slot: a slot read back as ready again still says why it did not go. */
  const [last, setLast] = useState<Record<string, PressSlotResult>>({})
  /** The last press stopped on a slot that did not go: said with what can be done next (below). */
  const [stopped, setStopped] = useState(false)
  /** The 案 the member unticked here (their ids): left as they are. Null: none touched since the card was drawn (`correction.left` then). */
  const [unticked, setLeft] = useState<ReadonlySet<string> | null>(null)
  /** What the last press said of the 案 it was asked to add. */
  const [adopted, setAdopted] = useState<{ added: number; already: number; not: Array<{ id: string; text: string }> } | null>(null)
  /** The mail's files (sha256) whose pages are shown, or cannot be (`MailAttachmentPages`): the press waits for each. */
  const [filesRead, setFilesRead] = useState<ReadonlySet<string>>(new Set())
  /** A set was drawn here: a read failing after that is said (a task that never had one stays quiet offline). */
  const shown = useRef(false)
  /** The set was drawn here with something still open: what becomes of it stays on screen. */
  const seenOpen = useRef(false)
  /** The latest read asked for: one answered after a newer one draws nothing. */
  const lastRead = useRef(0)
  /** 「どこを直しますか」 is open. */
  const [asking, setAsking] = useState(false)

  /** The set as the server holds it now; `again` once more when an item changed between the two reads. */
  const read = useCallback(async (): Promise<void> => {
    const mine = ++lastRead.current
    const late = () => mine !== lastRead.current
    setReading(true)
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        // No answer at all (the call failed on the way): said once a set was shown here, else nothing.
        const r = await outbound.getPreparedSet(companyId, recordId).catch(() => undefined)
        if (late()) return
        if (!r) { if (shown.current) setNote({ tone: 'warn', text: SET_WORDS.unread }); setDrawn(null); return }
        if (!r.success) { if (shown.current) setNote(n => ({ tone: 'warn', text: n?.text === SET_WORDS.lost ? n.text : r.error })); setDrawn(null); return }
        if (r.prepared === null) { setNote(null); setDrawn(null); return }
        // Being corrected: what it holds is still being written, and nothing of it is drawn.
        const items = correcting(r.prepared) ? {} : await readItems(companyId, r.prepared, outbound)
        if (late()) return
        if (items === null) { if (shown.current) setNote({ tone: 'warn', text: SET_WORDS.unread }); setDrawn(null); return }
        if (items === false) { if (attempt === 0) continue; setNote({ tone: 'warn', text: SET_WORDS.changed }); setDrawn(null); return }
        shown.current = true
        if (stillOpen(r.prepared) || r.prepared.pressing || correcting(r.prepared)) seenOpen.current = true
        setDrawn({ set: r.prepared, items, names: r.names ?? {} })
        return
      }
    } finally {
      if (!late()) setReading(false)
    }
  }, [companyId, recordId, outbound, setDrawn])
  // Read once as the task opens (the caller keys it by the task); again only after a press or ［読み直す］.
  useOnOpen(() => { void read() })
  const targets = useMemo(() => (drawn && !correcting(drawn.set) ? Object.fromEntries(Object.entries(drawn.items).map(([slot, x]) => [slot, targetOf(x)])) : undefined), [drawn])
  const correction = useCorrection(companyId, drawn?.set ?? null, drawn ? titleOf(drawn) : '', targets, read)
  const left = unticked ?? new Set(correction.left)

  const of = about && <>
    <p className="font-medium">{about.typeLabel}：{about.title}</p>
    {drawn && about.meetingDay && <p className="text-small text-text-muted">{SET_WORDS.fromMeeting(about.meetingDay)}</p>}
  </>
  // Said once: with the meeting above, 「AI が用意」 is in that line.
  const byAi = about?.meetingDay ? undefined : SET_WORDS.byAi
  if (!drawn) {
    // Not read (offline, or changed twice while reading): said, with the way to read again — never a button to press.
    if (note) return <InfoCard label={SET_WORDS.title} data={{ 'data-prepared-set': '' }} className="mx-5 mt-5" state="attention" about={of} title={SET_WORDS.partly} others={<RereadButton busy={reading} onRead={() => { setNote(null); void read() }} />}><Said warn>{note.text}</Said></InfoCard>
    return null
  }
  const { set, items, names } = drawn
  const { stage } = correction
  const correctable = <CorrectionButtons correction={correction} open={asking} onOpen={() => setAsking(true)} />
  // What the last press said is of the set before: the corrected one has rows of its own.
  const field = asking && (stage.name === 'none' || stage.name === 'halted') && <CorrectionField correction={correction} left={left} onClose={() => setAsking(false)} onAsked={() => { setLast({}); setStopped(false); setNote(null) }} />
  if (correcting(set)) return (
    <InfoCard label={SET_WORDS.title} data={{ 'data-prepared-set': '' }} className="mx-5 mt-5" state={stage.name === 'halted' ? 'attention' : 'running'}
      about={of} title={SET_WORDS.partly} where={byAi} line={correctionLine(set, stage)} alerts={correctionAlerts(set, correction)} others={correctable}>{field}</InfoCard>
  )
  if (set.readiness === 'preparing' || set.readiness === 'stopped') return null
  // Only a set with something still to go, to wait for or not known: one that is over (sent, or broken by a request taken
  // back or a mail sent by hand) is not offered again each time the record opens — what went would be prepared twice. The
  // answer of a press made here stays.
  // A set seen open here keeps showing what became of it (a press made here, or one elsewhere read again here).
  const lacking = correctedButLacking(set)
  if (!lacking && !stillOpen(set) && !seenOpen.current && Object.keys(last).length === 0 && !set.pressing) return null
  const toGo = set.slots.filter(s => s.state === 'ready')
  const pressing = set.pressing ?? null
  const mail = toGo.map(s => items[s.slot]).find((x): x is Extract<Item, { kind: 'mail' }> => x?.kind === 'mail' && x.draft.state === 'draft')
  // What this card cannot settle itself: said, and pressing waits until it is settled on its own card below.
  const marked = mail ? [...marksLeft(mail.draft.subject), ...marksLeft(mail.draft.body ?? '')].length > 0 : false
  const similar = toGo.map(s => items[s.slot]).find((x): x is Extract<Item, { kind: 'operation' }> => x?.kind === 'operation' && (x.approval.similar?.items.length ?? 0) > 0)
  // A first Slack message: the press names the colleague this card draws; with nobody to draw, `MailSendButton` stays off.
  const whom = mail ? whomShown(mail.draft) : undefined
  const earlier = mail ? earlierShown(mail.draft) : undefined
  // The server says a press now would start nothing (the mail's files), in the words its refusal would have.
  const refused = toGo.find(s => s.blocked)
  const blocked = marked ? SET_WORDS.marked(nameOf(mail!.draft)) : refused ? refused.blocked!.error : similar ? SET_WORDS.similar(similar.approval.similar!.typeLabel) : null
  // Where it is settled: the item's own card (opened in the middle, wherever this card stands), never 「下のカード」.
  const blockedItem: Item | undefined = marked ? mail : refused ? items[refused.slot] : similar
  // 「返事を待つ」 as the mail's own card would first show it (one rule: awaitReplyDefault).
  const offer = mail && mail.draft.channel !== 'slack' ? mail.draft.awaitReply ?? null : null
  const wait = offer ? awaitReplyDefault(offer, localDay()) : null
  const awaitReply = wait?.on && wait.day ? { until: wait.day } : null
  const reread = () => { setNote(null); void read() }
  const settled = maySendCorrected(stage)
  const canPress = set.readiness === 'ready' && toGo.length > 0 && settled && !asking && !pressing && !busy && !reading && blocked === null
    && filesAllRead(mail?.draft.attachments, filesRead)
    // The points to check are read first (for as long as their read may take): never a press that shows them after it.
    && points?.state !== 'reading'
  const proposals = toGo.length > 0 && set.readiness === 'ready' ? (set.proposals ?? []).slice(0, MAX_ADOPT) : []
  const unconfirmed = set.slots.flatMap(s => unconfirmedOf(items[s.slot]))

  const press = async () => {
    setBusy(true)
    setNote(null)
    setStopped(false)
    setAdopted(null)
    const adopt = proposals.filter(p => !left.has(p.id))
    try {
      const r = await outbound.pressPreparedSet(companyId, set.runId, {
        hash: set.hash, slots: set.slots.map(s => ({ slot: s.slot, hash: s.hash })),
        ...(mail?.draft.attachments?.length ? { attachmentsShown: mail.draft.attachments.map(f => f.sha256) } : {}),
        ...(whom ? { recipientsShown: whom } : {}),
        ...(earlier !== undefined ? { earlierShown: earlier } : {}),
        ...(awaitReply ? { awaitReply } : {}),
        // Drawn above its rows whenever the set may be pressed (`CorrectionChanges`, `correctionAlerts`).
        ...(set.correction ? { correctionShown: true as const } : {}),
        ...(adopt.length > 0 ? { adopt: adopt.map(p => ({ id: p.id, version: p.version })) } : {}),
      }).catch(() => undefined)
      if (r?.success) {
        setLast(Object.fromEntries(r.press.slots.map((x: PressSlotResult) => [x.slot, x])))
        if (r.press.outcome === 'changed') setNote({ tone: 'warn', text: SET_WORDS.changed })
        setStopped(r.press.outcome === 'stopped')
        const answers = r.press.adopted ?? []
        if (answers.length > 0) setAdopted({
          added: answers.filter(x => x.state === 'added').length,
          already: answers.filter(x => x.state === 'already').length,
          not: answers.filter(x => x.state === 'not-added').map(x => ({ id: x.id, text: SET_WORDS.notAdopted(adopt.find(p => p.id === x.id)?.title ?? '', x.error ?? '') })),
        })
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

  const filled = set.slots.filter(s => s.id !== null)
  const sent = !stopped && filled.length > 0 && filled.every(s => s.state === 'sent')
  const wrong = stopped || set.slots.some(s => s.state === 'unknown' || s.state === 'not-sent')
  const state: InfoCardState = busy || pressing || !settled ? 'running' : lacking ? 'attention' : sent ? 'done' : wrong ? 'attention' : toGo.length > 0 ? 'ask' : set.slots.some(s => s.state === 'waiting') ? 'awaiting' : 'plain'
  const offered = toGo.length > 0 && set.readiness === 'ready'
  /** What its correction says, and ［AI に直してもらう］: there too when the result cannot be sent. */
  const mendable = offered || lacking || !settled
  return (
    <InfoCard label={SET_WORDS.title} data={{ 'data-prepared-set': '' }} className="mx-5 mt-5" state={state} about={of}
      title={sent ? SET_WORDS.allSent(filled.length) : offered && toGo.length === filled.length ? SET_WORDS.willSend(toGo.length) : SET_WORDS.partly} where={byAi}
      line={mendable ? correctionLine(set, stage) : undefined} alerts={mendable ? correctionAlerts(set, correction) : undefined}
      // The mail's own card, where the member mends it by hand: always beside the press, so nothing above says it again.
      others={(mail && settled) || mendable ? <>{mail && settled && <OpenCardButton item={mail} />}{mendable && !busy && !pressing && correctable}</> : undefined}
      primary={!offered || !settled || asking ? undefined : mail
        ? <MailSendButton key={`${set.hash}:${mail.draft.id}:${mail.draft.hash}:${earlier ?? ''}`} draft={mail.draft} disabled={!canPress} onSend={() => void press()}
          onEarly={() => setNote({ tone: 'warn', text: SET_WORDS.early })}>{busy ? SET_WORDS.pressing : SET_WORDS.press}</MailSendButton>
        : <Button variant="primary" data-set-press disabled={!canPress} onClick={e => { if (e.detail <= 1) void press() }}>{busy ? SET_WORDS.pressing : SET_WORDS.press}</Button>}
      note={offered && settled && !asking ? `${toGo.length > 1 ? SET_WORDS.inOrder : ''}${mail ? outboundWords(mail.draft).confirm : ''}` || undefined : undefined}
      more={offered || lacking ? otherRecords(set, stage) : undefined}>
      {field}{(offered || lacking) && <CorrectionChanges set={set} stage={stage} nameOf={slot => shortName(set, items, slot)} />}
      <ol className="mt-2 divide-y divide-[color:var(--color-border)]">
        {set.slots.map((s, i) => <li key={s.slot} data-slot={s.slot} className="py-3">
          <SlotItem n={i + 1} slot={s} item={items[s.slot]} tried={last[s.slot]?.state === 'not-sent'} said={offered && settled && saidAbove(set, s.slot, items[s.slot], correction.was)} companyId={companyId} onResolved={reread} onFileRead={(sha256, ready) => setFilesRead(was => withFileRead(was, sha256, ready))} />
          <SlotLine slot={s} last={last[s.slot]} item={items[s.slot]} />
        </li>)}
      </ol>
      {proposals.length > 0 && <Proposals list={proposals} names={names} left={left} busy={busy} onTick={(id, on) => setLeft(() => { const now = new Set(left); if (on) now.delete(id); else now.add(id); return now })} />}
      {wait?.on && toGo.length > 0 && <div className="mt-3 flex flex-wrap items-center gap-2">
        <p data-await-reply className="text-small text-text-muted">{awaitReply ? SET_WORDS.awaitReply(awaitDayLabel(awaitReply.until)) : SET_WORDS.awaitPast(items[toGo[0].slot] !== mail)}</p>
      </div>}
      {set.slots.map(s => { const x = items[s.slot]; return x?.kind === 'mail' && <AfterSentNote key={s.slot} draft={x.draft} /> })}
      <EarlierToSameNote earlier={mail?.draft.earlierToSame} />
      <UnconfirmedList lines={unconfirmed} />
      {toGo.length > 0 && points && <PointsToCheck points={points} />}
      {blocked && toGo.length > 0 && <>
        <Said warn data-set-blocked>{blocked}</Said>
        <div className="mt-2 flex flex-wrap items-center gap-2">{blockedItem && blockedItem !== mail && <OpenCardButton item={blockedItem} />}<RereadButton busy={reading} onRead={reread} /></div>
      </>}
      {adopted && adopted.added > 0 && <Said data-adopted>{SET_WORDS.adopted(adopted.added)}</Said>}
      {adopted && adopted.already > 0 && <Said data-adopted-already>{SET_WORDS.already(adopted.already)}</Said>}
      {/* Still offered by the server's own read after the press: it is there to add by itself, on its own page. */}
      {adopted?.not.map(({ id, text }) => {
        const still = (set.proposals ?? []).some(p => p.id === id)
        return <div key={id}>
          <Said warn data-not-adopted>{text}{still && SET_WORDS.stillProposal}</Said>
          {still && <Button size="sm" className="mt-2" onClick={() => void runCommand('record.open', { recordId: id }).catch(() => {})}>{SET_WORDS.openProposal}</Button>}
        </div>
      })}
      {/* With nothing left to press, what did not go and is closed now has said why on its own line: no card is left to open. */}
      {stopped && (toGo.length > 0 || set.slots.some(s => s.id !== null && s.state !== 'sent')) && <Said warn data-set-stopped>{toGo.length > 0 ? SET_WORDS.stopped : SET_WORDS.stoppedNoMore}</Said>}
      {note && <Said warn={note.tone === 'warn'}>{note.text}</Said>}
      {/* A press out elsewhere (another window, or one that never finished): its time is the server's, read again here. */}
      {pressing && <>
        <Said>{SET_WORDS.inProgress(timeOf(pressing.pressAgainAt))}</Said>
        <div className="mt-2"><RereadButton busy={reading} onRead={reread} /></div>
      </>}
    </InfoCard>
  )
}

/** One line of what the set says beside its press; `warn`: in the attention colour. */
function Said({ warn = false, children, ...data }: { warn?: boolean; children: ReactNode } & { [k: `data-${string}`]: boolean | undefined }) {
  return <p role="status" {...data} className={`mt-3 break-words text-body ${warn ? 'rounded-control bg-warning-bg px-3 py-2 font-medium text-warning-text' : 'text-text-muted'}`}>{children}</p>
}

/** The 案 of the meeting this came from: ticked at first, added as やること by the same one press; an unticked one stays an 案. */
function Proposals({ list, names, left, busy, onTick }: { list: readonly PreparedProposalView[]; names: Record<string, string>; left: ReadonlySet<string>; busy: boolean; onTick: (id: string, on: boolean) => void }) {
  const about = (p: PreparedProposalView) => {
    // A day, or a time of it on the company's clock (`2027-01-08T17:00`); anything else as it is written.
    const day = parseCompanyDay(p.due?.slice(0, 10))
    const time = p.due?.slice(10) ?? ''
    const due = p.due === null ? null : day && /^(T\d{2}:\d{2})?$/.test(time) ? `${companyDayText(day)}${time && ` ${time.slice(1)}`}` : p.due
    const who = p.assignee === null ? null : names[p.assignee] ? `${names[p.assignee]}さん` : SET_WORDS.assigneeUnread
    return [who, due && `${due}まで`].filter(Boolean).join('・')
  }
  return <fieldset data-proposals className="border-t border-[color:var(--color-border)] pt-3">
    <legend className="float-left w-full text-small text-text-muted">{SET_WORDS.proposals}（{SET_WORDS.proposalsLeft}）</legend>
    <ul className="clear-both space-y-1 pt-1">{list.map(p => <li key={p.id}>
      <label className="flex items-baseline gap-2 text-body text-text">
        <input type="checkbox" checked={!left.has(p.id)} disabled={busy} onChange={e => onTick(p.id, e.target.checked)} />
        <span className="min-w-0 break-words">{p.title}{about(p) && <span className="ml-2 text-small text-text-muted">{about(p)}</span>}</span>
      </label>
    </li>)}</ul>
  </fieldset>
}

/** 確かめられなかったこと of a mail still to go (a sent one, a change to an outside system: none). */
function unconfirmedOf(item: Item | undefined): string[] {
  if (item?.kind !== 'mail' || item.draft.state !== 'draft') return []
  const d = item.draft
  return unconfirmedWrittenFirst(d.basis?.unconfirmed ?? [], [d.subject, d.body ?? '', ...(d.attachments ?? []).map(f => f.name)].join('\n'))
}

/** The AI's 確かめる点, just above the press that rests on them. */
function PointsToCheck({ points }: { points: SetPoints }) {
  if (points.state === 'reading') return <p role="status" className="mt-3 text-small text-text-muted">{SET_WORDS.pointsReading}</p>
  if (points.state === 'unread') return <>
    <Said warn data-points-unread>{SET_WORDS.pointsUnread}</Said>
    <div className="mt-2"><RereadButton busy={false} onRead={points.reread} /></div>
  </>
  if (points.text === null) return null
  return <section aria-label={SET_WORDS.points} className="mt-3 rounded-control bg-warning-bg px-3 py-2 text-body">
    <p className="flex items-center gap-1 font-medium text-warning-text"><Warning size={13} weight="bold" aria-hidden className="shrink-0 text-warning-icon" />{SET_WORDS.points}</p>
    <p className="mt-0.5 whitespace-pre-wrap break-words text-text">{points.text}</p>
  </section>
}

/** This set is a correction not over yet (at work, or left halfway). */
function correcting(set: PreparedSetView): boolean {
  return set.correction !== undefined && (set.readiness === 'preparing' || set.readiness === 'stopped')
}

/** What a thing of the set is about: the record a request changes, the mail itself. */
function targetOf(x: Item): string {
  return x.kind === 'mail' ? x.draft.id : x.approval.recordId ?? ''
}

/** Everything the correction changed of it stands under 変わった所 (`allSaid`). A mail with files never: each page is looked at before the press. */
function saidAbove(set: PreparedSetView, slot: string, item: Item | undefined, was: Readonly<Record<string, string>> | undefined): boolean {
  if (!item || !set.correction) return false
  const more = item.kind === 'mail' ? (item.draft.attachments?.length ?? 0) > 0 : item.approval.contentHidden === true
  return allSaid(set.correction.changes.filter(c => c.slot === slot), { target: targetOf(item), more }, was?.[slot])
}

/** Which thing a changed value is of, in a word: the system it is written to, or the mail; numbered as its row is when two share the word. */
function shortName(set: PreparedSetView, items: Record<string, Item>, slot: string): string {
  const word = (s: string) => { const x = items[s]; return !x ? '' : x.kind === 'operation' ? x.approval.systemLabel : x.draft.channel === 'slack' ? 'Slack' : 'メール' }
  const slots = set.slots.map(s => s.slot)
  return slots.filter(s => word(s) === word(slot)).length > 1 ? `${slots.indexOf(slot) + 1}. ${word(slot)}` : word(slot)
}

/** The meeting its requests rest on and its mails are about: only when they name one and the same. */
function meetingOf({ items }: Drawn): string | null {
  const ids = new Set(Object.values(items).map(x => (x.kind === 'mail' ? x.draft.meetingId : x.approval.basis?.meetingId)).filter((id): id is string => !!id))
  return ids.size === 1 ? [...ids][0] : null
}

/** What the correction's consultation is called after. */
function titleOf({ items }: Drawn): string {
  const all = Object.values(items)
  return all.map(x => (x.kind === 'mail' ? x.draft.subject : x.approval.recordTitle)).find(t => t) ?? SET_WORDS.partly
}

/** Something still to go, to wait for, or not known (a set over or broken has none). */
function stillOpen(set: PreparedSetView): boolean {
  return set.slots.some(s => s.state === 'unknown' || (set.readiness === 'ready' && (s.state === 'ready' || s.state === 'waiting')))
}

function RereadButton({ busy, onRead }: { busy: boolean; onRead: () => void }) {
  return <Button disabled={busy} onClick={onRead}>{SET_WORDS.reread}</Button>
}

function SlotItem({ n, slot, item, tried, said, companyId, onResolved, onFileRead }: { n: number; slot: PreparedSlotView; item: Item | undefined; tried: boolean; said: boolean; companyId: string; onResolved: () => void; onFileRead: (sha256: string, ready: boolean) => void }) {
  if (!item) {
    // The last press tried it and it is closed now: what became of it is said below (`SlotLine`), never 「ありません」.
    if (tried && slot.kind === 'operation') return <p className="text-body text-text">{n}. {SET_WORDS.overtaken}</p>
    const text = slot.kind === 'mail' ? SET_WORDS.noMail : SET_WORDS.absent
    return <p data-slot-absent className="text-small text-text-muted">{n}. {text}</p>
  }
  const sent = slot.state === 'sent'
  const [title, about] = item.kind === 'operation' ? [`${item.approval.systemLabel}：${item.approval.operationLabel}`, item.approval.recordTitle]
    : [SET_WORDS.to(whomTitled(item.draft) ?? '元の Slack のスレッド', item.draft.channel === 'slack'), item.draft.subject]
  return (
    // What is still to go stands open, whole, before the press; what went is its one line, and so is one whose every change
    // is said above (`said`).
    // Keyed by what it holds: a row folded by hand whose content changed is a new row, open again.
    <details key={slot.hash ?? slot.slot} className="group/slot" open={!sent && !said}>
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-2 rounded-small text-body text-text [&::-webkit-details-marker]:hidden">
        <CaretRight size={12} aria-hidden className="shrink-0 self-center text-text-subtle transition-transform group-open/slot:rotate-90" />
        <span className="font-strong">{n}. {title}</span>
        {about && <span className="min-w-0 break-words">{about}</span>}
        {sent && <span role="status" data-slot-state="sent" className="ml-auto flex items-center gap-1 text-small text-success-text"><CheckCircle size={14} weight="fill" aria-hidden />{SET_WORDS.sent}</span>}
      </summary>
      {item.kind === 'operation' ? <>
        <ChangeSection view={item.approval} unfolded />
        {/* What the change rests on, as the request's own card shows it (根拠・前例・似ているお願い), folded. */}
        <BasisFolds view={item.approval} names={item.names} corrected={slot.corrected} openShort />
      </>
        // Keyed by what is drawn: a newer version or text is a new card (MailDraftCard keeps its own copy of the draft).
        : <MailDraftCard key={`${item.draft.id}:${item.draft.version}:${item.draft.hash}:${slot.slot}`} card={{ id: `set-${item.draft.id}`, companyId, conversationId: null, draft: item.draft, byAi: true, at: item.draft.updatedAt }} justRead inSet row onResolved={onResolved} onFileRead={onFileRead} />}
    </details>
  )
}

/**
 * The slot's state as the server said it; nothing for one still to go — unless the last press tried it and it did not go
 * (read back as ready again): then why, in the refusal's own words, and where to put it right.
 */
function SlotLine({ slot, last, item }: { slot: PreparedSlotView; last: PressSlotResult | undefined; item: Item | undefined }) {
  // The last press said it did not go; read back as ready again, or as 分からない (a used request whose write is not
  // found), what that press was told still stands.
  // So too when the request was closed by it (its slot is empty now).
  const s = last?.state === 'not-sent' && (slot.state === 'ready' || slot.state === 'unknown' || (slot.state === 'absent' && slot.kind === 'operation')) ? 'not-sent' : slot.state
  if (s === 'not-sent' && last?.overtaken) return <OvertakenLine what={last.overtaken} />
  if (s === 'ready' || s === 'sent') return null
  const text = s === 'not-sent' ? SET_WORDS.notSent : s === 'unknown' ? SET_WORDS.unknown
    : s === 'waiting' ? (slot.kind === 'mail' ? SET_WORDS.waitingAfter : SET_WORDS.waiting) : s === 'held' ? SET_WORDS.held : null
  if (text === null) return null
  const why = s === 'not-sent' && last?.state === 'not-sent' ? last.error ?? null : null
  const line = <p role="status" data-slot-state={s} data-code={last?.code ?? undefined} className={`mt-2 text-body ${s === 'waiting' || s === 'held' ? 'text-text-muted' : 'rounded-control bg-warning-bg px-3 py-2 font-medium text-warning-text'}`}>
    {why ? `${text}：${why}` : text}
  </p>
  // What did not go is settled on its own card: the way there is beside what it says.
  return s === 'not-sent' && item ? <div className="flex flex-wrap items-center gap-2">{line}{settledInSlackSettings(last?.code) && <OpenSlackSettings />}<OpenCardButton item={item} /></div> : line
}

/** A change overtaken since it was prepared: one line, calm when nothing of it is left to do; each field behind ［くわしく］. */
function OvertakenLine({ what }: { what: PressOvertaken }) {
  const over = what.left.length === 0
  const lines = [[what.mine, SET_WORDS.isMine], [what.same, SET_WORDS.isSame], [what.left, SET_WORDS.isLeft]] as const
  return <div data-slot-state="not-sent" data-overtaken={over ? 'over' : 'left'} className={`mt-2 text-body ${over ? 'text-text-muted' : 'rounded-control bg-warning-bg px-3 py-2 font-medium text-warning-text'}`}>
    <p role="status">{over ? (what.mine.length > 0 ? SET_WORDS.keptMine : SET_WORDS.keptSame) : SET_WORDS.leftOver(what.left)}</p>
    <details className="mt-1 text-small font-normal">
      <summary className="cursor-pointer select-none">くわしく</summary>
      {lines.map(([labels, say]) => labels.length > 0 && <p key={say('')} className="mt-1 break-words">{say(labels.join('・'))}</p>)}
    </details>
  </div>
}

/** Opens the item's own card (`card.open`): every press there is that card's own (fill, send, 同じ／別, approve). */
function OpenCardButton({ item }: { item: Item }) {
  const label = item.kind === 'operation' ? SET_WORDS.openApproval : item.draft.channel === 'slack' ? SET_WORDS.openChat : SET_WORDS.openMail
  const open = () => void runCommand('card.open', item.kind === 'operation' ? { kind: 'approval', id: item.approval.id } : { kind: 'mail', id: item.draft.id })
  return <Button data-open-card onClick={open}>{label}</Button>
}
