import type { ReactNode } from 'react'
import type { BottomPanelContent } from '../../features/workspace/components/BottomPanel'
import type { LeftPanel } from '../../features/workspace/leftPanels'

/**
 * The main screen's parts, rendered by AppShell (which holds their state) and arranged by a frame
 * (`ClassicFrame`, `DestinationFrame`). Named by what each part is, not by where today's frame puts it.
 */
export interface FrameParts {
  /** The bar at the top: company, sync, inbox button, layout controls, the member's menu. */
  titleBar: ReactNode
  /** What floats over the screen, drawn right after the title bar (the leave confirm, the inbox's dialog, a meeting's toast). */
  overlays: ReactNode
  /** The department tabs. */
  departments: ReactNode
  /** The declared destinations with their parts, in the frame's order (classic: the left tabs; new: the strip). */
  places: {
    panels: ReadonlyArray<LeftPanel>
    /** The remembered one; an id without a shown panel opens the first. */
    selectedId: string
    onSelect: (id: string) => void
  }
  /** The open files and records (the editor's tabs). */
  openTabs: ReactNode
  /** One consultation pane of the layout tree. */
  renderChat: (paneId: string) => ReactNode
  /**
   * The classic frame's bottom panel: the inbox (or a preview's sample); undefined when there is nothing to show: then there
   * is no panel. The destination frame has none: the inbox is two of its places and its cards are open tabs.
   */
  inbox?: BottomPanelContent
  /** The prompt of a department not downloaded on this computer; undefined while the shown one is here. */
  notDownloaded?: ReactNode
  /** The screen's dialogs. */
  dialogs: ReactNode
}
