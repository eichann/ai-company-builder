import { useMemo } from 'react'
import { affiliationPlaces, type AffiliationPlaces, type WorkPlace } from '../affiliation'
import { useMyAffiliation } from './useMyAffiliation'

/**
 * Every place the screen takes from 所属 in this company (`affiliationPlaces`): the member's departments, the home folder,
 * where a request goes and where a Skill may be made on this PC. The screen only receives it (design memo §3).
 */
export function useAffiliationPlaces(
  companyId: string | undefined,
  departments: ReadonlyArray<WorkPlace & { folder: string }>,
  departmentsRead: 'loading' | 'failed' | 'ready',
  isDownloaded: (folder: string) => boolean,
): AffiliationPlaces {
  const read = useMyAffiliation(companyId)
  return useMemo(() => affiliationPlaces({ read, departments, departmentsRead, isDownloaded }), [read, departments, departmentsRead, isDownloaded])
}
