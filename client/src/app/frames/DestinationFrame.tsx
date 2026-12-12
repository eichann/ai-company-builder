import { CaretLeft, ChatCircle } from '@phosphor-icons/react'
import { SplitView } from '../../features/workspace/components/SplitView'
import { DestinationStrip } from '../../features/workspace/components/DestinationStrip'
import { LeftPanelScreens } from '../../features/workspace/components/LeftPanelScreens'
import { PANE_LIMITS, paneSize, withPaneSize } from '../../features/workspace/layoutTree'
import { resolveLeftPanel } from '../../features/workspace/leftPanels'
import type { useSplitLayout } from '../../features/workspace/hooks/useSplitLayout'
import { destinationGroupOf } from './destinationOrder'
import type { FrameParts } from './frameParts'

// The destination frame (UX stage 5, plan 4): the strip of destinations at the far left, the chosen
// destination's list column, the open tabs in the middle and the consultation on the right. No bottom
// panel: the inbox is a destination of its own (受け箱・連絡), its cards tabs in the middle. State stays in AppShell.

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
  /** The chosen destination is the consultation itself (とまり): it fills the screen, everything left of it folded but mounted. */
  chatFull: boolean
  onToggleChat: () => void
}

export function DestinationFrame({ parts, split, hidden, leftWide, chatFull, onToggleChat }: DestinationFrameProps) {
  const layout = split.shown
  // The consultation's pane holds the list beside the conversation when it fits (destinationLayout.ts): its size is
  // the conversation's, the list's width drawn on top.
  const screen = split.chatAside > 0 ? withPaneSize(layout.screen, 'chat', (paneSize(layout.screen, 'chat') ?? 0) + split.chatAside) : layout.screen
  const { panels, selectedId, onSelect } = parts.places
  const activeId = resolveLeftPanel(selectedId, panels)
  const notDownloaded = parts.notDownloaded !== undefined
  // A destination of the company's things (受け箱・連絡) stays usable over a department not downloaded here:
  // the prompt then covers only the middle.
  const listOverPrompt = notDownloaded && !!panels.find(p => p.id === activeId)?.companyWide && !hidden.has('fileTree')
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
        <DestinationStrip panels={panels} activeId={activeId} onSelect={onSelect} groupOf={destinationGroupOf} />
        <SplitView
          split={screen}
          limits={PANE_LIMITS}
          collapsed={chatFull ? 'side' : hidden.has('chat') ? 'chat' : null}
          className="flex-1 min-w-0 overflow-hidden"
          {...splitHandlers}
          renderCollapsed={paneId => paneId !== 'chat' ? null : (
            <button type="button" onClick={onToggleChat} title="AIチャットを表示 (⌘⇧C)"
              className="flex-shrink-0 w-6 flex flex-col items-center justify-center gap-1 bg-surface-sunken border-l border-[color:var(--color-border)] text-text-subtle hover:text-text transition-colors">
              <CaretLeft size={14} />
              <ChatCircle size={16} />
            </button>
          )}
          // The consultation is always mounted, and nothing opened on the left or in the middle changes it.
          renderPane={paneId => paneId === 'chat' ? parts.renderChat(paneId) : (
            <div className="relative h-full min-h-0">
              <div className={`h-full ${notDownloaded && !listOverPrompt ? 'invisible' : ''}`} aria-hidden={(notDownloaded && !listOverPrompt) || undefined}>
                <SplitView
                  split={layout.files} limits={PANE_LIMITS} className="h-full min-w-0"
                  collapsed={hidden.has('fileTree') ? 'fileTree' : leftWide ? 'editor' : null}
                  {...splitHandlers}
                  renderPane={id => id === 'fileTree' ? (
                    <div className="h-full flex flex-col min-w-0"><LeftPanelScreens panels={panels} activeId={activeId} /></div>
                  ) : (
                    <div className="relative h-full min-h-0">
                      <div className={`h-full ${listOverPrompt ? 'invisible' : ''}`} aria-hidden={listOverPrompt || undefined}>{parts.openTabs}</div>
                      {listOverPrompt && parts.notDownloaded}
                    </div>
                  )}
                />
              </div>
              {/* The prompt draws itself over what it covers (z-10). */}
              {!listOverPrompt && parts.notDownloaded}
            </div>
          )}
        />
      </div>

      {parts.dialogs}
    </div>
  )
}
