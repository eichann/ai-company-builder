import { ChatCircle, SidebarSimple } from '@phosphor-icons/react'
import { keyHints } from '../../../shared/lib/keyHints'

interface Props {
  leftShown: boolean
  chatShown: boolean
  onToggleLeft: () => void
  onToggleChat: () => void
  /** The consultation fills the screen (とまり): neither column can be hidden. */
  fixed?: boolean
}

const TOGGLE = 'p-2 rounded-control text-text-muted hover:bg-surface-sunken hover:text-text aria-pressed:text-selected-text disabled:opacity-disabled disabled:pointer-events-none transition-colors'

/**
 * The title bar's layout buttons: show / hide the left column and the consultation. 「画面をいつもの形に戻す」
 * is in the member's menu (TitleBar, owner 2026-11-26).
 */
export function LayoutControls({ leftShown, chatShown, onToggleLeft, onToggleChat, fixed = false }: Props) {
  return (
    <div role="group" aria-label="画面の形" className="flex items-center gap-1">
      <button type="button" className={TOGGLE} aria-pressed={leftShown} disabled={fixed} onClick={onToggleLeft}
        title={leftShown ? keyHints('左の欄をしまう (⌘B)') : keyHints('左の欄を出す (⌘B)')} aria-label={keyHints('左の欄 (⌘B)')}>
        <SidebarSimple size={18} weight={leftShown ? 'fill' : 'regular'} />
      </button>
      <button type="button" className={TOGGLE} aria-pressed={chatShown} disabled={fixed} onClick={onToggleChat}
        title={chatShown ? keyHints('AIチャットをしまう (⌘⇧C)') : keyHints('AIチャットを表示 (⌘⇧C)')} aria-label={keyHints('AIチャット (⌘⇧C)')}>
        <ChatCircle size={18} weight={chatShown ? 'fill' : 'regular'} />
      </button>
    </div>
  )
}
