/**
 * The API key broker (「API キー」): one copy of its vocabulary and input
 * rules for the server (the vault, the admin API, short-lived tokens), the
 * admin console (the page that edits it) and, later, the desktop app.
 *
 * Owner decisions (docs/key-broker-plan.md, 2026-10-30):
 * - Two kinds of key: a **company key** (registered by an owner/admin, used by
 *   departments or everyone plus per-person exceptions) and a member's **own
 *   key** (usable by that member only). Both live in the server's vault;
 *   nothing is ever sent back in plain text.
 * - Skills ask for a **service**, not a key. Per service the company chooses
 *   which key applies: company only / own only / company first, then own.
 *   Defaults by what the service acts as: a person (Gmail, Slack) → own key
 *   only; a tool (OpenAI, Gemini) or a company system → company key only.
 * - Members may register own keys (default on), only for destinations the
 *   admin allowed.
 */
import { normalizeSandboxDomain } from './agent-sandbox'

export type BrokerKeyScope = 'company' | 'user'
export const BROKER_KEY_SCOPES: readonly BrokerKeyScope[] = ['company', 'user']

/**
 * Why the broker is off: no key-encryption key configured, or one the server
 * refused (unreadable, malformed, readable by others / inside the data folder).
 */
export type BrokerStatusReason = 'not-configured' | 'kek-unreadable' | 'kek-invalid' | 'kek-insecure'
export const BROKER_STATUS_REASONS: readonly BrokerStatusReason[] = ['not-configured', 'kek-unreadable', 'kek-invalid', 'kek-insecure']

export type BrokerKeyStatus = 'active' | 'disabled'
export const BROKER_KEY_STATUSES: readonly BrokerKeyStatus[] = ['active', 'disabled']

/**
 * What the service's API acts as (「サービスの3分類」):
 * - `person`: acts as the member (mail, chat, calendar) → own keys by default;
 * - `tool`: a tool anyone may use on the company's account (AI APIs, maps);
 * - `system`: the company's own systems (CRM, accounting).
 */
export type BrokerServiceCategory = 'person' | 'tool' | 'system'
export const BROKER_SERVICE_CATEGORIES: readonly BrokerServiceCategory[] = ['person', 'tool', 'system']

/** Which key a request for the service uses (「決め方」). */
export type BrokerKeyRule = 'company-only' | 'user-only' | 'company-first'
export const BROKER_KEY_RULES: readonly BrokerKeyRule[] = ['company-only', 'user-only', 'company-first']

export function defaultBrokerRule(category: BrokerServiceCategory): BrokerKeyRule {
  return category === 'person' ? 'user-only' : 'company-only'
}

export interface BrokerServiceInfo {
  service: string
  label: string
  category: BrokerServiceCategory
  /**
   * The only hosts a key for this service may name (`builtinHostsOutside`):
   * a built-in service's key never goes anywhere else.
   */
  defaultHosts: readonly string[]
  /**
   * How the real key travels upstream: `Authorization: Bearer`, `x-api-key`
   * or `x-goog-api-key` (the relay accepts the token in any of them, or in
   * `?key=`, and sends the key only this way).
   */
  credential: BrokerCredentialHeader
  /**
   * The one free, read-only request that tells whether a key is valid (asked
   * once when a key is registered or replaced): GET this path on the first
   * default host, with these extra headers, no body. `rejected` lists the
   * answers that mean "this key does not work" (the key is then not saved);
   * any other non-2xx answer is "could not tell", except `limited`: answers
   * that mean "the key works but lacks a permission" (saved, said so).
   */
  check: { path: string; headers: Readonly<Record<string, string>>; rejected: readonly number[]; limited?: readonly number[] }
  /**
   * POST paths that only read (a CRM's search), allowed while the company keeps
   * the service's relay read-only (`brokerRelayReadOnlyAllows`). Matched
   * against the decoded path the client sent.
   */
  readOnlyPosts?: readonly RegExp[]
  /**
   * An AI model's API: its POSTs are calls to the model, not writes to the company's data, so the
   * relay is not read-only for it until the company says so (`brokerRelayReadOnlyByDefault`).
   */
  modelApi?: true
  /**
   * POST paths whose streamed answer tells the tokens used only when the request asks for it (OpenAI's Chat
   * Completions: `stream_options.include_usage`). The relay reads these bodies and asks (`brokerCountsStreamUsage`),
   * so a streamed call cannot pass a token cap uncounted (audit 2026-12-05 中7). Matched against the decoded path.
   */
  usageOnRequest?: readonly RegExp[]
}

export type BrokerCredentialHeader = 'authorization' | 'x-api-key' | 'x-goog-api-key'

