import { useRef, useState, type ReactNode } from 'react'
import { CaretDown, CaretRight } from '@phosphor-icons/react'
import { Button, StatusBadge, type StatusBadgeVariant } from '../../../shared/ui/primitives'
import { TOMARI_ASKED_WORDS as W, TOMARI_SINCE_WORDS, type TomariAskedRow, type TomariSinceLine } from '../../../../shared/tomari-asked'
import type { TomariRequestState } from '../../../../shared/tomari-requests'

/** Each state's badge (stopped by a failure red, the member's turn amber, the AI at work violet; design-system "止まっている"). */
const BADGE: Readonly<Record<TomariRequestState, StatusBadgeVariant>> = {
  stopped: 'failed', yourTurn: 'warning', working: 'ai', waiting: 'neutral', result: 'info', done: 'success', unknown: 'readonly',
}

interface Props {
  shown: TomariAskedRow[]
  more: TomariAskedRow[]
  /** What is over (済みました of the last day): folded apart, never among what is not. */
  over: TomariAskedRow[]
  /** ［開く］／［見る］ on a row that has something to open (a consultation, とまり's at its card). */
  onOpen: (row: TomariAskedRow) => void
  /** ［確認した］ / ［片づける］ on a row: it leaves the list. */
  onClear: (requestId: string) => void
  /** ① The member's own words to the row's consultation: the line to show after (the words of the outcome). */
  onAnswer: (requestId: string, words: string) => Promise<{ text: string; ok: boolean }>
  /** Under a row: what its handed consultation made (stage 2b) and the cards it shows (stage 2c), or nothing. */
  rowExtra?: (requestId: string) => ReactNode
  /** Under a group's row: what its finishing waits for (stage 2a), or nothing. */
  groupExtra?: (groupId: string) => ReactNode
}

/**
 * 「頼んだこと」 (とまり design §2-3, §3-3): what the member asked とまり for and is not over yet, in fixed words — three
 * rows, the rest folded. ① A row whose consultation asks something quotes it; one waiting for the member's check takes the
 * answer in place — the member's words go to that consultation's next turn as they are. A question card in the middle of
 * a turn, permissions and sending are answered in the consultation (［開く］).
 */
export function TomariAskedPanel({ shown, more, over, onOpen, onClear, onAnswer, rowExtra, groupExtra }: Props) {
  const [folded, setFolded] = useState(true)
  const [overFolded, setOverFolded] = useState(true)
  const [answering, setAnswering] = useState<string | null>(null)
  const [said, setSaid] = useState<{ id: string; text: string; ok: boolean } | null>(null)
  const open = (r: TomariAskedRow) => {
    if (!r.open) return
    // Nothing to open any more: said plainly, never an empty consultation.
    if (r.open.kind === 'gone') { setSaid({ id: r.id, text: W.gone, ok: false }); return }
    setSaid(null)
    onOpen(r)
  }
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set())

  const row = (r: TomariAskedRow): ReactNode => r.group ? (
    <li key={r.id} data-asked-group={r.group.id} data-asked-row={r.state}>
      <button type="button" aria-expanded={openGroups.has(r.group.id)}
        onClick={() => setOpenGroups(g => { const next = new Set(g); if (!next.delete(r.group!.id)) next.add(r.group!.id); return next })}
        className="flex w-full min-w-0 items-center gap-2 rounded-control px-2 py-1.5 text-left hover:bg-surface-sunken">
        <StatusBadge variant={BADGE[r.state]}>{r.stateWords}</StatusBadge>
        <span className="min-w-0 flex-1 truncate text-small text-text">
          <span data-asked-name>{r.name}</span>
          <span data-asked-detail className="text-text-muted">（{r.detail}）</span>
        </span>
        {openGroups.has(r.group.id) ? <CaretDown size={12} aria-hidden /> : <CaretRight size={12} aria-hidden />}
      </button>
      {(() => { const extra = groupExtra?.(r.group.id); return extra ? <div className="px-2">{extra}</div> : null })()}
      {openGroups.has(r.group.id) && <ul className="ml-3">{r.group.members.map(row)}</ul>}
    </li>
  ) : (
    <li key={r.id} data-asked-row={r.state}>
      <div className="flex w-full min-w-0 items-center gap-1 rounded-control hover:bg-surface-sunken">
        <button type="button" disabled={!r.open} onClick={() => open(r)}
          className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left disabled:cursor-default">
          <StatusBadge variant={BADGE[r.state]}>{r.stateWords}</StatusBadge>
          <span className="min-w-0 flex-1 truncate text-small text-text">
            <span data-asked-name>{r.name}</span>
            {r.detail && <span data-asked-detail className={r.still ? 'text-warning-text' : 'text-text-muted'}>（{r.detail}）</span>}
          </span>
          {r.waited && <span data-asked-waited className="shrink-0 text-caption font-normal text-text-subtle">{r.waited}</span>}
          {r.open && !r.answerable && <span className="shrink-0 text-small text-link">［{r.openWord}］</span>}
        </button>
        {r.clearable && (
          <button type="button" data-asked-clear aria-label={(r.state === 'done' ? W.clearLabel : W.putAwayLabel)(r.name)} onClick={() => onClear(r.id)}
            className="mr-1 shrink-0 rounded-control px-1.5 py-0.5 text-small text-link hover:bg-surface-raised">［{r.state === 'done' ? W.clear : W.putAway}］</button>
        )}
        {r.answerable && (
          <button type="button" data-asked-answer aria-expanded={answering === r.id}
            onClick={() => { setAnswering(answering === r.id ? null : r.id); setSaid(null) }}
            className="mr-1 shrink-0 rounded-control px-1.5 py-0.5 text-small text-link hover:bg-surface-raised">［{W.answer}］</button>
        )}
      </div>
      {r.question && !r.answerable && (
        <p data-asked-asks className="mb-1 ml-2 truncate text-caption font-normal text-text-muted">{W.question(r.name)}<span data-asked-question>{r.question}</span></p>
      )}
      {r.answerable && answering === r.id && (
        <TomariAnswerBox row={r} onAnswer={onAnswer} className="mb-1.5 ml-2 mr-1"
          onDone={outcome => { setSaid({ id: r.id, ...outcome }); if (outcome.ok) setAnswering(null) }} />
      )}
      {said?.id === r.id && <p role={said.ok ? 'status' : 'alert'} className={`ml-2 text-caption font-normal ${said.ok ? 'text-text-muted' : 'text-danger-text'}`}>{said.text}</p>}
      {rowExtra?.(r.id)}
    </li>
  )

  return (
    <section aria-label={W.heading} data-tomari-asked className="px-3 pb-1.5">
      <h3 className="flex items-center gap-2 pb-0.5 text-caption font-strong text-text-muted">{W.heading}<span className="font-normal text-text-subtle">{W.lead}</span></h3>
      {shown.length === 0 ? <p className="px-2 py-1 text-small text-text-subtle">{W.empty}</p> : <ul>{shown.map(row)}</ul>}
      {more.length > 0 && <>
        <button type="button" onClick={() => setFolded(f => !f)} aria-expanded={!folded} className="inline-flex items-center gap-1 px-2 text-small text-link hover:text-link-hover">
          {folded ? <><CaretRight size={12} aria-hidden />{W.more(more.length)}</> : <><CaretDown size={12} aria-hidden />{W.fold}</>}
        </button>
        {!folded && <ul>{more.map(row)}</ul>}
      </>}
      {over.length > 0 && <div data-asked-over>
        <button type="button" onClick={() => setOverFolded(f => !f)} aria-expanded={!overFolded} className="inline-flex items-center gap-1 px-2 text-small text-text-muted hover:text-text">
          {overFolded ? <CaretRight size={12} aria-hidden /> : <CaretDown size={12} aria-hidden />}{W.over(over.length)}
        </button>
        {!overFolded && <ul>{over.map(row)}</ul>}
      </div>}
    </section>
  )
}

