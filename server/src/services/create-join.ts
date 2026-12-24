/**
 * A record prepared from a meeting, joined to that meeting and its 相手 by the approval that makes it (owner decision
 * 2026-12-24). The card says before the press what is joined and who will read part of the meeting; the press sends
 * back the digest of what was drawn, and only that is joined:
 *
 * - judged with the rights of the one who presses: a meeting they may not choose for is not joined (`not-yours`; its
 *   own people choose afterwards), and one that already belongs somewhere is left alone (`taken`);
 * - built again before the send, when the 相手 is written and when the meeting is linked (with the record made): another
 *   digest joins nothing;
 * - nothing is guessed: the 相手 is the meeting's own, in the one link that takes it (shared/core/create-join.ts).
 *
 * To drop the feature: this file, the core rule, and its callers in approvals.ts.
 */
import { counterpartLinkOf } from '../../shared/core/create-join'
import { canonicalJson } from '../../shared/core/fixed-content'
import { implementsInterface, type TypeDefinition } from '../../shared/core/record-types'
import type { ApprovalJoin } from '../../shared/types/approvals'
import type { ViewersLabel } from '../../shared/core/viewers'
import { hashCanonical } from '../lib/content-hash'
import type { RecordRow } from '../ports/records'
import type { Member } from './access'
import type { Outcome } from './outcome'

/** A meeting as this member may choose for it now (services/minutes.ts `bundleStanding`); null: not theirs to know of. */
interface MeetingStanding {
  title: string
  how: 'link' | 'not-yours' | 'taken'
  /** The record it belongs to now, when there is one. */
  bundleId: string | null
  /** Its 相手, when the member reads it. */
  counterpart: { id: string; title: string; type: string } | null
}

/** The meeting side, bound once by composition (minutes.ts; `link` is `linkBundle`: the assignee, an admin or its list). */
export interface MeetingJoinPort {
  standing(member: Member, meetingId: string): MeetingStanding | null
  link(member: Member, meetingId: string, bundleId: string): Promise<Outcome<unknown>>
}

/** Who reads a record, made or not yet, as `member` is told; null when they would not read it (services/viewers.ts). */
export type ReadersOf = (member: Member, row: RecordRow) => { label: ViewersLabel; readers: string[] } | null

export interface CreateJoin {
  view: ApprovalJoin & { digest: string }
  /** The meeting belongs to another record now. */
  elsewhere: boolean
  /** The new record's links to write with it. */
  links: Record<string, string[]>
}

/** What approving would join for `member`, `row` being the record it makes (or made); null: nothing to say. */
export function createJoinOf(
  ports: { meetings: MeetingJoinPort; readersOf: ReadersOf; typeOf: (name: string) => TypeDefinition | undefined }, member: Member,
  input: { meetingId: string; type: TypeDefinition; row: RecordRow },
): CreateJoin | null {
  const { meetingId, type, row } = input
  if (!implementsInterface(type, 'bundle')) return null
  // A type that names its readers by the record's own 担当 or a role: who will read it cannot be said before it is made.
  if (type.audience) return null
  const meeting = ports.meetings.standing(member, meetingId)
  const who = meeting ? ports.readersOf(member, row) : null
  if (!meeting || !who) return null
  const counterpartType = meeting.counterpart ? ports.typeOf(meeting.counterpart.type) : undefined
  const link = counterpartType ? counterpartLinkOf(type, counterpartType) : null
  const counterpart = link && meeting.counterpart ? meeting.counterpart : null
  const how = meeting.bundleId === row.id ? 'linked' : meeting.how
  const digest = hashCanonical(canonicalJson({ meetingId, how, link, counterpart: counterpart?.id ?? null, readers: [...who.readers].sort() }))
  return {
    view: {
      meetingId, meetingTitle: meeting.title, meeting: how, typeLabel: type.label, viewers: how === 'link' ? who.label : null,
      counterpart: counterpart && link ? { label: type.links[link].label, title: counterpart.title } : null, digest,
    },
    elsewhere: meeting.bundleId !== null && meeting.bundleId !== row.id,
    links: counterpart && link ? { [link]: [counterpart.id] } : {},
  }
}
