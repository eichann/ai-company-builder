import { useId, useRef, type ReactNode } from 'react'
import { WarningCircle } from '@phosphor-icons/react'
import { Dialog, DialogFooter, DialogTitle } from './Dialog'
import { Button } from './primitives'

interface ConfirmDialogProps {
  isOpen: boolean
  title: string
  message: string
  /** More under the message (what the confirm is about, set apart: a web address's domain). */
  detail?: ReactNode
  confirmText?: string
  cancelText?: string
  /** Deleting or removing something: the red button, read out as an alert, focus starts on cancel. */
  danger?: boolean
  /** Stopping or cutting something, nothing deleted: asked as carefully as `danger` (an alert, focus on cancel), without its red. */
  stops?: boolean
  /**
   * Focus starts on a button, so Enter presses it (default: the main action, or 「やめる」 when
   * `danger`). Off when the dialog can open while the member is typing elsewhere: focus then starts
   * on the dialog itself and a stray Enter or space answers nothing. Either way Enter only ever
   * presses the focused button; nothing listens for Enter on the document.
   */
  confirmOnEnter?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * The one confirm dialog (.claude/rules/design-system.md, P1; its frame and keys are `Dialog`). Keyboard rules from the owner's
 * proposal (components.html, 確認ダイアログ): initial focus on 「やめる」 for a danger confirm and
 * on the main action otherwise (on the dialog itself with `confirmOnEnter={false}`); Tab /
 * Shift+Tab stay inside; Esc cancels; Enter presses the focused button only (never a
 * document-level confirm, so an IME conversion's Enter elsewhere cannot confirm); focus returns to
 * what opened it. Stacked dialogs: only the top one acts.
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  if (!props.isOpen) return null
  return <OpenConfirmDialog {...props} />
}

function OpenConfirmDialog({
  title,
  message,
  detail,
  confirmText = '確認',
  cancelText = 'キャンセル',
  danger = false,
  stops = false,
  confirmOnEnter = true,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const messageId = useId()
  const careful = danger || stops

  return (
    <Dialog
      onClose={onCancel}
      role={careful ? 'alertdialog' : 'dialog'}
      labelledBy={titleId}
      describedBy={messageId}
      // The scrim closes no confirm: an answer is always a button press (or Esc).
      closeOnScrim={false}
      // A dialog that may open while the member types starts on itself, so no stray key answers it.
      initialFocus={!confirmOnEnter ? undefined : careful ? cancelRef : confirmRef}
    >
      <div className="flex items-start gap-3">
        {danger && (
          <WarningCircle
            size={24}
            weight="fill"
            aria-hidden
            className="text-danger-icon flex-shrink-0 mt-0.5"
          />
        )}
        <div className="min-w-0">
          <DialogTitle id={titleId}>{title}</DialogTitle>
          <p id={messageId} className="mt-2 whitespace-pre-line text-body text-text-muted">{message}</p>
          {detail}
        </div>
      </div>
      <DialogFooter>
        <Button ref={cancelRef} onClick={onCancel}>{cancelText}</Button>
        <Button ref={confirmRef} variant={danger ? 'danger' : stops ? 'secondary' : 'primary'} onClick={onConfirm} data-variant={danger ? 'danger' : stops ? 'secondary' : 'primary'}>
          {confirmText}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
