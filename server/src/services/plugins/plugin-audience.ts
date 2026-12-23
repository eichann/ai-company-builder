/**
 * Who sees a business plugin's records (「見られる人」, plugins.md "Who sees its records", owner decision
 * 2026-12-11): owners / admins choose the whole company, or departments, groups and people. Until they do, its
 * records carry no audience and are read by their folder alone.
 *
 * The plugin points at one record audience (records.md "Audiences") for good: choosing again changes only who it
 * names, so every record in it follows at once. The first choice also gives it to what is already there — every
 * record of the plugin, through any connection, and what was made from them — in one transaction with the choice
 * itself: all or nothing. What comes later takes it when written (`pluginAudience`, asked inside the writer's
 * transaction). It holds whether the plugin is on, off or stopped.
 *
 * The audience only narrows: a person it names who cannot read the records' folder still does not see them
 * (`cannotReadFolder` says who, for the screen).
 */
import { FULL_ACCESS_ROLES } from '../../../shared/core/permissions'
import type { PluginAudiencePreview, PluginAudienceSubject, PluginAudienceView } from '../../../shared/types/plugins'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyData, CompanyDataSource } from '../../ports/company-data'
import type { MembershipRepository } from '../../ports/memberships'
import type { RecordAccessRow, RecordAudience } from '../../ports/records'
import type { Transactions } from '../../ports/transactions'
import { requireFullAccess, type Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { PLUGINS_FORBIDDEN } from './plugin-service-common'
import type { PluginService } from './plugins'
import { asksRule, audienceUserIds, BY_PLACE, recordReader, recordReaders, type ConcernedReading } from '../record-access'
import { recordsMadeFrom } from '../record-engine'

const SUBJECTS_MAX = 200
const PAGE = 500

/** The audience a record the plugin writes now is in; null = the company has chosen none. */
export function pluginAudience(handle: CompanyData, pluginId: string): RecordAudience | null {
  const chosen = handle.plugins.audience(pluginId)
  if (!chosen) return null
  // Never "none" for a chosen one that cannot be read: nobody but owners and admins.
  return handle.records.audience(chosen.audienceId) ?? { id: chosen.audienceId, subjects: [] }
}

export interface PluginAudienceDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  memberships: Pick<MembershipRepository, 'listByCompany'>
  plugins: Pick<PluginService, 'businessPlugin' | 'typeOwner'>
  /** The company's apps read their records again. */
  changed: (companyId: string) => void
  /** The one rule of who reads a record (records.md "Records read by the people they concern"); without it none of the types it decides is counted. */
  concerned?: ConcernedReading
}

const CONFLICT = { error: 'ほかの人が見られる人を変えました。画面を読み直してから、もう一度ためしてください', code: 'PLUGIN_AUDIENCE_CHANGED' } as const
const OTHER_AUDIENCE = { error: 'ほかの業務の見られる人が決まっている記録が含まれているため、変えられません', code: 'PLUGIN_AUDIENCE_CONFLICT' } as const
/**
 * A first choice while the installed version's package is not on the shelf (e.g. refused by a newer server's rules): its
 * types are not known, so ACB-made records of them could be left outside the choice. Refused until the package is back
 * (Codex review 2026-12-18); changing a choice already made keeps working (its types were kept at that save).
 */
