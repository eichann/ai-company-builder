import { memo, useId, useState } from 'react'
import { ArrowsOut } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { InfoCard, type InfoCardState } from '../../../shared/ui/InfoCard'
import { STATE_BOX, type StateBoxTone } from '../../../shared/ui/stateStyles'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { nameOf, outcomeByText, stateLine, type ApprovalCardRef } from '../../../../shared/approvals'
import type { ApprovalView } from '../../../../../shared/types/approvals'
import { approveApproval, getApproval, placeAskedSkill, sameAsApproval, sendBackApproval, withdrawApproval, type ApprovalOutbound, type SkillPlaceOutbound } from '../api'
import { useAppStore } from '../../../stores/appStore'
import { SKILL_PLACED } from '../../../../shared/skill-asks'
import { putApproval } from '../approvalStore'
import { PRESSED_REASON } from '../../../../../shared/core/prepared-press'
import { answerHint, approvable, askForReasonText, changeAlerts, dayText, endedAstray, hasDetails, pressFinished, startingReason, type ApprovalPress } from '../approvalCard'
import { useApproval } from '../hooks/useApproval'
import { useUnknownResult } from '../hooks/useUnknownResult'
import { unknownMessage, type PressOutcome, type UnknownWords } from '../unknownResult'
import { ApprovalDetails, ChangeSection, DuplicateCheck, JoinSection } from './ApprovalCardParts'
import { SkillShareContent } from './ApprovalSkillParts'
import { OkWaiverAsk } from './OkWaiverParts'
import { OkWaiversDialog } from './OkWaiversDialog'
import type { OkWaiverAskView } from '../../../../../shared/types/ok-waivers'

/** What the card says when a press's answer did not come (it never says 「開き直すと分かります」). */
const PRESS_WORDS: Record<ApprovalPress, UnknownWords> = {
  approve: { whether: '承認できたかどうか', notDone: '承認はまだ届いていません' },
  'send-back': { whether: '差し戻せたかどうか', notDone: '差し戻しはまだ届いていません' },
  withdraw: { whether: '取り下げられたかどうか', notDone: '取り下げはまだ届いていません' },
  'same-as': { whether: '「同じ」と伝えられたかどうか', notDone: '「同じ」はまだ届いていません' },
}

// Awaiting approval has its own mark (owner decision 2026-11-21); amber otherwise means a warning only.
const CARD_STATE: Record<ApprovalView['state'], InfoCardState> = {
  pending: 'awaiting', approved: 'done', sent_back: 'attention', stale: 'attention', withdrawn: 'plain', failed: 'failed',
}

/** After 「同じ」: what happened to the meeting. */
const MEETING_TEXT = { linked: '会議もこの記録につなぎました。', 'not-linked': '会議はつなげませんでした（会議の担当の人か管理者がつなげます）。', 'not-asked': '' } as const

interface Props {
  card: ApprovalCardRef
  outbound?: ApprovalOutbound
  /** 「承認して置く」's port (preview pages hand a fake; else window.electronAPI). */
  skillPlace?: SkillPlaceOutbound
  /**
   * A press here finished the request (approved, sent back, withdrawn, 「同じ」 — the server's answer says so; a write that
   * failed or went stale stays on the card): where the card is worked through a list (the inbox), the next one.
   */
  onDone?: () => void
  /** ［大きく開く（タブ）］: the same request as a tab in the middle (a consultation's card; absent where it already is one). */
  onOpenLarge?: () => void
}

/**
 * An approval request (承認のお願い; client/shared/approvals.ts), drawn by the app — never by a plugin or the AI's text.
 * It reads the request with the member's session each time it is shown; 「承認する」 sends the reason and the hash of the
 * content shown here, and the server acts only when that is still the content it holds. Laid out to decide (owner
 * decision 2026-11-28, 12番 案A; the card's form 2026-12-25, `InfoCard`): why the OK is needed → ① what changes, large →
 * ② the duplicate check (a create) → ③ the reason → ④ the buttons, in a bar that stays at the bottom of the view while the
 * card is on screen → the basis, the precedents and the values before of the lesser changes behind ［くわしく］.
 */
