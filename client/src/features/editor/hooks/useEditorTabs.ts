import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'

interface Options {
  openFiles: string[]
  setOpenFiles: Dispatch<SetStateAction<string[]>>
  activeFilePath: string | null
  setActiveFilePath: Dispatch<SetStateAction<string | null>>
  /**
   * Tabs closed, any way (×, 片づける, a card's ［閉じる］…), with the tab shown after it: what must not come back with ←
   * (the inbox's card tab) is forgotten here, once for every way.
   */
  onClosed?: (keys: readonly string[], shownNext: string | null) => void
}

/** The tab shown after closing one with its ×: the active one stays; closing it shows the tab that takes its place. */
export function shownAfterClosingOne(open: readonly string[], active: string | null, key: string): string | null {
  if (key !== active) return active
  const left = open.filter(k => k !== key)
  return left[Math.min(open.indexOf(key), left.length - 1)] ?? null
}

/** The tab shown after closing several at once: the active one when it stays, else the last tab left. */
export function shownAfterClosing(open: readonly string[], active: string | null, keys: readonly string[]): string | null {
  const gone = new Set(keys)
  if (active && !gone.has(active)) return active
  return open.filter(k => !gone.has(k)).slice(-1)[0] ?? null
}

/**
 * Opening, pinning and closing file tabs. A single click opens a preview tab
 * (italic) that the next single click replaces; a double click or an edit pins it.
 */
export function useEditorTabs({ openFiles, setOpenFiles, activeFilePath, setActiveFilePath, onClosed }: Options) {
  const [previewFilePath, setPreviewFilePath] = useState<string | null>(null)
  const latest = useLatestRef({ openFiles, activeFilePath, onClosed })

  // Replaces existing preview tab; already-pinned files just get activated
  const openFile = useCallback((filePath: string) => {
    setOpenFiles(prev => {
      const alreadyOpen = prev.includes(filePath)
      if (alreadyOpen) return prev // Already open — just activate
      // Replace existing preview tab with new preview
      const filtered = previewFilePath ? prev.filter(f => f !== previewFilePath) : prev
      return [...filtered, filePath]
    })
    setPreviewFilePath(prev => {
      // Don't overwrite if file is already pinned (open and not the current preview)
      if (openFiles.includes(filePath) && prev !== filePath) return prev
      return filePath
    })
    setActiveFilePath(filePath)
  }, [previewFilePath, openFiles, setOpenFiles, setActiveFilePath])

  const pinFile = useCallback((filePath: string) => {
    setPreviewFilePath(prev => prev === filePath ? null : prev)
  }, [])

  const selectFile = useCallback((filePath: string) => {
    setActiveFilePath(filePath)
  }, [setActiveFilePath])

  const closeFile = useCallback((filePath: string) => {
    const { openFiles: open, activeFilePath: active, onClosed: closed } = latest.current
    if (open.includes(filePath)) closed?.([filePath], shownAfterClosingOne(open, active, filePath))
    setPreviewFilePath(prev => prev === filePath ? null : prev)
    setOpenFiles(prev => {
      const newFiles = prev.filter(f => f !== filePath)
      // If closing the active file, switch to another
      if (filePath === activeFilePath) setActiveFilePath(shownAfterClosingOne(prev, activeFilePath, filePath))
      return newFiles
    })
  }, [activeFilePath, setOpenFiles, setActiveFilePath, latest])

  /** Closes several tabs at once (「タブを片づける」, a task checked off); the active one moves to a tab that stays. */
  const closeTabs = useCallback((keys: readonly string[]) => {
    const gone = new Set(keys)
    const { openFiles: open, activeFilePath: active, onClosed: closed } = latest.current
    const closing = open.filter(k => gone.has(k))
    if (closing.length > 0) closed?.(closing, shownAfterClosing(open, active, closing))
    setPreviewFilePath(prev => prev && gone.has(prev) ? null : prev)
    setOpenFiles(prev => {
      if (!prev.some(k => gone.has(k))) return prev // none of them open (a task checked off with no tab)
      const next = prev.filter(k => !gone.has(k))
      setActiveFilePath(active => shownAfterClosing(prev, active, keys))
      return next
    })
  }, [setOpenFiles, setActiveFilePath, latest])

  /** Opens several tabs for good (片づけたタブ restored), the first one shown. */
  const openTabs = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return
    setOpenFiles(prev => [...prev, ...keys.filter((k, i) => !prev.includes(k) && keys.indexOf(k) === i)])
    setPreviewFilePath(prev => prev && keys.includes(prev) ? null : prev)
    setActiveFilePath(keys[0])
  }, [setOpenFiles, setActiveFilePath])

  return { previewFilePath, openFile, pinFile, selectFile, closeFile, closeTabs, openTabs }
}
