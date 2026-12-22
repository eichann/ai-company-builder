// これを外すと起きる事故：会社の形を書き出した答えに、人や部署の名前・外の道具の id・非公開フォルダの名前が混ざり、FDE の PC から外へ出る
/**
 * A company's shape (会社の形, shared/types/company-shape.ts): what an FDE needs to compare the company with a plugin's
 * sample company, and nothing the company wrote itself. Owners and admins only.
 *
 * Three guards, in this order:
 * 1. Built field by field from what may be copied (never a row passed on and trimmed). People, departments and groups
 *    become placeholders drawn anew for every export (a random word, a shuffled order).
 * 2. A name is kept only when it is a declared name of the plugin package the install's fingerprint names (its id,
 *    roles, types, fields, objects) or one of the core's fixed words; a package that cannot be read names nothing.
 * 3. Before the answer leaves, every key and every value of it is checked (`shapeLeak`): each must be a kept name, a
 *    placeholder of this export, or a fixed form (a version, a fingerprint, a time). One that is not stops the export:
 *    nothing is answered, and nothing of it is logged.
 *
 * Everything is read in one transaction, and the export is recorded (who, when, never what) in the same one: an
 * export that cannot be recorded is not answered.
 */
import { FEATURE_IDS, type CompanyFeatures } from '../../../shared/core/features'
import type { PluginPackage } from '../../../shared/core/plugins'
import { ROLES, type Role } from '../../../shared/core/roles'
import {
  COMPANY_SHAPE_OMITTED, COMPANY_SHAPE_VERSION,
  type CompanyShape, type CompanyShapePerson, type CompanyShapePlugin, type CompanyShapeRole, type CompanyShapeSubject,
} from '../../../shared/types/company-shape'
import type { CompanyDataSource } from '../../ports/company-data'
import type { Clock } from '../../ports/clock'
import type { PluginInstallRow } from '../../ports/plugins'
import type { AudienceSubjectRef } from '../../ports/records'
import type { Transactions } from '../../ports/transactions'
import { requireFullAccess, type Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import type { PluginShelf } from './plugin-shelf'

/** Only owners and admins export a shape (members, department managers and Skill editors are refused). */
export const SHAPE_FORBIDDEN = '会社の形を書き出せるのは、オーナーと管理者だけです'
/** The export stopped itself (`shapeLeak` found something) or could not be recorded. */
export const SHAPE_NOT_SAFE = { error: '会社の形を書き出せませんでした。管理者に相談してください', code: 'SHAPE_NOT_SAFE' } as const

export interface CompanyShapeDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  shelf: Pick<PluginShelf, 'find' | 'packagesFor'>
  /** The company's members and their roles (the control plane's memberships). */
  members: (companyId: string) => Array<{ userId: string; role: Role }>
  /** The company's features in force (services/features.ts). */
  featuresOf: (companyId: string) => CompanyFeatures
  /**
   * The mapping in force of a business plugin, as the company's own rules read it: per object, per field, written back
   * or not; `unreadable` when it does not read (never why); null when the plugin has none.
   */
  writeBackOf: (companyId: string, install: PluginInstallRow) => Record<string, Record<string, boolean>> | 'unreadable' | null
  /** A random integer in [0, max). */
  randomInt: (max: number) => number
}

/** The keys and words of the shape's own form (shared/types/company-shape.ts): never a company's. */
const FORM_WORDS: readonly string[] = [
  'shapeVersion', 'takenAt', 'people', 'departments', 'features', 'plugins', 'notOnShelf', 'omitted',
  'id', 'role', 'manages', 'version', 'fingerprint', 'kind', 'enabled', 'onShelf', 'pinned', 'works', 'roles', 'holders',
  'notMembers', 'bundleOverrides', 'audience', 'users', 'readScope', 'writeBack', 'type',
  'business', 'connector', 'everyone', 'department', 'group', 'user', 'mapping-unreadable',
  ...ROLES, ...FEATURE_IDS, ...COMPANY_SHAPE_OMITTED,
]
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/
const FINGERPRINT_RE = /^[0-9a-f]{64}$/
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/
const WORD_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789'

/**
 * The first key or value of `shape` that is none of: a form word, a declared name in `names`, a placeholder of this
 * export (`<p|d|g>-<word>-<n>`), a version, a fingerprint, a time; or a number that is not a small whole number.
 * Returns its position in the walk (a count, never the text), or null when every one is allowed.
 */
