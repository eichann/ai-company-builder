import { ChatsCircle, Tray } from '@phosphor-icons/react'
import type { Destination } from '../../shared/frame/destinations'
import type { RecordSwitch } from '../../../shared/record-switches'
import { CONTACT_NAME } from '../../../shared/thing-words'

// The inbox declares two places (owner decision 2026-11-28: 「連絡」 is no feature of its own): the whole inbox, and the
// same list narrowed to 連絡・メール. One list and one look behind both (hooks/useInboxSlot.tsx); a frame places them.
// The list's rows (words, a badge, up to three buttons) want a wider column than
// the files' 200 px (staging check of v0.2.0: a row one character a line, buttons cut off).
const INBOX_LIST_MIN = 400
export const INBOX_DESTINATION: Destination = {
  id: 'inbox', title: () => '受け箱', icon: Tray, kind: 'list', mount: 'once-opened', listMin: INBOX_LIST_MIN,
}

export const CONTACT_DESTINATION: Destination = {
  id: 'contact', title: () => CONTACT_NAME, icon: ChatsCircle, kind: 'list', mount: 'once-opened', listMin: INBOX_LIST_MIN,
}

/** The kinds of records 連絡 shows (「画面に出す物」): it has no tab while the member sees none of them. */
export const CONTACT_RECORDS: readonly RecordSwitch[] = ['messages', 'replyRequests']
