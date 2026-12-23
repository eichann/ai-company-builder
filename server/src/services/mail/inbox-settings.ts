/**
 * The company's intake settings (受信の設定, `shared/core/intake-settings.ts`): who reads and changes them, and what they
 * say about an address (身内 by mail).
 */
import { companyDomains, parseIntakeSettings } from '../../../shared/core/intake-settings'
import { emailDomain, normalizeEmail } from '../../../shared/core/mail'
import { findPrivateScope } from '../../../shared/core/permissions'
import type { InboxSettingsView } from '../../../shared/types/inbox'
import { hasFullAccess, type Member, ok, refuse, type Outcome, type InboxContext } from './inbox-core'

export const INBOX_SETTINGS_FORBIDDEN = 'Only owners and admins can change the intake settings'

export function createInboxSettings(ctx: InboxContext) {
  const { deps, clock, handleOf, settingsOf } = ctx
  function view(member: Member): InboxSettingsView {
    const stored = handleOf(member.companyId).inbox.settings()
    return { settings: settingsOf(member.companyId), canEdit: hasFullAccess(member.role), updatedAt: stored?.updatedAt ?? null, updatedBy: stored?.updatedBy ?? null }
  }

  return {
    /** The company's own mail domains (the settings' and the members' own, never free mail): who is 身内 by mail. */
    internalDomains(companyId: string): string[] {
      return companyDomains(settingsOf(companyId), deps.memberAddresses(companyId).map(m => m.email))
    },

    /**
     * Someone of the company by mail: a member's own address (free mail too), or an address of the company's domains.
     * The thread's 「（社外）」 mark (outbound-mail.md "Replies"); an address only, never a name.
     */
    insideAddress(companyId: string, address: string): boolean {
      const e = normalizeEmail(address)
      if (!e) return false
      const members = deps.memberAddresses(companyId)
      if (members.some(m => normalizeEmail(m.email) === e)) return true
      return companyDomains(settingsOf(companyId), members.map(m => m.email)).includes(emailDomain(e))
    },

    /** The settings view (GET /inbox-settings): every member reads them; owners and admins change them. */
    view,

    update(member: Member, body: unknown): Outcome<InboxSettingsView> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', INBOX_SETTINGS_FORBIDDEN)
      const r = parseIntakeSettings(body)
      if ('error' in r) return refuse('bad-request', r.error, { code: 'BAD_SETTINGS' })
      // A shared address's mail is read by its folder's readers: never a private folder (its name never leaks).
      const scopes = handleOf(member.companyId).scopes.listWithRules()
      if (r.value.sharedAddresses.some(s => findPrivateScope(scopes, s.folder))) {
        return refuse('bad-request', '共有の受付アドレスの部署には、非公開のフォルダを選べません', { code: 'BAD_SETTINGS' })
      }
      handleOf(member.companyId).inbox.saveSettings(JSON.stringify(r.value), clock.now(), member.userId)
      return ok(view(member))
    },
  }
}

export type InboxSettings = ReturnType<typeof createInboxSettings>
