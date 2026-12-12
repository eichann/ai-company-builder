import { createElement, useCallback, useMemo, useRef, useState } from 'react'
import { Star } from '@phosphor-icons/react'
import { useAuthStore } from '../../../stores/authStore'
import { privateFolderOf } from '../../../../shared/private-folder-ui'
import { getStats } from '../api'
import type { FileMenuExtraItem } from '../contextMenuItems'
import {
  addPlace, choiceToShow, dropPlace, filePlacesKey, isAdded, parseSavedPlaces, placeRows, shownPlace, unhideAll,
  NO_SAVED_PLACES, type PlaceRow, type SavedPlaces,
} from '../filePlaces'
import { usePrivateFolderStore } from './usePrivateFolders'

interface Input {
  companyId: string | undefined
  rootPath: string
  /** What the company provides now (the member's departments): worked out by the screen each time, never kept. */
  provided: ReadonlyArray<{ path: string; name: string }>
  /** The folder the tree shows without a place chosen (today: the department tab's). */
  fallback: string
  /** A folder left out of this PC (not downloaded): there, though not on disk. */
  notDownloaded?: (path: string) => boolean
  /** This PC's storage (absent in a preview that keeps nothing). */
  store?: Storage
}

/**
 * ファイル's 「よく使う場所」 (filePlaces.ts): the pull-down's lines, the folder the tree shows, and the right-click items that
 * add or take off a favourite. Kept on this PC per account and company.
 */
export function useFilePlaces({ companyId, rootPath, provided, fallback, notDownloaded, store }: Input) {
  const accountId = useAuthStore(s => s.user?.id)
  const key = accountId && companyId ? filePlacesKey(accountId, companyId) : null
  const [state, setState] = useState<{ key: string | null; saved: SavedPlaces }>(() => ({ key, saved: read(store, key) }))
  // Another account or company: what it kept.
  if (state.key !== key) setState({ key, saved: read(store, key) })
  const saved = state.key === key ? state.saved : NO_SAVED_PLACES

  const save = useCallback((next: SavedPlaces) => {
    setState(s => ({ ...s, saved: next }))
    if (key) { try { store?.setItem(key, JSON.stringify(next)) } catch { /* this session only */ } }
  }, [key, store])

  const readable = usePrivateFolderStore(s => (companyId ? s.byCompany[companyId] : undefined))
  const [exists, setExists] = useState<ReadonlyMap<string, boolean>>(new Map())
  const rows = useMemo(() => placeRows(saved, {
    provided,
    exists: path => exists.get(path),
    readsPrivate: path => !!readable && privateFolderOf(path, readable) !== null,
  }), [saved, provided, exists, readable])
  const shown = shownPlace(saved, rows)

  // Whether each favourite is still there: asked when the pull-down is drawn or opened (no effect of its own).
  const asked = useRef<string>('')
  const check = useCallback(() => {
    const paths = saved.added.map(a => a.path)
    const ask = `${rootPath}\n${paths.join('\n')}`
    if (!rootPath || asked.current === ask) return
    asked.current = ask
    void Promise.all(paths.map(async p => [p, notDownloaded?.(p) ? true : await getStats(`${rootPath}/${p}`).then(r => r.success && !!r.data?.isDirectory, () => false)] as const))
      .then(found => { if (asked.current === ask) setExists(new Map(found)) })
  }, [saved.added, rootPath, notDownloaded])

  const relative = (absPath: string) => (rootPath && absPath.startsWith(`${rootPath}/`) ? absPath.slice(rootPath.length + 1) : null)
  /** A folder's right-click item: add it to the member's places, or take it off. */
  const menuItems = (entry: { path: string; isDirectory: boolean }, privateAt: (absPath: string) => boolean): FileMenuExtraItem[] => {
    const rel = entry.isDirectory ? relative(entry.path) : null
    if (!rel || !key) return []
    const icon = createElement(Star, { size: 16 })
    return isAdded(saved, rel)
      ? [{ label: 'よく使う場所から外す', icon, run: () => save(dropPlace(saved, { kind: 'mine', path: rel })) }]
      : [{ label: 'よく使う場所に足す', icon, run: () => save(addPlace(saved, { path: rel, ...(privateAt(entry.path) ? { private: true as const } : {}) })) }]
  }

  return {
    rows,
    /** The place chosen (company-relative), null = ［すべて］. */
    chosen: shown,
    /** The folder the tree shows. */
    treeFolder: shown ?? fallback,
    choose: (path: string | null) => save({ ...saved, chosen: path }),
    drop: (row: PlaceRow) => save(dropPlace(saved, row)),
    hiddenCount: saved.hidden.filter(h => provided.some(p => p.path === h)).length,
    unhide: () => save(unhideAll(saved)),
    check,
    menuItems,
    /** About to show `relPath` (今日のフォルダ…): ［すべて］ unless the chosen place holds it. */
    showing: (relPath: string) => { if (choiceToShow(shown, relPath) !== shown) save({ ...saved, chosen: null }) },
  }
}

function read(store: Storage | undefined, key: string | null): SavedPlaces {
  if (!key) return NO_SAVED_PLACES
  try { return parseSavedPlaces(store?.getItem(key) ?? null) } catch { return NO_SAVED_PLACES }
}

export type FilePlaces = ReturnType<typeof useFilePlaces>
