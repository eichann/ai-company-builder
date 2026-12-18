import { Info } from '@phosphor-icons/react'

/**
 * 「この相談は長くなっています」 (chat UI memo 2026-12-16, item 6): one quiet line above the input, never a meter. The
 * member chooses: see the hand-off memo, carry on in a new consultation (its input gets the line that asks the AI to read
 * this one's memo), or keep going here (the line goes for as long as the tab is open).
 */
export function LongConsultationHint({ onShowMemo, onCarryOn, onDismiss }: { onShowMemo?: () => void; onCarryOn?: () => void; onDismiss: () => void }) {
  const button = 'rounded-small px-1.5 py-0.5 text-link hover:bg-surface-sunken'
  return (
    <div role="note" className="mx-3 mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-control bg-surface-sunken px-3 py-1.5 text-small text-text-muted" data-long-consultation>
      <Info size={14} aria-hidden className="shrink-0" />
      <span>この相談は長くなっています。引き継ぎメモを作って新しくしますか</span>
      <span className="ml-auto flex items-center gap-1">
        {onShowMemo && <button type="button" className={button} onClick={onShowMemo}>引き継ぎメモを見る</button>}
        {onCarryOn && <button type="button" className={button} onClick={onCarryOn}>新しい相談で続ける</button>}
        <button type="button" className="rounded-small px-1.5 py-0.5 hover:bg-surface-sunken" onClick={onDismiss}>今はこのまま</button>
      </span>
    </div>
  )
}
