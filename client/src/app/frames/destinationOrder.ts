import type { LeftPanel } from '../../features/workspace/leftPanels'
import { inFrameOrder } from './frameOrder'

// The destination frame's strip, top to bottom. Features only declare their destinations; this frame
// orders them. Stage 5 adds 受け箱・連絡・会議の記録・設定 here as their features declare them.
export const DESTINATION_ORDER = ['skills', 'files', 'tasks', 'press', 'search'] as const

/** The strip's destinations in this frame's order; a plugin's comes after, as given. */
export const destinationLeftTabs = (panels: ReadonlyArray<LeftPanel>): LeftPanel[] => inFrameOrder(DESTINATION_ORDER, panels)
