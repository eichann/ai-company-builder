/**
 * The limits on receiving a push (push-check.md "Limits on receiving", owner decision 2026-12-14, audit 2026-12-05 中4):
 * one push's size (git enforces it: git-http hands `maxPushBytes()` to receive-pack) and the server's free disk (checked
 * here before git-http starts git). Both refusals tell the company's owners / admins (`push_refused`,
 * notifications.md): once per company and company day for a low disk, once per company, member and day for a push
 * that was too large — the notice's dedupe key decides (stored rows, so a restart or many pushes write nothing more).
 */
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { DiskSpace } from '../ports/disk-space'
import type { MembershipRepository } from '../ports/memberships'
import type { NotificationRow } from '../ports/notifications'
import { companyNow } from '../../shared/core/calendar'
import { hasFullAccess } from './access'
import { logError, logId } from '../lib/error-log'

export const PUSH_REFUSED_KIND = 'push_refused'

/** The two refusals as a notice's key names them: `push_refused:disk_low:<day>`, `push_refused:too_large:<day>:<member>`. */
export type PushRefusedReason = 'disk_low' | 'too_large'

function pushRefusedKey(reason: PushRefusedReason, day: string, pusherId: string | null): string {
  return reason === 'disk_low' ? `${PUSH_REFUSED_KIND}:disk_low:${day}` : `${PUSH_REFUSED_KIND}:too_large:${day}:${pusherId}`
}

/** Which refusal a `push_refused` notice tells of, from its key (the notices read it to build the text). */
export function pushRefusedReasonOf(dedupeKey: string | null): PushRefusedReason {
  return (dedupeKey ?? '').split(':')[1] === 'disk_low' ? 'disk_low' : 'too_large'
}

export interface PushLimitSettings {
  maxPushBytes: number
  minFreeDiskBytes: number
}

export interface PushLimitsDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  memberships: Pick<MembershipRepository, 'listByCompany'>
  disk: DiskSpace
  /** lib/config.ts `pushLimits`, read per call. */
  limits: () => PushLimitSettings
  timeZoneOf: (companyId: string) => string
  /** The push signal to those told (never fails the refusal). */
  noticesChanged?: (companyId: string, userIds: string[]) => void
}

export function createPushLimits(deps: PushLimitsDeps) {
  function tell(companyId: string, reason: PushRefusedReason, pusherId: string | null): void {
    try {
      // One reading of the clock: the key's day and the row's time are the same instant.
      const nowMs = deps.clock.nowMs()
      const key = pushRefusedKey(reason, companyNow(nowMs, deps.timeZoneOf(companyId)).slice(0, 10), pusherId)
      const at = new Date(nowMs).toISOString()
      const admins = deps.memberships.listByCompany(companyId).filter(m => hasFullAccess(m.role)).map(m => m.user_id)
      const rows: NotificationRow[] = admins.map(userId => ({
        id: deps.ids.newId(), userId, kind: PUSH_REFUSED_KIND, recordId: '', recordVersion: 0, action: '',
        actorId: pusherId, actorKind: pusherId ? 'human' : null, dedupeKey: key, createdAt: at, readAt: null,
      }))
      const written = new Set(deps.companyData.forCompany(companyId).notifications.insert(rows))
      const told = rows.filter(r => written.has(r.id)).map(r => r.userId)
      if (told.length > 0) deps.noticesChanged?.(companyId, told)
    } catch (err) {
      // The refusal stands whatever happens to its notice.
      logError('push-limits', 'could not tell the owners about a refused push', err, { company: logId(companyId) })
    }
  }

  return {
    /** The most one push may send (git's `receive.maxInputSize`). */
    maxPushBytes(): number {
      return deps.limits().maxPushBytes
    },

    /**
     * May the server receive a push into this company now? False while the free disk is under the floor (owners /
     * admins told, once a day) — and when the free space cannot be read (fail closed: logged, nobody told).
     */
    async roomToReceive(companyId: string): Promise<boolean> {
      let free: number
      try {
        free = await deps.disk.freeBytes()
      } catch (err) {
        logError('push-limits', 'cannot read the free disk space; refusing the push', err, { company: logId(companyId) })
        return false
      }
      if (free >= deps.limits().minFreeDiskBytes) return true
      tell(companyId, 'disk_low', null)
      return false
    },

    /** git refused a member's push as over `maxPushBytes()`: tell the owners / admins (once a day per member). */
    refusedTooLarge(companyId: string, userId: string): void {
      tell(companyId, 'too_large', userId)
    },
  }
}

export type PushLimits = ReturnType<typeof createPushLimits>
