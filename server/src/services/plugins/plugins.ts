/**
 * A company's plugins (milestone 3 P4, `.claude/rules/plugins.md`): which
 * package of the shelf it uses (version, fingerprint), on / off, and the
 * history. Owners and admins only; a department manager or member gets 403,
 * a non-member 404 (the route).
 *
 * Two roles (owner decision 2026-11-01, plugins.md "Two roles"): a
 * **connector** is a company-wide shared part — installed, turned on and
 * stopped on its own, with the company key, the connection (account), the
 * relay's read scope and read-only switch; it knows no business plugin. A
 * **business plugin** owns types (stored in the company as soon as it is
 * turned on) and, when it names a connector (`connector: <id> >= 0.3.0`),
 * the mapping (読み替え表, versioned, field policies included), the
 * acknowledged automatic fields, the import and the typed operations: what
 * runs is the business plugin's use of the connector (`combineUse`), keyed by
 * the business plugin's id. Without its connector (absent, off, stopped, too
 * old) the business plugin still works inside ACB; only its connector-backed
 * parts stop (`connector-*`, 「<the outside system> との行き来は止まっています」). One type
 * name has one owner.
 *
 * `active()` is what the connector (P5) and the typed operations (P6) ask
 * before every call: it re-decides every kill switch each time (the
 * operator's stop and the company's switch of both plugins, the packages'
 * fingerprints, the key and its status, the mapping), so each takes effect
 * from the next call.
 *
 * Every company row is reached through the company handle; the shelf is
 * shared and read only, filtered by `available_to` for the asking company.
 */
/*
 * Composed from one module per responsibility:
 *
 *   plugin-service-common.ts  the refusals' words, the dependencies, ActivePlugin, storeBusinessTypes
 *   plugin-evaluation.ts      every kill switch and missing piece (active(), a plugin's problem)
 *   plugin-views.ts           the admin page's answers (list item, detail)
 *   plugin-relay-scope.ts     the relay's rule for a managed connection, the read scope
 *   plugin-ai-tools.ts        the AI's tools (P7)
 *
 * and this module installs, turns on / off, sets the read scope and saves mappings.
 */
