import type { LeftPanel } from '../../features/workspace/leftPanels'
import { inFrameOrder } from './frameOrder'

// The classic frame's left tabs, in order. Features only declare their destinations
// (features/<f>/destinations.ts); which of them are tabs here, and where, is this frame's.
export const CLASSIC_TABS = ['skills', 'files', 'tasks', 'press', 'search'] as const

/** The left tabs in the frame's order; a panel it does not place (a plugin's screen) comes after, as given. */
export const classicLeftTabs = (panels: ReadonlyArray<LeftPanel>): LeftPanel[] => inFrameOrder(CLASSIC_TABS, panels)
