import { ChatCircleDots } from '@phosphor-icons/react'
import type { Destination } from '../../shared/frame/destinations'
import { WATCH_NAME } from '../../../shared/thing-words'

/** とまり's place: the conversation fills the screen, its list beside it (the same chat as on the right elsewhere). */
export const TOMARI_DESTINATION: Destination = {
  id: 'tomari', title: () => WATCH_NAME, icon: ChatCircleDots, kind: 'chat', mount: 'once-opened',
}
