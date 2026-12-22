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
 * 3. Before the answer leaves, the whole of it is checked against the form (`shapeLeak`): exactly the form's keys, and
 *    in each place only what belongs there — a placeholder of this export of the right sort, a declared name where a
 *    declared name belongs, a version, a fingerprint, the time, a small count, a fixed word. Anything else stops the
 *    export: nothing is answered, nothing is recorded, nothing of it is logged.
 *
 * Everything is read in one transaction, and the export is recorded (who, when, never what) in the same one: an
 * export that cannot be recorded is not answered.
 */
import { FEATURE_IDS, type CompanyFeatures } from '../../../shared/core/features'
import { PLUGIN_VERSION_RE, type PluginPackage } from '../../../shared/core/plugins'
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
import { logCode, logErrorName, logId, safeLog } from '../../lib/error-log'
import type { PluginShelf } from './plugin-shelf'

/** Only owners and admins export a shape (members, department managers and Skill editors are refused). */
export const SHAPE_FORBIDDEN = '会社の形を書き出せるのは、オーナーと管理者だけです'
/** The export stopped itself (`shapeLeak` found something) or could not be recorded. */
export const SHAPE_NOT_SAFE = { error: '会社の形を書き出せませんでした。もう一度ためしても同じ時は、ACB の運用担当に相談してください', code: 'SHAPE_NOT_SAFE' } as const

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

const VERSION_RE = PLUGIN_VERSION_RE
const FINGERPRINT_RE = /^[0-9a-f]{64}$/
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/
const WORD_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789'
/** The most anything is counted: a larger number could carry an outside id. */
const COUNT_MAX = 100_000

type Check = (v: unknown) => boolean
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** Exactly these keys, each value passing its own check. */
const exactly = (form: Record<string, Check>): Check => v => isObj(v)
  && Object.keys(v).length === Object.keys(form).length && Object.entries(form).every(([k, c]) => Object.prototype.hasOwnProperty.call(v, k) && c(v[k]))
const listOf = (c: Check): Check => v => Array.isArray(v) && v.every(c)
/** A map whose keys pass `key` and whose values pass `value`. */
const mapOf = (key: (k: string) => boolean, value: Check): Check => v => isObj(v) && Object.entries(v).every(([k, x]) => key(k) && value(x))
const oneOf = (words: readonly unknown[]): Check => v => words.includes(v)
const orNull = (c: Check): Check => v => v === null || c(v)
const bool: Check = v => typeof v === 'boolean'
const count: Check = v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= COUNT_MAX
const text = (re: RegExp): Check => v => typeof v === 'string' && re.test(v)

/**
 * Whether `shape` is exactly the shape's form (shared/types/company-shape.ts), every value in its own place's kind:
 * a placeholder of this export of the right sort, a declared name in `names` only where a declared name belongs, a
 * version, a fingerprint, the time, a count, a fixed word. Returns the first part that is not (a form word, never the
 * text), or null when it all is.
 */
export function shapeLeak(shape: unknown, names: ReadonlySet<string>, word: string): string | null {
  const ph = (sort: 'p' | 'd' | 'g'): Check => text(new RegExp(`^${sort}-${word}-\\d{2,4}$`))
  const declared = (k: unknown) => typeof k === 'string' && names.has(k)
  const sortOf = { department: 'd', group: 'g', user: 'p' } as const
  const subject: Check = v => isObj(v) && (v.type === 'everyone'
    ? exactly({ type: oneOf(['everyone']) })(v)
    : (v.type === 'department' || v.type === 'group' || v.type === 'user') && exactly({ type: oneOf([v.type]), id: ph(sortOf[v.type]) })(v))
  const role = exactly({ holders: listOf(ph('p')), notMembers: count, bundleOverrides: count })
  const plugin = exactly({
    id: declared, version: text(VERSION_RE), fingerprint: text(FINGERPRINT_RE), kind: oneOf(['business', 'connector']), enabled: bool, onShelf: bool,
    pinned: listOf(exactly({ version: text(VERSION_RE), fingerprint: text(FINGERPRINT_RE), works: count })),
    roles: orNull(mapOf(declared, role)),
    audience: orNull(listOf(subject)), users: orNull(listOf(subject)), readScope: orNull(listOf(subject)),
    writeBack: v => v === null || v === 'mapping-unreadable' || mapOf(declared, mapOf(declared, bool))(v),
  })
  const parts: Record<string, Check> = {
    shapeVersion: oneOf([COMPANY_SHAPE_VERSION]),
    takenAt: text(TIME_RE),
    people: listOf(exactly({ id: ph('p'), role: oneOf(ROLES), departments: listOf(ph('d')), manages: listOf(ph('d')) })),
    departments: listOf(ph('d')),
    features: v => exactly(Object.fromEntries(FEATURE_IDS.map(f => [f, bool])))(v),
    plugins: listOf(plugin),
    notOnShelf: count,
    omitted: v => Array.isArray(v) && v.length === COMPANY_SHAPE_OMITTED.length && v.every((x, i) => x === COMPANY_SHAPE_OMITTED[i]),
  }
  if (!isObj(shape) || Object.keys(shape).length !== Object.keys(parts).length) return 'shape'
  for (const [part, check] of Object.entries(parts)) if (!Object.prototype.hasOwnProperty.call(shape, part) || !check(shape[part])) return part
  return null
}

