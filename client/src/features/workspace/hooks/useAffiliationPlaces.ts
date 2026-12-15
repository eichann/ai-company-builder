import { useMemo } from 'react'
import type { BundleKind } from '../../../../../shared/types/records'
import { affiliationPlaces, type AffiliationPlaces, type WorkPlace } from '../affiliation'
import { useMyAffiliation } from './useMyAffiliation'

/**
 * Every place the screen takes from 所属 in this company (`affiliationPlaces`): the member's departments, the home folder
 * and its 案件・プロジェクト kind, where a request goes and where a Skill may be made on this PC. The screen only receives
 * it (design memo §3). `unreadBundleKind`: the company's own kind, while 所属 is not readable.
 */
export function useAffiliationPlaces(
  companyId: string | undefined,
  departments: ReadonlyArray<WorkPlace & { folder: string }>,
  departmentsRead: 'loading' | 'failed' | 'ready',
  isDownloaded: (folder: string) => boolean,
  unreadBundleKind: () => BundleKind | null,
): AffiliationPlaces {
  const read = useMyAffiliation(companyId)
  return useMemo(() => affiliationPlaces({ read, departments, departmentsRead, isDownloaded, unreadBundleKind }),
    [read, departments, departmentsRead, isDownloaded, unreadBundleKind])
}
