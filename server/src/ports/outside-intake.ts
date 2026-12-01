/**
 * The outside intake's storage (`.claude/rules/outside-events.md`), behind the company handle (`outsideIntake`):
 * every method is limited to the handle's company. The signing secret goes in and out only sealed.
 */
import type { SealedSecret } from './secret-cipher'

export interface OutsideIntakeRow {
  id: string
  pluginId: string
  /** The connector's connection the secret was made for (a new secret binds the connection of that moment). */
  connectionId: string
  enabled: boolean
  createdAt: string
  createdBy: string
  secretSetAt: string
  secretSetBy: string
  updatedAt: string
  updatedBy: string
}

export interface OutsideEventRow {
  id: string
  pluginId: string
  connectionId: string
  intakeId: string | null
  externalId: string
  type: string
  occurredAt: string
  receivedAt: string
  /** JSON of the declared fields. */
  fields: string
}

/** What `take` did with one event. */
export type OutsideTakeResult = 'taken' | 'duplicate' | 'over-limit'

export interface OutsideTakeLimits {
  /** Events taken through this intake since `minuteFrom` must stay under `perMinute`… */
  minuteFrom: string
  perMinute: number
  /** …and the company's since `dayFrom` under `perDay`. */
  dayFrom: string
  perDay: number
  /** Events received before this are forgotten (in the same transaction). */
  keepFrom: string
}

export interface OutsideIntakeRepository {
  intakes(): OutsideIntakeRow[]
  intake(id: string): OutsideIntakeRow | null
  byPlugin(pluginId: string): OutsideIntakeRow | null
  /** The sealed signing secret, for the service to open right before checking a signature. Throws on a corrupt row. */
  sealedSecret(id: string): SealedSecret | null
  /** A new intake; false when the plugin already has one (nothing written). */
  add(row: OutsideIntakeRow, secret: SealedSecret): boolean
  /** Replace the secret (the old one no longer opens anything) and bind the intake to `connectionId`. False: no such intake. */
  replaceSecret(id: string, secret: SealedSecret, connectionId: string, at: string, by: string): boolean
  /** Turn on / off. False: no such intake. */
  setEnabled(id: string, enabled: boolean, at: string, by: string): boolean
  /**
   * In one transaction: forget what is older than `keepFrom`; an event already kept (same plugin, connection and
   * outside id) → `duplicate`; over a limit → `over-limit` (nothing written); else it is kept → `taken`.
   */
  take(event: OutsideEventRow, limits: OutsideTakeLimits): OutsideTakeResult
  /** The newest events, newest first. */
  recentEvents(limit: number): OutsideEventRow[]
}
