// ファイル's 「よく使う場所」 (design 「左レールと記録のオンオフ」 2026-12-11 §3-2): the one-line pull-down above the tree. What it
// lists = what the company provides (for now the member's own departments, worked out each time and never copied, so a
// move to another department follows by itself) + the member's favourites (any folder, from its right-click menu).
// Choosing one narrows the tree to it; ［すべて］ shows everything again. Only the display narrows: 探す, Skill and the AI
// are not affected, and nothing the member may see widens.
//
// Kept: what the member added and what they hid of the company's (a hidden one is never brought back by itself), and the
// place chosen. **Kept on this PC for now** (localStorage `filePlaces:<account>:<company>`), for both kinds of company: the
// design keeps it on the server per account × company where the company has the shared folder, and that server store does
// not exist yet. A company without the shared folder keeps it on this PC by design (a member's folder names never go to
// the company).
//
// Paths are compared as the push checker does (`pathKey`: NFC, A–Z folded), so a favourite spelled another way (a Mac's
// NFD, 「Sales」 for 「sales」) is the same place. Pure: no React, no IPC.
import { pathKey } from '../../../../shared/core/paths'

const samePath = (a: string | null | undefined, b: string | null | undefined) => a != null && b != null && pathKey(a) === pathKey(b)

/** A place the member added: a company-relative folder path; `private`: it was inside a private folder then. */
export interface AddedPlace {
  path: string
  private?: true
}

export interface SavedPlaces {
  added: AddedPlace[]
  /** Company-provided places the member hid (their paths). */
  hidden: string[]
  /** The place the tree shows (company-relative), null = ［すべて］. */
  chosen: string | null
}

export const NO_SAVED_PLACES: SavedPlaces = { added: [], hidden: [], chosen: null }

export const FILE_PLACES_KEY_PREFIX = 'filePlaces:'
export const filePlacesKey = (accountId: string, companyId: string) => `${FILE_PLACES_KEY_PREFIX}${accountId}:${companyId}`

const cleanPath = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  const p = v.replace(/^\/+|\/+$/g, '')
  if (!p || p.length > 1000 || p.split('/').some(s => s === '' || s === '.' || s === '..')) return null
  return p
}

/** What was kept, read leniently: anything malformed is left out (nothing kept = nothing added, nothing hidden). */
export function parseSavedPlaces(raw: string | null): SavedPlaces {
  let x: unknown
  try { x = raw ? JSON.parse(raw) : null } catch { return NO_SAVED_PLACES }
  if (!x || typeof x !== 'object') return NO_SAVED_PLACES
  const o = x as Record<string, unknown>
  const added: AddedPlace[] = []
  for (const a of Array.isArray(o.added) ? o.added : []) {
    const path = cleanPath((a as { path?: unknown } | null)?.path)
    if (path && !added.some(p => samePath(p.path, path))) added.push({ path, ...((a as { private?: unknown }).private === true ? { private: true as const } : {}) })
  }
  const hidden: string[] = []
  for (const h of Array.isArray(o.hidden) ? o.hidden : []) {
    const path = cleanPath(h)
    if (path && !hidden.some(p => samePath(p, path))) hidden.push(path)
  }
  return { added, hidden, chosen: cleanPath(o.chosen) }
}

/** One line of the pull-down. */
export type PlaceRow =
  | { kind: 'company' | 'mine'; path: string; name: string; missing: boolean }
  /** A favourite inside a private folder the member no longer reads: its name is never shown. */
  | { kind: 'unreadable'; path: string }

export interface PlaceFacts {
  /** The company's places now (the member's departments): path and name. */
  provided: ReadonlyArray<{ path: string; name: string }>
  /** Whether a favourite's folder is there (false = 見つかりません; undefined = not known yet, shown as there). */
  exists: (path: string) => boolean | undefined
  /** The member reads this private-folder favourite now (false also while their private folders are not known). */
  readsPrivate: (path: string) => boolean
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** The pull-down's lines: the company's (less the hidden) first, then the member's own; one line per path. */
export function placeRows(saved: SavedPlaces, facts: PlaceFacts): PlaceRow[] {
  const rows: PlaceRow[] = []
  const seen = new Set<string>()
  for (const p of facts.provided) {
    if (saved.hidden.some(h => samePath(h, p.path)) || seen.has(pathKey(p.path))) continue
    seen.add(pathKey(p.path))
    rows.push({ kind: 'company', path: p.path, name: p.name, missing: false })
  }
  for (const a of saved.added) {
    if (seen.has(pathKey(a.path))) continue
    seen.add(pathKey(a.path))
    if (a.private && !facts.readsPrivate(a.path)) { rows.push({ kind: 'unreadable', path: a.path }); continue }
    rows.push({ kind: 'mine', path: a.path, name: baseName(a.path), missing: facts.exists(a.path) === false })
  }
  return rows
}

/** The folder the tree shows: the chosen place while it is still in the list and readable, else null (［すべて］). */
export function shownPlace(saved: SavedPlaces, rows: readonly PlaceRow[]): string | null {
  const row = rows.find(r => samePath(r.path, saved.chosen))
  return row && row.kind !== 'unreadable' ? row.path : null
}

export const isAdded = (saved: SavedPlaces, path: string) => saved.added.some(a => samePath(a.path, path))

export const addPlace = (saved: SavedPlaces, place: AddedPlace): SavedPlaces =>
  isAdded(saved, place.path) ? saved : { ...saved, added: [...saved.added, place], hidden: saved.hidden.filter(h => !samePath(h, place.path)) }

/** How many of the company's places now the member hid. */
export const hiddenProvided = (saved: SavedPlaces, provided: ReadonlyArray<{ path: string }>) =>
  saved.hidden.filter(h => provided.some(p => samePath(p.path, h))).length

/** A favourite taken off, or a company place hidden; the place chosen goes back to ［すべて］ when it was that one. */
export function dropPlace(saved: SavedPlaces, row: Pick<PlaceRow, 'kind' | 'path'>): SavedPlaces {
  const chosen = samePath(saved.chosen, row.path) ? null : saved.chosen
  if (row.kind === 'company') return { ...saved, hidden: [...saved.hidden.filter(h => !samePath(h, row.path)), row.path], chosen }
  return { ...saved, added: saved.added.filter(a => !samePath(a.path, row.path)), chosen }
}

/** Hidden company places brought back (only when the member asks). */
export const unhideAll = (saved: SavedPlaces): SavedPlaces => ({ ...saved, hidden: [] })

/** Opening `path` (今日のフォルダ, a link): the chosen place stays when it holds it, else ［すべて］. */
export function choiceToShow(chosen: string | null, path: string): string | null {
  if (!chosen) return null
  const at = pathKey(chosen)
  const key = pathKey(path)
  return key === at || key.startsWith(`${at}/`) ? chosen : null
}