/**
 * ① The answer box (the row's ［答える］, and the same under とまり's line that says the consultation asks): the member's words
 * go as they are to that consultation's next turn (`tomari:answer`). `onDone` gets the outcome's words.
 */
export function TomariAnswerBox({ row, onAnswer, onDone, className = '' }: {
  row: Pick<TomariAskedRow, 'id' | 'name' | 'question'>
  onAnswer: Props['onAnswer']
  onDone: (outcome: { text: string; ok: boolean }) => void
  className?: string
}) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const composing = useRef(false)
  const send = async () => {
    const words = draft.trim()
    if (!words || busy) return
    setBusy(true)
    try {
      const outcome = await onAnswer(row.id, words)
      if (outcome.ok) setDraft('')
      onDone(outcome)
    } finally { setBusy(false) }
  }
  return (
    <div data-asked-answer-box className={`rounded-control border border-[color:var(--color-border)] bg-surface-raised p-2 ${className}`}>
      <p className="mb-1 text-small text-text">{W.question(row.name)}<span data-asked-question>{row.question}</span></p>
      <div className="flex items-end gap-1.5">
        <textarea aria-label={W.answer} autoFocus rows={2} value={draft} placeholder={W.answerPlaceholder}
          onChange={e => setDraft(e.target.value)}
          onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
          onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !composing.current && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }}
          className="min-w-0 flex-1 resize-none rounded-control border border-border-control bg-bg px-2 py-1 text-small text-text outline-none focus:border-focus-border" />
        <Button size="sm" variant="primary" disabled={!draft.trim() || busy} onClick={() => void send()}>{W.answerSend}</Button>
      </div>
      <p className="mt-1 text-caption font-normal text-text-subtle">{W.answerNote}</p>
    </div>
  )
}

/** ④ 「昨日から」: lines the app made from the records in one fixed template (no AI wrote them); ［閉じる］ puts them away. */
export function TomariSinceLines({ closedAt, lines, onClose }: { closedAt: number; lines: TomariSinceLine[]; onClose: () => void }) {
  if (!lines.length) return null
  return (
    <div data-tomari-since className="mx-3 mb-1.5 rounded-control border border-[color:var(--color-border)] bg-surface-raised px-2.5 py-1.5 text-small">
      <div className="mb-0.5 flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-caption font-strong text-text-muted">{TOMARI_SINCE_WORDS.heading(closedAt)}</p>
        <button type="button" onClick={onClose} className="shrink-0 text-caption font-normal text-link hover:text-link-hover">{TOMARI_SINCE_WORDS.close}</button>
      </div>
      <ul className="space-y-0.5">{lines.map(l => <li key={l.kind} data-since-line={l.kind} className="truncate text-text">{TOMARI_SINCE_WORDS.line(l)}</li>)}</ul>
    </div>
  )
}
