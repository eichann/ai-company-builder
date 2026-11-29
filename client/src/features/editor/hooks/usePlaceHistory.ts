import { useCallback, useState } from 'react'
import { canGoBack, canGoForward, EMPTY_PLACES, forgetPlace, stepPlace, visitPlace, type EditorPlace, type PlaceHistory } from '../places'

interface Options {
  /** A new company starts a new history. */
  companyId: string | undefined
  /** The file tab shown when nothing was visited yet (restored tabs): ← returns to it. */
  activeFilePath: string | null
  /** ← / → reached a tab: show it (open it again when it was closed). */
  showFile: (path: string) => void
}

/** ← → over the tabs (files and records) the middle showed, like a browser (design §7-4). */
export function usePlaceHistory({ companyId, activeFilePath, showFile }: Options) {
  const [state, setState] = useState<{ companyId: string | undefined; history: PlaceHistory }>({ companyId, history: EMPTY_PLACES })
  let history = state.history
  if (state.companyId !== companyId) {
    history = EMPTY_PLACES
    setState({ companyId, history })
  } else if (history.index === -1 && activeFilePath) {
    history = visitPlace(history, { kind: 'file', path: activeFilePath })
    setState({ companyId, history })
  }

  const visit = useCallback((place: EditorPlace) => {
    setState(s => ({ ...s, history: visitPlace(s.history, place) }))
  }, [])
  const step = useCallback((by: -1 | 1) => {
    const next = stepPlace(history, by)
    if (next === history) return
    setState(s => ({ ...s, history: next }))
    const place = next.entries[next.index]
    if (place.kind === 'file') showFile(place.path)
  }, [history, showFile])

  return {
    /** A tab was shown: a file's path or a record's tab key (`editorTabs.ts`). */
    visitFile: useCallback((path: string) => visit({ kind: 'file', path }), [visit]),
    /**
     * A tab that cannot come back (`forgetPlace`), closed now; `shownNext` is the tab shown in its place, which becomes
     * the place shown, so ← → go on from what the member sees.
     */
    forget: useCallback((path: string, shownNext: string | null) => setState(s => {
      const left = forgetPlace(s.history, path)
      return { ...s, history: shownNext ? visitPlace(left, { kind: 'file', path: shownNext }) : left }
    }), []),
    back: useCallback(() => step(-1), [step]),
    forward: useCallback(() => step(1), [step]),
    canBack: canGoBack(history),
    canForward: canGoForward(history),
  }
}
