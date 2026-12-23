/**
 * Who reads a sent mail, as a company setting (owner decision 2026-12-13; outbound-mail.md "Who reads a sent mail";
 * the rule: `shared/core/mail-visibility.ts`, applied on every road by mail-reading.ts `mailReadingOf`).
 *
 * - No row = `MAIL_VISIBILITY_DEFAULT` (当事者だけ（チームには送ったことだけ）), the existing companies included.
 * - Owners and admins read and change it. Widening (C→B, B→A, C→A) shows mail already sent to more people, so it
 *   needs `confirmWiden: true` (the screen's 「これまでに送ったメールも、案件のメンバーに見えるようになります」) —
 *   else 409 `MAIL_VISIBILITY_CONFIRM_WIDEN` and nothing changes. Narrowing needs nothing.
 * - Every change is kept in `permission_history` (`mail-visibility`: from, to; who and when), in the same transaction
 *   as the setting.
 */
import { isMailVisibility, MAIL_VISIBILITY_DEFAULT, MAIL_VISIBILITY_WIDEN_CONFIRM, mailVisibilityWidens, type MailVisibility } from '../../../shared/core/mail-visibility'
import type { MailVisibilityView } from '../../../shared/types/mail-visibility'
import type { AccountDirectory } from '../../ports/accounts'
import type { Clock } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { Transactions } from '../../ports/transactions'
import { requireFullAccess, type Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'

export const MAIL_VISIBILITY_FORBIDDEN = 'Only owners and admins can change who reads sent mail'
export const MAIL_VISIBILITY_BAD_BODY = 'Expected { level: "place" | "parties_notice" | "parties", confirmWiden?: boolean }'

export interface MailVisibilityDeps {
  companyData: CompanyDataSource
  accounts: AccountDirectory
  clock: Clock
  transactions: Transactions
}

export function createMailVisibilityService(deps: MailVisibilityDeps) {
  const { companyData, accounts, clock } = deps

  const levelOf = (companyId: string): MailVisibility => companyData.forCompany(companyId).mailVisibility.get()?.level ?? MAIL_VISIBILITY_DEFAULT

  function view(companyId: string): MailVisibilityView {
    const stored = companyData.forCompany(companyId).mailVisibility.get()
    if (!stored) return { level: MAIL_VISIBILITY_DEFAULT, updatedAt: null, updatedByName: null }
    return { level: stored.level, updatedAt: stored.updatedAt, updatedByName: accounts.byIds([stored.updatedBy]).get(stored.updatedBy)?.name ?? null }
  }

  return {
    /** The level in force now: what every read of a sent mail asks (never cached: a change applies at once). */
    levelOf,

    /** GET …/mail-visibility (owner/admin). */
    get(member: Member): Outcome<MailVisibilityView> {
      const role = requireFullAccess(member, MAIL_VISIBILITY_FORBIDDEN)
      if (!role.ok) return role
      return ok(view(member.companyId))
    },

    /** PUT …/mail-visibility (owner/admin): `{ level, confirmWiden? }`. */
    update(member: Member, body: unknown): Outcome<MailVisibilityView> {
      const role = requireFullAccess(member, MAIL_VISIBILITY_FORBIDDEN)
      if (!role.ok) return role
      const b = body as { level?: unknown; confirmWiden?: unknown } | null
      if (!b || typeof b !== 'object' || !isMailVisibility(b.level) || (b.confirmWiden !== undefined && typeof b.confirmWiden !== 'boolean')) {
        return refuse('bad-request', MAIL_VISIBILITY_BAD_BODY)
      }
      const to = b.level
      const handle = companyData.forCompany(member.companyId)
      const result = deps.transactions.run((): Outcome<null> => {
        const from = levelOf(member.companyId)
        if (from === to) return ok(null)
        if (mailVisibilityWidens(from, to) && b.confirmWiden !== true) {
          return refuse('conflict', `${MAIL_VISIBILITY_WIDEN_CONFIRM}。確かめてから変えてください。`, { code: 'MAIL_VISIBILITY_CONFIRM_WIDEN', from, to })
        }
        const at = clock.now()
        handle.mailVisibility.save({ level: to, updatedAt: at, updatedBy: member.userId })
        handle.permissionHistory.append({ action: 'mail-visibility', detail: { from, to }, at, byUser: member.userId })
        return ok(null)
      })
      if (!result.ok) return result
      return ok(view(member.companyId))
    },
  }
}

export type MailVisibilityService = ReturnType<typeof createMailVisibilityService>