export const ApprovalCard = memo(function ApprovalCard({ card, outbound, skillPlace, onDone, onOpenLarge }: Props) {
  const { key, view, names, error: loadError } = useApproval(card.companyId, card.approvalId, outbound)
  // The card is memoised by its id: the latest callbacks are read when a press ends.
  const callbacks = useLatestRef({ onDone, onOpenLarge })
  const [message, setMessage] = useState<{ tone: StateBoxTone; text: string } | null>(null)
  // null until the approver edits it: the AI's draft is shown first.
  const [edited, setEdited] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // 「OK を省く」: the question the approve's answer carried, and the list opened from it.
  const [waiverAsk, setWaiverAsk] = useState<OkWaiverAskView | null>(null)
  const [waiverList, setWaiverList] = useState(false)
  // 「別の…として作る」 holds for the content it was chosen on: new content (another hash) asks again.
  const [distinctFor, setDistinctFor] = useState<string | null>(null)
  const [linkMeeting, setLinkMeeting] = useState(true)
  // 「承認して置く」 approved but could not place: placing again is offered (main skips the approval already given).
  const rootPath = useAppStore(s => (s.currentCompany?.id === card.companyId ? s.currentCompany.rootPath : null)) ?? null
  const hintId = useId()
  // A press whose answer never came: no press is offered until a read says what happened (never sent twice).
  // (Kept per request, not per card: a card shown again or a second card of it offers no press either.)
  const unknown = useUnknownResult<{ kind: ApprovalPress; before: ApprovalView['state'] }>(key)
  const reason = edited ?? (view ? startingReason(view) : '')
  const locked = busy || unknown.unsure !== null

  /** One read of the request: whether the press moved it from `before` (null: it could not be read). */
  const readAfter = (before: ApprovalView['state']) => async (): Promise<PressOutcome | null> => {
    const r = await (outbound ? getApproval(card.companyId, card.approvalId, outbound) : getApproval(card.companyId, card.approvalId))
    if (!r.success || !r.approval) return null
    putApproval(key, r)
    return r.approval.state !== before ? 'done' : 'not-done'
  }
  /** After an unknown answer: read again by itself; done → the state line says what happened, not done → press again. */
  const settle = async (kind: ApprovalPress, before: ApprovalView['state'], how: 'start' | 'checkNow') => {
    setMessage(null)
    const outcome = await unknown[how]({ kind, before }, readAfter(before))
    if (outcome === 'not-done') setMessage({ tone: 'info', text: unknownMessage(PRESS_WORDS[kind], 'not-done') })
  }
  const unsureBox = unknown.unsure && (
    <div role="alert" className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX.info}`}>
      {unknownMessage(PRESS_WORDS[unknown.unsure.press.kind], unknown.unsure.checking ? 'checking' : 'unreadable')}
      {/* Only a read: 「結果を確かめる」 never sends the press again. */}
      {!unknown.unsure.checking && <Button size="sm" className="ml-2 mt-1" onClick={() => void settle(unknown.unsure!.press.kind, unknown.unsure!.press.before, 'checkNow')}>結果を確かめる</Button>}
    </div>
  )

  /** 「これと同じ…です（作らない）」: nothing is made; the request ends (and the meeting may belong to that record). */
  const sameAs = async (recordId: string) => {
    if (!view || locked) return
    setBusy(true)
    setMessage(null)
    try {
      const withMeeting = linkMeeting && view.basis.meetingId !== null
      const r = await (outbound ? sameAsApproval(card.companyId, view.id, recordId, withMeeting, outbound) : sameAsApproval(card.companyId, view.id, recordId, withMeeting))
      putApproval(key, r)
      if (r.success) {
        setMessage({ tone: 'ok', text: `作りませんでした。${MEETING_TEXT[r.meeting ?? 'not-asked']}` })
        if (pressFinished('same-as', r.approval.state)) callbacks.current.onDone?.()
      } else if (r.offline) void settle('same-as', view.state, 'start')
      else setMessage({ tone: 'error', text: r.error })
    } finally {
      setBusy(false)
    }
  }

  // `shown` is the view this render draws: 「承認する」 sends its hash, never one read at another time.
  const act = async (kind: 'approve' | 'send-back' | 'withdraw', shown: ApprovalView) => {
    if (locked) return
    setBusy(true)
    setMessage(null)
    try {
      const r = kind === 'approve'
        ? await (outbound ? approveApproval(card.companyId, shown.id, shown.hash, reason, shown.join?.digest ?? null, outbound) : approveApproval(card.companyId, shown.id, shown.hash, reason, shown.join?.digest ?? null))
        : kind === 'send-back'
          ? await (outbound ? sendBackApproval(card.companyId, shown.id, reason, outbound) : sendBackApproval(card.companyId, shown.id, reason))
          : await (outbound ? withdrawApproval(card.companyId, shown.id, outbound) : withdrawApproval(card.companyId, shown.id))
      putApproval(key, r)
      // Right after a rule's OK, the card may ask about skipping it from now on: the next one waits for the answer.
      if (r.success && r.okWaiver) setWaiverAsk(r.okWaiver)
      else if (r.success) { if (pressFinished(kind, r.approval.state)) callbacks.current.onDone?.() }
      else if (r.offline) void settle(kind, shown.state, 'start')
      else {
        setMessage({ tone: 'error', text: r.error })
        // The content changed (or the state moved): show what the server holds now.
        if (!r.approval && (r.code === 'CONTENT_CHANGED' || r.code === 'NOT_PENDING')) {
          putApproval(key, await (outbound ? getApproval(card.companyId, shown.id, outbound) : getApproval(card.companyId, shown.id)))
        }
      }
    } finally {
      setBusy(false)
    }
  }

  /** 「承認して置く」: main checks the files against the hash shown, approves, places them; the next sync shares them. */
  const placeSkill = async (shown: ApprovalView) => {
    if (locked) return
    if (!rootPath) { setMessage({ tone: 'error', text: 'この会社のフォルダを開いてから、もう一度押してください。' }); return }
    setBusy(true)
    setMessage(null)
    try {
      const r = await (skillPlace ? placeAskedSkill(rootPath, shown.id, shown.hash, reason, skillPlace) : placeAskedSkill(rootPath, shown.id, shown.hash, reason))
      // Whether it may be placed again is the server's (`skill.viewerMayPlace`, read below): also after reopening.
      setMessage(r.success ? { tone: 'ok', text: SKILL_PLACED } : { tone: 'error', text: r.error })
      putApproval(key, await (outbound ? getApproval(card.companyId, shown.id, outbound) : getApproval(card.companyId, shown.id)))
      if (r.success) callbacks.current.onDone?.()
    } finally {
      setBusy(false)
    }
  }

  if (!view) {
    return (
      <div role="group" aria-label="承認のお願い" className={`my-2 rounded-card border p-3 text-small text-text-muted ${STATE_BOX.plain}`}>
        {loadError ?? '承認のお願いを読み込んでいます…'}
      </div>
    )
  }

  const pending = view.state === 'pending'
  const astray = endedAstray(view.state)
  const canAnswer = pending && view.viewerMayApprove
  const canWithdraw = view.viewerIsRequester && (pending || view.state === 'sent_back')
  const similarItems = view.similar?.items ?? []
  const distinct = distinctFor === view.hash
  // Before approving a new record with similar ones listed, the person says which it is.
  const mustChoose = canAnswer && similarItems.length > 0 && !distinct
  const answering = canAnswer && !unknown.unsure
  const reasonEmpty = reason.trim() === ''
  const askReason = askForReasonText(view)
  // The word it starts with when no reason is shown approves; a send-back says why in the approver's own words.
  const ownWords = !reasonEmpty && reason !== PRESSED_REASON
  const hint = answering ? answerHint({ mustChoose, reasonEmpty, rulesChanged: !approvable(view) }) : null
  const skillView = view.skill ? { ...view, skill: view.skill } : null
  const press = skillView
    ? <Button variant="primary" aria-describedby={hint ? hintId : undefined} disabled={busy || reasonEmpty} onClick={() => void placeSkill(view)}>{busy ? '置いています…' : '承認して置く'}</Button>
    : <Button variant="primary" aria-describedby={hint ? hintId : undefined} disabled={busy || reasonEmpty || mustChoose || !approvable(view)} onClick={() => void act('approve', view)}>{busy ? '承認しています…' : '承認する'}</Button>
  const placeAgain = skillView?.skill.viewerMayPlace && !unknown.unsure
  return (
    <InfoCard label="承認のお願い" data={{ 'data-state': view.state }} state={CARD_STATE[view.state]}
      title={skillView ? `Skill をみんなで使うお願い：${skillView.skill.name}` : `承認のお願い：${view.operationLabel}`}
      where={<span className="flex flex-wrap items-center gap-1">
        {nameOf(names, view.requestedBy)}さんから{view.requestedByAi && '（AI の案）'}
        {onOpenLarge && <Button size="sm" variant="ghost" title="真ん中のタブで大きく開きます" onClick={() => callbacks.current.onOpenLarge?.()}>
          <ArrowsOut size={12} aria-hidden />大きく開く（タブ）
        </Button>}
      </span>}
      line={<>{view.recordTitle && <span className="mr-2 text-text">{view.recordTitle}</span>}{!astray && stateLine(view, names)}{!pending && view.state !== 'sent_back' && view.outcome && <span className="ml-2 text-small text-text-subtle">{outcomeByText(view.outcome, names)}・{dayText(view.outcome.at)}</span>}</>}
      alerts={astray ? [stateLine(view, names), ...changeAlerts(view)] : changeAlerts(view)}
      primary={answering ? press : placeAgain ? <Button variant="primary" disabled={locked} onClick={() => void placeSkill(view)}>もう一度置く</Button> : undefined}
      others={answering
        ? <Button aria-describedby={hint ? hintId : undefined} disabled={busy || !ownWords} onClick={() => void act('send-back', view)}>{skillView ? '断る' : '差し戻す'}</Button>
        : canWithdraw && !canAnswer ? <Button disabled={locked} onClick={() => void act('withdraw', view)}>取り下げる</Button> : undefined}
      note={hint ? <span id={hintId}>{hint}</span> : undefined}
      actionsStay={answering}
      more={skillView || !hasDetails(view) ? undefined : <ApprovalDetails view={view} names={names} />}>
      {skillView ? <SkillShareContent view={skillView} /> : <>
        <ChangeSection view={view} />
        {view.join && <JoinSection join={view.join} pending={pending} />}
      </>}
      {view.similar && <DuplicateCheck view={view} names={names} chosen={distinct} actable={(canAnswer || canWithdraw) && !unknown.unsure} locked={locked}
        linkMeeting={linkMeeting} onLinkMeeting={setLinkMeeting} onSame={id => void sameAs(id)}
        onDistinct={() => setDistinctFor(view.hash)} onChooseAgain={() => setDistinctFor(null)} />}
      {askReason && <p className="mt-2 text-small text-text-muted">{askReason}</p>}
      {!canAnswer && view.proposedReason && <p className="mt-2 text-small text-text-muted">{view.requestedByAi ? 'AI のまとめ（参考）' : 'お願いした人のまとめ'}：{view.proposedReason}</p>}
      {message && <div role="alert" className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX[message.tone]}`}>{message.text}</div>}
      {waiverAsk && <OkWaiverAsk companyId={card.companyId} ask={waiverAsk} onAnswered={what => { if (what === 'declined') callbacks.current.onDone?.() }} onOpenList={() => setWaiverList(true)} />}
      {waiverList && <OkWaiversDialog companyId={card.companyId} onClose={() => setWaiverList(false)} />}
      {unsureBox}
      {answering && <label className="mt-3 block text-small text-text-muted">
        {skillView ? '理由（断るときは、お願いした人に届きます）' : view.reasonHidden && !view.proposedReason ? '理由（差し戻す時は、書き換えてください）' : '理由'}
        {view.proposedReason && edited === null && <span className="ml-1">{view.requestedByAi ? '（AI の下書き。直せます）' : '（お願いした人の下書き。直せます）'}</span>}
        <textarea value={reason} onChange={e => setEdited(e.target.value)} rows={2} maxLength={2000}
          className="mt-1 w-full rounded-control border border-border-control bg-bg p-2 text-body text-text focus:border-focus-border focus:outline-none" />
      </label>}
    </InfoCard>
  )
}, (prev, next) => prev.card.id === next.card.id && !prev.onOpenLarge === !next.onOpenLarge)
