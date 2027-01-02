/**
 * 見守り (the rule: shared/core/site-watches.ts). The member's app looks at a site and says how the thing stands; the server
 * decides what that ends and tells the member. **It sends nothing to anybody**: it has no sender and needs no permission
 * to send or to receive.
 *
 * - One ends once (`end` takes only one in force), and what came about is written and told in that same transaction.
 * - What could not be told (`unsure`) is never `met`; kept looking, and said to the member when it goes on.
 * - Kept of the screen: one short word of the state (`watchSaid`), and times. Never logged: words, sites, what was seen.
 */
import {
  watchAfterLook, watchByClock, watchNoticeText, watchOutsideText, watchProblem, watchSaid, watchThingKey, WATCH_LIMITS as L, WATCH_REFUSALS,
  type SiteWatchPlan, type WatchEndReason, type WatchEventKind, type WatchSeen, type SiteWatchState,
} from '../../shared/core/site-watches'
import { addDays } from '../../shared/core/business-days'
import { companyNow, companyTimeMs } from '../../shared/core/calendar'
import { LOOK_FRESH_MS } from '../../shared/core/entrusted-reminders'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { SiteWatchRow } from '../ports/site-watches'
import type { Transactions } from '../ports/transactions'
import { logError, logId } from '../lib/error-log'

const PAGE = 200
const NOTICE_KEY = /^site_watch:([^:]{1,100}):(\d{1,6})$/

export interface SiteWatchDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  isMember: (companyId: string, userId: string) => boolean
  /** The record as this member reads it now. `gone`: known not to be theirs; `unsure`: it cannot be told now. */
  recordNow: (companyId: string, userId: string, recordId: string) => 'read' | 'gone' | 'unsure'
  timeZoneOf: (companyId: string) => string
  /** Keeps a notice for the member, in the transaction of what it tells. */
  tell: (companyId: string, userId: string, key: string) => undefined
}

export interface WatchOwner { companyId: string; userId: string }

export interface SiteWatchView {
  id: string
  kind: 'watch'
  recordId: string
  title: string | null
  until: string | null
  site: string | null
  keys: string[] | null
  due: string | null
  createdAt: string
  checkedAt: string | null
  state: SiteWatchState | null
  said: string | null
  nextAt: string | null
  endedAt: string | null
  endReason: WatchEndReason | null
}

export type WatchAnswer<T> = { ok: true; value: T } | { ok: false; refused: keyof typeof WATCH_REFUSALS | 'bad_plan'; say: string }
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value })
const no = (refused: keyof typeof WATCH_REFUSALS) => ({ ok: false as const, refused, say: WATCH_REFUSALS[refused] })