/** The names a package declares: its id, roles, types and their fields, the objects it binds. */
function declaredNames(pkg: PluginPackage): string[] {
  const m = pkg.manifest
  return [
    m.id, ...Object.keys(m.roles), ...Object.keys(m.objects), ...Object.keys(m.uses?.objects ?? {}),
    ...Object.entries(pkg.types).flatMap(([name, t]) => [name, ...Object.keys(t.fields)]),
    // Every record's own fields a mapping may also name (shared/core/plugin-mapping.ts): the core's words.
    'title', 'summary',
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
    // Groups are not listed: only those a choice names get a placeholder, numbered in a shuffled order of them all.
    const group = new Map(shuffled(handle.groups.list().map(g => g.id)).map((id, i) => [id, `g-${word}-${pad(i + 1)}`]))

    const people: CompanyShapePerson[] = members.map(m => ({ id: person.get(m.userId) as string, role: m.role, departments: [], manages: [] }))
    const personRow = new Map(people.map(p => [p.id, p]))
    for (const d of departments) {
      for (const u of handle.tasks.departmentMemberIds(d)) { const p = person.get(u); if (p) personRow.get(p)?.departments.push(department.get(d) as string) }
      for (const u of handle.scopes.departmentManagerIds(d)) { const p = person.get(u); if (p) personRow.get(p)?.manages.push(department.get(d) as string) }
    }
    for (const p of people) { p.departments.sort(); p.manages.sort() }

    /** A subject of a choice; null when it names nobody of this company any more (left out, like a deleted department). */
    const subject = (s: AudienceSubjectRef): CompanyShapeSubject | null => {
      if (s.type === 'everyone') return { type: 'everyone' }
      const id = (s.type === 'department' ? department : s.type === 'group' ? group : person).get(s.id)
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
      // The connector's declared names too (the mapping's objects are named by both), only from the package its
      // install chose: without it the mapping is not read here at all.
      let connectorRead = true
      if (pkg?.manifest.uses) {
        const c = handle.plugins.install(pkg.manifest.uses.connector.id)
        const cf = c ? shelf.find(companyId, c.pluginId, c.version) : null
        connectorRead = cf !== null && c !== null && cf.fingerprint === c.fingerprint
        if (connectorRead && cf) for (const n of declaredNames(cf.pkg)) names.add(n)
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
      const writeBack = isConnector || !pkg ? null : connectorRead ? deps.writeBackOf(companyId, install) : 'unreadable'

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
          const leak = shapeLeak(shape, names, word)
          if (leak !== null) {
            // The part's form word only (never a value): an operator can tell a stop from a failure.
            safeLog.warn('company-shape', 'an export stopped: a part was not in its form', { company: logId(member.companyId), part: logCode(leak) })
            return refuse('unavailable', SHAPE_NOT_SAFE.error, { code: SHAPE_NOT_SAFE.code })
          }
          companyData.forCompany(member.companyId).permissionHistory.append({
            action: 'company-shape-export', detail: { plugins: shape.plugins.length, people: shape.people.length }, at: shape.takenAt, byUser: member.userId,
          })
          return ok(shape)
        })
      } catch (e) {
        safeLog.warn('company-shape', 'an export failed', { company: logId(member.companyId), error: logErrorName(e) })
        return refuse('unavailable', SHAPE_NOT_SAFE.error, { code: SHAPE_NOT_SAFE.code })
      }
    },
  }
}
