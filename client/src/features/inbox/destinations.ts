import { ChatsCircle, Tray } from '@phosphor-icons/react'
import type { Destination } from '../../shared/frame/destinations'
import { CONTACT_NAME } from '../../../shared/thing-words'

// The inbox declares two places (owner decision 2026-11-28: 「連絡」 is no feature of its own): the whole inbox, and the
// same list narrowed to 連絡・メール. One list and one look behind both (hooks/useInboxSlot.tsx); a frame places them.
export const INBOX_DESTINATION: Destination = {
  id: 'inbox', title: () => '受け箱', icon: Tray, kind: 'list', mount: 'once-opened',
}

export const CONTACT_DESTINATION: Destination = {
  id: 'contact', title: () => CONTACT_NAME, icon: ChatsCircle, kind: 'list', mount: 'once-opened',
}
