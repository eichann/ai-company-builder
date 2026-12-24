/** Where a site's window opens (pure: the shell hands in what the screens hold; browser-window.ts asks once, at the opening). */
export interface Rect { x: number; y: number; width: number; height: number }

/** The window as it opens where there is room for all of it. */
export const SITE_WINDOW_SIZE = Object.freeze({ width: 1200, height: 860 })
export const SITE_WINDOW_MIN = Object.freeze({ width: 480, height: 400 })
/** Narrower than this, most sites' forms fold: another place is looked for first. */
const COMFORTABLE = 640
/** What stays uncovered around where the member pressed: the card's row of buttons, whichever of them was under the pointer. */
const PRESSED = Object.freeze({ left: 180, right: 340 })

const right = (r: Rect) => r.x + r.width
const inside = (r: Rect, p: { x: number; y: number }) => p.x >= r.x && p.x < right(r) && p.y >= r.y && p.y < r.y + r.height

/**
 * Beside ACB's window when its screen has the room (nothing covered); else on another screen; else over ACB's window, on
 * the side of `pointer` with more room, so that the card where the member pressed keeps its buttons in sight. Null — where
 * the system puts it — when nobody pressed inside ACB. `app`: ACB's window in front; `screens`: each one's area without the
 * menu bar and the Dock, ACB's own first. ACB's window itself is never moved.
 */
export function siteWindowPlace(app: Rect, screens: readonly Rect[], pointer: { x: number; y: number }): Rect | null {
  const [own, ...others] = screens
  if (!own) return null
  const fit = (area: Rect, left: number, room: number, top: number): Rect => {
    const height = Math.min(SITE_WINDOW_SIZE.height, area.height)
    return { x: left, y: Math.min(Math.max(top, area.y), area.y + area.height - height), width: Math.min(SITE_WINDOW_SIZE.width, room), height }
  }
  /** Against `edge`, on its left or its right, within `area`. */
  const onSide = (side: 'left' | 'right', edge: number, room: number) => {
    const width = Math.min(SITE_WINDOW_SIZE.width, room)
    return fit(own, side === 'right' ? edge : edge - width, room, app.y)
  }
  const free = { left: app.x - own.x, right: right(own) - right(app) }
  const wider = free.right >= free.left ? 'right' : 'left'
  if (free[wider] >= COMFORTABLE) return onSide(wider, wider === 'right' ? right(app) : app.x, free[wider])

  const other = others.filter(s => s.width >= COMFORTABLE).sort((a, b) => b.width - a.width)[0]
  if (other) return fit(other, other.x + Math.max(0, Math.floor((other.width - SITE_WINDOW_SIZE.width) / 2)), other.width, other.y)

  if (!inside(app, pointer)) return null
  const keep = { left: pointer.x - PRESSED.left, right: pointer.x + PRESSED.right }
  const room = { left: keep.left - own.x, right: right(own) - keep.right }
  // Against the screen's far edge: whatever is left of ACB shows on the card's side.
  if (room.right >= room.left) {
    const width = Math.min(own.width, Math.max(SITE_WINDOW_MIN.width, Math.min(SITE_WINDOW_SIZE.width, room.right)))
    return fit(own, right(own) - width, width, app.y)
  }
  return fit(own, own.x, Math.min(own.width, Math.max(SITE_WINDOW_MIN.width, room.left)), app.y)
}
