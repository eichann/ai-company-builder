// Generic: where a menu fixed to the window goes beside its button (MoreMenu).
const GAP = 4
export const MENU_MARGIN = 8

/** Where the menu goes, from the button's box, the menu's whole size and the window's (pure; MoreMenu applies it). */
export function menuPlacement(a: { top: number; bottom: number; left: number; right: number }, size: { w: number; h: number },
  view: { w: number; h: number }, align: 'left' | 'right'): { left: number; top: number; maxHeight: number } {
  const wanted = align === 'right' ? a.right - size.w : a.left
  const left = Math.max(MENU_MARGIN, Math.min(wanted, view.w - size.w - MENU_MARGIN))
  const below = a.bottom + GAP
  const roomBelow = view.h - MENU_MARGIN - below
  const roomAbove = a.top - GAP - MENU_MARGIN
  // Under the button; above when only there it fits; fitting neither, on the roomier side, scrolling inside.
  const up = size.h > roomBelow && (size.h <= roomAbove || roomAbove > roomBelow)
  const maxHeight = Math.max(0, up ? roomAbove : roomBelow)
  return { left, top: up ? a.top - GAP - Math.min(size.h, maxHeight) : below, maxHeight }
}
