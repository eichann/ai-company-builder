import { CaretLeft, ChatCircle } from '@phosphor-icons/react'
import { SplitView } from '../../features/workspace/components/SplitView'
import { BottomPanel } from '../../features/workspace/components/BottomPanel'
import { DestinationStrip } from '../../features/workspace/components/DestinationStrip'
import { LeftPanelScreens } from '../../features/workspace/components/LeftPanelTabs'
import { PANE_LIMITS } from '../../features/workspace/layoutTree'
import { resolveLeftPanel } from '../../features/workspace/leftPanels'
import type { useSplitLayout } from '../../features/workspace/hooks/useSplitLayout'
import type { FrameParts } from './frameParts'

// The destination frame (UX stage 5, plan 4): the strip of destinations at the far left, the chosen
// destination's list column, the open tabs in the middle and the consultation on the right. No bottom
// panel: until the inbox is a destination of its own, the title bar's ［受け箱］ (⌘J) lays it over the
// middle (over the whole left side under a wide destination). State stays in AppShell.

const PANE_CLASSES: Record<string, string> = {
  side: 'relative flex flex-col bg-[var(--color-surface)]',
  fileTree: 'overflow-hidden',
  chat: 'min-w-0 overflow-hidden',
}
const paneClassName = (paneId: string) => PANE_CLASSES[paneId] ?? ''
const dividerLabel = (splitId: string) => (splitId === 'files' ? '一覧と中身の境目' : '中身とAIへの相談の境目')

interface DestinationFrameProps {
  parts: FrameParts
  split: ReturnType<typeof useSplitLayout>
  /** The panes the member hid ('fileTree' = the list column, 'chat'); the strip always shows. */
  hidden: ReadonlySet<string>
  /** The chosen destination is wide (Skill, a plugin's screen): it covers the open tabs, which stay mounted. */
  leftWide: boolean
  middleShown: boolean
  /** The inbox asked for (the title bar's ［受け箱］, ⌘J, ⌘K 受け箱). */
  inboxOpen: boolean
  onCloseInbox: () => void
  onToggleChat: () => void
}

export function DestinationFrame({ parts, split, hidden, leftWide, middleShown, inboxOpen, onCloseInbox, onToggleChat }: DestinationFrameProps) {
  const layout = split.shown
  const { panels, selectedId, onSelect } = parts.places
  const activeId = resolveLeftPanel(selectedId, panels)
  const notDownloaded = parts.notDownloaded !== undefined
  const inbox = inboxOpen ? parts.inbox : undefined
  const inboxOverMiddle = inbox !== undefined && middleShown && !notDownloaded
  const inboxOverSide = inbox !== undefined && !inboxOverMiddle
  const inboxCover = inbox && (
    <div className="absolute inset-0 flex flex-col">
      <BottomPanel content={inbox} onClose={onCloseInbox} closeLabel="受け箱を閉じる (⌘J)" />
    </div>
  )
  const splitHandlers = {
    paneClassName, dividerLabel, dividerState: split.divider, onResizeStart: split.startResize, onResize: split.resize,
    onNudge: split.nudge, onReset: split.resetDivider,
  }

  return (
    <div className="h-screen flex flex-col bg-bg">
      {parts.titleBar}
      {parts.overlays}
      {parts.departments}

      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Choosing a destination is going somewhere: the inbox laid over the screen steps aside. */}
        <DestinationStrip panels={panels} activeId={activeId} onSelect={id => { onCloseInbox(); onSelect(id) }} />
        <SplitView
          split={layout.screen}
          limits={PANE_LIMITS}
          collapsed={hidden.has('chat') ? 'chat' : null}
          className="flex-1 min-w-0 overflow-hidden"
          {...splitHandlers}
          renderCollapsed={() => (
            <button type="button" onClick={onToggleChat} title="AIチャットを表示 (⌘⇧C)"
              className="flex-shrink-0 w-6 flex flex-col items-center justify-center gap-1 bg-surface-sunken border-l border-[color:var(--color-border)] text-text-subtle hover:text-text transition-colors">
              <CaretLeft size={14} />
              <ChatCircle size={16} />
            </button>
          )}
          // The consultation is always mounted, and nothing opened on the left or in the middle changes it.
          renderPane={paneId => paneId === 'chat' ? parts.renderChat(paneId) : (
            <div className="relative h-full min-h-0">
              <div className={`h-full ${notDownloaded || inboxOverSide ? 'invisible' : ''}`} aria-hidden={notDownloaded || inboxOverSide || undefined}>
                <SplitView
                  split={layout.files} limits={PANE_LIMITS} className="h-full min-w-0"
                  collapsed={hidden.has('fileTree') ? 'fileTree' : leftWide ? 'editor' : null}
                  {...splitHandlers}
                  renderPane={id => id === 'fileTree' ? (
                    <div className="h-full flex flex-col min-w-0"><LeftPanelScreens panels={panels} activeId={activeId} /></div>
                  ) : (
                    <div className="relative h-full min-h-0">
                      <div className={`h-full ${inboxOverMiddle ? 'invisible' : ''}`} aria-hidden={inboxOverMiddle || undefined}>{parts.openTabs}</div>
                      {inboxOverMiddle && inboxCover}
                    </div>
                  )}
                />
              </div>
              {/* The prompt draws itself over the side (z-10); while the inbox is asked for, the inbox shows instead. */}
              {inboxOverSide ? inboxCover : parts.notDownloaded}
            </div>
          )}
        />
      </div>

      {parts.dialogs}
    </div>
  )
}
