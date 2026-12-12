// Generic: a place of the main screen that a feature declares (renderer-structure.md "Destinations").
// Only what never changes while the app runs; a frame decides the order and where it is shown.
import type { Icon } from '@phosphor-icons/react'
import type { RecordSwitch } from '../../../../shared/core/record-switches'

export interface Destination {
  /** Unique over every declaration; a frame lists its places by these ids. */
  id: string
  /** The name shown; read each time it is drawn, so a translated name follows the language. */
  title: () => string
  /** One of the app's icons (a plugin names one; it ships no React of its own). */
  icon: Icon
  /**
   * 'list': a narrow column beside the open files and records; 'wide': covers them (they stay mounted);
   * 'chat': nothing of its own — the consultation fills the screen over both (they stay mounted).
   */
  kind: 'list' | 'wide' | 'chat'
  /**
   * 'always': mounted from the start; 'once-opened': mounted the first time it
   * is shown. Either way it then stays mounted, hidden, to keep its state.
   */
  mount: 'always' | 'once-opened'
  /**
   * A 'list' place whose rows need more room than the list column's own minimum (受け箱・連絡: words and buttons on a
   * row): the column is drawn at least this wide (px) while it is shown and the window has room; the size the member
   * chose for every place is kept.
   */
  listMin?: number
  /**
   * The kinds of records it shows (「使う記録」): the frame leaves it out when the member sees none of them. It only says
   * what it shows; whether the member sees a kind is the server's answer, handed to the frame.
   */
  records?: readonly RecordSwitch[]
}