/** The services the relay knows from the start (stage 1: Gemini → OpenAI → Anthropic). */
export const BUILTIN_BROKER_SERVICES: readonly BrokerServiceInfo[] = [
  // Gemini answers an invalid key with 400 API_KEY_INVALID, a key not allowed to use the API with 403.
  {
    service: 'gemini', label: 'Google Gemini', category: 'tool', modelApi: true, defaultHosts: ['generativelanguage.googleapis.com'], credential: 'x-goog-api-key',
    check: { path: '/v1beta/models', headers: {}, rejected: [400, 401, 403] },
  },
  // 403 is not "invalid" here: a restricted project key may lack the models permission and still work for chat.
  {
    service: 'openai', label: 'OpenAI', category: 'tool', modelApi: true, defaultHosts: ['api.openai.com'], credential: 'authorization',
    check: { path: '/v1/models', headers: {}, rejected: [401] },
    // The Responses API (`/v1/responses`) sends its usage in `response.completed` unasked (and has no include_usage).
    usageOnRequest: [/^\/v1\/chat\/completions$/, /^\/v1\/completions$/],
  },
  {
    service: 'anthropic', label: 'Anthropic（Claude API）', category: 'tool', modelApi: true, defaultHosts: ['api.anthropic.com'], credential: 'x-api-key',
    check: { path: '/v1/models', headers: { 'anthropic-version': '2023-06-01' }, rejected: [401] },
  },
  // HubSpot (milestone 3): a service key (`pat-…`) as `Authorization: Bearer`. The check reads deals
  // (the dated API, current version 2026-03; the v3 paths are unsupported from 2027-09): 401 = invalid,
  // 403 = valid but missing scopes (a key made without crm.objects.deals.read). Search is a POST that
  // only reads, both as v3 and dated paths.
  {
    service: 'hubspot', label: 'HubSpot', category: 'system', defaultHosts: ['api.hubapi.com'], credential: 'authorization',
    check: { path: '/crm/objects/2026-03/deals', headers: {}, rejected: [401], limited: [403] },
    readOnlyPosts: [/^\/crm\/v3\/objects\/[a-z0-9_-]+\/search$/, /^\/crm\/objects\/\d{4}-\d{2}\/[a-z0-9_-]+\/search$/],
  },
]

export function builtinBrokerService(service: string): BrokerServiceInfo | undefined {
  return BUILTIN_BROKER_SERVICES.find(s => s.service === service)
}

/**
 * The hosts a key for a built-in service names outside that service's own
 * hosts (empty: fine, also for any non-built-in service). A key for a
 * built-in service may go only to its service's hosts — a HubSpot key must
 * never reach Gemini's host (staging, 2026-11: one did, through the admin
 * form). The server refuses such a key on create / update, and the relay
 * refuses to use one saved before this rule.
 */
export function builtinHostsOutside(service: string, hosts: readonly string[]): string[] {
  const builtin = builtinBrokerService(service)
  if (!builtin) return []
  return hosts.filter(h => !builtin.defaultHosts.includes(h))
}

/** The plain-Japanese refusal for `builtinHostsOutside` (hosts only, never a key). */
export function builtinHostsMessage(service: string): string {
  const builtin = builtinBrokerService(service)
  if (!builtin) return ''
  return `${builtin.label} の鍵は ${builtin.defaultHosts.join('、')} にだけ送れます。送り先を ${builtin.defaultHosts.join('、')} にしてください。`
}

/**
 * While a company keeps a service's relay read-only (milestone 3: on for
 * HubSpot once its plugin is on — writes go only through the plugin's typed
 * operations), only GET / HEAD pass, plus the POST paths the built-in service
 * names as read-only (search). `path` is the decoded path the client sent.
 */
export function brokerRelayReadOnlyAllows(service: BrokerServiceInfo | null, method: string, path: string): boolean {
  const m = method.toUpperCase()
  if (m === 'GET' || m === 'HEAD') return true
  return m === 'POST' && !!service?.readOnlyPosts?.some(re => re.test(path))
}

/**
 * Whether the relay must read a request's body to count its tokens: a POST to a path whose streamed answer
 * carries the usage only when asked (`usageOnRequest`). Such a body that cannot be read is refused.
 */
export function brokerCountsStreamUsage(service: BrokerServiceInfo | null, method: string, path: string): boolean {
  return method.toUpperCase() === 'POST' && !!service?.usageOnRequest?.some(re => re.test(path))
}

/**
 * Whether the relay only reads for a service the company has not chosen for (audit B-M6): every
 * service — HubSpot, a generic service the company registered — reads only until an admin allows
 * writes (or its plugin manages it, which never allows them); only an AI model's API (`modelApi`,
 * whose POSTs are the model calls themselves) is not read-only by default.
 */
export function brokerRelayReadOnlyByDefault(service: string): boolean {
  return builtinBrokerService(service)?.modelApi !== true
}

export const BROKER_LIMITS = {
  serviceName: 40,
  displayName: 80,
  secretMin: 8,
  secretMax: 4096,
  hosts: 20,
  pathPrefixes: 50,
  pathPrefixLength: 512,
  models: 100,
  modelLength: 100,
  audienceEntries: 500,
  /** Daily caps: a whole number from 1 to this, or null (none). */
  capMax: 1_000_000_000,
} as const

/** Service names are ASCII ids (`gemini`, `hubspot`, `case-master`). */
export function isValidBrokerServiceName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= BROKER_LIMITS.serviceName && /^[a-z0-9][a-z0-9_-]*$/.test(value)
}

/**
 * A destination host as the relay will compare it, or undefined: one exact
 * host (lower case, no scheme, port or path). Wildcards, IP literals and
 * `localhost` are refused — the relay sends a real key there, so the
 * destination must be named exactly.
 */
export function normalizeBrokerHost(input: unknown): string | undefined {
  const host = normalizeSandboxDomain(input)
  if (!host || host.startsWith('*.')) return undefined
  if (host.endsWith('.local') || host.endsWith('.internal')) return undefined
  return host
}

