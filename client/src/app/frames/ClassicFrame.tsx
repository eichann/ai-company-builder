import { CaretLeft, CaretRight, ChatCircle, FolderSimple } from '@phosphor-icons/react'
import { SplitView } from '../../features/workspace/components/SplitView'
import { BottomPanel } from '../../features/workspace/components/BottomPanel'
import { LeftPanelTabs } from '../../features/workspace/components/LeftPanelTabs'
import { PANE_LIMITS } from '../../features/workspace/layoutTree'
import type { useSplitLayout } from '../../features/workspace/hooks/useSplitLayout'
import type { FrameParts } from './frameParts'

// Today's arrangement of the main screen: the split tree (features/workspace/layoutTree.ts) with the
// chat one pane, the left column beside the open tabs, and the bottom panel. State stays in AppShell.

// Classes of each pane of the split tree besides its size (SplitView adds that).
const PANE_CLASSES: Record<string, string> = {
  side: 'relative flex flex-col border-r border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-900',
  fileTree: 'overflow-hidden',
  // Nothing of the consultation is drawn outside its pane (over the middle's tabs).
  chat: 'min-w-0 overflow-hidden',
  tabs: 'min-h-0',
  bottom: 'min-h-0 overflow-hidden',
}
const paneClassName = (paneId: string) => PANE_CLASSES[paneId] ?? ''
const DIVIDER_LABELS: Record<string, string> = {
  files: 'ファイルツリーとエディタの境目',
  middle: 'エディタと下のパネルの境目',
}
const dividerLabel = (splitId: string) => DIVIDER_LABELS[splitId] ?? '左の欄とチャットの境目'

interface ClassicFrameProps {
  parts: FrameParts
  /** The split tree's sizes and divider handlers (useSplitLayout, called by AppShell for the panes on screen). */
  split: ReturnType<typeof useSplitLayout>
  /** The panes the member hid ('fileTree', 'chat'). */
  hidden: ReadonlySet<string>
  /** The chosen left tab is wide (Skill, a plugin's screen): it covers the open tabs. */
  leftWide: boolean
  /** The open tabs are on screen (not covered by a wide tab, or the left column hidden). */
  middleShown: boolean
  bottomOpen: boolean
  onCloseBottom: () => void
  onToggleLeft: () => void
  onToggleChat: () => void
}

export function ClassicFrame({ parts, split, hidden, leftWide, middleShown, bottomOpen, onCloseBottom, onToggleLeft, onToggleChat }: ClassicFrameProps) {
  const layout = split.shown
  const panel = parts.inbox
  const notDownloaded = parts.notDownloaded !== undefined
  // The bottom panel sits under the middle only while the middle is really on screen.
  const panelInMiddle = middleShown && !notDownloaded
  const splitHandlers = {
    paneClassName, dividerLabel, dividerState: split.divider, onResizeStart: split.startResize, onResize: split.resize,
    onNudge: split.nudge, onReset: split.resetDivider,
  }

  return (
    <div className="h-screen flex flex-col bg-gray-100 dark:bg-zinc-950">
      {parts.titleBar}
      {parts.overlays}
      {parts.departments}

      {/* Main Content: the split tree (features/workspace/layoutTree.ts); the chat is one pane */}
      <SplitView
        split={layout.screen}
        limits={PANE_LIMITS}
        collapsed={hidden.has('chat') ? 'chat' : null}
        className="flex-1 overflow-hidden"
        {...splitHandlers}
        renderCollapsed={() => (
          <button
            onClick={onToggleChat}
            className="flex-shrink-0 w-6 flex flex-col items-center justify-center gap-1 bg-gray-100 dark:bg-zinc-800 border-l border-gray-200 dark:border-zinc-700 hover:bg-gray-200 dark:hover:bg-zinc-700 transition-colors cursor-pointer group"
            title="AIチャットを表示 (⌘⇧C)"
          >
            <CaretLeft size={14} className="text-gray-400 dark:text-zinc-500 group-hover:text-gray-600 dark:group-hover:text-zinc-300 transition-colors" />
            <ChatCircle size={16} className="text-gray-400 dark:text-zinc-500 group-hover:text-gray-600 dark:group-hover:text-zinc-300 transition-colors" />
          </button>
        )}
        // The chat is always mounted to keep its state while hidden.
        renderPane={(paneId) => paneId === 'chat' ? parts.renderChat(paneId) : (
        <>
        {/* Left side. The not-downloaded prompt is an overlay: the file tree
            and the other tabs stay mounted underneath (no cold re-read on a
            department switch), hidden while it shows. */}
          <div
            // Measured for the bottom panel's height: as tall as the middle, which fills this side.
            ref={split.middleRef}
            className="flex-1 min-h-0 flex flex-col"
          >
            {/* While a wide left tab (Skill…) or the not-downloaded prompt covers the middle, the bottom panel
                spans this whole side under it (owner decision (b), 2026-11-22), so the inbox shows from every
                tab; otherwise it stays under the middle. Both splits are always drawn, so switching tabs
                remounts neither side. */}
            <SplitView
              split={layout.middle} limits={PANE_LIMITS} className="h-full w-full min-w-0"
              collapsed={panel && bottomOpen && !panelInMiddle ? null : 'bottom'}
              {...splitHandlers}
              renderPane={outer => outer === 'bottom' ? (
                panel && !panelInMiddle ? <BottomPanel content={panel} onClose={onCloseBottom} /> : null
              ) : (
            <div className="relative h-full min-h-0">
            <div className={`h-full ${notDownloaded ? 'invisible' : ''}`} aria-hidden={notDownloaded || undefined}>
            {/* The left tab beside the middle (open files and records, plan A); a wide tab covers the middle, which stays mounted. */}
            <SplitView
              split={layout.files} limits={PANE_LIMITS} className="h-full min-w-0"
              collapsed={hidden.has('fileTree') ? 'fileTree' : leftWide ? 'editor' : null}
              {...splitHandlers}
              renderCollapsed={id => id === 'fileTree' ? (
                <button type="button" onClick={onToggleLeft} title="左の欄を出す (⌘B)"
                  className="flex-shrink-0 w-6 flex flex-col items-center justify-center gap-1 bg-surface-sunken border-r border-border-strong text-text-subtle hover:text-text transition-colors">
                  <CaretRight size={14} />
                  <FolderSimple size={16} />
                </button>
              ) : null}
              renderPane={id => id === 'fileTree' ? (
                <div className="h-full flex flex-col min-w-0"><LeftPanelTabs panels={parts.places.panels} selectedId={parts.places.selectedId} onSelect={parts.places.onSelect} /></div>
              ) : (
                // The middle: its tabs over the bottom panel (the `middle` split).
                <div className="h-full min-h-0">
                  <SplitView
                    split={layout.middle} limits={PANE_LIMITS} className="h-full w-full min-w-0"
                    collapsed={panel && bottomOpen && panelInMiddle ? null : 'bottom'}
                    {...splitHandlers}
                    renderPane={inMiddle => inMiddle === 'bottom' ? (
                      panel && panelInMiddle ? <BottomPanel content={panel} onClose={onCloseBottom} /> : null
                    ) : parts.openTabs}
                  />
                </div>
              )}
            />
            </div>
            {parts.notDownloaded}
            </div>
              )}
            />
          </div>
        </>
        )}
      />

      {parts.dialogs}
    </div>
  )
}
