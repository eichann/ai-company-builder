import type { LeftPanel } from '../../features/workspace/leftPanels'

/** The panels in a frame's order (its ids); a panel it does not place (a plugin's screen) comes after, as given. */
export function inFrameOrder(order: readonly string[], panels: ReadonlyArray<LeftPanel>): LeftPanel[] {
  const place = (panel: LeftPanel) => {
    const at = order.indexOf(panel.id)
    return at < 0 ? order.length : at
  }
  return panels.map((panel, given) => ({ panel, given })).sort((a, b) => place(a.panel) - place(b.panel) || a.given - b.given).map(p => p.panel)
}
