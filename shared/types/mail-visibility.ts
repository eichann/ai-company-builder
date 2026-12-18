/**
 * Who reads a sent mail, per company (owner decision 2026-12-13; rule: `shared/core/mail-visibility.ts`,
 * outbound-mail.md "Who reads a sent mail").
 *
 * - `GET /api/companies/:companyId/mail-visibility` (owner/admin) → `MailVisibilityView`.
 * - `PUT` the same (owner/admin) `MailVisibilityInput` → `MailVisibilityView`. Widening (C→B, B→A, C→A) without
 *   `confirmWiden: true` → 409 `MAIL_VISIBILITY_CONFIRM_WIDEN`, nothing changed: the screen asks first.
 */
import type { MailVisibility } from '../core/mail-visibility'

export interface MailVisibilityView {
  level: MailVisibility
  /** null = never changed (the starting value, `MAIL_VISIBILITY_DEFAULT`). */
  updatedAt: string | null
  updatedByName: string | null
}

export interface MailVisibilityInput {
  level: MailVisibility
  /** The person confirmed 「これまでに送ったメールも、案件のメンバーに見えるようになります」 (needed only to widen). */
  confirmWiden?: boolean
}
