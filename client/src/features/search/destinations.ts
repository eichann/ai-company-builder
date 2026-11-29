import { MagnifyingGlass } from '@phosphor-icons/react'
import type { Destination } from '../../shared/frame/destinations'

// 探す (never 「検索」): the narrow column; what is found opens in a tab in the middle.
export const SEARCH_DESTINATION: Destination = {
  id: 'search', title: () => '探す', icon: MagnifyingGlass, kind: 'list', mount: 'once-opened',
}
