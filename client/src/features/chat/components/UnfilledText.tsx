import type { ReactNode } from 'react'
import { Warning } from '@phosphor-icons/react'
import { unfilledMarks } from '../../../../../shared/core/unfilled-marks'
import { MAIL_WORDS } from '../../../../shared/outbound-mail'

/**
 * A draft's text with each 「（要確認：…）」 (shared/core/unfilled-marks.ts) drawn as a box where it stands: what is
 * typed takes the mark's place. Without `onFill` (nobody edits it here) the mark is only coloured.
 */
export function UnfilledText({ text, values, onFill, disabled }: {
  text: string; values: readonly string[]; onFill?: (values: string[]) => void; disabled: boolean
}) {
  const marks = unfilledMarks(text)
  if (marks.length === 0) return <>{text}</>
  const parts: ReactNode[] = []
  let at = 0
  marks.forEach((m, i) => {
    const value = values[i] ?? ''
    parts.push(text.slice(at, m.start))
    parts.push(onFill
      ? <input key={m.start} data-unfilled aria-label={MAIL_WORDS.unfilledBox(m.what)} placeholder={MAIL_WORDS.unfilledPlaceholder(m.what)} value={value} disabled={disabled}
        size={Math.min(40, Math.max(10, [...(value || MAIL_WORDS.unfilledPlaceholder(m.what))].length * 2))}
        onChange={e => onFill(marks.map((_, n) => (n === i ? e.target.value : values[n] ?? '')))}
        className={`mx-0.5 max-w-full rounded-small border px-1 text-text placeholder:text-warning-text ${value.trim() ? 'border-border-control bg-bg' : 'border-warning-border bg-warning-bg'}`} />
      : <mark key={m.start} className="rounded-small bg-warning-bg text-warning-text">{text.slice(m.start, m.end)}</mark>)
    at = m.end
  })
  parts.push(text.slice(at))
  return <>{parts}</>
}

/** How many places are left to fill in, and which: said beside the text, as a long one scrolls. */
export function UnfilledNote({ left, reply }: { left: ReadonlyArray<{ what: string; box: boolean }>; reply: boolean }) {
  if (left.length === 0) return null
  return (
    <p data-unfilled-note className="mt-1 flex items-start gap-1 text-small text-warning-text">
      <Warning size={13} weight="bold" aria-hidden className="mt-0.5 shrink-0 text-warning-icon" />{MAIL_WORDS.unfilledNote(left.map(m => m.what), reply ? 'reply' : left.every(m => m.box) ? 'boxes' : 'edit')}
    </p>
  )
}
