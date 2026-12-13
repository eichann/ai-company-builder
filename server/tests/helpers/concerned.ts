/**
 * The rule of who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`), built the way
 * composition.ts builds it, for tests that make the reading services themselves.
 */
import type { CompanyDataSource } from '../../src/ports/company-data'
import { concernedReadingOf, createApprovalAccess } from '../../src/services/approval-access'
import { createFixedPayloads } from '../../src/services/fixed-payloads'
import type { ConcernedReading } from '../../src/services/record-access'

export function concernedOver(companyData: CompanyDataSource, managedFolders: (companyId: string, userId: string) => string[] = () => []): ConcernedReading {
  return concernedReadingOf(companyData, createApprovalAccess({ companyData, fixed: createFixedPayloads({ companyData, clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() } }), managedFolders }))
}
