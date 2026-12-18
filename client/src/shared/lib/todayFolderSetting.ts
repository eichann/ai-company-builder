// ACB foundation (settings: AI に任せること's row; app: 「今日のフォルダを開く」, the task card's new file, the
// chat's instructions): the member's 今日のフォルダ, per company on this PC (localStorage) — which department
// holds it, and how the days are split into folders (the shape). Unset = the default
// (client/shared/today-folder.ts `todayFolderDepartment`, `DEFAULT_TODAY_FOLDER_SHAPE`). Another window's
// change arrives by the `storage` event, so every window builds the same folder.
import { MAX_TODAY_FOLDER_SHAPE_CHARS, shapesReplacedAfter, todayFolderDay } from '../../../shared/today-folder'

const departmentKey = (companyId: string) => `acb.todayFolder:${companyId}`
const shapeKey = (companyId: string) => `acb.todayFolderShape:${companyId}`
// The shapes replaced today (TodayShapesReplaced, JSON): today's folder may be in any of them (todayFolderCandidates).
const replacedKey = (companyId: string) => `acb.todayFolderShapesReplaced:${companyId}`
const REPLACED_MAX_CHARS = 8000
const listeners = new Set<() => void>()
const cache = new Map<string, string | null>()

function read(key: string, maxChars: number): string | null {
  try {
    const value = localStorage.getItem(key)
    return value && value.length <= maxChars ? value : null
  } catch {
    return null
  }
}

function get(key: string, maxChars: number): string | null {
  if (!cache.has(key)) cache.set(key, read(key, maxChars))
  return cache.get(key) ?? null
}

/** null goes back to the default. Throws when it cannot be saved (the page says so). */
function set(key: string, value: string | null) {
  if (value) localStorage.setItem(key, value)
  else localStorage.removeItem(key)
  cache.set(key, value)
  listeners.forEach(fn => fn())
}

// Another window saved (or cleared) one of these keys: read it again and tell this window's readers.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === null) cache.clear()
    else if (event.key.startsWith('acb.todayFolder')) cache.delete(event.key)
    else return
    listeners.forEach(fn => fn())
  })
}

export const todayFolderSetting = {
  subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
  /** The department id the member chose; null = the default. */
  get: (companyId: string): string | null => get(departmentKey(companyId), 200),
  set: (companyId: string, departmentId: string | null) => set(departmentKey(companyId), departmentId),
  /** The shape the member chose (checked where it is used); null = the standard. */
  getShape: (companyId: string): string | null => get(shapeKey(companyId), MAX_TODAY_FOLDER_SHAPE_CHARS),
  /** Saves the shape and adds the one it replaces to today's (null = the standard, kept as ''). */
  setShape: (companyId: string, shape: string | null, nowMs: number = Date.now()) => {
    const before = get(shapeKey(companyId), MAX_TODAY_FOLDER_SHAPE_CHARS)
    if ((before ?? null) === (shape ?? null)) return
    const kept = get(replacedKey(companyId), REPLACED_MAX_CHARS)
    set(replacedKey(companyId), JSON.stringify(shapesReplacedAfter(kept, before, todayFolderDay(nowMs))))
    set(shapeKey(companyId), shape)
  },
  /** The shapes replaced (JSON, read with `shapesReplacedOn` for a day); null = none. */
  getReplacedShapes: (companyId: string): string | null => get(replacedKey(companyId), REPLACED_MAX_CHARS),
}
