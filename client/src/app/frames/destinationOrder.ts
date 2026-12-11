import type { LeftPanel } from '../../features/workspace/leftPanels'
import { inFrameOrder } from './frameOrder'

// The destination frame's strip, top to bottom. Features only declare their destinations; this frame
// orders them. とまり (the consultation filling the screen) first, then 受け箱, 連絡 after やること (plan 4's demo), 会議の記録 after them; stage 5 adds 設定 as it is declared.
export const DESTINATION_ORDER = ['tomari', 'inbox', 'skills', 'files', 'tasks', 'press', 'contact', 'meetings', 'search'] as const

/** The strip's destinations in this frame's order; a plugin's comes after, as given. */
export const destinationLeftTabs = (panels: ReadonlyArray<LeftPanel>): LeftPanel[] => inFrameOrder(DESTINATION_ORDER, panels)