export function createSiteWatches(deps: SiteWatchDeps) {
  const repo = (companyId: string) => deps.companyData.forCompany(companyId).siteWatches
  const dayOf = (companyId: string, at: string) => companyNow(Date.parse(at), deps.timeZoneOf(companyId)).slice(0, 10)
  const today = (companyId: string) => dayOf(companyId, deps.clock.now())
  const own = (who: WatchOwner, id: string) => {
    const w = repo(who.companyId).byId(id)
    return w && w.userId === who.userId ? w : null
  }

  function viewOf(companyId: string, w: SiteWatchRow): SiteWatchView {
    const reads = deps.recordNow(companyId, w.userId, w.recordId) === 'read'
    return {
      id: w.id, kind: 'watch', recordId: w.recordId, title: reads ? w.title : null, until: reads ? w.until : null, site: reads ? w.site : null, keys: reads ? w.keys : null,
      due: w.due, createdAt: w.createdAt, checkedAt: w.checkedAt, state: w.lastState, said: reads ? w.lastSaid : null,
      nextAt: w.endedAt === null ? w.nextAt : null, endedAt: w.endedAt, endReason: w.endReason,
    }
  }

  /** Written and told, in the caller's transaction. */
  function came(companyId: string, w: SiteWatchRow, kind: WatchEventKind): void {
    const seq = repo(companyId).addEvent(w.id, kind, deps.clock.now())
    deps.tell(companyId, w.userId, `site_watch:${w.id}:${seq}`)
  }
  /** Ends it once; the member's own stop, and one who left, are told nothing. */
  function end(companyId: string, w: SiteWatchRow, reason: WatchEndReason): boolean {
    if (!repo(companyId).end(w.id, reason, deps.clock.now())) return false
    if (reason !== 'person' && reason !== 'owner_gone') came(companyId, w, reason)
    return true
  }
  /** Whether the owner's side still stands; ends it when known not to. */
  function gone(companyId: string, w: SiteWatchRow): boolean {
    if (!deps.isMember(companyId, w.userId)) { end(companyId, w, 'owner_gone'); return true }
    if (deps.recordNow(companyId, w.userId, w.recordId) !== 'gone') return false
    end(companyId, w, 'record_gone')
    return true
  }

  /** From when the next look may be made: sooner after one that could not tell, and right after its day. */
  function nextAt(companyId: string, w: SiteWatchRow, state: SiteWatchState): string {
    const now = deps.clock.nowMs()
    let next = now + (state === 'unsure' ? L.unsureAgainMs : L.everyMs)
    const after = w.due === null ? NaN : companyTimeMs(`${addDays(w.due, 1)}T00:00`, deps.timeZoneOf(companyId))
    if (after > now && after < next) next = after
    return new Date(next).toISOString()
  }

  return {
    /** The member's request, from their own session. `pressId`: the app's id of it; again, it is the same watch. */
    register(who: WatchOwner, plan: SiteWatchPlan, pressId: string): WatchAnswer<SiteWatchView> {
      if (!/^[A-Za-z0-9_-]{8,100}$/.test(pressId)) return no('bad_press')
      return deps.transactions.run((): WatchAnswer<SiteWatchView> => {
        const before = repo(who.companyId).byPress(who.userId, pressId)
        if (before) return ok(viewOf(who.companyId, before))
        if (!deps.isMember(who.companyId, who.userId) || deps.recordNow(who.companyId, who.userId, plan.recordId) !== 'read') return no('no_record')
        const problem = watchProblem(plan, today(who.companyId))
        if (problem) return { ok: false, refused: 'bad_plan', say: problem }
        const thingKey = watchThingKey(plan.keys)
        if (repo(who.companyId).sameThing(who.userId, plan.site, thingKey)) return no('same_thing')
        if (repo(who.companyId).liveOf(who.userId).length >= L.live) return no('too_many')
        const id = deps.ids.newId()
        const { recordId, title, until, site, keys, due } = plan
        if (!repo(who.companyId).insert({ id, userId: who.userId, pressId, recordId, title, until, site, keys, thingKey, due, at: deps.clock.now() })) return no('in_force')
        return ok(viewOf(who.companyId, own(who, id)!))
      })
    },

    /** The member's own, newest first: in force, and ended while their words are kept. */
    listOwn(who: WatchOwner): SiteWatchView[] {
      return repo(who.companyId).recentOf(who.userId, new Date(deps.clock.nowMs() - L.textDays * 86_400_000).toISOString()).map(w => viewOf(who.companyId, w))
    },

    stop(who: WatchOwner, id: string): WatchAnswer<SiteWatchView> {
      return deps.transactions.run((): WatchAnswer<SiteWatchView> => {
        const w = own(who, id)
        if (!w) return no('not_found')
        end(who.companyId, w, 'person')
        return ok(viewOf(who.companyId, own(who, id)!))
      })
    },

    /** A look begins now, by the server's clock: the newest one's answer counts. */
    startLook(who: WatchOwner, id: string): WatchAnswer<{ lookId: string }> {
      if (!own(who, id)) return no('not_found')
      const lookId = deps.ids.newId()
      return repo(who.companyId).startLook(id, lookId, deps.clock.now()) ? ok({ lookId }) : no('not_found')
    },

    /** What the look saw. Taken once. */
    answer(who: WatchOwner, id: string, lookId: string, seen: WatchSeen): WatchAnswer<{ is: 'ended'; why: WatchEndReason | null } | { is: 'noted' }> {
      return deps.transactions.run((): WatchAnswer<{ is: 'ended'; why: WatchEndReason | null } | { is: 'noted' }> => {
        const w = own(who, id)
        if (!w) return no('not_found')
        if (w.endedAt !== null) return ok({ is: 'ended', why: w.endReason })
        const age = deps.clock.nowMs() - Date.parse(w.lookStartedAt ?? '')
        if (w.lookId !== lookId || !(age >= 0 && age <= LOOK_FRESH_MS)) return no('look_over')
        if (gone(who.companyId, w)) return ok({ is: 'ended', why: own(who, id)!.endReason })
        const unsureCount = seen.is === 'unsure' ? w.unsureCount + 1 : 0
        const said = seen.is === 'unsure' ? null : watchSaid(seen.said)
        if (!repo(who.companyId).answer(id, lookId, { at: deps.clock.now(), state: seen.is, said, unsureCount, nextAt: nextAt(who.companyId, w, seen.is) })) return no('look_over')
        const why = watchAfterLook(w.due, today(who.companyId), seen.is)
        if (why) { end(who.companyId, w, why); return ok({ is: 'ended', why }) }
        // Once as it becomes so; a look that tells again begins the count anew.
        if (unsureCount === L.unsureTold) came(who.companyId, w, 'unreadable')
        return ok({ is: 'noted' })
      })
    },

    /** A notice's words for `member`, and the record it opens; null: not theirs. */
    notice(who: WatchOwner, key: string | null): { text: string; outside: string; recordId: string } | null {
      const [, id = '', seq = ''] = NOTICE_KEY.exec(key ?? '') ?? []
      const w = own(who, id)
      const event = w && repo(who.companyId).events(id).find(e => e.seq === Number(seq))
      if (!w || !event) return null
      const title = viewOf(who.companyId, w).title
      // Its words were cleared: nothing to say of it any more.
      if (title === null && event.kind !== 'record_gone') return null
      const text = watchNoticeText({
        kind: event.kind, title, said: w.lastSaid, due: w.due, day: dayOf(who.companyId, event.at),
        last: w.checkedAt === null || w.lastState === null ? null : { state: w.lastState, day: dayOf(who.companyId, w.checkedAt) },
      })
      return { text, outside: watchOutsideText(event.kind, title), recordId: w.recordId }
    },

    ownerLeft(companyId: string, userId: string): void {
      for (const w of repo(companyId).liveOf(userId)) end(companyId, w, 'owner_gone')
    },

    /** The clock's part: days that came, watches nobody could look at for long, and old words. */
    sweep(companyId: string): void {
      const now = deps.clock.nowMs()
      for (let page = repo(companyId).live('', PAGE); page.length > 0; page = repo(companyId).live(page[page.length - 1].id, PAGE)) {
        for (const { id } of page) {
          try {
            deps.transactions.run(() => {
              const w = repo(companyId).byId(id)
              if (!w || w.endedAt !== null || gone(companyId, w)) return
              const why = watchByClock(w.due, today(companyId), dayOf(companyId, w.createdAt))
              if (why) { end(companyId, w, why); return }
              const heard = w.checkedAt ?? w.createdAt
              if (now - Date.parse(heard) < L.silentDays * 86_400_000) return
              if (!repo(companyId).events(id).some(e => e.kind === 'not_looked' && e.at > heard)) came(companyId, w, 'not_looked')
            })
          } catch (err) { logError('site-watches', 'sweep of one failed', err, { watch: logId(id) }) }
        }
      }
      repo(companyId).clearContent(new Date(now - L.textDays * 86_400_000).toISOString())
    },
  }
}

export type SiteWatches = ReturnType<typeof createSiteWatches>
