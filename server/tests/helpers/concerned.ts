/**
 * The rule of who reads an approval request, a draft or a sent mail (record-access.ts `CONCERNED_TYPES`), built the
 * way composition.ts builds it, for tests that make the reading services themselves: a sent mail by the company's
 * stored 「送ったメールを見られる人」 (else the default), parties by `emailOf` (none given: the sender only).
 */
import type { CompanyDataSource } from '../../src/ports/company-data'
import { concernedReadingOf, createApprovalAccess } from '../../src/services/approval-access'
import { createFixedPayloads } from '../../src/services/fixed-payloads'
import type { ConcernedReading } from '../../src/services/record-access'
import { MAIL_VISIBILITY_DEFAULT } from '../../shared/core/mail-visibility'

export function concernedOver(
  companyData: CompanyDataSource,
  managedFolders: (companyId: string, userId: string) => string[] = () => [],
  emailOf: (userId: string) => string | null = () => null,
): ConcernedReading {
  return concernedReadingOf(
    companyData,
    createApprovalAccess({ companyData, fixed: createFixedPayloads({ companyData, clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() } }), managedFolders }),
    { visibility: id => companyData.forCompany(id).mailVisibility.get()?.level ?? MAIL_VISIBILITY_DEFAULT, emailOf },
  )
}