import type { PluginPackage } from '../../../shared/core/plugins'
import type { PluginStepSend } from '../../../shared/core/plugin-declaration'
import type { PluginSheet } from '../../../shared/core/plugin-sheets-declaration'
import type { TypeDefinition } from '../../../shared/core/record-types'
import { MAPPING_SECTIONS, mappingInterfaceLinkProblems, newMappingProblems } from '../../../shared/core/plugin-mapping'
import { normalizeRepoPath } from '../../../shared/core/paths'
import { stepRunNameProblems } from '../../../shared/core/plugin-run-step-name'
import { isYamlMap, parseYamlLite } from '../../../shared/core/yaml-lite'
import type { PluginDetail, PluginListItem, PluginProblem } from '../../../shared/types/plugins'
import type { PluginInstallRow, PluginInstallSeen, PluginHistoryRow } from '../../ports/plugins'
import { requireFullAccess, type Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { createPluginAiTools } from './plugin-ai-tools'
import { activeOf, createPluginEvaluation } from './plugin-evaluation'
import { createPluginRelayScope } from './plugin-relay-scope'
import { OUTSIDE_FALLBACK, notAConnectorText, outsideName, outsideNameOfService, outsideWords } from '../outside-words'
import {
  CONNECTOR_PROBLEMS, CONTACT_OBJECT, NOT_A_BUSINESS, NOT_A_CONNECTOR, NO_CONNECTOR, PLUGIN_NOT_FOUND, PLUGINS_FORBIDDEN,
  TYPE_EXTENSION_CONFLICT, TYPE_UPGRADE_BREAKING, businessTypePlan, connectorRequired, refusingUniqueOverlap, storeBusinessTypes, UNIQUE_OVERLAP_REFUSED, type ActivePlugin, type PluginServiceDeps,
} from './plugin-service-common'
import { createPluginKeyRefusals } from './plugin-key-refusals'
import { createPluginViews } from './plugin-views'
import { createCompanyShape, SHAPE_NOT_SAFE } from './company-shape'
import type { CompanyShape } from '../../../shared/types/company-shape'

export {
  AUTO_CREATE_PREFIX, CONTACT_OBJECT, NOT_A_BUSINESS, NOT_A_CONNECTOR, NO_CONNECTOR, PLUGIN_NOT_FOUND, PLUGINS_FORBIDDEN,
  connectorRequired, storeBusinessTypes, type ActivePlugin, type PluginKeyInfo, type PluginServiceDeps,
} from './plugin-service-common'

/** The body's acknowledged field names (absent = none); null when malformed. */
const ackList = (v: unknown): string[] | null =>
  v === undefined ? [] : Array.isArray(v) && v.length <= 100 && v.every(x => typeof x === 'string' && x.length <= 40) ? v as string[] : null
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const MAPPING_MAX = 128 * 1024
/** Someone changed the install while a change of it was being checked (SERVERCORE-4): nothing written. */
const PLUGIN_CHANGED = { error: 'ほかの人がこのプラグインの設定を変えました。画面を読み直してから、もう一度ためしてください', code: 'PLUGIN_CHANGED' } as const

export function createPluginService(deps: PluginServiceDeps) {
  const { companyData, clock, shelf, transactions } = deps
  /** The company's retired types for the type plan (`PluginServiceDeps.retiredType`). */
  const retiredIn = (companyId: string) => (type: string) => deps.retiredType?.(companyId, type) ?? false
  const evaluation = createPluginEvaluation(deps)
  const { inWordsNow, parseForCompany, parseInForce, keyProblem, unacknowledgedAuto, packageProblem, connectorUse, useForEditing, evaluate } = evaluation
  const keyRefusals = deps.keyRefusals ? createPluginKeyRefusals({ ...deps, ...deps.keyRefusals }) : null
  const { listItem, detail } = createPluginViews({ ...deps, evaluation, keyRefused: keyRefusals?.standing ?? null })
  const relayScope = createPluginRelayScope(deps)
  const aiTools = createPluginAiTools({ ...deps, evaluation })
  /** The mapping in force as the company's rules read it: per object and field, written back or not (company-shape.ts). */
  const writeBackOf = (companyId: string, install: PluginInstallRow): Record<string, Record<string, boolean>> | 'unreadable' | null => {
    if (install.mappingVersion === 0) return null
    const found = shelf.find(companyId, install.pluginId, install.version)
    const row = companyData.forCompany(companyId).plugins.mapping(install.pluginId, install.mappingVersion)
    const editing = found && found.fingerprint === install.fingerprint ? useForEditing(companyId, found) : null
    const parsed = row && found && editing?.ok ? parseInForce(companyId, found, editing.use, row.text) : null
    if (!parsed?.ok) return 'unreadable'
    return Object.fromEntries(Object.entries(parsed.mapping.objects).map(([object, o]) =>
      [object, Object.fromEntries(Object.entries(o.fields).map(([field, f]) => [field, f.write]))]))
  }
  const companyShape = deps.shapeReads ? createCompanyShape({ ...deps, ...deps.shapeReads, writeBackOf }) : null

  const history = (pluginId: string, action: string, by: string, at: string, change: Record<string, unknown>): PluginHistoryRow =>
    ({ id: deps.ids.newId(), pluginId, action, at, by, change: JSON.stringify(change) })

  /** What a change of an install is decided on (SERVERCORE-4): the write is a compare-and-set on it. */
  const seenOf = (r: PluginInstallRow): PluginInstallSeen =>
    ({ version: r.version, fingerprint: r.fingerprint, keyId: r.keyId, enabled: r.enabled, connectionId: r.connectionId })
  const sameSeen = (a: PluginInstallSeen, b: PluginInstallSeen) =>
    a.version === b.version && a.fingerprint === b.fingerprint && a.keyId === b.keyId && a.enabled === b.enabled && a.connectionId === b.connectionId
  /** 409 PLUGIN_CHANGED: someone changed the install while this change was being checked; nothing written. */
  const pluginChanged = () => refuse('conflict', PLUGIN_CHANGED.error, { code: PLUGIN_CHANGED.code })
  /**
   * The turned-on business plugins using connector `connectorId`, with their version and package — what
   * `dependentsStoppedBy` judges — as one comparable string.
   */
  const dependentsKey = (companyId: string, connectorId: string): string =>
    companyData.forCompany(companyId).plugins.installs()
      .filter(i => i.enabled && i.pluginId !== connectorId && shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest.uses?.connector.id === connectorId)
      .map(i => `${i.pluginId}@${i.version}#${i.fingerprint}`).join('\n')

  /** The install, or the package this company may see; else the same 404 as an id that exists nowhere. */
  function known(companyId: string, pluginId: string): boolean {
    if (typeof pluginId !== 'string' || pluginId.length > 40) return false
    return companyData.forCompany(companyId).plugins.install(pluginId) !== null
      || shelf.packagesFor(companyId).some(p => p.pkg.manifest.id === pluginId)
  }

  const notFound = () => refuse('not-found', PLUGIN_NOT_FOUND.error, { code: PLUGIN_NOT_FOUND.code })
  const notAConnector = (companyId: string, pluginId: string) =>
    refuse('conflict', notAConnectorText(outsideLabel(companyId, pluginId)), { code: NOT_A_CONNECTOR.code })

  /**
   * The display name of the outside system `pluginId` reaches (a connector's own, a business plugin's
   * connector's: `outsideName`), from the installed versions on the shelf, else the newest this company
   * may use — also while it cannot run, for the sentence that says so. Null when unknown.
   */
  function outsideLabel(companyId: string, pluginId: string): string | null {
    const repo = companyData.forCompany(companyId).plugins
    const manifestOf = (id: string) => {
      const install = repo.install(id)
      return (install ? shelf.find(companyId, id, install.version)?.pkg.manifest : undefined)
        ?? shelf.packagesFor(companyId).filter(p => p.pkg.manifest.id === id).at(-1)?.pkg.manifest
    }
    if (typeof pluginId !== 'string') return null
    const own = manifestOf(pluginId)
    if (!own) return null
    if (own.role === 'connector') return outsideName(own)
    if (!own.uses) return null
    const connector = manifestOf(own.uses.connector.id)
    // Its connector's package is not on the shelf: the key broker's built-in service of that id still names it.
    return connector ? outsideName(connector) : outsideNameOfService(own.uses.connector.id)
  }
  /** The installed version is a business plugin (it has no key, connection or read scope). */
  const isBusinessInstall = (companyId: string, install: PluginInstallRow) =>
    install.service === '' || shelf.find(companyId, install.pluginId, install.version)?.pkg.manifest.role === 'business'

  /**
   * Installing or changing a business plugin: each type name has one owner in
   * a company — a type another installed business plugin owns is refused.
   */
  function typeOwnerConflict(companyId: string, pluginId: string, pkg: PluginPackage): string | null {
    for (const other of companyData.forCompany(companyId).plugins.installs()) {
      if (other.pluginId === pluginId) continue
      const theirs = shelf.find(companyId, other.pluginId, other.version)?.pkg.manifest
      const taken = theirs?.role === 'business' ? pkg.manifest.types.find(t => theirs.types.includes(t)) : undefined
      if (taken && theirs) return `型「${taken}」は、すでに入っている「${theirs.label}」の型です。同じ名前の型を2つのプラグインが持つことはできません`
    }
    return null
  }

  /** 409 TYPE_EXTENSION_CONFLICT (with the sentences) when the package's types would go over the company's extensions or break a type in force. */
  function typeExtensionConflict(companyId: string, pkg: PluginPackage) {
    const { conflicts, breakingUpgrade } = businessTypePlan(companyData, companyId, pkg.types, retiredIn(companyId))
    // A version removing or renaming something of a type in force is the plugin's to fix, not the company's.
    const words = breakingUpgrade ? TYPE_UPGRADE_BREAKING : TYPE_EXTENSION_CONFLICT
    return conflicts.length > 0 ? refuse('conflict', words.error, { code: words.code, conflicts }) : null
  }

  /**
   * Turned-on business plugins whose use of connector `connectorId` runs now
   * and would stop with `next` (a version or key change of the connector).
   */
  async function dependentsStoppedBy(companyId: string, connectorId: string, next: PluginInstallRow): Promise<string[]> {
    const out: string[] = []
    for (const i of companyData.forCompany(companyId).plugins.installs()) {
      if (!i.enabled || i.pluginId === connectorId) continue
      const found = shelf.find(companyId, i.pluginId, i.version)
      if (found?.pkg.manifest.uses?.connector.id !== connectorId) continue
      const now = await evaluate(companyId, i)
      if (now.problem && CONNECTOR_PROBLEMS.includes(now.problem)) continue
      const after = await evaluate(companyId, i, false, next)
      if (after.problem && CONNECTOR_PROBLEMS.includes(after.problem)) out.push(i.pluginId)
    }
    return out
  }

  /**
   * The folder a business plugin's mapping puts records of `type` in (`visible_to_folder`): its own object's, or — a type
   * the mapping does not name — the one folder all the others go to. `folder: null`: the whole company, or no mapping at
   * all. Null: it cannot be told (the package or the mapping is not readable, or it names several folders).
   */
  function typePlace(companyId: string, type: string): { folder: string | null } | null {
    const repo = companyData.forCompany(companyId).plugins
    const owner = repo.installs().map(i => ({ install: i, manifest: shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest }))
      .find(o => o.manifest?.role === 'business' && o.manifest.types.includes(type))
    if (!owner?.manifest) return null
    const { pluginId, mappingVersion } = owner.install
    if (mappingVersion === 0) return { folder: null }
    const yaml = parseYamlLite(repo.mapping(pluginId, mappingVersion)?.text ?? '')
    if (!yaml.ok || !isYamlMap(yaml.value)) return null
    const own: Array<string | null> = []
    for (const [object, use] of Object.entries(owner.manifest.uses?.objects ?? {})) {
      const mapped = yaml.value[object]
      if (use.recordType !== type || !isYamlMap(mapped)) continue
      const said = mapped.visible_to_folder
      if (said === undefined || said === null) { own.push(null); continue }
      const path = typeof said === 'string' ? normalizeRepoPath(said) : null
      if (!path) return null
      own.push(path)
    }
    const places = new Set(own.length > 0 ? own : mappingFolders(companyId, pluginId, mappingVersion))
    return places.size > 1 ? null : { folder: [...places][0] ?? null }
  }

  /** The folders a business plugin's mapping puts its records in (`visible_to_folder`), each once. */
  function mappingFolders(companyId: string, pluginId: string, mappingVersion: number): string[] {
    const text = mappingVersion > 0 ? companyData.forCompany(companyId).plugins.mapping(pluginId, mappingVersion)?.text ?? null : null
    const yaml = text ? parseYamlLite(text) : null
    if (!yaml?.ok || !isYamlMap(yaml.value)) return []
    const folders = new Set<string>()
    for (const [name, o] of Object.entries(yaml.value)) {
      if (MAPPING_SECTIONS.includes(name) || !isYamlMap(o) || typeof o.visible_to_folder !== 'string') continue
      const path = normalizeRepoPath(o.visible_to_folder)
      if (path) folders.add(path)
    }
    return [...folders]
  }

  /**
   * The departments a business plugin is used in (管理画面の見直し 2-4): the departments whose
   * folders hold its mapping's `visible_to_folder`s. Empty when the mapping names none.
   */
  function businessDepartmentIds(companyId: string, pluginId: string, mappingVersion: number): string[] {
    const handle = companyData.forCompany(companyId)
    const roots = new Set(mappingFolders(companyId, pluginId, mappingVersion).map(p => p.split('/')[0].normalize('NFC')))
    return handle.departments.list().filter(d => roots.has(d.folder.normalize('NFC'))).map(d => d.id)
  }

  /**
   * Starting values (管理画面の見直し 2-4, set once; an admin changes them on the page afterwards):
   * a connector's relay read scope, while empty, becomes the departments of the business plugins
   * using it; each role a business plugin declares, while never assigned, goes to the 部署の管理役
   * of its departments. Settings a company already has are never changed.
   */
  function seedStartingValues(member: Member, connectorId: string, businessIds: string[]): void {
    const handle = companyData.forCompany(member.companyId)
    const repo = handle.plugins
    const at = clock.now()
    const deptsOf = new Map(businessIds.map(id => [id, businessDepartmentIds(member.companyId, id, repo.install(id)?.mappingVersion ?? 0)]))
    const connector = repo.install(connectorId)
    const departmentIds = [...new Set([...deptsOf.values()].flat())]
    if (connector && !isBusinessInstall(member.companyId, connector) && !relayScope.closedConnector(member.companyId, connector) && departmentIds.length > 0
      && repo.readScope(connectorId, connector.connectionId).length === 0) {
      repo.setReadScope(connectorId, connector.connectionId, departmentIds.map(id => ({ type: 'department' as const, id })), at, member.userId,
        history(connectorId, 'read-scope', member.userId, at, { connectionId: connector.connectionId, departmentIds, userIds: [], from: 'starting-values' }))
    }
    for (const [businessId, depts] of deptsOf) {
      const install = repo.install(businessId)
      const roles = install ? Object.keys(shelf.find(member.companyId, businessId, install.version)?.pkg.manifest.roles ?? {}) : []
      const managers = [...new Set(depts.flatMap(d => handle.scopes.departmentManagerIds(d)))]
        .filter(id => deps.isMember(member.companyId, id)).slice(0, 20)
      if (managers.length === 0) continue
      for (const role of roles) {
        if (handle.pluginRoles.assignment(businessId, role) === null) handle.pluginRoles.assign(businessId, role, managers, at, member.userId)
      }
    }
  }

  /** Installed business plugins that use connector `connectorId`. */
  function businessesUsing(companyId: string, connectorId: string): string[] {
    return companyData.forCompany(companyId).plugins.installs()
      .filter(i => shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest.uses?.connector.id === connectorId)
      .map(i => i.pluginId)
  }

  return {
    /** GET /api/companies/:id/shape — the company's shape for an FDE (company-shape.ts; owners and admins). */
    shape(member: Member): Outcome<CompanyShape> {
      if (!companyShape) return refuse('unavailable', SHAPE_NOT_SAFE.error, { code: SHAPE_NOT_SAFE.code })
      return companyShape.shape(member)
    },

    /** GET /plugins — the shelf as this company sees it (available_to applied) and its installs. */
    async list(member: Member): Promise<Outcome<{ plugins: PluginListItem[] }>> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      const installs = new Map(companyData.forCompany(member.companyId).plugins.installs().map(i => [i.pluginId, i]))
      const ids = [...new Set([...shelf.packagesFor(member.companyId).map(p => p.pkg.manifest.id), ...installs.keys()])].sort()
      const plugins: PluginListItem[] = []
      for (const id of ids) plugins.push(await listItem(member.companyId, id, installs.get(id) ?? null))
      return ok({ plugins })
    },

    /** GET /plugins/:pluginId */
    async get(member: Member, pluginId: string): Promise<Outcome<PluginDetail>> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (!known(member.companyId, pluginId)) return notFound()
      return ok(await detail(member.companyId, pluginId))
    },

    /**
     * PUT /plugins/:pluginId { version, keyId } — install, or choose another
     * version or key. Records the package's fingerprint. A connector takes a
     * company key of its service; a business plugin none (`keyId: null`), and
     * its first version with a recommended mapping makes that mapping version
     * 1. A plugin that is on must still run afterwards, and a connector change
     * must not stop a business plugin using it (else 409, nothing changed).
     */
    async install(member: Member, pluginId: string, body: unknown): Promise<Outcome<PluginDetail>> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (!known(member.companyId, pluginId)) return notFound()
      if (!isObject(body) || typeof body.version !== 'string' || !(body.keyId === null || typeof body.keyId === 'string')) {
        return refuse('bad-request', 'Body: { version: string, keyId: string | null }')
      }
      const found = shelf.find(member.companyId, pluginId, body.version)
      if (!found) return refuse('bad-request', 'この版は棚にありません', { code: 'VERSION_NOT_ON_SHELF' })
      const manifest = found.pkg.manifest
      const keyId = body.keyId as string | null
      if (manifest.role === 'business' && keyId !== null) {
        return refuse('bad-request', '業務のプラグインに鍵は要りません（鍵はつなぎ先で選びます）', { code: 'KEY_NOT_USABLE' })
      }
      if (keyId !== null && keyProblem(member.companyId, manifest, keyId) === 'no-key') {
        return refuse('bad-request', `${manifest.service} の会社の鍵を選んでください（「API キー」で登録した鍵）`, { code: 'KEY_NOT_USABLE' })
      }
      const repo = companyData.forCompany(member.companyId).plugins
      const before = repo.install(pluginId)
      const at = clock.now()
      if (before && before.service !== manifest.service) {
        return refuse('conflict', 'この版は別のサービスにつなぐため、選べません', { code: 'SERVICE_CHANGED' })
      }
      if (manifest.role === 'business') {
        // A step whose run name would not fit is refused here, by name, rather than left out later without a word.
        const longSteps = stepRunNameProblems(manifest)
        if (longSteps.length > 0) {
          return refuse('bad-request', `この版は入れられません。${longSteps.join('、')}。プラグインを作った人に、手順の名前を短くしてもらってください`, { code: 'STEP_NAME_TOO_LONG' })
        }
        const conflict = typeOwnerConflict(member.companyId, pluginId, found.pkg)
        if (conflict) return refuse('conflict', conflict, { code: 'TYPE_OWNED_ELSEWHERE' })
      }
      const row: PluginInstallRow = {
        pluginId, version: body.version, fingerprint: found.fingerprint, service: manifest.service,
        connectionId: before?.connectionId ?? deps.ids.newId(), accountId: before?.accountId ?? null,
        enabled: before?.enabled ?? false, managedSince: before?.managedSince ?? null, keyId,
        mappingVersion: before?.mappingVersion ?? 0, updatedAt: at, updatedBy: member.userId,
      }
      if (row.enabled) {
        // A plugin that is on must keep running: its own switches (and a connector's key).
        const p = await packageProblem(member.companyId, row, false)
        const problem = p.problem ?? (manifest.role === 'connector' ? keyProblem(member.companyId, manifest, keyId) : null)
        if (problem) return refuse('conflict', 'この設定ではプラグインが動かないため、変えていません（先にオフにしてください）', { code: 'PLUGIN_WOULD_STOP', problem })
      }
      // A business plugin using this connector, as the check below sees it: one turned on or changed
      // while it is judged makes the change refused in the write's transaction.
      const dependentsSeen = manifest.role === 'connector' && before ? dependentsKey(member.companyId, pluginId) : ''
      if (manifest.role === 'connector' && before) {
        // A business plugin using this connector must not lose it by a version or key change (turn it off first).
        const dependents = await dependentsStoppedBy(member.companyId, pluginId, row)
        if (dependents.length > 0) {
          return refuse('conflict', 'この版にすると、このつなぎ先を使っている業務との行き来が止まるため、変えていません（先にその業務をオフにしてください）',
            { code: 'PLUGIN_WOULD_STOP', problem: 'connector-mismatch', dependents })
        }
      }
      const change = before
        ? { version: { before: before.version, after: row.version }, keyId: { before: before.keyId, after: keyId }, fingerprint: row.fingerprint }
        : { version: row.version, keyId, fingerprint: row.fingerprint }
      // SERVERCORE-4: every check above was decided on `before`, read before the awaits. The write runs in
      // one transaction that checks again what can be checked without waiting, and writes only the fields an
      // install owns (version, package, key) as a compare-and-set on `before`: an owner / admin's stop,
      // another version, a new connection, an account bound or a mapping saved meanwhile is never written back.
      // A version whose new `unique` finds records sharing it: nothing of the change is kept (plugin-service-common.ts).
      const written = refusingUniqueOverlap(() => transactions.run((): Outcome<'written' | 'same'> => {
        if (manifest.role === 'connector' && before && dependentsKey(member.companyId, pluginId) !== dependentsSeen) return pluginChanged()
        if (manifest.role === 'business') {
          // Again here: another business plugin installed during the awaits may own a type this version adds.
          const conflict = typeOwnerConflict(member.companyId, pluginId, found.pkg)
          if (conflict) return refuse('conflict', conflict, { code: 'TYPE_OWNED_ELSEWHERE' })
        }
        if (row.enabled && manifest.role === 'business') {
          // A company's extension of a type must survive a newer version: report, never store over it (plugins.md ④).
          const conflict = typeExtensionConflict(member.companyId, found.pkg)
          if (conflict) return conflict
        }
        const entry = history(pluginId, before ? 'change' : 'install', member.userId, at, change)
        const done = before
          ? repo.changeInstall(pluginId, seenOf(before), { version: row.version, fingerprint: row.fingerprint, keyId }, at, member.userId, entry)
          : repo.addInstall(row, entry)
        if (!done) {
          // Someone else got there first. Exactly what was asked already: nothing more to write.
          const now = repo.install(pluginId)
          return now && now.version === row.version && now.fingerprint === row.fingerprint && now.keyId === keyId ? ok('same') : pluginChanged()
        }
        if (repo.install(pluginId)?.mappingVersion === 0 && found.recommendedMapping !== null) {
          // Start from the package's recommended mapping (checked against this company and the connector when it runs).
          repo.addMapping({ pluginId, version: 1, text: found.recommendedMapping, createdAt: at, createdBy: member.userId },
            history(pluginId, 'mapping', member.userId, at, { version: 1, from: 'recommended' }))
        }
        if (row.enabled && manifest.role === 'business') storeBusinessTypes(companyData, member.companyId, pluginId, found.pkg.types, at, retiredIn(member.companyId))
        return ok('written')
      }))
      if (!written.ok) return written
      if (written.value === 'same') return ok(await detail(member.companyId, pluginId))
      if (!before && manifest.role === 'business') {
        // 「使い始める」 is 「オン」 too (管理画面の見直し 2-4): a first install that can run is turned on
        // at once, as PUT …/enabled would; one that cannot stays off and says why on the page.
        // Read back: adding the recommended mapping moved the install's mapping version.
        const seen = repo.install(pluginId)
        if (seen && !seen.enabled) {
          const p = await packageProblem(member.companyId, { ...seen, enabled: true }, false)
          // Only while the install is still the one just made: an owner / admin who changed it during the
          // check (another version, turned on and off) keeps what they chose; the page shows it.
          const turned = p.problem ? false : refusingUniqueOverlap(() => transactions.run(() => {
            if (typeExtensionConflict(member.companyId, found.pkg)) return false
            if (!repo.changeInstall(pluginId, seenOf(seen), { enabled: true }, at, member.userId,
              history(pluginId, 'enable', member.userId, at, { version: seen.version, from: 'install' }))) return false
            storeBusinessTypes(companyData, member.companyId, pluginId, found.pkg.types, at, retiredIn(member.companyId))
            return true
          }))
          if (turned === true) deps.recordsOn?.(member)
          // Refused because records already share a new `unique` key: kept off, and the page says why (never silently off).
          else if (turned !== false) repo.addHistory(history(pluginId, UNIQUE_OVERLAP_REFUSED, member.userId, at, { version: seen.version, overlaps: turned.body.overlaps ?? [] }))
        }
        if (manifest.uses) seedStartingValues(member, manifest.uses.connector.id, [pluginId])
      }
      if (!before && manifest.role === 'connector') seedStartingValues(member, pluginId, businessesUsing(member.companyId, pluginId))
      return ok(await detail(member.companyId, pluginId))
    },

    /**
     * PUT /plugins/:pluginId/enabled { enabled }. A business plugin: on when its
     * package may be used (its connector is not needed — without it only the
     * connector-backed parts stop); turning it on stores its types in the
     * company at once. A connector: on with a usable key and a relay read
     * scope; turning it on also makes the relay read-only for its service.
     * Off: always (a kill switch; a connector's stops every business plugin's
     * use of it from the next call).
     */
    async setEnabled(member: Member, pluginId: string, body: unknown): Promise<Outcome<PluginDetail>> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (!known(member.companyId, pluginId)) return notFound()
      if (!isObject(body) || typeof body.enabled !== 'boolean') return refuse('bad-request', 'Body: { enabled: boolean }')
      const repo = companyData.forCompany(member.companyId).plugins
      const install = repo.install(pluginId)
      if (!install) return refuse('conflict', '先にプラグインを入れてください（版と鍵を選ぶ）', { code: 'NOT_INSTALLED' })
      if (install.enabled === body.enabled) return ok(await detail(member.companyId, pluginId))
      const at = clock.now()
      if (!body.enabled) {
        // A stop always wins: unconditional, on the row as it is now — never on something read earlier.
        repo.turnOff(pluginId, at, member.userId, history(pluginId, 'disable', member.userId, at, {}))
        return ok(await detail(member.companyId, pluginId))
      }
      // Turning on was decided on `install`, read before the awaits (SERVERCORE-4): the write is a
      // compare-and-set on it and writes the switch only (a connector's also the managed connection's start).
      const turnOn = (managed: boolean): 'on' | 'same' | 'changed' => {
        if (repo.changeInstall(pluginId, seenOf(install), { enabled: true, ...(managed ? { managed: true as const } : {}) }, at, member.userId,
          history(pluginId, 'enable', member.userId, at, { version: install.version }))) return 'on'
        // Someone turned the same install on first: nothing more to write. Anything else changed: refused.
        const now = repo.install(pluginId)
        return now?.enabled && sameSeen(seenOf({ ...now, enabled: false }), seenOf(install)) ? 'same' : 'changed'
      }
      if (isBusinessInstall(member.companyId, install)) {
        const p = await packageProblem(member.companyId, { ...install, enabled: true }, false)
        if (p.problem) return refuse('conflict', 'まだオンにできません', { code: 'PLUGIN_NOT_READY', problem: p.problem })
        const turned = refusingUniqueOverlap(() => transactions.run((): Outcome<'on' | 'same'> => {
          const conflict = typeExtensionConflict(member.companyId, p.found.pkg)
          if (conflict) return conflict
          const result = turnOn(false)
          if (result === 'changed') return pluginChanged()
          // Its types are the company's from now on (owner decision 2026-11-01), import or not.
          if (result === 'on') storeBusinessTypes(companyData, member.companyId, pluginId, p.found.pkg.types, at, retiredIn(member.companyId))
          return ok(result)
        }))
        if (!turned.ok) return turned
        // Its types and operations need the records feature (管理画面の見直し 2-4).
        if (turned.value === 'on') deps.recordsOn?.(member)
        return ok(await detail(member.companyId, pluginId))
      }
      const evaluated = await evaluate(member.companyId, { ...install, enabled: true, managedSince: install.managedSince ?? at })
      if (evaluated.problem) return refuse('conflict', 'まだオンにできません', { code: 'PLUGIN_NOT_READY', problem: evaluated.problem })
      const turned = transactions.run((): Outcome<'on' | 'same'> => {
        // Who may read through the relay must be decided: a forgotten setting never opens it to everyone.
        if (!relayScope.closedConnector(member.companyId, install) && repo.readScope(pluginId, install.connectionId).length === 0) {
          return refuse('conflict', '先に「中継で読める人」（部署かメンバー）を決めてください', { code: 'READ_SCOPE_REQUIRED' })
        }
        const result = turnOn(true)
        return result === 'changed' ? pluginChanged() : ok(result)
      })
      if (!turned.ok) return turned
      if (turned.value === 'on') deps.relayReadOnly(member, install.service)
      return ok(await detail(member.companyId, pluginId))
    },

    /**
     * PUT /plugins/:pluginId/read-scope { departmentIds, userIds } — who may read
     * the outside system through the relay, for the connector's current
     * connection. Only this company's departments and members. Empty = closed;
     * not while the connector is on (turn it off first).
     */
    async setReadScope(member: Member, pluginId: string, body: unknown): Promise<Outcome<PluginDetail>> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (!known(member.companyId, pluginId)) return notFound()
      const ids = (v: unknown) => Array.isArray(v) && v.length <= 200 && v.every(x => typeof x === 'string' && x.length > 0 && x.length <= 100) ? [...new Set(v as string[])] : null
      const departmentIds = isObject(body) ? ids(body.departmentIds ?? []) : null
      const userIds = isObject(body) ? ids(body.userIds ?? []) : null
      if (!departmentIds || !userIds) return refuse('bad-request', 'Body: { departmentIds: string[], userIds: string[] }')
      const handle = companyData.forCompany(member.companyId)
      const repo = handle.plugins
      const install = repo.install(pluginId)
      if (!install) return refuse('conflict', '先にプラグインを入れてください（版と鍵を選ぶ）', { code: 'NOT_INSTALLED' })
      if (isBusinessInstall(member.companyId, install)) return notAConnector(member.companyId, pluginId)
      const known_ = new Set(handle.departments.list().map(d => d.id))
      if (departmentIds.some(id => !known_.has(id))) return refuse('bad-request', 'この会社にない部署が含まれています', { code: 'READ_SCOPE_INVALID' })
      if (userIds.some(id => !deps.isMember(member.companyId, id))) return refuse('bad-request', 'この会社のメンバーではない人が含まれています', { code: 'READ_SCOPE_INVALID' })
      if (install.enabled && departmentIds.length + userIds.length === 0) {
        return refuse('conflict', 'オンの間は「中継で読める人」を空にできません（先にオフにしてください）', { code: 'READ_SCOPE_REQUIRED' })
      }
      const at = clock.now()
      repo.setReadScope(pluginId, install.connectionId, [...departmentIds.map(id => ({ type: 'department' as const, id })), ...userIds.map(id => ({ type: 'user' as const, id }))],
        at, member.userId, history(pluginId, 'read-scope', member.userId, at, { connectionId: install.connectionId, departmentIds, userIds }))
      return ok(await detail(member.companyId, pluginId))
    },

    /** PUT /plugins/:pluginId/mapping { text } — a business plugin's new mapping version (checked in full; field policies are its `policy`). */
    async saveMapping(member: Member, pluginId: string, body: unknown): Promise<Outcome<PluginDetail>> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (!known(member.companyId, pluginId)) return notFound()
      if (!isObject(body) || typeof body.text !== 'string' || body.text.length > MAPPING_MAX) return refuse('bad-request', 'Body: { text: string, acknowledgeAuto?: string[] } (up to 128 KB)')
      const acks = ackList(body.acknowledgeAuto)
      if (!acks) return refuse('bad-request', 'acknowledgeAuto: field names')
      return saveVersion(member, pluginId, body.text, 'mapping', {}, acks)
    },

    /** POST /plugins/:pluginId/mapping/restore { version } — an earlier version becomes the next one (checked again). */
    async restoreMapping(member: Member, pluginId: string, body: unknown): Promise<Outcome<PluginDetail>> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (!known(member.companyId, pluginId)) return notFound()
      if (!isObject(body) || !Number.isInteger(body.version) || (body.version as number) < 1) return refuse('bad-request', 'Body: { version: integer ≥ 1, acknowledgeAuto?: string[] }')
      const acks = ackList(body.acknowledgeAuto)
      if (!acks) return refuse('bad-request', 'acknowledgeAuto: field names')
      const row = companyData.forCompany(member.companyId).plugins.mapping(pluginId, body.version as number)
      if (!row) return refuse('not-found', 'この版の読み替え表はありません', { code: 'MAPPING_VERSION_NOT_FOUND' })
      return saveVersion(member, pluginId, row.text, 'restore', { from: row.version }, acks)
    },

    /** A company's install as the business plugin it is, with its record folders now; a refusal otherwise (`plugin-audience.ts`). */
    businessPlugin(companyId: string, pluginId: string): Outcome<{ folders: string[]; types: string[]; onShelf: boolean }> {
      if (!known(companyId, pluginId)) return notFound()
      const install = companyData.forCompany(companyId).plugins.install(pluginId)
      if (!install) return refuse('conflict', '先にプラグインを入れてください', { code: 'NOT_INSTALLED' })
      if (!isBusinessInstall(companyId, install)) return refuse('conflict', NOT_A_BUSINESS.error, { code: NOT_A_BUSINESS.code })
      // The package the company chose: a different one under the same version is not it (`package-changed`).
      const found = shelf.find(companyId, pluginId, install.version)
      const pkg = found && found.fingerprint === install.fingerprint ? found.pkg : undefined
      return ok({ folders: mappingFolders(companyId, pluginId, install.mappingVersion), types: pkg?.manifest.types ?? [], onShelf: pkg !== undefined })
    },

    /** The service answered a call made with this key value (plugin-connector.ts). */
    keyAnswered: (companyId: string, connectorId: string, stamp: string, accepted: boolean): void => { keyRefusals?.answered(companyId, connectorId, stamp, accepted) },

    /** The connector a `connection_broken` notice tells this member of now, or null. */
    keyRefusedIn: (member: Member, dedupeKey: string | null) => keyRefusals?.noticeOf(member, dedupeKey) ?? null,

    typePlace,

    /** The installed business plugin a type is of, on or off; null when none on the shelf declares it. One type has one owner. */
    typeOwner(companyId: string, type: string): string | null {
      return companyData.forCompany(companyId).plugins.installs().find(i => {
        const manifest = shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest
        return manifest?.role === 'business' && manifest.types.includes(type)
      })?.pluginId ?? null
    },

    /**
     * Where the lists of `type` are copied from (plugin-list-read.ts): the business plugin that is on and brings it in, its
     * connection with a known account, and the objects its connector can search — all of them, and those of this type.
     * Null: a type of ACB's own, or one no search brings in. Whether it may run now is asked before a read (`active`).
     */
    listSource(companyId: string, type: string): { pluginId: string; name: string; connectionId: string; accountId: string; keyId: string | null; searched: string[]; ofType: string[] } | null {
      const repo = companyData.forCompany(companyId).plugins
      const install = repo.installs().find(i => i.enabled && shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest.types.includes(type))
      const found = install ? shelf.find(companyId, install.pluginId, install.version) : null
      if (!install || !found || found.pkg.manifest.role !== 'business' || !found.pkg.manifest.uses) return null
      const connector = repo.install(found.pkg.manifest.uses.connector.id)
      const editing = connector ? useForEditing(companyId, found) : null
      const row = install.mappingVersion > 0 ? repo.mapping(install.pluginId, install.mappingVersion) : null
      if (!connector || !editing?.ok || !row) return null
      const { objects } = editing.use.manifest
      const parsed = parseForCompany(companyId, editing.use, row.text)
      // A mapping that cannot be read stops every read: its lists are still told so, not left out.
      const mapped = Object.keys(parsed.ok ? parsed.mapping.objects : objects).filter(o => objects[o]?.recordType)
      const searched = mapped.filter(o => objects[o].endpoints.search)
      const ofType = searched.filter(o => objects[o].recordType === type)
      if (ofType.length === 0) return null
      return { pluginId: install.pluginId, name: outsideLabel(companyId, install.pluginId) ?? OUTSIDE_FALLBACK, connectionId: connector.connectionId, accountId: connector.accountId ?? '-', keyId: connector.keyId, searched, ofType }
    },

    /** A business plugin installed in the company (the version in force): its declared sheets with their types, and whether it is on. */
    sheetsOf(companyId: string, pluginId: string): { enabled: boolean; sheets: Array<{ pluginId: string; name: string; sheet: PluginSheet; def: TypeDefinition }> } | null {
      const install = companyData.forCompany(companyId).plugins.install(pluginId)
      if (!install) return null
      const found = shelf.find(companyId, install.pluginId, install.version)
      if (!found || found.pkg.manifest.role !== 'business') return null
      const sheets = Object.entries(found.pkg.manifest.sheets ?? {}).flatMap(([name, sheet]) => {
        const def = found.pkg.types[sheet.type]
        return def ? [{ pluginId: install.pluginId, name, sheet, def }] : []
      })
      return { enabled: install.enabled && found.fingerprint === install.fingerprint, sheets }
    },

    /**
     * The sheets (`sheets`, plugin-sheets-declaration.ts) declared for records of `type` by the business plugin that
     * owns it, while that plugin is on and its package is the one the company chose; [] otherwise. `def` is the
     * package's type (the sheet's shape, which an approval is bound to); `words` the same with the choices' words of
     * the type in force in the company, wherever it came from (its own `.acb/types`, a newer version of the plugin
     * than the one it went back to): what its screens say. A word that definition leaves out is not filled in from
     * the package, as the screens do not either.
     */
    sheetsFor(companyId: string, type: string): Array<{ pluginId: string; name: string; sheet: PluginSheet; def: TypeDefinition; words: TypeDefinition }> {
      const install = companyData.forCompany(companyId).plugins.installs().find(i => {
        const manifest = shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest
        return manifest?.role === 'business' && manifest.types.includes(type)
      })
      if (!install || !install.enabled) return []
      const found = shelf.find(companyId, install.pluginId, install.version)
      if (!found || found.fingerprint !== install.fingerprint) return []
      const def = found.pkg.types[type]
      if (!def) return []
      const sheets = Object.entries(found.pkg.manifest.sheets ?? {}).filter(([, sheet]) => sheet.type === type)
      if (sheets.length === 0) return []
      const words = inWordsNow(companyId, type, def)
      return sheets.map(([name, sheet]) => ({ pluginId: install.pluginId, name, sheet, def, words }))
    },

    outsideLabel,
    /** The member-facing sentences naming the outside system `pluginId` reaches (outside-words.ts). */
    outsideWordsFor(companyId: string, pluginId: string) {
      return outsideWords(outsideLabel(companyId, pluginId) ?? OUTSIDE_FALLBACK)
    },
    /** A business plugin asked for a connector's settings (409 NOT_A_CONNECTOR). */
    notAConnector,
    /**
     * The display names of the company's installed connectors (`outsideName`), on or off: the outside systems a
     * restore's notice names as work that may already have been done (deployment.md "After a restore"). A connector
     * whose package is not on the shelf (the operator's restore command before its shelf is read, a package taken
     * away) is still named when its service is a built-in one (the key broker's label); else it is left out.
     */
    connectorNames(companyId: string): string[] {
      const names = companyData.forCompany(companyId).plugins.installs().flatMap(i => {
        const m = shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest ?? shelf.packagesFor(companyId).filter(p => p.pkg.manifest.id === i.pluginId).at(-1)?.pkg.manifest
        if (m) return m.role === 'connector' ? [outsideName(m)] : []
        const builtin = i.service ? outsideNameOfService(i.service) : null
        return builtin ? [builtin] : []
      })
      return [...new Set(names)]
    },
    /**
     * The display names of the company's installed connectors that can provide a record's contacts
     * (they declare the `contact` object with a `get`): what outbound mail calls the source, asked by
     * that capability (outbound-mail.md "Verified recipients"). Whether one reads now is decided per call.
     */
    contactProviders(companyId: string): string[] {
      const names = companyData.forCompany(companyId).plugins.installs().flatMap(i => {
        const m = shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest
        return m && m.role === 'connector' && m.objects[CONTACT_OBJECT]?.endpoints.get ? [outsideName(m)] : []
      })
      return [...new Set(names)]
    },

    // The relay's rule and read scope (plugin-relay-scope.ts).
    ...relayScope,

    /** The kind of an operation a business plugin uses, as its installed connector declares it (read / update / create), or null. */
    operationKind(companyId: string, pluginId: string, operation: string): string | null {
      const install = typeof pluginId === 'string' ? companyData.forCompany(companyId).plugins.install(pluginId) : null
      const found = install ? shelf.find(companyId, pluginId, install.version) : null
      const editing = found ? useForEditing(companyId, found) : null
      const ops = editing?.ok ? editing.use.manifest.operations : null
      return ops && Object.prototype.hasOwnProperty.call(ops, operation) ? ops[operation].kind : null
    },

    /**
     * For 「<the outside system> に聞いて確かめる」 (P8, services/plugin-mapping-check.ts): a
     * business plugin's use of its connector with the connector's key and a
     * mapping — `text`, else the one in force — for the connector's reads of
     * the outside property list. Unlike `active()` it does not need either
     * plugin on or the auto fields acknowledged (checking the mapping comes
     * before both); the operator's stop of either, the packages' fingerprints,
     * the key and the mapping's own checks still apply. Re-decided on every
     * call (it is also the precheck).
     */
    async forChecking(companyId: string, pluginId: string, text: string | null): Promise<{ ok: true; plugin: ActivePlugin } | { ok: false; problem: PluginProblem; errors?: string[] }> {
      const repo = companyData.forCompany(companyId).plugins
      const install = repo.install(pluginId)
      if (!install) return { ok: false, problem: 'off' }
      if (await shelf.isStopped(install.pluginId, install.version)) return { ok: false, problem: 'stopped' }
      const found = shelf.find(companyId, install.pluginId, install.version)
      if (!found) return { ok: false, problem: 'not-on-shelf' }
      if (found.fingerprint !== install.fingerprint) return { ok: false, problem: 'package-changed' }
      if (found.pkg.manifest.role === 'connector') return { ok: false, problem: 'not-a-business' }
      // Checking reads only the outside property list: the connector must be there (not on).
      const c = await connectorUse(companyId, found, true)
      if (c.problem) return { ok: false, problem: c.problem }
      if (await shelf.isStopped(c.install.pluginId, c.install.version)) return { ok: false, problem: 'connector-stopped' }
      const source = text ?? (install.mappingVersion > 0 ? repo.mapping(install.pluginId, install.mappingVersion)?.text ?? null : null)
      if (source === null) return { ok: false, problem: 'mapping-invalid', errors: ['読み替え表がまだありません'] }
      const parsed = text === null ? parseInForce(companyId, found, c.use, source) : parseForCompany(companyId, c.use, source)
      if (!parsed.ok) return { ok: false, problem: 'mapping-invalid', errors: parsed.errors }
      // A text being edited is checked as saving it would be (全社 is a choice: records.md); the mapping in force is not.
      // An interface link is never filled by an import, in force or not: checking says so either way.
      const unplaced = text !== undefined && text !== null ? newMappingProblems(parsed.mapping) : mappingInterfaceLinkProblems(parsed.mapping)
      if (unplaced.length > 0) return { ok: false, problem: 'mapping-invalid', errors: unplaced }
      return { ok: true, plugin: activeOf(install, c.install, c.use, parsed.mapping) }
    },

    // The AI's tools (plugin-ai-tools.ts).
    ...aiTools,

    /**
     * For the connector and the typed operations (P5 / P6): the business
     * plugin's use of its connector if it may run now, else why not.
     * Re-decided on every call. `collectingFacts`: for reading back the result
     * of a write already sent — the operator's stop and the company's switch
     * (of either plugin) stop new writes, not the collection of facts (review
     * §6.5); key, account and mapping still apply.
     */
    async active(companyId: string, pluginId: string, options: { collectingFacts?: boolean } = {}): Promise<{ ok: true; plugin: ActivePlugin } | { ok: false; problem: PluginProblem }> {
      const install = companyData.forCompany(companyId).plugins.install(pluginId)
      if (!install) return { ok: false, problem: 'off' }
      const evaluated = await evaluate(companyId, install, options.collectingFacts === true)
      if (evaluated.problem) return { ok: false, problem: evaluated.problem }
      if (evaluated.active) return { ok: true, plugin: evaluated.active }
      return { ok: false, problem: isBusinessInstall(companyId, install) ? 'no-connector' : 'not-a-business' }
    },

    /**
     * What a step of the business plugin sends (`sends:`), as it may run now, or null. Unlike `active`, not about a
     * connector: a plugin that uses none has its steps all the same; of one that uses one, ready as `active` asks.
     */
    async stepSends(companyId: string, pluginId: string): Promise<{ version: string; fingerprint: string; sends: (step: string) => PluginStepSend[] | undefined } | null> {
      const install = companyData.forCompany(companyId).plugins.install(pluginId)
      if (!install) return null
      const { problem, active } = await evaluate(companyId, install)
      const manifest = problem ? undefined : shelf.find(companyId, pluginId, install.version)?.pkg.manifest
      if (manifest?.role !== 'business') return null
      return { version: install.version, fingerprint: active?.fingerprint ?? install.fingerprint, sends: step => (Object.prototype.hasOwnProperty.call(manifest.steps, step) ? manifest.steps[step].sends : undefined) }
    },
  }

  async function saveVersion(member: Member, pluginId: string, text: string, action: string, extra: Record<string, unknown>, acknowledge: string[]): Promise<Outcome<PluginDetail>> {
    const repo = companyData.forCompany(member.companyId).plugins
    const install = repo.install(pluginId)
    if (!install) return refuse('conflict', '先にプラグインを入れてください（版と鍵を選ぶ）', { code: 'NOT_INSTALLED' })
    const found = shelf.find(member.companyId, pluginId, install.version)
    if (!found) return refuse('conflict', '入れた版が棚にありません。版を選び直してください', { code: 'VERSION_NOT_ON_SHELF' })
    if (found.pkg.manifest.role === 'connector') return refuse('conflict', NOT_A_BUSINESS.error, { code: NOT_A_BUSINESS.code })
    if (!found.pkg.manifest.uses) return refuse('conflict', NO_CONNECTOR.error, { code: NO_CONNECTOR.code })
    const editing = useForEditing(member.companyId, found)
    if (!editing.ok) {
      return refuse('conflict', connectorRequired(editing.label, editing.minVersion), { code: 'CONNECTOR_REQUIRED', plugin: found.pkg.manifest.uses.connector.id, minVersion: editing.minVersion })
    }
    const parsed = parseForCompany(member.companyId, editing.use, text)
    if (!parsed.ok) return refuse('bad-request', '読み替え表を保存できません', { code: 'MAPPING_INVALID', errors: parsed.errors })
    // 全社 is a choice (records.md): a new text names who sees each object's records; restoring a version
    // that was in force before stays possible (it keeps meaning what it meant).
    // A restored version saved before the interface-link rule is refused the same way (it would be saved as a new version).
    const unplaced = action === 'mapping' ? newMappingProblems(parsed.mapping) : mappingInterfaceLinkProblems(parsed.mapping)
    if (unplaced.length > 0) return refuse('bad-request', '読み替え表を保存できません', { code: 'MAPPING_INVALID', errors: unplaced })
    // A field that would write automatically needs the acknowledgement, recorded with who and when.
    const missing = unacknowledgedAuto(member.companyId, pluginId, editing.use, parsed.mapping)
    const acknowledgement = outsideWords(outsideName(editing.use.manifest)).autoAcknowledgement
    const unconfirmed = missing.filter(f => !acknowledge.includes(f.field))
    if (unconfirmed.length > 0) {
      return refuse('bad-request', `自動で書き戻す欄は、「${acknowledgement}」の確認が要ります`, {
        code: 'AUTO_NEEDS_ACKNOWLEDGEMENT', fields: unconfirmed.map(f => f.field), acknowledgement,
      })
    }
    const version = (repo.mappingVersions(pluginId)[0]?.version ?? 0) + 1
    const at = clock.now()
    if (missing.length > 0) {
      repo.addPolicyAcks(missing.map(f => ({ pluginId, field: f.field, property: f.property, acknowledgedBy: member.userId, acknowledgedAt: at })),
        history(pluginId, 'acknowledge', member.userId, at, { fields: missing, acknowledgement }))
    }
    repo.addMapping({ pluginId, version, text, createdAt: at, createdBy: member.userId },
      history(pluginId, action, member.userId, at, { version, ...extra }))
    // The first mapping names the departments the business is used in: the starting values follow it.
    if (version === 1) seedStartingValues(member, found.pkg.manifest.uses.connector.id, [pluginId])
    return ok(await detail(member.companyId, pluginId))
  }
}

export type PluginService = ReturnType<typeof createPluginService>
