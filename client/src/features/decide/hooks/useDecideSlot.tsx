// The new 受け箱's slot (notifications.md "The new 受け箱"): its one switch, and what the screen draws while it is on.
// AppShell reaches this feature only here; the feature uses today's parts (the inbox, the task list, the cards) through
// what AppShell hands in, and none of them knows this one (architecture-boundaries.test.ts).
import { useState } from 'react'
import type { RowMark } from '../../../../shared/decide-inbox'
import { readNewInbox, writeNewInbox } from '../newInboxSwitch'

interface DecideSlotInput {
  companyId: string | undefined
  /** The new 受け箱 is drawn in the destination frame only; the classic frame keeps today's inbox whatever the switch. */
  destinationFrame: boolean
  /** This PC's storage (absent in a preview that keeps nothing). */
  store?: Storage
}

export interface DecideSlot {
  /** The new screens are drawn now (the switch on, the destination frame). Off: today's screens exactly. */
  on: boolean
  /** The member's menu's one item (あなたの丸 → 「表示・言語」); absent where it does nothing (no company, classic frame). */
  menu?: { on: boolean; toggle: () => void }
  /**
   * For the やること list while on: ⑦'s marks by record id. Handed only together with the 受け箱's 決めること (next slice), which
   * lists 引き受け待ち as ③: before that the list keeps today's sections, so nothing asked of the member goes out of sight.
   */
  taskList?: { marks: ReadonlyMap<string, RowMark> }
}

export function useDecideSlot({ companyId, destinationFrame, store }: DecideSlotInput): DecideSlot {
  // AppShell is keyed by company: the switch is read once for the company on screen.
  const [switchOn, setSwitchOn] = useState(() => readNewInbox(store, companyId))
  const on = switchOn && destinationFrame && !!companyId
  const menu = companyId && destinationFrame ? {
    on: switchOn,
    toggle: () => { writeNewInbox(store, companyId, !switchOn); setSwitchOn(!switchOn) },
  } : undefined
  return { on, menu }
}