/**
 * A path prefix the key may be used for, or undefined: starts with `/`, no
 * query, fragment, `..` / `.` segments, backslashes or control characters.
 * A trailing `/` is kept (it means "below this folder").
 */
export function normalizeBrokerPathPrefix(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  const value = input.trim()
  if (!value.startsWith('/') || value.length > BROKER_LIMITS.pathPrefixLength) return undefined
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s?#\\%]/.test(value)) return undefined
  if (value.split('/').some(segment => segment === '.' || segment === '..')) return undefined
  if (value.includes('//')) return undefined
  return value
}

/** A model id (`gemini-2.5-flash`, `gpt-5`, `models/text-embedding-004`), or undefined. */
export function normalizeBrokerModel(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  const value = input.trim()
  if (!value || value.length > BROKER_LIMITS.modelLength || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(value)) return undefined
  return value
}

/** Where a key may be sent. Empty `pathPrefixes` / `models` = any path / model on those hosts. */
export interface BrokerDestinations {
  hosts: string[]
  pathPrefixes: string[]
  models: string[]
}

/**
 * Who may use a company key (owner decision 2026-12-12, two steps; `key-broker.md` "Who may use a company key"):
 * ① **who may use it** — a set of people the server decides per key: `everyone` (全員), or the people who belong
 *    (所属) to `memberDepartmentIds`, or are in `groupIds` (見える人のまとまり), or are added by name (`addUserIds`);
 *    `removeUserIds` never (even under 全員), `addUserIds` always. Absent lists = none (keys saved before 12/12).
 * ② **which work it is for** — `allDepartments` (全社) or `departmentIds`: since 12/12 only a clue among two or
 *    more keys a member may use (`decideCompanyKey`), never a way in: the app's department is the member's own claim.
 * Before 12/12 ② was matched against the consultation's department and gated the key; the people who could use it
 * then are exactly the people of ① now (the department was never checked against the member), so nobody gains or
 * loses a key (`server/tests/unit/broker-audience-diff.test.ts`).
 */
export interface BrokerAudience {
  allDepartments: boolean
  departmentIds: string[]
  everyone: boolean
  /** ① the people who belong to these departments (所属), read on every call. Absent = none. */
  memberDepartmentIds?: string[]
  /** ① the people in these groups (member_groups), read on every call. Absent = none. */
  groupIds?: string[]
  addUserIds: string[]
  removeUserIds: string[]
}

/** Daily caps (null = none). Counted per company key, and per member on it. Enforced by the relay (K5). */
export interface BrokerCaps {
  requestsPerDay: number | null
  tokensPerDay: number | null
  requestsPerMemberPerDay: number | null
  tokensPerMemberPerDay: number | null
}

export const NO_BROKER_CAPS: BrokerCaps = { requestsPerDay: null, tokensPerDay: null, requestsPerMemberPerDay: null, tokensPerMemberPerDay: null }
export const NOBODY: BrokerAudience = { allDepartments: false, departmentIds: [], everyone: false, addUserIds: [], removeUserIds: [] }

type Parsed<T> = { value: T } | { error: string }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function uniqueList(input: unknown, normalize: (value: unknown) => string | undefined, limit: number, what: string): Parsed<string[]> {
  if (input === undefined) return { value: [] }
  if (!Array.isArray(input)) return { error: `${what} must be an array` }
  if (input.length > limit) return { error: `${what}: at most ${limit} entries` }
  const out: string[] = []
  for (const item of input) {
    const normalized = normalize(item)
    if (!normalized) return { error: `${what}: invalid entry` }
    if (!out.includes(normalized)) out.push(normalized)
  }
  return { value: out }
}

const idEntry = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : undefined)

/** Destinations: at least one host. */
export function parseBrokerDestinations(input: unknown): Parsed<BrokerDestinations> {
  if (!isObject(input)) return { error: 'destinations must be an object' }
  const hosts = uniqueList(input.hosts, normalizeBrokerHost, BROKER_LIMITS.hosts, 'destinations.hosts')
  if ('error' in hosts) return hosts
  if (hosts.value.length === 0) return { error: 'destinations.hosts: at least one host is required' }
  const pathPrefixes = uniqueList(input.pathPrefixes, normalizeBrokerPathPrefix, BROKER_LIMITS.pathPrefixes, 'destinations.pathPrefixes')
  if ('error' in pathPrefixes) return pathPrefixes
  const models = uniqueList(input.models, normalizeBrokerModel, BROKER_LIMITS.models, 'destinations.models')
  if ('error' in models) return models
  return { value: { hosts: hosts.value, pathPrefixes: pathPrefixes.value, models: models.value } }
}

/**
 * Hosts the relay may reach although they resolve to a private address (the
 * company's exception for an in-house system): exact names, like destinations.
 */
export function parseInternalHosts(input: unknown): Parsed<string[]> {
  return uniqueList(input, normalizeBrokerHost, BROKER_LIMITS.hosts, 'internalHosts')
}

/** Own-key destinations of a service: may be empty (= members cannot register own keys for it). */
export function parseOwnKeyHosts(input: unknown): Parsed<string[]> {
  return uniqueList(input, normalizeBrokerHost, BROKER_LIMITS.hosts, 'ownKeyHosts')
}

/**
 * The audience an admin sent. Without `allDepartments` it is read in the K2
 * form and converted by `upgradeBrokerAudience`. Not 全社 needs at least one
 * department.
 */