export function shapeLeak(shape: unknown, names: ReadonlySet<string>, word: string): number | null {
  const placeholder = new RegExp(`^[pdg]-${word}-\\d{2,4}$`)
  const allowed = (s: string) => FORM_WORDS.includes(s) || names.has(s) || placeholder.test(s) || VERSION_RE.test(s) || FINGERPRINT_RE.test(s) || TIME_RE.test(s)
  let at = 0
  const walk = (v: unknown): boolean => {
    at++
    if (v === null || typeof v === 'boolean') return true
    if (typeof v === 'number') return Number.isInteger(v) && v >= 0 && v <= 1_000_000
    if (typeof v === 'string') return allowed(v)
    if (Array.isArray(v)) return v.every(walk)
    if (typeof v === 'object') return Object.entries(v as Record<string, unknown>).every(([k, x]) => { at++; return allowed(k) && walk(x) })
    return false
  }
  return walk(shape) ? null : at
}

/** The names a package declares: its id, roles, types and their fields, the objects it binds. */
function declaredNames(pkg: PluginPackage): string[] {
  const m = pkg.manifest
  return [
    m.id, ...Object.keys(m.roles), ...Object.keys(m.objects), ...Object.keys(m.uses?.objects ?? {}),
    ...Object.entries(pkg.types).flatMap(([name, t]) => [name, ...Object.keys(t.fields)]),
  ]
}

