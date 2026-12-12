import { UsersThree } from '@phosphor-icons/react'
import type { Destination } from '../../shared/frame/destinations'

// 「会議の記録」 (never 「会議」: not the meetings to come, owner 2026-11-28): the member's recent meetings; one opens in a tab.
export const MEETING_RECORDS_DESTINATION: Destination = {
  id: 'meetings', title: () => '会議の記録', icon: UsersThree, kind: 'list', mount: 'once-opened', records: ['meetings'],
}
