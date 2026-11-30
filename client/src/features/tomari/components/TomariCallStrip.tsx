import type { ReactNode } from 'react'
import { Keyboard, X } from '@phosphor-icons/react'
import { useEventListener } from '../../../shared/hooks/useEventListener'

/**
 * The small strip the call key opens (design §2-1: 「小さな入力の帯で、今見ている画面はそのまま」): only inside the app, over
 * the screen on the palette's light veil, the box in it. Esc, a press on the veil or ✕ closes it, and the focus goes
 * back to where the member was (their field keeps what they typed).
 */
export function TomariCallStrip({ keyName, returnTo, onClose, children }: {
  keyName: string
  /** What had the focus when the strip was called (taken before the strip's box took it). */
  returnTo: Element | null
  onClose: () => void
  children: ReactNode
}) {
  const close = () => {
    const back = returnTo
    onClose()
    if (back instanceof HTMLElement && back.isConnected) requestAnimationFrame(() => back.focus())
  }
  useEventListener<KeyboardEvent>(document, 'keydown', e => {
    // An Esc something inside handled first (the microphone's panel) is theirs.
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
    e.preventDefault()
    close()
  })
  return (
    // design-lint-allow arbitrary-value -- the strip opens where ⌘K's palette does (FindPalette's 14vh)
    <div data-palette-backdrop className="fixed inset-0 z-menu flex items-start justify-center bg-scrim-palette px-4 pt-[14vh]" onClick={close}>
      <div role="dialog" aria-label="とまりの入力の帯" data-tomari-strip
        className="w-full max-w-xl rounded-card border border-[color:var(--color-border)] bg-surface-raised p-3 text-text shadow-pop" onClick={e => e.stopPropagation()}>
        <div className="mb-1.5 flex items-center gap-2 text-caption font-normal text-text-subtle">
          <Keyboard size={13} aria-hidden />
          <span className="min-w-0 flex-1 truncate">どの画面からでも {keyName}（キーは設定で変えられます）・今見ている画面はそのまま</span>
          <button type="button" aria-label="閉じる" onClick={close} className="rounded-control p-0.5 hover:bg-surface-sunken"><X size={13} /></button>
        </div>
        {children}
      </div>
    </div>
  )
}
