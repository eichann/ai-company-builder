/** 見守り (services/site-watches.ts): what a member asked to be watched, and what came about. Bound to one company. */
import type { WatchEndReason, WatchEventKind, SiteWatchState } from '../../shared/core/site-watches'

export interface SiteWatchRow {
  id: string
  userId: string
  pressId: string
  recordId: string
  /** The member's words; all four null once cleared. */
  title: string | null
  until: string | null
  site: string | null
  keys: string[] | null
  due: string | null
  createdAt: string
  lookId: string | null
  lookStartedAt: string | null
  /** When a look last answered, and how it stood then. */
  checkedAt: string | null
  lastState: SiteWatchState | null
  lastSaid: string | null
  unsureCount: number
  nextAt: string
  endedAt: string | null
  endReason: WatchEndReason | null
}

export interface SiteWatchEventRow { seq: number; kind: WatchEventKind; at: string }

export interface SiteWatchRepository {
  /** False when this press was kept before, or the record or the thing has one in force (nothing written). */
  insert(row: { id: string; userId: string; pressId: string; recordId: string; title: string; until: string; site: string; keys: string[]; thingKey: string; due: string | null; at: string }): boolean
  byId(id: string): SiteWatchRow | null
  byPress(userId: string, pressId: string): SiteWatchRow | null
  /** A member's own, newest first: every one in force, and those ended at or after `endedSince`. */
  recentOf(userId: string, endedSince: string): SiteWatchRow[]
  liveOf(userId: string): SiteWatchRow[]
  sameThing(userId: string, site: string, thingKey: string): boolean
  /** In force, by id after `after` (paging). */
  live(after: string, limit: number): SiteWatchRow[]
  startLook(id: string, lookId: string, at: string): boolean
  /** The newest look's one answer, written; false when it is not the newest, was answered, or the watch ended. */
  answer(id: string, lookId: string, seen: { at: string; state: SiteWatchState; said: string | null; unsureCount: number; nextAt: string }): boolean
  /** Ends it, once. */
  end(id: string, reason: WatchEndReason, at: string): boolean
  /** Adds what came about; its number among this watch's. */
  addEvent(id: string, kind: WatchEventKind, at: string): number
  events(id: string): SiteWatchEventRow[]
  /** Clears the words of those ended before `before`. */
  clearContent(before: string): void
}
