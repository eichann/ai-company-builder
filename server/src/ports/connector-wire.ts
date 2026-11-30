/**
 * How an object connector's outside system speaks (plugins.md "The connector"):
 * the request bodies, queries and answers of the declared calls (`get`,
 * `search`, `update`, `create`, `properties_list`, `account_info`) that a
 * declaration cannot describe. The services build and read them only through
 * this port, so they name no service; the one implementation today is
 * an adapter (`adapters/crm-*.ts`) chosen in the composition root.
 *
 * Kept to what the services call (CLAUDE.md "Abstraction is a bet"): another
 * shape is another implementation, never a condition here or in a declaration
 * (plugins.md owner rule §8-1). A contract-3 connector (`calls`) does not use
 * it: its declaration says how its answers read.
 */
import type { ExternalProperties, ExternalPropertyInfo } from '../../shared/core/plugins'

/** One outside object as the core reads it: its id, properties and associated ids by association name. */
export interface OutsideObject {
  id: string
  properties: ExternalProperties
  associations: Record<string, string[]>
}

/** One condition of a search; the conditions of a group must all hold, any group may. */
export type WireFilter =
  | { property: string; is: 'equal'; value: string }
  | { property: string; is: 'one-of'; values: string[] }
  | { property: string; is: 'at-least'; value: string }
  | { property: string; is: 'has-word'; word: string }

export interface WireSearch {
  /** Groups of conditions (any group); an empty list = no condition. */
  anyOf: WireFilter[][]
  properties: string[]
  /** Newest first by `lastModified`. */
  newestFirst?: boolean
  limit: number
  /** The cursor of the next page (`WirePage.next`). */
  after?: string | null
}

export interface WirePage {
  /** The answer's items as they came (read each with `objectOf` / `idOf`); null when the answer holds no list. */
  items: unknown[] | null
  next: string | null
  total: number | null
}

export interface ConnectorWire {
  /** The outside property every object has and that says when it last changed (the import's window and order). */
  readonly lastModified: string
  /** The property an import may narrow by pipeline. */
  readonly pipeline: string
  /** A property to ask for when only the object's existence matters. */
  readonly idOnly: string
  /** The most groups one search may carry. */
  readonly maxSearchGroups: number
  /** The association of an object's contacts, and the properties of a contact read for mail. */
  readonly contacts: { association: string; properties: string[] }

  /** The account the key belongs to, from the `account_info` answer (a plain id), or null. */
  accountOf(body: unknown): string | null
  /** One object of an answer (`get`, an item of a search), or null for another shape. */
  objectOf(body: unknown): OutsideObject | null
  /** Only the id of an answer or an item (a create's answer, a search hit), or null. */
  idOf(body: unknown): string | null
  /** When the outside system says it applied an update, from the update's answer, or null. */
  updatedAtOf(body: unknown): string | null
  /** The query of a `get`: the properties wanted, the associations to include, and an alternative id property. */
  getQuery(q: { properties: string | string[]; associations?: string | string[]; idProperty?: string }): Record<string, string | string[]>
  /** The body of a `search`, and how its answer reads. */
  searchBody(s: WireSearch): unknown
  searchPage(body: unknown): WirePage
  /** The body of an `update` of these properties. */
  updateBody(properties: Record<string, string>): unknown
  /** The body of a `create`, attached to an existing object by the declared association type when given. */
  createBody(properties: Record<string, string>, attach: { id: string; associationType: number } | null): unknown
  /** The `properties_list` answer in the core's words, or null for another shape. */
  propertyList(body: unknown): ExternalPropertyInfo[] | null
  /** A contact's address and display name from its properties (read with `contacts.properties`). */
  contactOf(properties: ExternalProperties): { email: string | null; name: string | null }
}