export function parseBrokerAudience(input: unknown): Parsed<BrokerAudience> {
  if (!isObject(input)) return { error: 'audience must be an object' }
  if (typeof input.everyone !== 'boolean') return { error: 'audience.everyone must be true or false' }
  if (input.allDepartments !== undefined && typeof input.allDepartments !== 'boolean') return { error: 'audience.allDepartments must be true or false' }
  const lists: Partial<Record<'departmentIds' | 'addUserIds' | 'removeUserIds' | 'memberDepartmentIds' | 'groupIds', string[]>> = {}
  for (const key of ['departmentIds', 'addUserIds', 'removeUserIds', 'memberDepartmentIds', 'groupIds'] as const) {
    const list = uniqueList(input[key], idEntry, BROKER_LIMITS.audienceEntries, `audience.${key}`)
    if ('error' in list) return list
    lists[key] = list.value
  }
  const add = lists.addUserIds!
  const remove = lists.removeUserIds!
  const both = brokerAudienceConflict({ addUserIds: add, removeUserIds: remove })
  if (both) return { error: both }
  const people = {
    ...(input.memberDepartmentIds !== undefined ? { memberDepartmentIds: lists.memberDepartmentIds } : {}),
    ...(input.groupIds !== undefined ? { groupIds: lists.groupIds } : {}),
  }
  const audience = upgradeBrokerAudience({ ...input, ...people, departmentIds: lists.departmentIds, addUserIds: add, removeUserIds: remove })
  if (!audience.allDepartments && audience.departmentIds.length === 0) return { error: 'audience: choose allDepartments or at least one department' }
  return { value: audience }
}

/** The invariant of ① every audience keeps: nobody is both added and removed by name (null = holds). */
export function brokerAudienceConflict(audience: Pick<BrokerAudience, 'addUserIds' | 'removeUserIds'>): string | null {
  return audience.addUserIds.some(id => audience.removeUserIds.includes(id)) ? 'audience: a person cannot be both added and removed' : null
}

/**
 * The audience a save stores, from what the page sent (`parseBrokerAudience`) and what the key had. An admin page from
 * before 12/12 sends no 所属 / group lists: the key keeps the ones it has (never narrowed by an older page's save; a
 * page that knows them sends `[]` to clear them). Nor does it know that a removal now counts under 指定した人 too (it
 * sends `[]` there): while the key's people come by 所属 or group, the stored removals stay — an older page can take
 * people off, never bring one back. An older page that adds by name someone a kept removal takes off is refused
 * (the invariant `brokerAudienceConflict` holds for what is stored; the admin is told, nothing is dropped silently).
 */
export function brokerAudienceAfterSave(sent: BrokerAudience, before: BrokerAudience): Parsed<BrokerAudience> {
  const olderPage = sent.memberDepartmentIds === undefined && sent.groupIds === undefined
  const kept = {
    ...(sent.memberDepartmentIds === undefined && before.memberDepartmentIds !== undefined ? { memberDepartmentIds: before.memberDepartmentIds } : {}),
    ...(sent.groupIds === undefined && before.groupIds !== undefined ? { groupIds: before.groupIds } : {}),
  }
  const byLists = (before.memberDepartmentIds?.length ?? 0) > 0 || (before.groupIds?.length ?? 0) > 0
  const removeUserIds = olderPage && byLists ? [...new Set([...sent.removeUserIds, ...before.removeUserIds])] : sent.removeUserIds
  const audience: BrokerAudience = { ...sent, ...kept, removeUserIds }
  const conflict = brokerAudienceConflict(audience)
  return conflict ? { error: conflict } : { value: audience }
}

/**
 * A stored or sent audience in the two-dial form. A K2-era audience (no
 * `allDepartments`) meant "everyone, or the members of these departments,
 * ± people", and a department's members were those who could read its folder
 * (everyone, by default). It becomes: departments listed → work in those
 * departments, by everyone (± people); none → 全社, by everyone or by the
 * added people. Anything unreadable is nobody.
 */
export function upgradeBrokerAudience(input: unknown): BrokerAudience {
  if (!isObject(input)) return { ...NOBODY }
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const departmentIds = ids(input.departmentIds)
  const addUserIds = ids(input.addUserIds)
  const removeUserIds = ids(input.removeUserIds)
  const everyone = input.everyone === true
  // ① by 所属 or group: kept only when present (an audience without them reads, and is stored, as before 12/12).
  const people = {
    ...(Array.isArray(input.memberDepartmentIds) ? { memberDepartmentIds: ids(input.memberDepartmentIds) } : {}),
    ...(Array.isArray(input.groupIds) ? { groupIds: ids(input.groupIds) } : {}),
  }
  if (typeof input.allDepartments === 'boolean') {
    return { allDepartments: input.allDepartments, departmentIds: input.allDepartments ? [] : departmentIds, everyone, ...people, addUserIds, removeUserIds }
  }
  if (!everyone && departmentIds.length > 0) return { allDepartments: false, departmentIds, everyone: true, addUserIds, removeUserIds }
  return { allDepartments: true, departmentIds: [], everyone, addUserIds, removeUserIds }
}

