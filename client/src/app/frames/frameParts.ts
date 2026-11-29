import type { ReactNode } from 'react'
import type { BottomPanelContent } from '../../features/workspace/components/BottomPanel'

/**
 * The main screen's parts, rendered by AppShell (which holds their state) and arranged by a frame
 * (`ClassicFrame`). Named by what each part is, not by where today's frame puts it.
 */
export interface FrameParts {
  /** The bar at the top: company, sync, inbox button, layout controls, the member's menu. */
  titleBar: ReactNode
  /** What floats over the screen, drawn right after the title bar (the leave confirm, the inbox's dialog, a meeting's toast). */
  overlays: ReactNode
  /** The department tabs. */
  departments: ReactNode
  /** The left panel's tabs with the chosen tab's screen. */
  leftTabs: ReactNode
  /** The open files and records (the editor's tabs). */
  openTabs: ReactNode
  /** One consultation pane of the layout tree. */
  renderChat: (paneId: string) => ReactNode
  /** The inbox (or a preview's sample); undefined when there is nothing to show: then there is no panel. */
  inbox?: BottomPanelContent
  /** The prompt of a department not downloaded on this computer; undefined while the shown one is here. */
  notDownloaded?: ReactNode
  /** The screen's dialogs. */
  dialogs: ReactNode
}
