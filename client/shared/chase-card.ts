/**
 * The offer to chase an application already filed (「承認されるまで、催促を任せますか？」): main holds what stands on it, the
 * card holds its id alone, so a stored conversation keeps no number, no name and no picture. Pure.
 */
import { appCardKind } from './app-card'
import type { ReminderNeed, ReminderOffer } from './reminder-views'

export interface ChaseCardRef { id: string; companyId: string }

const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(v)

export function readChaseCardRef(data: unknown): ChaseCardRef | undefined {
  const d = (data ?? {}) as Record<string, unknown>
  return isId(d.id) && isId(d.companyId) ? { id: d.id, companyId: d.companyId } : undefined
}

/** `offer`: waits for the member's press; `needs`: what they must allow before it can count. `done`: entrusted, drawn from the row's own reminders from then on. */
export type ChaseCardState =
  | { is: 'offer'; title: string; number: string; stateLabel: string; pictures: string[]; offer: ReminderOffer; needs?: ReminderNeed }
  | { is: 'done'; recordId: string }

export const CHASE_CARD = appCardKind({ partType: 'data-chase', idPrefix: 'chase', field: 'chaseCards', read: readChaseCardRef })