export function parseBrokerCaps(input: unknown): Parsed<BrokerCaps> {
  if (input === undefined) return { value: { ...NO_BROKER_CAPS } }
  if (!isObject(input)) return { error: 'caps must be an object' }
  const out: BrokerCaps = { ...NO_BROKER_CAPS }
  for (const key of Object.keys(NO_BROKER_CAPS) as Array<keyof BrokerCaps>) {
    const v = input[key]
    if (v === undefined || v === null) continue
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > BROKER_LIMITS.capMax) return { error: `caps.${key} must be a whole number from 1 to ${BROKER_LIMITS.capMax}, or null` }
    out[key] = v
  }
  return { value: out }
}

/**
 * The key value an admin pasted, checked without ever quoting it: printable
 * ASCII, no spaces, 8–4096 characters, not one of our own tokens. Errors
 * never contain the value (they reach the API answer and logs).
 */
export function checkBrokerSecret(input: unknown): Parsed<string> {
  if (typeof input !== 'string') return { error: 'secret must be a string' }
  const value = input.trim()
  if (value.length < BROKER_LIMITS.secretMin || value.length > BROKER_LIMITS.secretMax) {
    return { error: `secret must be ${BROKER_LIMITS.secretMin}–${BROKER_LIMITS.secretMax} characters` }
  }
  if (!/^[\x21-\x7e]+$/.test(value)) return { error: 'secret must be printable ASCII without spaces' }
  if (value.startsWith(BROKER_TOKEN_PREFIX)) return { error: 'secret is an ACB token, not the service\'s key' }
  return { value }
}

/** The part of a key shown anywhere: its last four characters. */
export function brokerSecretLast4(secret: string): string {
  return secret.slice(-4)
}

export function parseBrokerDisplayName(input: unknown): Parsed<string> {
  if (typeof input !== 'string') return { error: 'displayName must be a string' }
  const value = input.trim().normalize('NFC')
  // eslint-disable-next-line no-control-regex
  if (!value || value.length > BROKER_LIMITS.displayName || /[\u0000-\u001f\u007f]/.test(value)) {
    return { error: `displayName must be 1–${BROKER_LIMITS.displayName} characters` }
  }
  return { value }
}

/**
 * The member asking, as step ① reads them: their id, the departments they belong to (所属; null = could not be read —
 * then belonging grants nothing, it is never read as 全社), the groups they are in.
 */
export interface BrokerPerson {
  userId: string
  departmentIds: readonly string[] | null
  groupIds: readonly string[]
}

/**
 * ① Why a member may use a company key, or null: removed by name → never; added by name; everyone; belonging to one
 * of its departments (所属, only when known); in one of its groups.
 */
export type BrokerEligibility = 'person' | 'everyone' | 'department' | 'group'
export function companyKeyPeople(audience: BrokerAudience, person: BrokerPerson): BrokerEligibility | null {
  if (audience.removeUserIds.includes(person.userId)) return null
  if (audience.addUserIds.includes(person.userId)) return 'person'
  if (audience.everyone) return 'everyone'
  if (person.departmentIds && (audience.memberDepartmentIds ?? []).some(id => person.departmentIds!.includes(id))) return 'department'
  if ((audience.groupIds ?? []).some(id => person.groupIds.includes(id))) return 'group'
  return null
}

/**
 * ② Is the key for work in this department? `departmentId` is the clue the app sent (null: none, or a folder the
 * company does not know as a department) — then only a 全社 key matches. A clue only: it narrows among keys the
 * member may use, never lets one in.
 */
export function companyKeyCoversDepartment(audience: BrokerAudience, departmentId: string | null): boolean {
  if (audience.allDepartments) return true
  return departmentId !== null && audience.departmentIds.includes(departmentId)
}

/** A company key of the service, as `decideCompanyKey` weighs it. */
export interface BrokerKeyCandidate {
  id: string
  audience: BrokerAudience
  active: boolean
}

/**
 * Which company key of a service a member's call uses (owner decision 2026-12-12):
 * ① the keys the member may use (`companyKeyPeople`), stopped ones included so stopping the chosen key never hands
 *    over another (none live → null);
 * ② one → it. Two or more → the work clue narrows them to those whose work covers it (`companyKeyCoversDepartment`),
 *    when that leaves any — it never widens, and never empties; then one → it; several → the connector plugin's
 *    connection key, else the key the admin chose, among the active ones; else `not-chosen` when the clue narrowed
 *    (as before 12/12), `unsettled` when it did not (the caller may still fall back to the member's own key under
 *    会社優先, which they used before). Never the first registered, never by order.
 */
export function decideCompanyKey<K extends BrokerKeyCandidate>(input: {
  keys: readonly K[]
  person: BrokerPerson
  hintDepartmentId: string | null
  includeStopped: boolean
  connectionKeyId: string | null
  chosenKeyId: string | null
}): K | 'not-chosen' | 'unsettled' | null {
  const live = (k: K) => input.includeStopped || k.active
  const usable = input.keys.filter(k => companyKeyPeople(k.audience, input.person) !== null)
  if (!usable.some(live)) return null
  if (usable.length === 1) return usable[0]
  const covering = usable.filter(k => companyKeyCoversDepartment(k.audience, input.hintDepartmentId))
  const narrowed = covering.length > 0
  const pool = narrowed ? covering : usable
  if (!pool.some(live)) return null
  if (pool.length === 1) return pool[0]
  const active = pool.filter(k => k.active)
  return active.find(k => k.id === input.connectionKeyId) ?? active.find(k => k.id === input.chosenKeyId) ?? (narrowed ? 'not-chosen' : 'unsettled')
}