const PACKAGE_NOT_ON_SHELF = { error: 'この業務のプラグインの中身がいまサーバーにないため、はじめて見られる人を選ぶことはまだできません。運用の担当に、新しい版を置いてもらってください', code: 'PLUGIN_PACKAGE_NOT_ON_SHELF' } as const

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** What a screen chose — the whole company, or departments, groups and people of it, at least one (`plugin-users.ts` too). */
export function parseAudienceSubjects(
  handle: CompanyData, memberships: Pick<MembershipRepository, 'listByCompany'>, value: unknown, words: { code: string; none: string },
): Outcome<PluginAudienceSubject[]> {
  const bad = (error: string) => refuse('bad-request', error, { code: words.code })
  if (!Array.isArray(value) || value.length > SUBJECTS_MAX) return bad('subjects: { type, id }[]')
  if (value.length === 0) return bad(words.none)
  const out = new Map<string, PluginAudienceSubject>()
  for (const s of value as unknown[]) {
    if (!isObject(s) || typeof s.type !== 'string' || typeof s.id !== 'string') return bad('subjects: { type, id }[]')
    const { type, id } = s
    if (type !== 'everyone' && type !== 'department' && type !== 'group' && type !== 'user') return bad('subjects: { type, id }[]')
    if (type === 'everyone' && (id !== '' || value.length > 1)) return bad('全社と、ほかの人を一緒には選べません')
    out.set(`${type}|${id}`, { type, id })
  }
  const subjects = [...out.values()]
  const inCompany = {
    everyone: new Set(['']),
    department: new Set(handle.departments.list().map(d => d.id)),
    group: new Set(handle.groups.list().map(g => g.id)),
    user: new Set(memberships.listByCompany(handle.companyId).map(m => m.user_id)),
  }
  if (subjects.some(s => !inCompany[s.type].has(s.id))) return bad('この会社にいない人・部署・グループが含まれています')
  return ok(subjects)
}

