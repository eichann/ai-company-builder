/**
 * Who uses a business plugin (「使う人」, plugins.md "Who uses it", owner decision 2026-12-11): whose screens its
 * things are put on unasked — the suggestions, the AI's tools that write them, its place in the app. **How things
 * look, never a permission**: whoever sees its records still finds them by name, and what is asked of a member
 * reaches them whether they use it or not. Never read it to allow or refuse anything. One exception: which 業務の関数 an
 * ordinary consultation's AI may ask (plugin-ai-tools.ts `mayCompute`) — its tools and its calls by the one answer.
 *
 * `uses` is the one answer; a screen asks it and nothing else. In this order:
 * 1. Not one of who sees its records (`plugin-audience.ts`): no.
 * 2. Holding one of its roles (担当営業・承認する人…, a まとまり's too): yes.
 * 3. Chosen — or, while nobody chose (the ordinary case: nothing stored, so it follows at once), named by who sees
 *    its records. Owners and admins see everything, so only being named counts for them.
 * Nobody chose who sees its records either: everyone, as before.
 */
import type { PluginAudienceSubject, PluginUsersView } from '../../../shared/types/plugins'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyData, CompanyDataSource } from '../../ports/company-data'
import type { MembershipRepository } from '../../ports/memberships'
import type { RecordAudience } from '../../ports/records'
import type { Transactions } from '../../ports/transactions'
import { requireFullAccess, type Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { parseAudienceSubjects, pluginAudience } from './plugin-audience'
import { PLUGINS_FORBIDDEN } from './plugin-service-common'
import type { PluginService } from './plugins'
import type { PluginShelf } from './plugin-shelf'
import { audienceUserIds, inAudience } from '../record-access'

const CONFLICT = { error: 'ほかの人が使う人を変えました。画面を読み直してから、もう一度ためしてください', code: 'PLUGIN_USERS_CHANGED' } as const

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Named by it: being an owner or admin does not count (`inAudience` is who may see). */
const names = (who: RecordAudience, userId: string) => who.subjects.some(s => s.type === 'everyone') || audienceUserIds(who).includes(userId)

/** Who was chosen, as who they are now; null = nobody chose. */
function chosenUsers(handle: CompanyData, pluginId: string): RecordAudience | null {
  const subjects = handle.plugins.users(pluginId)?.subjects ?? null
  return subjects ? handle.records.resolveAudience('', subjects) : null
}

const roleHolders = (handle: CompanyData, pluginId: string) =>
  new Set([...Object.values(handle.pluginRoles.assignments(pluginId)).flat(), ...handle.pluginRoles.overrides(pluginId).flatMap(o => o.userIds)])

function usesPlugin(handle: CompanyData, pluginId: string, member: Pick<Member, 'userId' | 'role'>): boolean {
  const seenBy = pluginAudience(handle, pluginId)
  if (!inAudience(seenBy, member)) return false
  if (roleHolders(handle, pluginId).has(member.userId)) return true
  const who = chosenUsers(handle, pluginId) ?? seenBy
  return who === null || names(who, member.userId)
}

/** What the screens ask (bound to the shelf before the plugin service, which asks it too). */
export function createPluginUse(deps: { companyData: CompanyDataSource; shelf: Pick<PluginShelf, 'find'> }) {
  const business = (companyId: string) => deps.companyData.forCompany(companyId).plugins.installs().flatMap(i => {
    const pkg = deps.shelf.find(companyId, i.pluginId, i.version)?.pkg
    return pkg?.manifest.role === 'business' ? [{ pluginId: i.pluginId, types: Object.keys(pkg.types) }] : []
  })
  const notUsed = (member: Member) => {
    const handle = deps.companyData.forCompany(member.companyId)
    return business(member.companyId).filter(p => !usesPlugin(handle, p.pluginId, member))
  }

  return {
    uses: (member: Member, pluginId: string) => usesPlugin(deps.companyData.forCompany(member.companyId), pluginId, member),
    /** The kinds of record of the business plugins the member does not use: never suggested to them. */
    typesNotUsed: (member: Member): ReadonlySet<string> => new Set(notUsed(member).flatMap(p => p.types)),
    /** GET /me/plugin-use — the business plugins that are not on the member's screens. */
    mine: (member: Member): Outcome<{ notUsed: string[] }> => ok({ notUsed: notUsed(member).map(p => p.pluginId).sort() }),
  }
}
export type PluginUse = ReturnType<typeof createPluginUse>

export interface PluginUsersDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  memberships: Pick<MembershipRepository, 'listByCompany'>
  plugins: Pick<PluginService, 'businessPlugin'>
  /** The company's apps read again. */
  changed: (companyId: string) => void
}

