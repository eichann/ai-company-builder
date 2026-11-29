import type { LeftPanel } from '../../features/workspace/leftPanels'

// The classic frame's left tabs, in order. Features only declare their destinations
// (features/<f>/destinations.ts); which of them are tabs here, and where, is this frame's.
export const CLASSIC_TABS = ['skills', 'files', 'tasks', 'press', 'search'] as const

/** The left tabs in the frame's order; a panel it does not place (a plugin's screen) comes after, as given. */
export function classicLeftTabs(panels: ReadonlyArray<LeftPanel>): LeftPanel[] {
  const place = (panel: LeftPanel) => {
    const at = (CLASSIC_TABS as readonly string[]).indexOf(panel.id)
    return at < 0 ? CLASSIC_TABS.length : at
  }
  return panels.map((panel, given) => ({ panel, given })).sort((a, b) => place(a.panel) - place(b.panel) || a.given - b.given).map(p => p.panel)
}