/**
 * The company side of a call once `decideCompanyKey` answered: 'unsettled' (the clue did not narrow two or more keys
 * the member may use) leaves the member their own key under 会社優先 — what they used before 12/12 — and otherwise asks
 * the admin ('not-chosen').
 */
export function settleCompanyKey<K>(decided: K | 'not-chosen' | 'unsettled' | null, rule: BrokerKeyRule, ownKey: boolean): K | 'not-chosen' | null {
  if (decided !== 'unsettled') return decided
  return rule === 'company-first' && ownKey ? null : 'not-chosen'
}

/** Which kind of key a request uses under `rule`, given what exists for the member; null = none. */
export function chooseBrokerKeySource(
  rule: BrokerKeyRule,
  available: { company: boolean; user: boolean },
): BrokerKeyScope | null {
  if (rule === 'company-only') return available.company ? 'company' : null
  if (rule === 'user-only') return available.user ? 'user' : null
  return available.company ? 'company' : available.user ? 'user' : null
}

/** Members may register own keys for a service with this setting (the company-wide switch aside). */
export function serviceAllowsOwnKeys(setting: { rule: BrokerKeyRule; ownKeyHosts: readonly string[] }): boolean {
  return setting.rule !== 'company-only' && setting.ownKeyHosts.length > 0
}

/**
 * The admin's one switch per service 「メンバーが自分の鍵を使ってよい」, for a
 * service whose destination is known (`knownHosts`: a built-in service's hosts,
 * a generic service's one host). On: own keys may go to exactly those hosts;
 * 「会社の鍵だけ」 becomes 「会社の鍵が優先、なければ自分の鍵」 (a company key the
 * member may use still wins); 「自分の鍵だけ」 and 会社優先 stay. Off: no own-key
 * destinations and 「会社の鍵だけ」 (registered own keys stay but are not used).
 * null: the destination is not known, so the hosts must be typed.
 */
export function ownKeysSwitchSetting(
  current: { rule: BrokerKeyRule },
  knownHosts: readonly string[],
  allowed: boolean,
): { rule: BrokerKeyRule; ownKeyHosts: string[] } | null {
  if (!allowed) return { rule: 'company-only', ownKeyHosts: [] }
  if (knownHosts.length === 0) return null
  return { rule: current.rule === 'company-only' ? 'company-first' : current.rule, ownKeyHosts: [...knownHosts] }
}

// ---------------------------------------------------------------------------
// Checking a key once when it is saved: one free, read-only request to the
// service's fixed host. The words say no more than that.
// ---------------------------------------------------------------------------

/**
 * - `valid`: the service accepted the key (a 2xx answer to the check request);
 * - `rejected`: the service said the key does not work (it is not saved);
 * - `unreachable`: the server could not reach the service (saved);
 * - `unconfirmed`: an answer that tells neither (rate limit, a restricted key; saved);
 * - `limited`: the service knows the key but it lacks a permission the check needs (saved);
 * - `not-checkable`: no check request is known for the service (saved).
 */
export type BrokerKeyCheckResult = 'valid' | 'rejected' | 'unreachable' | 'unconfirmed' | 'limited' | 'not-checkable'
export const BROKER_KEY_CHECK_RESULTS: readonly BrokerKeyCheckResult[] = ['valid', 'rejected', 'unreachable', 'unconfirmed', 'limited', 'not-checkable']

/** What a check answer means. */
export function brokerKeyCheckOutcome(status: number, rejected: readonly number[], limited: readonly number[] = []): BrokerKeyCheckResult {
  if (status >= 200 && status < 300) return 'valid'
  if (rejected.includes(status)) return 'rejected'
  if (limited.includes(status)) return 'limited'
  return 'unconfirmed'
}

// ---------------------------------------------------------------------------
// The relay's "this needs a key" answer carries a marker the app finds in what
// the AI or a tool printed, to offer 「自分の鍵」 for that service. The marker
// holds the service name only — never a key or a token.
// ---------------------------------------------------------------------------

const NO_KEY_MARKER = /\[ACB_NO_KEY:([a-z0-9][a-z0-9_-]{0,39})\]/g

/** The relay's plain-Japanese answer when no key may be used, with the marker for the app. */
export function brokerNoKeyMessage(label: string, service: string): string {
  const marker = isValidBrokerServiceName(service) ? ` [ACB_NO_KEY:${service}]` : ''
  return `この作業には ${label} の鍵が必要です。管理者に頼むか、設定の『Claude・Gemini などの鍵』から登録してください。${marker}`
}

/** Services named by "needs a key" markers in a text (first seen first, each once). */
export function findBrokerNoKeyServices(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(NO_KEY_MARKER)) if (!out.includes(m[1])) out.push(m[1])
  return out
}

// ---------------------------------------------------------------------------
// Short-lived tokens (K3): what the app hands the chat's child processes.
// ---------------------------------------------------------------------------

/** Every token starts with this, so a pasted token is recognisable (and refused as a key). */
export const BROKER_TOKEN_PREFIX = 'acb_tok_'

/** Token lifetime in minutes: the server's default is configurable within these bounds. */
export const BROKER_TOKEN_TTL_MINUTES = { min: 15, max: 60, default: 30 } as const

export function clampBrokerTokenTtl(minutes: number): number {
  if (!Number.isFinite(minutes)) return BROKER_TOKEN_TTL_MINUTES.default
  return Math.min(BROKER_TOKEN_TTL_MINUTES.max, Math.max(BROKER_TOKEN_TTL_MINUTES.min, Math.round(minutes)))
}