export function createCompanyShape(deps: CompanyShapeDeps) {
  const { companyData, transactions, clock, shelf } = deps

  /** A short random word for this export's placeholders. */
  const newWord = () => Array.from({ length: 4 }, () => WORD_CHARS[deps.randomInt(WORD_CHARS.length)]).join('')
  /** `items` in a random order (Fisher–Yates), so the first placeholder is not the first row. */
  function shuffled<T>(items: readonly T[]): T[] {
    const out = [...items]
    for (let i = out.length - 1; i > 0; i--) {
      const j = deps.randomInt(i + 1)
      ;[out[i], out[j]] = [out[j], out[i]]
    }
    return out
  }

  function build(companyId: string, word: string): { shape: CompanyShape; names: Set<string> } {
    const handle = companyData.forCompany(companyId)
    const names = new Set<string>()
    const pad = (n: number) => String(n).padStart(2, '0')

    // Placeholders: people and departments numbered in a shuffled order; groups as they are first named.
    const members = shuffled(deps.members(companyId))
    const person = new Map(members.map((m, i) => [m.userId, `p-${word}-${pad(i + 1)}`]))
    const departments = shuffled(handle.departments.list().map(d => d.id))
    const department = new Map(departments.map((id, i) => [id, `d-${word}-${pad(i + 1)}`]))
    const group = new Map<string, string>()
    const groupOf = (id: string) => {
      if (!group.has(id)) group.set(id, `g-${word}-${pad(group.size + 1)}`)
      return group.get(id) as string
    }

    const people: CompanyShapePerson[] = members.map(m => ({ id: person.get(m.userId) as string, role: m.role, departments: [], manages: [] }))
    const personRow = new Map(people.map(p => [p.id, p]))
    for (const d of departments) {
      for (const u of handle.tasks.departmentMemberIds(d)) { const p = person.get(u); if (p) personRow.get(p)?.departments.push(department.get(d) as string) }
      for (const u of handle.scopes.departmentManagerIds(d)) { const p = person.get(u); if (p) personRow.get(p)?.manages.push(department.get(d) as string) }
    }
    for (const p of people) { p.departments.sort(); p.manages.sort() }

    /** A subject of a choice; null when it names nobody of this company any more (left out). */
    const subject = (s: AudienceSubjectRef): CompanyShapeSubject | null => {
      if (s.type === 'everyone') return { type: 'everyone' }
      if (s.type === 'group') return { type: 'group', id: groupOf(s.id) }
      const id = (s.type === 'department' ? department : person).get(s.id)
      return id ? { type: s.type, id } : null
    }
    const subjects = (list: readonly AudienceSubjectRef[]) => list.map(subject).filter((s): s is CompanyShapeSubject => s !== null)

    let notOnShelf = 0
    const plugins: CompanyShapePlugin[] = []
    for (const install of handle.plugins.installs().sort((a, b) => (a.pluginId < b.pluginId ? -1 : 1))) {
      // A plugin no shelf of this company knows: its id is not a declared name.
      const sameId = shelf.packagesFor(companyId).filter(p => p.pkg.manifest.id === install.pluginId)
      if (sameId.length === 0) { notOnShelf++; continue }
      names.add(install.pluginId)
      const found = shelf.find(companyId, install.pluginId, install.version)
      const pkg = found && found.fingerprint === install.fingerprint ? found.pkg : null
      if (pkg) for (const n of declaredNames(pkg)) names.add(n)
      // Which of the two it is does not change between versions: another version on the shelf says it.
      const isConnector = (pkg ?? sameId[sameId.length - 1].pkg).manifest.role === 'connector'
      if (pkg?.manifest.uses) {
        // The connector's declared names too: the mapping's objects are named by both.
        const c = handle.plugins.install(pkg.manifest.uses.connector.id)
        const cf = c ? shelf.find(companyId, c.pluginId, c.version) : null
        if (cf && c && cf.fingerprint === c.fingerprint) for (const n of declaredNames(cf.pkg)) names.add(n)
      }

      let roles: Record<string, CompanyShapeRole> | null = null
      if (pkg) {
        roles = {}
        const assigned = handle.pluginRoles.assignments(install.pluginId)
        const overrides = handle.pluginRoles.overrides(install.pluginId)
        for (const role of Object.keys(pkg.manifest.roles).sort()) {
          const holders = assigned[role] ?? []
          roles[role] = {
            holders: holders.flatMap(u => (person.has(u) ? [person.get(u) as string] : [])).sort(),
            notMembers: holders.filter(u => !person.has(u)).length,
            bundleOverrides: overrides.filter(o => o.role === role).length,
          }
        }
      }

      const pins = new Map<string, { version: string; fingerprint: string; works: number }>()
      for (const pin of handle.pluginSteps.pluginPins(install.pluginId)) {
        if (pin.version === install.version && pin.fingerprint === install.fingerprint) continue
        const key = `${pin.version} ${pin.fingerprint}`
        const row = pins.get(key) ?? { version: pin.version, fingerprint: pin.fingerprint, works: 0 }
        row.works++
        pins.set(key, row)
      }

      const chosen = handle.plugins.audience(install.pluginId)
      const audience = chosen ? subjects(handle.records.audience(chosen.audienceId)?.subjects ?? []) : null
      const users = handle.plugins.users(install.pluginId)?.subjects ?? null
      const writeBack = !isConnector && pkg ? deps.writeBackOf(companyId, install) : null

      plugins.push({
        id: install.pluginId, version: install.version, fingerprint: install.fingerprint,
        kind: isConnector ? 'connector' : 'business', enabled: install.enabled, onShelf: pkg !== null,
        pinned: [...pins.values()].sort((a, b) => (a.version < b.version ? -1 : 1)),
        roles, audience, users: users ? subjects(users) : null,
        readScope: isConnector && install.connectionId ? subjects(handle.plugins.readScope(install.pluginId, install.connectionId)) : null,
        writeBack: writeBack === 'unreadable' ? 'mapping-unreadable' : writeBack,
      })
    }

    const features = deps.featuresOf(companyId)
    const shape: CompanyShape = {
      shapeVersion: COMPANY_SHAPE_VERSION,
      takenAt: clock.now(),
      people: [...people].sort((a, b) => (a.id < b.id ? -1 : 1)),
      departments: [...department.values()].sort(),
      features: Object.fromEntries(FEATURE_IDS.map(f => [f, features[f]])) as CompanyFeatures,
      plugins,
      notOnShelf,
      omitted: COMPANY_SHAPE_OMITTED,
    }
    return { shape, names }
  }

  return {
    /** GET /api/companies/:id/shape — owners and admins; nothing answered unless every key and value is allowed. */
    shape(member: Member): Outcome<CompanyShape> {
      const allowed = requireFullAccess(member, SHAPE_FORBIDDEN)
      if (!allowed.ok) return allowed
      const word = newWord()
      try {
        return transactions.run(() => {
          const { shape, names } = build(member.companyId, word)
          if (shapeLeak(shape, names, word) !== null) return refuse('unavailable', SHAPE_NOT_SAFE.error, { code: SHAPE_NOT_SAFE.code })
          companyData.forCompany(member.companyId).permissionHistory.append({
            action: 'company-shape-export', detail: { plugins: shape.plugins.length, people: shape.people.length }, at: shape.takenAt, byUser: member.userId,
          })
          return ok(shape)
        })
      } catch {
        return refuse('unavailable', SHAPE_NOT_SAFE.error, { code: SHAPE_NOT_SAFE.code })
      }
    },
  }
}
