import type { LeftPanel } from '../../features/workspace/leftPanels'

// The destination frame's strip, top to bottom, in groups with a thin line between (design 「左レールと記録のオンオフ」
// 2026-12-11 §2). Features only declare their destinations; this frame alone orders and groups them:
//   とまり・受け箱 | the business plugins | やること・連絡・会議の記録 (each record its own icon) | ファイル・Skill・探す
// 確かめること (the task list turned off by the company) stands where やること would.

/** The business plugins' group: every destination no group names (a plugin's screen) goes here, as given. */
export const PLUGIN_DESTINATIONS = '*'

export const DESTINATION_GROUPS: ReadonlyArray<readonly string[]> = [
  ['tomari', 'inbox'],
  [PLUGIN_DESTINATIONS],
  ['tasks', 'press', 'contact', 'meetings'],
  ['files', 'skills', 'search'],
]

/** Every id the frame places, in order (what the boundary test holds against the declarations). */
export const DESTINATION_ORDER: readonly string[] = DESTINATION_GROUPS.flat().filter(id => id !== PLUGIN_DESTINATIONS)

const PLUGIN_GROUP = DESTINATION_GROUPS.findIndex(g => g.includes(PLUGIN_DESTINATIONS))

/** The group a destination is in (the strip draws a line where it changes); one no group names is a plugin's. */
export function destinationGroupOf(id: string): number {
  const at = DESTINATION_GROUPS.findIndex(g => g.includes(id))
  return at >= 0 ? at : PLUGIN_GROUP
}

/** The strip's destinations in this frame's order: by group, then by place in the group; plugins as given. Only order. */
export function destinationLeftTabs(panels: ReadonlyArray<LeftPanel>): LeftPanel[] {
  const place = (id: string) => {
    const at = DESTINATION_ORDER.indexOf(id)
    return at < 0 ? DESTINATION_ORDER.length : at
  }
  return panels.map((panel, given) => ({ panel, given }))
    .sort((a, b) => destinationGroupOf(a.panel.id) - destinationGroupOf(b.panel.id) || place(a.panel.id) - place(b.panel.id) || a.given - b.given)
    .map(p => p.panel)
}
