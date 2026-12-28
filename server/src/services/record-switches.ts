/**
 * 「画面に出す物」: which kinds of records each member uses, within the company's 最初の値
 * (`.claude/rules/tasks.md` "Each member's record switches"). The rule is shared/core/record-switches.ts; both
 * documents are behind the company handle (`tasks.memberRecordSwitches` / `companyRecordSwitches`).
 *
 * - Only what was chosen is stored: a member who never chose a switch follows the company's value, read each time.
 * - A member reads and changes only their own; the company's is the owners' and admins' to change.
 * - Not a permission: no read check asks it, and no record changes with it.
 */
import { companyDefaultOf, parseRecordSwitchChange, parseRecordSwitchSet, RECORD_SWITCHES, recordSwitchAnswer, type RecordSwitch, type RecordSwitchSet } from '../../shared/core/record-switches'
import type { MyRecordSwitches, RecordSwitchDefaults } from '../../shared/types/record-switches'
import type { AccountDirectory } from '../ports/accounts'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import { hasFullAccess, requireFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'

export const RECORD_SWITCH_DEFAULTS_FORBIDDEN = 'Only owners and admins can change what members start with'

export interface RecordSwitchesDeps {
  companyData: CompanyDataSource
  memberships: MembershipRepository
  accounts: AccountDirectory
  clock: Clock
  /** After a change: the apps it concerns read again — that member's, or (`userId` null) everyone's. No content. */
  changed?(companyId: string, userId: string | null): void
  /** F20: the kinds for which work the company requires still runs for the member (record-switch-work.ts). Absent: none. */
  requiredKindsFor?(companyId: string, userId: string): ReadonlySet<RecordSwitch>
}

function parsed(raw: string | null): RecordSwitchSet {
  if (raw === null) return {}
  try { return parseRecordSwitchSet(JSON.parse(raw)) } catch { return {} }
}

/** As `parsed`, but a document that cannot be read — or whose value for `which` cannot — throws instead of reading as never set. */
function readable(raw: string | null, which: RecordSwitch): RecordSwitchSet {
  if (raw === null) return {}
  const doc = JSON.parse(raw) as unknown
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('unreadable')
  const set = parseRecordSwitchSet(doc)
  if (which in doc && set[which] === undefined) throw new Error('unreadable')
  return set
}

const answerOf = (company: string | null, member: string | null, which: RecordSwitch): { show: boolean; runs: boolean } => {
  const { show, runs } = recordSwitchAnswer(readable(company, which), readable(member, which), which)
  return { show, runs }
}

/** One value per switch. */
function perSwitch<T>(value: (which: RecordSwitch) => T): Record<RecordSwitch, T> {
  return Object.fromEntries(RECORD_SWITCHES.map(s => [s, value(s)])) as Record<RecordSwitch, T>
}

export function createRecordSwitches(deps: RecordSwitchesDeps) {
  const repo = (companyId: string) => deps.companyData.forCompany(companyId).tasks
  const companySet = (companyId: string) => parsed(repo(companyId).companyRecordSwitches()?.defaults ?? null)
  const memberSet = (companyId: string, userId: string) => parsed(repo(companyId).memberRecordSwitches(userId))

  function tell(companyId: string, userId: string | null): void {
    try { deps.changed?.(companyId, userId) } catch { /* the apps read again on their own */ }
  }

  function mine(member: Member): MyRecordSwitches {
    const company = companySet(member.companyId)
    const own = memberSet(member.companyId, member.userId)
    let required: ReadonlySet<RecordSwitch> = new Set()
    try { required = deps.requiredKindsFor?.(member.companyId, member.userId) ?? required } catch { /* the note is only a note */ }
    return {
      switches: perSwitch(s => {
        const answer = recordSwitchAnswer(company, own, s)
        return { ...answer, chosen: own[s] ?? null, companyDefault: companyDefaultOf(company, s), ...(!answer.runs && required.has(s) ? { requiredRuns: true } : {}) }
      }),
    }
  }

  /** Per switch, the current members who never chose it: whose screen the company's value decides. */
  function following(companyId: string): Record<RecordSwitch, number> {
    const choices = deps.memberships.listByCompany(companyId).map(m => memberSet(companyId, m.user_id))
    return perSwitch(s => choices.filter(own => own[s] === undefined).length)
  }

  function defaults(member: Member): RecordSwitchDefaults {
    const stored = repo(member.companyId).companyRecordSwitches()
    const company = parsed(stored?.defaults ?? null)
    const by = stored?.updatedBy ?? null
    const canEdit = hasFullAccess(member.role)
    return {
      defaults: perSwitch(s => companyDefaultOf(company, s)),
      canEdit,
      updatedAt: stored?.updatedAt ?? null,
      updatedBy: by,
      updatedByName: by ? deps.accounts.byIds([by]).get(by)?.name ?? null : null,
      // Who chose what is the member's own business: only the people who change the company's value see the counts.
      ...(canEdit ? { following: following(member.companyId), members: deps.memberships.listByCompany(member.companyId).length } : {}),
    }
  }

  /**
   * What the intake, the notices and the AI ask (composition.ts hands them this answer, never the settings): is the kind
   * shown to this member, does it run by itself for them? A read that fails changes nothing (on, as if never set) —
   * except 来た連絡, which then reads nothing: a member's mail is never read on a setting nobody could read.
   */
  function answer(companyId: string, userId: string, which: RecordSwitch): { show: boolean; runs: boolean } {
    return read(companyId, userId, which) ?? { show: true, runs: which !== 'messages' }
  }

  /** The stored answer, or null when it could not be read. */
  function read(companyId: string, userId: string, which: RecordSwitch): { show: boolean; runs: boolean } | null {
    try {
      const tasks = repo(companyId)
      return answerOf(tasks.companyRecordSwitches()?.defaults ?? null, tasks.memberRecordSwitches(userId), which)
    } catch {
      return null
    }
  }

  /** Does 来た連絡 come in for the member? null = it could not be read (their mailbox is asked again later, nothing skipped). */
  const takesMessages = (companyId: string, userId: string): boolean | null => read(companyId, userId, 'messages')?.runs ?? null

  /**
   * The kinds a member does not have shown, for one piece of work over many notices: the company's row is read once, a
   * member's once. A kind that cannot be read counts as shown.
   */
  function hiddenKinds(companyId: string): (userId: string) => ReadonlySet<RecordSwitch> {
    const tasks = repo(companyId)
    const seen = new Map<string, ReadonlySet<RecordSwitch>>()
    let company: string | null | undefined
    return (userId) => {
      let kinds = seen.get(userId)
      if (!kinds) {
        try {
          if (company === undefined) company = tasks.companyRecordSwitches()?.defaults ?? null
          const own = tasks.memberRecordSwitches(userId)
          kinds = new Set(RECORD_SWITCHES.filter(s => { try { return !answerOf(company ?? null, own, s).show } catch { return false } }))
        } catch { kinds = new Set() }
        seen.set(userId, kinds)
      }
      return kinds
    }
  }

  return {
    answer,
    takesMessages,
    hiddenKinds,

    /** GET …/me/record-switches (any member): their own. */
    mine,

    /** PUT …/me/record-switches { switch, value } (any member, their own only). */
    setMine(member: Member, body: unknown): Outcome<MyRecordSwitches> {
      const change = parseRecordSwitchChange(body)
      if ('error' in change) return refuse('bad-request', change.error)
      const next: RecordSwitchSet = { ...memberSet(member.companyId, member.userId), [change.which]: change.value }
      repo(member.companyId).saveMemberRecordSwitches(member.userId, JSON.stringify(next), deps.clock.now())
      tell(member.companyId, member.userId)
      return ok(mine(member))
    },

    /** GET …/record-switch-defaults (any member). */
    defaults,

    /** PUT …/record-switch-defaults { switch, value } (owner / admin). Check order: who → body. */
    setDefault(member: Member, body: unknown): Outcome<RecordSwitchDefaults> {
      const allowed = requireFullAccess(member, RECORD_SWITCH_DEFAULTS_FORBIDDEN)
      if (!allowed.ok) return allowed
      const change = parseRecordSwitchChange(body)
      if ('error' in change) return refuse('bad-request', change.error)
      const next: RecordSwitchSet = { ...companySet(member.companyId), [change.which]: change.value }
      repo(member.companyId).saveCompanyRecordSwitches(JSON.stringify(next), member.userId, deps.clock.now())
      tell(member.companyId, null)
      return ok(defaults(member))
    },
  }
}

export type RecordSwitches = ReturnType<typeof createRecordSwitches>
