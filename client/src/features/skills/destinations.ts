import { Lightning } from '@phosphor-icons/react'
import i18n from '../../i18n'
import type { Destination } from '../../shared/frame/destinations'

export const SKILLS_DESTINATION: Destination = {
  id: 'skills', title: () => i18n.t('tabs.skills'), icon: Lightning, kind: 'wide', mount: 'once-opened',
}