export function createPluginAudienceService(deps: PluginAudienceDeps) {
  const { companyData, transactions, clock, ids } = deps

  /** Every live record of these types (the access columns). */
  function* allOf(handle: CompanyData, types: string[]): Generator<RecordAccessRow> {
    if (types.length === 0) return
    for (let after: string | null = null; ;) {
      const page = handle.records.candidatePage({ types }, after, PAGE)
      yield* page
      if (page.length < PAGE) return
      after = page[page.length - 1].id
    }
  }

  /** The plugin's record types: the installed package's, and those it had when someone chose. */
  const typesOf = (handle: CompanyData, pluginId: string, now: string[]) => [...new Set([...now, ...(handle.plugins.audience(pluginId)?.types ?? [])])].sort()

  /**
   * The plugin's own records: brought in through any connection, or made in ACB (a record of its types another plugin
   * brought in stays that one's; an owner-only one its owner's).
   */
  function ownRecordIds(handle: CompanyData, pluginId: string, types: string[]): string[] {
    const own = handle.plugins.linkedRecordIds(pluginId)
    const owned = types.filter(t => (deps.plugins.typeOwner(handle.companyId, t) ?? pluginId) === pluginId)
    const linked = new Set(own)
    for (const r of allOf(handle, owned)) {
      if (r.personalOwner === null && !linked.has(r.id) && handle.plugins.linkOfRecord(r.id) === null) own.push(r.id)
    }
    return own
  }

  /** Its own records and what was made from them (an approval of a record not made yet too). */
  function recordIdsOf(handle: CompanyData, pluginId: string, types: string[]): string[] {
    const own = ownRecordIds(handle, pluginId, types)
    const approvals = [...allOf(handle, ['approval'])].map(r => r.id)
    for (const s of handle.records.stateFields(approvals, ['operation'])) {
      if (typeof s.values.operation === 'string' && s.values.operation.startsWith(`${pluginId}.`)) own.push(s.recordId)
    }
    return [...new Set([...own, ...recordsMadeFrom(handle.records, own)])]
  }

  const parseSubjects = (handle: CompanyData, value: unknown) =>
    parseAudienceSubjects(handle, deps.memberships, value, { code: 'PLUGIN_AUDIENCE_INVALID', none: '見られる人を選んでください' })

  const membersOf = (companyId: string) => deps.memberships.listByCompany(companyId).map(m => ({ userId: m.user_id, role: m.role }))

  /** People the audience names who cannot read some folder the records are in (so not those records), with the folders. */
  function cannotReadFolder(handle: CompanyData, audience: RecordAudience, folders: string[]): PluginAudienceView['cannotReadFolder'] {
    const named = new Set(audienceUserIds(audience))
    const scopes = handle.scopes.listWithRules()
    return membersOf(handle.companyId).flatMap(m => {
      if (!named.has(m.userId) || FULL_ACCESS_ROLES.has(m.role)) return []
      // A question about folders only (no record is shown): the place's rule.
      const reader = recordReader({ companyId: handle.companyId, ...m }, scopes, BY_PLACE)
      const not = folders.filter(folder => !reader.record({ id: '', type: '', scopeId: null, path: null, folder, personalOwner: null, members: null, audience: null, typeAudience: null }))
      return not.length > 0 ? [{ userId: m.userId, folders: not }] : []
    })
  }

  /** The folders the records are in: the mapping's now, and those of the records already there (an earlier mapping's). */
  const foldersOf = (handle: CompanyData, pluginId: string, mapped: string[], types: string[]) =>
    [...new Set([...mapped, ...handle.records.byIds(ownRecordIds(handle, pluginId, types)).flatMap(r => (r.folder ? [r.folder] : []))])].sort()

  /** The records it decides that the asker may read: an owner-only or members-only one is not counted for anyone else. */
  function recordsFor(member: Member, handle: CompanyData, pluginId: string, types: string[]) {
    // A count shown to the asker: what they read, approval requests and drafts by their people (review 2026-12-13 #1).
    const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
    return handle.records.byIds(recordIdsOf(handle, pluginId, types)).filter(r => reader.record(r))
  }

  function view(member: Member, handle: CompanyData, pluginId: string, mapped: string[], types: string[]): PluginAudienceView {
    const chosen = handle.plugins.audience(pluginId)
    const audience = pluginAudience(handle, pluginId)
    return {
      chosen: chosen !== null, revision: chosen?.revision ?? 0,
      subjects: (audience?.subjects ?? []).map(({ type, id }) => ({ type, id })),
      records: recordsFor(member, handle, pluginId, types).length,
      cannotReadFolder: audience ? cannotReadFolder(handle, audience, foldersOf(handle, pluginId, mapped, types)) : [],
    }
  }

  /** Who may ask, and for which plugin. */
  function open(member: Member, pluginId: string): Outcome<{ handle: CompanyData; folders: string[]; types: string[]; onShelf: boolean }> {
    const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
    if (!allowed.ok) return allowed
    const plugin = deps.plugins.businessPlugin(member.companyId, pluginId)
    if (!plugin.ok) return plugin
    const handle = companyData.forCompany(member.companyId)
    return ok({ handle, folders: plugin.value.folders, types: typesOf(handle, pluginId, plugin.value.types), onShelf: plugin.value.onShelf })
  }

  return {
    /**
     * The audience a record of this type is in now (the record engine asks at its write, not knowing of plugins): its
     * owner's, on or off — and, its package off the shelf, that of the plugin that had it. Null = no choice.
     */
    typeAudience(companyId: string, type: string): RecordAudience | null {
      const handle = companyData.forCompany(companyId)
      const owner = deps.plugins.typeOwner(companyId, type) ?? handle.plugins.audienceTypeOwner(type)
      return owner === null ? null : pluginAudience(handle, owner)
    },

    /** GET /plugins/:pluginId/audience */
    get(member: Member, pluginId: string): Outcome<PluginAudienceView> {
      const o = open(member, pluginId)
      return o.ok ? ok(view(member, o.value.handle, pluginId, o.value.folders, o.value.types)) : o
    },

    /** POST /plugins/:pluginId/audience/preview { subjects } — what saving it would do; changes nothing. */
    preview(member: Member, pluginId: string, body: unknown): Outcome<PluginAudiencePreview> {
      const o = open(member, pluginId)
      if (!o.ok) return o
      const { handle, folders, types } = o.value
      const subjects = parseSubjects(handle, isObject(body) ? body.subjects : undefined)
      if (!subjects.ok) return subjects
      const id = handle.plugins.audience(pluginId)?.audienceId ?? ''
      const audience = handle.records.resolveAudience(id, subjects.value)
      const rows = recordsFor(member, handle, pluginId, types)
      if (rows.some(r => r.audience !== null && r.audience.id !== id)) return refuse('conflict', OTHER_AUDIENCE.error, { code: OTHER_AUDIENCE.code })
      // Records read by the same rules are asked about once: hundreds share one folder.
      const places = new Map<string, { row: RecordAccessRow; count: number }>()
      for (const row of rows) {
        // A record the rule decides (an approval, a mail, a 「やりとり」, a 返事のお願い) is its own group: its readers are
        // its people, not its place's.
        const key = asksRule(row.type) ? JSON.stringify(['record', row.id])
          : JSON.stringify([row.scopeId, row.path, row.folder, row.personalOwner, row.members, row.memberSets ?? null, row.audience?.id ?? null])
        const seen = places.get(key)
        if (seen) seen.count++
        else places.set(key, { row, count: 1 })
      }
      const members = membersOf(member.companyId)
      const scopes = handle.scopes.listWithRules()
      const people = new Set<string>()
      let records = 0
      for (const { row, count } of places.values()) {
        const before = new Set(recordReaders(member.companyId, row, members, scopes, deps.concerned))
        const gained = recordReaders(member.companyId, { ...row, audience }, members, scopes, deps.concerned).filter(u => !before.has(u))
        for (const u of gained) people.add(u)
        if (gained.length > 0) records += count
      }
      return ok({ records: rows.length, gained: { userIds: [...people].sort(), records }, cannotReadFolder: cannotReadFolder(handle, audience, foldersOf(handle, pluginId, folders, types)) })
    },

    /** PUT /plugins/:pluginId/audience { subjects, revision } — `revision` is the one the screen was read with (0 = none chosen). */
    save(member: Member, pluginId: string, body: unknown): Outcome<PluginAudienceView> {
      const o = open(member, pluginId)
      if (!o.ok) return o
      const { handle, folders, types } = o.value
      if (!isObject(body) || !Number.isInteger(body.revision)) return refuse('bad-request', 'Body: { subjects: { type, id }[], revision: integer }')
      if (!o.value.onShelf && handle.plugins.audience(pluginId) === null) return refuse('conflict', PACKAGE_NOT_ON_SHELF.error, { code: PACKAGE_NOT_ON_SHELF.code })
      const saved = transactions.run((): Outcome<null> => {
        const subjects = parseSubjects(handle, body.subjects)
        if (!subjects.ok) return subjects
        const was = handle.plugins.audience(pluginId)
        if ((was?.revision ?? 0) !== body.revision) return refuse('conflict', CONFLICT.error, { code: CONFLICT.code })
        const marked = recordIdsOf(handle, pluginId, types)
        if (handle.records.byIds(marked).some(r => r.audience !== null && r.audience.id !== was?.audienceId)) {
          return refuse('conflict', OTHER_AUDIENCE.error, { code: OTHER_AUDIENCE.code })
        }
        const at = clock.now()
        const before = was ? pluginAudience(handle, pluginId)!.subjects.map(({ type, id }) => ({ type, id })) : null
        const audienceId = was?.audienceId ?? ids.newId()
        if (was) handle.records.setAudienceSubjects(audienceId, subjects.value, at, member.userId)
        else handle.records.createAudience(audienceId, subjects.value, at, member.userId)
        handle.plugins.saveAudience(pluginId, { audienceId, revision: (was?.revision ?? 0) + 1, types }, at, member.userId)
        // Every record of it, each time: what an older build wrote without one is taken in too.
        for (const id of marked) handle.records.giveAudience(id, audienceId, null)
        const detail = { pluginId, before, after: subjects.value }
        handle.permissionHistory.append({ action: 'plugin-audience', detail, at, byUser: member.userId })
        handle.plugins.addHistory({ id: ids.newId(), pluginId, action: 'audience', at, by: member.userId, change: JSON.stringify({ before, after: subjects.value }) })
        return ok(null)
      })
      if (!saved.ok) return saved
      deps.changed(member.companyId)
      return ok(view(member, handle, pluginId, folders, types))
    },
  }
}