/**
 * What the app puts where a service's key would go when the company has keys
 * for that service but none this member may use for this work: the relay
 * answers it with the plain-Japanese "this needs a key" message instead of an
 * SDK's "missing API key". Not a secret.
 */
export const BROKER_NO_KEY_PLACEHOLDER = 'acb_tok_none'

/**
 * Keys of a practice copy of a service (staging's fake HubSpot): made-up
 * values with this prefix. While a service's connections go to its practice
 * copy, only such keys may be registered for it, and nothing else is sent
 * there (milestone 3 review §5.8: a real secret never reaches the fake).
 */
export const PRACTICE_KEY_PREFIX = 'pat-fake-'

/** The value is a practice key (`Bearer ` / `Token token=` style wrappers allowed around it). */
export function isPracticeSecret(value: string): boolean {
  const v = value.trim().replace(/^(?:Bearer|Token(?:\s+token=)?)\s*/i, '').trim()
  return v.startsWith(PRACTICE_KEY_PREFIX)
}

/** The shape of a token value (prefix + 64 hex characters). Anything else is refused before a lookup. */
export function looksLikeBrokerToken(value: unknown): value is string {
  return typeof value === 'string' && /^acb_tok_[0-9a-f]{64}$/.test(value)
}

// ---------------------------------------------------------------------------
// Generic relay services (K9): an owner/admin names a destination and how the
// key travels (one header, one value format) — any header-type API passes the
// relay without code. The host is fixed here, at registration; nothing the
// client sends chooses it.
// ---------------------------------------------------------------------------

/** Where the key goes in a header value: exactly once, e.g. `Bearer {key}`. */
export const BROKER_KEY_SLOT = '{key}'

export const BROKER_RELAY_LIMITS = {
  /** Generic service ids: shorter than names so `ACB_<ID>_BASE_URL` stays readable. */
  serviceId: 32,
  basePath: 200,
  headerName: 64,
  format: 200,
} as const

/**
 * A generic service's id, or false: lower-case ASCII letters and digits in
 * words joined by single hyphens, starting with a letter (`hubspot`,
 * `case-master`), 2–32 characters, never a built-in name. No `_`, so the
 * app's variable names (`ACB_CASE_MASTER_BASE_URL`, `-` → `_`) are one per
 * service.
 */
export function isValidRelayServiceId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length >= 2 && value.length <= BROKER_RELAY_LIMITS.serviceId
    && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value)
    && !builtinBrokerService(value)
    && !isPersonRelayService(value)
}

/**
 * Services the relay serves with the member's own permission instead of a key
 * (「本人の許可で中継する」, owner decision 2026-11-04: Google, `google-connector.md`
 * "The relay"). Reserved: no company key, own key or generic service may take the name, so
 * `/api/broker/google/…` and `ACB_GOOGLE_*` always mean the person relay.
 */
export const PERSON_RELAY_SERVICES = ['google'] as const

export function isPersonRelayService(value: unknown): boolean {
  return typeof value === 'string' && (PERSON_RELAY_SERVICES as readonly string[]).includes(value)
}

/**
 * Header names the key may never be put in: hop-by-hop, framing, the client's
 * identity, cookies, our own, and the ones the relay sets itself.
 */
const FORBIDDEN_RELAY_HEADERS = new Set([
  'host', 'connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'expect',
  'cookie', 'set-cookie', 'forwarded', 'via', 'x-real-ip', 'origin', 'referer',
  'accept', 'accept-encoding', 'user-agent', 'range', 'location', 'date',
])
const FORBIDDEN_RELAY_HEADER_PREFIXES = ['proxy-', 'content-', 'x-forwarded-', 'x-acb-', 'sec-', 'access-control-']

/** The header a generic service's key goes in (lower case), or undefined. */
export function normalizeRelayHeaderName(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  const value = input.trim().toLowerCase()
  if (!value || value.length > BROKER_RELAY_LIMITS.headerName) return undefined
  // RFC 9110 token characters only.
  if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(value)) return undefined
  if (FORBIDDEN_RELAY_HEADERS.has(value) || FORBIDDEN_RELAY_HEADER_PREFIXES.some(p => value.startsWith(p))) return undefined
  return value
}

/**
 * The header value's shape, or undefined: printable ASCII (spaces allowed
 * inside), `{key}` exactly once, at most 200 characters (`Bearer {key}`,
 * `{key}`, `Token token={key}`).
 */
export function normalizeRelayFormat(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  const value = input.trim()
  if (!value || value.length > BROKER_RELAY_LIMITS.format || !/^[\x20-\x7e]+$/.test(value)) return undefined
  if (value.split(BROKER_KEY_SLOT).length !== 2) return undefined
  return value
}

/**
 * `https://host[/base/path]` → the exact host and the base path (no trailing
 * `/`; '' for none), or an error. https only, no port other than 443, no user
 * name / password, query or fragment; the host follows the destination rules
 * (exact name: no IP, `localhost`, `.local`, `.internal`).
 */
