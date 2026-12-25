import { useId, useState } from 'react'
import type { PreparedSetView } from '../../../../../shared/types/prepared-press'
import { CORRECTION_WORDS_MAX } from '../../../../shared/ai-turn-steps/correction'
import { changeRows } from '../correctionChanges'
import { CORRECTION_WORDS, type CorrectionStage } from '../correctionStage'
import type { Correction } from '../hooks/useCorrection'
import { Change, Facts } from '../../../shared/ui/InfoCard'
import { Button } from '../../../shared/ui/primitives'

/** ［AI に直してもらう］ of a prepared set, as the parts its card puts in place (InfoCard): buttons, the field, what changed. */

/** Beside the card's main button. */
export function CorrectionButtons({ correction, open, onOpen }: { correction: Correction; open: boolean; onOpen: () => void }) {
  const { stage, stop, stopping } = correction
  if (stage.of === null) return null
  // Never beside the field's own ［やめる］: two buttons of nearly one name.
  const stoppable = stage.name !== 'none' && !open
  return (
    <>
      {(stage.name === 'none' || stage.name === 'halted') && !open && (
        <Button variant="secondary" onClick={onOpen}>{stage.name === 'halted' ? CORRECTION_WORDS.goOn : CORRECTION_WORDS.open}</Button>
      )}
      {stoppable && <Button variant="secondary" disabled={stopping} onClick={stop}>{stopping ? CORRECTION_WORDS.stopping : CORRECTION_WORDS.stop}</Button>}
    </>
  )
}

/** Where the member writes what to correct, in place of the card's main button (［頼む］ is the one blue button then); what they wrote before is still there when it did not end. */
export function CorrectionField({ correction, left, onClose, onAsked }: { correction: Correction; left: ReadonlySet<string>; onClose: () => void; onAsked?: () => void }) {
  const { stage, ask } = correction
  const [words, setWords] = useState(stage.words)
  const id = useId()
  const ready = words.trim() !== ''
  const send = () => { if (ready) { ask(words, [...left]); onAsked?.(); onClose() } }
  return (
    <div className="mt-3">
      <label htmlFor={id} className="text-body font-medium text-text">{CORRECTION_WORDS.field}</label>
      <textarea
        id={id} autoFocus rows={3} maxLength={CORRECTION_WORDS_MAX} value={words} onChange={e => setWords(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }}
        className="mt-1 block w-full resize-y rounded-control border border-[color:var(--color-border)] bg-surface px-3 py-2 text-body text-text"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={!ready} onClick={send}>{CORRECTION_WORDS.ask}</Button>
        <Button variant="secondary" onClick={onClose}>{CORRECTION_WORDS.close}</Button>
        {stage.name === 'none' && <span className="min-w-0 text-small text-text-muted">{CORRECTION_WORDS.before}</span>}
      </div>
    </div>
  )
}

/** 前 → 後 of everything the correction changed, and the other records it wrote. Nothing while it is not over. */
export function CorrectionChanges({ set, stage }: { set: PreparedSetView; stage: CorrectionStage }) {
  const c = stage.name === 'none' ? set.correction : undefined
  if (!c) return null
  const rows = changeRows(c.changes).map(r => ({ label: r.label, value: <Change before={r.before ?? '（なし）'} after={r.after ?? '（なし）'} /> }))
  return (
    <>
      {rows.length > 0 && (
        <>
          <p className="mt-3 text-small font-medium text-text-muted">変わった所</p>
          <Facts label="変わった所" values={rows} />
        </>
      )}
      {c.others.length > 0 && <p className="mt-2 break-words text-body text-text">ほかに変えた記録：{c.others.map(o => o.title ?? '（あなたには見えない記録）').join('、')}</p>}
    </>
  )
}
