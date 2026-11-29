import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Check, DotsThreeVertical } from '@phosphor-icons/react'
import { useEventListener } from '../hooks/useEventListener'
import { MENU_MARGIN, menuPlacement } from './moreMenuPlacement'

export interface MoreMenuItem {
  label: string
  /** One line on what happens (「消しません。『しまったもの』から戻せます」). */
  hint?: string
  danger?: boolean
  icon?: ReactNode
  /** A switch: shown with a check while on (role menuitemcheckbox). */
  checked?: boolean
  /** Shown but not pressable; its `hint` says why in plain words. */
  disabled?: boolean
  onClick: () => void
}

interface Props {
  items: MoreMenuItem[]
  /** The button's name for screen readers and the tooltip. */
  label?: string
  /** Only the 「…」 (list rows); otherwise 「… その他の操作」. */
  compact?: boolean
  align?: 'left' | 'right'
}

/**
 * 「…」: the secondary actions behind the one main button, each with a one-line hint. The menu is `position: fixed`, placed
 * from the button's box before paint (under it, above when only there it fits, else on the roomier side scrolling inside; aligned to its right or left edge and moved
 * to stay inside the window), so a scrolling list or a narrow column never cuts it.
 */
export function MoreMenu({ items, label = 'その他の操作', compact, align = 'right' }: Props) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEventListener<MouseEvent>(document, 'mousedown', e => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }, { enabled: open })
  useEventListener<KeyboardEvent>(document, 'keydown', e => { if (e.key === 'Escape') setOpen(false) }, { enabled: open })
  const menuRef = useRef<HTMLDivElement | null>(null)
  const place = useCallback((menu: HTMLDivElement | null) => {
    menuRef.current = menu
    const anchor = ref.current
    if (!menu || !anchor) return
    // Its whole height (borders included) even while a smaller max-height scrolls it.
    const size = { w: menu.offsetWidth, h: menu.scrollHeight + menu.offsetHeight - menu.clientHeight }
    const at = menuPlacement(anchor.getBoundingClientRect(), size, { w: window.innerWidth, h: window.innerHeight }, align)
    menu.style.maxHeight = `${at.maxHeight}px`
    menu.style.left = `${at.left}px`
    menu.style.top = `${at.top}px`
  }, [align])
  // It follows the button when the list scrolls (opening a row's menu may scroll it) or the window changes size.
  useEventListener(window, 'scroll', () => place(menuRef.current), { capture: true, enabled: open })
  useEventListener(window, 'resize', () => place(menuRef.current), { enabled: open })
  if (items.length === 0) return null
  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button" data-more aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
        onClick={e => { e.stopPropagation(); setOpen(o => !o) }}
        className={compact
          ? 'p-1 rounded-small text-gray-500 hover:bg-gray-200/70 dark:hover:bg-zinc-700'
          : 'inline-flex items-center gap-1 rounded-md border border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-800 px-2 py-1 text-small text-gray-700 dark:text-zinc-200 hover:border-primary hover:text-link'}
      >
        <DotsThreeVertical size={compact ? 15 : 14} weight="bold" />{!compact && label}
      </button>
      {open && (
        <div ref={place} role="menu" style={{ maxWidth: `calc(100vw - ${2 * MENU_MARGIN}px)` }} className={`fixed left-0 top-0 z-menu w-[280px] rounded-control border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 shadow-xl p-1 text-left overflow-y-auto`}>
          {items.map(i => (
            <button
              key={i.label} type="button" role={i.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={i.checked}
              disabled={i.disabled} aria-disabled={i.disabled || undefined}
              onClick={e => { e.stopPropagation(); if (i.disabled) return; setOpen(false); i.onClick() }}
              className="w-full rounded-md px-2.5 py-1.5 text-left hover:bg-gray-100 dark:hover:bg-zinc-700 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:opacity-disabled"
            >
              <span className={`flex items-center gap-1.5 text-small ${i.danger ? 'text-danger-text' : 'text-gray-800 dark:text-zinc-100'}`}>{i.icon}{i.label}{i.checked && <Check size={13} weight="bold" className="ml-auto text-selected-icon" />}</span>
              {i.hint && <span className="block text-caption font-normal leading-snug text-gray-500 dark:text-zinc-400">{i.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