export function parseRelayBaseUrl(input: unknown): Parsed<{ host: string; basePath: string }> {
  if (typeof input !== 'string' || !input.trim()) return { error: 'baseUrl must be an https:// address' }
  const text = input.trim()
  // eslint-disable-next-line no-control-regex
  if (/[\u0000- \u007f\\]/.test(text)) return { error: 'baseUrl must not contain spaces, backslashes or control characters' }
  const m = /^https:\/\/([^/?#@]+)(\/[^?#]*)?$/i.exec(text)
  if (!m) return { error: 'baseUrl must be https://<host>[/<path>] without a user, query or fragment' }
  let authority = m[1].toLowerCase()
  if (authority.endsWith(':443')) authority = authority.slice(0, -4)
  if (authority.includes(':')) return { error: 'baseUrl: only the standard https port (443) is allowed' }
  const host = normalizeBrokerHost(authority)
  if (!host) return { error: 'baseUrl: the host must be an exact public name (no IP address, localhost, .local or .internal)' }
  let basePath = m[2] ?? ''
  while (basePath.endsWith('/')) basePath = basePath.slice(0, -1)
  if (basePath && (basePath.length > BROKER_RELAY_LIMITS.basePath || !normalizeBrokerPathPrefix(basePath))) {
    return { error: 'baseUrl: the path must be plain (no %, .., // or spaces)' }
  }
  return { value: { host, basePath } }
}

/** A generic service's check path (GET, no body, after its base path): a plain path, no query, ≤ 200. */
export function normalizeRelayCheckPath(input: unknown): string | undefined {
  const value = normalizeBrokerPathPrefix(input)
  return value && value.length <= BROKER_RELAY_LIMITS.basePath ? value : undefined
}

/** Statuses of a generic service's check that mean the key does not work. */
export const RELAY_CHECK_REJECTED: readonly number[] = [401, 403]

/** A generic service as the company registered it. */
export interface BrokerRelayDefinition {
  /** What people see (「顧客管理」, `HubSpot`). */
  label: string
  /** The one host its requests go to. */
  host: string
  /** Put before every path (`/v2`), '' for none. */
  basePath: string
  /** The header the key goes in (lower case). */
  header: string
  /** The header's value, with `{key}` where the key goes. */
  format: string
  /**
   * Optional: a free, read-only path (GET, no body, put after `basePath`) that
   * answers 2xx for a working key and 401 / 403 for a bad one — asked once
   * when a key is saved. Absent: keys are not checked.
   */
  checkPath?: string
}

/** `https://host/base` of a definition (what the admin typed, normalised). */
export function relayBaseUrl(def: Pick<BrokerRelayDefinition, 'host' | 'basePath'>): string {
  return `https://${def.host}${def.basePath}`
}

/** PUT …/broker/relay-services/:service { label, baseUrl, header, format? } */
export function parseBrokerRelayDefinition(input: unknown): Parsed<BrokerRelayDefinition> {
  if (!isObject(input)) return { error: 'Body must be a JSON object' }
  const label = parseBrokerDisplayName(input.label)
  if ('error' in label) return { error: label.error.replace('displayName', 'label') }
  const base = parseRelayBaseUrl(input.baseUrl)
  if ('error' in base) return base
  const header = normalizeRelayHeaderName(input.header)
  if (!header) return { error: 'header must be a plain header name (not Host, Cookie, Content-*, X-Forwarded-*, …)' }
  const format = normalizeRelayFormat(input.format ?? BROKER_KEY_SLOT)
  if (!format) return { error: `format must contain ${BROKER_KEY_SLOT} exactly once (printable ASCII, at most ${BROKER_RELAY_LIMITS.format} characters)` }
  let checkPath: string | undefined
  if (input.checkPath !== undefined && input.checkPath !== null && input.checkPath !== '') {
    checkPath = normalizeRelayCheckPath(input.checkPath)
    if (!checkPath) return { error: 'checkPath must be a plain path starting with / (no query, %, .., // or spaces)' }
  }
  return { value: { label: label.value, host: base.value.host, basePath: base.value.basePath, header, format, ...(checkPath ? { checkPath } : {}) } }
}

/** A stored definition (JSON the server wrote), or null when it is not one. */
export function readBrokerRelayDefinition(input: unknown): BrokerRelayDefinition | null {
  if (!isObject(input) || typeof input.host !== 'string' || typeof input.basePath !== 'string') return null
  const parsed = parseBrokerRelayDefinition({ ...input, baseUrl: relayBaseUrl({ host: input.host, basePath: input.basePath }) })
  return 'error' in parsed ? null : parsed.value
}

/**
 * The variables a script reads for a service in the app (K6/K9):
 * `ACB_<SERVICE>_API_KEY` (the token) and `ACB_<SERVICE>_BASE_URL` (the relay),
 * the service upper-cased with anything else than A–Z / 0–9 as `_`.
 */
export function brokerServiceEnvNames(service: string): { key: string; baseUrl: string } {
  const name = service.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  return { key: `ACB_${name}_API_KEY`, baseUrl: `ACB_${name}_BASE_URL` }
}

/** The header value sent upstream: the format with the key in its slot. */
export function relayCredentialValue(format: string, secret: string): string {
  const [before, after] = format.split(BROKER_KEY_SLOT)
  return `${before}${secret}${after}`
}

/** What the client put in the slot of `format` (the whole value when it does not have the format's shape). */
export function relayCredentialOf(format: string, value: string): string {
  const [before, after] = format.split(BROKER_KEY_SLOT)
  const v = value.trim()
  if (v.length >= before.length + after.length && v.startsWith(before) && v.endsWith(after)) return v.slice(before.length, v.length - after.length).trim()
  return v
}
