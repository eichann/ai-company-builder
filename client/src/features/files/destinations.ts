import { FolderSimple } from '@phosphor-icons/react'
import i18n from '../../i18n'
import type { Destination } from '../../shared/frame/destinations'

// Always mounted: the file tree and the open files keep their state.
export const FILES_DESTINATION: Destination = {
  id: 'files', title: () => i18n.t('tabs.files'), icon: FolderSimple, kind: 'list', mount: 'always',
}
