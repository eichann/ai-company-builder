import { HandPointing, ListChecks } from '@phosphor-icons/react'
import type { Destination } from '../../shared/frame/destinations'

export const TASKS_DESTINATION: Destination = {
  id: 'tasks', title: () => 'やること', icon: ListChecks, kind: 'list', mount: 'once-opened', records: ['tasks'],
}

// The task list turned off (「使う機能」): what only ACB can act on.
export const PRESS_DESTINATION: Destination = {
  id: 'press', title: () => '確かめること', icon: HandPointing, kind: 'list', mount: 'once-opened',
}