/** The admin's setting. */
export function createPluginUsersService(deps: PluginUsersDeps) {
  const { companyData, transactions, clock, ids } = deps

  function open(member: Member, pluginId: string): Outcome<CompanyData> {
    const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
    if (!allowed.ok) return allowed
    const plugin = deps.plugins.businessPlugin(member.companyId, pluginId)
    return plugin.ok ? ok(companyData.forCompany(member.companyId)) : plugin
  }

  function view(handle: CompanyData, pluginId: string): PluginUsersView {
    const row = handle.plugins.users(pluginId)
    const who = chosenUsers(handle, pluginId)
    const seenBy = pluginAudience(handle, pluginId)
    const members = deps.memberships.listByCompany(handle.companyId).map(m => ({ userId: m.user_id, role: m.role }))
    const holders = roleHolders(handle, pluginId)
    return {
      chosen: who !== null, revision: row?.revision ?? 0, subjects: row?.subjects ?? [],
      byRole: members.filter(m => holders.has(m.userId)).map(m => m.userId),
      cannotSee: members.filter(m => (holders.has(m.userId) || (who !== null && !who.subjects.some(s => s.type === 'everyone') && names(who, m.userId))) && !inAudience(seenBy, m)).map(m => m.userId),
    }
  }

  return {
    /** GET /plugins/:pluginId/users */
    get(member: Member, pluginId: string): Outcome<PluginUsersView> {
      const o = open(member, pluginId)
      return o.ok ? ok(view(o.value, pluginId)) : o
    },

    /** PUT /plugins/:pluginId/users { subjects, revision } — `subjects: null`: the same as who sees its records again. */
    save(member: Member, pluginId: string, body: unknown): Outcome<PluginUsersView> {
      const o = open(member, pluginId)
      if (!o.ok) return o
      const handle = o.value
      if (!isObject(body) || !Number.isInteger(body.revision)) return refuse('bad-request', 'Body: { subjects: { type, id }[] | null, revision: integer }')
      const saved = transactions.run((): Outcome<null> => {
        let subjects: PluginAudienceSubject[] | null = null
        if (body.subjects !== null) {
          const parsed = parseAudienceSubjects(handle, deps.memberships, body.subjects, { code: 'PLUGIN_USERS_INVALID', none: '使う人を選んでください' })
          if (!parsed.ok) return parsed
          subjects = parsed.value
        }
        const was = handle.plugins.users(pluginId)
        if ((was?.revision ?? 0) !== body.revision) return refuse('conflict', CONFLICT.error, { code: CONFLICT.code })
        const at = clock.now()
        handle.plugins.saveUsers(pluginId, { subjects, revision: (was?.revision ?? 0) + 1 }, at, member.userId)
        handle.plugins.addHistory({ id: ids.newId(), pluginId, action: 'users', at, by: member.userId, change: JSON.stringify({ before: was?.subjects ?? null, after: subjects }) })
        return ok(null)
      })
      if (!saved.ok) return saved
      deps.changed(member.companyId)
      return ok(view(handle, pluginId))
    },
  }
}
