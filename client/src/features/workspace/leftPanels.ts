// The left panel's tabs as a list of registered panels (owner decision D7): a feature declares its
// destination (shared/frame/destinations.ts), the screen adds the parts, a frame orders them.
import type { ReactNode } from 'react'
import type { Destination } from '../../shared/frame/destinations'

/** What the screen hands with a declared destination: everything that changes while the app runs. */
export interface LeftPanelParts {
  /** A count shown on the tab (e.g. items waiting); nothing for 0 or none. */
  badgeCount?: number | null
  /** A small dot: something new came since the member last looked (the やること tab: no count, owner 2026-11-02). */
  dot?: boolean
  /** The feature's own marks under the name in the destination strip (受け箱: its two counts); drawn instead of a count or dot. */
  mark?: ReactNode
  /** Shows the company's things, not the department's: it stays usable over a department not downloaded here. */
  companyWide?: boolean
  /** false = no tab; a remembered id of a hidden panel opens the default one. */
  visible?: boolean
  /** Extra classes on the panel's container. */
  className?: string
  /** Its tab was clicked (the search panel focuses its box). */
  onOpen?: () => void
  /** The content. An extension's panel is the app's isolated frame, never the extension's own code. */
  render: () => ReactNode
  /** Shown while the pointer rests on (or the keyboard is on) the tab: a plugin's peek, drawn by the core. */
  peek?: () => ReactNode
}

/** A left tab: a feature's (or a plugin's) declared destination with the screen's parts, its name read now. */
export interface LeftPanel extends Omit<Destination, 'title'>, LeftPanelParts {
  title: string
}

export function leftPanel(destination: Destination, parts: LeftPanelParts): LeftPanel {
  return { ...destination, title: destination.title(), ...parts }
}

/** The panels that have a tab, in order. */
export function shownPanels(panels: ReadonlyArray<LeftPanel>): LeftPanel[] {
  return panels.filter(panel => panel.visible !== false)
}

/** The panel to show for a remembered id: itself when it has a tab, else the first panel. */
export function resolveLeftPanel(id: string | null | undefined, panels: ReadonlyArray<LeftPanel>): string | null {
  const shown = shownPanels(panels)
  return shown.find(panel => panel.id === id)?.id ?? shown[0]?.id ?? null
}

/**
 * About how wide the tab strip must be to show every tab side by side, icon and name on one line
 * (13 px a character, the icon, padding). Narrower than this, each tab stacks its name (11 px)
 * under its icon; the name is always shown, never broken across lines.
 */
export function tabStripWidth(panels: ReadonlyArray<Pick<LeftPanel, 'title' | 'badgeCount' | 'dot'>>): number {
  return panels.reduce((w, p) => w + 20 + 16 + (p.title ? 6 + [...p.title].length * 13 : 0) + (p.badgeCount ? 24 : p.dot ? 12 : 0), 0)
}
