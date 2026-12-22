/**
 * API contract of a company's shape (会社の形): what `GET /api/companies/:id/shape` answers an owner or admin, for an
 * FDE to compare the company with a plugin's sample company (`acb-kit shape diff`) and, later, to build a test company
 * of the same shape (会社の分身). Read by the kit: fields are only ever added (`shapeVersion` says which), and a reader
 * refuses a version it does not know.
 *
 * Nothing the company wrote itself is in it: no name of a person, department, group, private folder, record or the
 * company, no outside id, no key, no label. People, departments and groups are placeholders (`p-<word>-01`), drawn
 * anew for every export and in a shuffled order, so one export cannot be matched with another. The only names kept are
 * those of the plugins' own declarations (the package on the shelf the install's fingerprint names) and the core's
 * fixed words (roles, features). Those are the plugin author's words, not the company's records: a plugin made for one
 * company carries whatever its author wrote in its id, roles, types and fields. The server checks the whole answer
 * against this form, each value in its own place, before it leaves (services/plugins/company-shape.ts).
 */
import type { FeatureId } from '../core/features'
import type { Role } from '../core/roles'

export const COMPANY_SHAPE_VERSION = 1

/**
 * What a first shape leaves out on purpose (each is "not checked", never "the same"): the company's own types and the
 * fields it added, task settings, field policies, money batches (with their thresholds), plugin settings, the
 * mapping's outside side (properties, values, folders, people tables), private folders (not even whether any exist).
 */
export const COMPANY_SHAPE_OMITTED = [
  'company-types', 'task-settings', 'field-policies', 'money-batches', 'plugin-settings', 'mapping-outside', 'private-folders',
] as const
export type CompanyShapeOmitted = typeof COMPANY_SHAPE_OMITTED[number]

/** Who a choice names: everyone, or a placeholder of a department, a group or a person. */
export type CompanyShapeSubject = { type: 'everyone' } | { type: 'department' | 'group' | 'user'; id: string }

export interface CompanyShapePerson {
  id: string
  role: Role
  /** Departments the person belongs to (所属). */
  departments: string[]
  /** Departments the person manages. */
  manages: string[]
}

export interface CompanyShapeRole {
  /** The company's holders (placeholders of people). */
  holders: string[]
  /** Holders who are no longer members: counted, never dropped silently. */
  notMembers: number
  /** How many まとまり have their own holders (an override). */
  bundleOverrides: number
}

export interface CompanyShapePlugin {
  id: string
  version: string
  fingerprint: string
  kind: 'business' | 'connector'
  enabled: boolean
  /**
   * The package with this fingerprint was read from the shelf. False: its declaration could not be read, so nothing
   * named by it (roles, the mapping) is in the shape.
   */
  onShelf: boolean
  /** Earlier versions open work still runs on, each with how many works. */
  pinned: Array<{ version: string; fingerprint: string; works: number }>
  /** Declared role → its holders; null when the package was not read. */
  roles: Record<string, CompanyShapeRole> | null
  /** Who sees its records; null when none was chosen. */
  audience: CompanyShapeSubject[] | null
  /** Who uses it; null: as who sees its records. */
  users: CompanyShapeSubject[] | null
  /** A connector: who may read the outside system through the relay (empty: nobody). Null for a business plugin. */
  readScope: CompanyShapeSubject[] | null
  /**
   * The mapping in force: per outside object, per field, whether it is written back. `mapping-unreadable` when the
   * mapping could not be read (never why: the reason may name outside properties); null when there is none.
   */
  writeBack: Record<string, Record<string, boolean>> | 'mapping-unreadable' | null
}

export interface CompanyShape {
  shapeVersion: typeof COMPANY_SHAPE_VERSION
  takenAt: string
  people: CompanyShapePerson[]
  departments: string[]
  features: Record<FeatureId, boolean>
  plugins: CompanyShapePlugin[]
  /** Installs whose plugin is on no shelf this company sees: left out (their id is not a declared name). */
  notOnShelf: number
  omitted: readonly CompanyShapeOmitted[]
}
