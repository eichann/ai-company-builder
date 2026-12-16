import type { SendWhileWorking } from '../queuedSends'

const OPTION = 'rounded-small px-2 py-0.5 text-small disabled:opacity-disabled disabled:cursor-not-allowed'

/**
 * While the AI works, how the next message goes (chat UI memo 2026-12-16, item 4): 「今の作業に足す」 or 「終わってから送る」.
 * Chosen before pressing send; a consultation whose AI cannot take words mid-turn offers only the second.
 */
export function SendWhileWorkingChoice({ value, canAdd, onChange }: { value: SendWhileWorking; canAdd: boolean; onChange: (next: SendWhileWorking) => void }) {
  const chosen = canAdd ? value : 'after'
  const option = (mode: SendWhileWorking, label: string, disabled = false) => (
    <button type="button" role="radio" aria-checked={chosen === mode} disabled={disabled} onClick={() => onChange(mode)}
      className={`${OPTION} ${chosen === mode ? 'bg-selected-bg text-selected-text' : 'text-text-muted hover:bg-surface-sunken'}`}>{label}</button>
  )
  return (
    <div role="radiogroup" aria-label="作業中に送るメッセージの送り方" className="flex items-center gap-1 px-4 pt-2 text-small text-text-muted" data-send-while-working={chosen}>
      <span className="mr-1">送り方：</span>
      {option('add', '今の作業に足す', !canAdd)}
      {option('after', '終わってから送る')}
    </div>
  )
}
