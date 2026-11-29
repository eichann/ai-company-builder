// Generic: a place of the main screen that a feature declares (renderer-structure.md "Destinations").
// Only what never changes while the app runs; a frame decides the order and where it is shown.
import type { Icon } from '@phosphor-icons/react'

export interface Destination {
  /** Unique over every declaration; a frame lists its places by these ids. */
  id: string
  /** The name shown; read each time it is drawn, so a translated name follows the language. */
  title: () => string
  /** One of the app's icons (a plugin names one; it ships no React of its own). */
  icon: Icon
  /** 'list': a narrow column beside the open files and records; 'wide': covers them (they stay mounted). */
  kind: 'list' | 'wide'
  /**
   * 'always': mounted from the start; 'once-opened': mounted the first time it
   * is shown. Either way it then stays mounted, hidden, to keep its state.
   */
  mount: 'always' | 'once-opened'
}
