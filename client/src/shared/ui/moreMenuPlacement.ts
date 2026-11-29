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
  const wantedTop = up ? a.top - GAP - Math.min(size.h, maxHeight) : below
  // Never past the window's edges, even for a button outside it (MoreMenu closes then; this is the fallback).
  const top = Math.max(MENU_MARGIN, Math.min(wantedTop, view.h - MENU_MARGIN - Math.min(size.h, maxHeight)))
  return { left, top, maxHeight: Math.min(maxHeight, view.h - 2 * MENU_MARGIN) }
}

type Box = { top: number; bottom: number; left: number; right: number }

/** The part of the window every box clips (the window, then each scrolling ancestor): where the button can be seen. */
export function visibleBox(view: { w: number; h: number }, clips: readonly Box[]): Box {
  return clips.reduce((v, c) => ({ top: Math.max(v.top, c.top), bottom: Math.min(v.bottom, c.bottom), left: Math.max(v.left, c.left), right: Math.min(v.right, c.right) }),
    { top: 0, bottom: view.h, left: 0, right: view.w })
}

/** Whether any of the button is seen: once it is scrolled wholly out of its list or the window, its menu closes. */
export function anchorShown(a: Box, visible: Box): boolean {
  return a.bottom > visible.top && a.top < visible.bottom && a.right > visible.left && a.left < visible.right
}
