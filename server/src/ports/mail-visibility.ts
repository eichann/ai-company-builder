/**
 * Who reads a sent mail, per company (services/mail/mail-visibility.ts; outbound-mail.md "Who reads a sent mail"), behind
 * the company handle: every method is limited to the handle's company.
 */
import type { MailVisibility } from '../../shared/core/mail-visibility'

export interface StoredMailVisibility {
  level: MailVisibility
  updatedAt: string
  updatedBy: string
}

export interface MailVisibilityRepository {
  /** null = never set: the default (`MAIL_VISIBILITY_DEFAULT`), for companies made before the setting too. */
  get(): StoredMailVisibility | null
  save(stored: StoredMailVisibility): void
}
