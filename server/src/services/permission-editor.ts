/**
 * The permission editor (routes/permission-rules.ts): who may edit which
 * scope, what may be stored, the outdated-app guard, and the views the
 * editor shows. The rules are documented on the route module; this is where
 * they run. Storage: ScopeRepository (adapters/sqlite/permission-store.ts).
 */
import type { AccountDirectory, AccountSummary } from '../ports/accounts'
import type { ClientActivityRepository, OutdatedMember } from '../ports/client-activity'
import type { MembershipRepository } from '../ports/memberships'
import type { CompanyDataSource } from '../ports/company-data'
import type { PushRejectionRepository } from '../ports/push-rejections'
import type { RepoStore } from '../ports/repo-store'
import type { NewRule, ScopeRecord } from '../ports/scopes'
import type { PermissionHistoryEntry } from '../ports/groups'
import type { Clock } from '../ports/clock'

import type { NotPromise, Transactions } from '../ports/transactions'
import type { TrackReaderChange } from './holding-tickets'
import { supportsWriteDeniedRecovery } from '../lib/client-version'
import { membersLosingWrite } from '../lib/write-loss'
import {
  applicableRules,
  findGoverningScope,
  findPrivateScope,
  isHiddenFrom,
  isSameOrAncestorPath,
  resolveAccess,
  scopesKnownTo,
  type PermissionRepository,
  type ScopeRule,
  type SubjectType,
} from '../../shared/core/permissions'
import { isValidFolderName } from '../../shared/core/names'
import { hasFullAccess, type Member } from './access'
import type { CompanyFolders } from './company-folder'
import { ok, refuse, type Outcome } from './outcome'

export const READ_RESTRICTION_UNAVAILABLE =
  'Restricting read access is not available yet: every rule lets its subject read. Set canWrite only (read restriction comes in a later update).'

/** Only owners and admins change who reads a place (owner decision 2026-11-07, server.md "Groups"). */
export const READERS_OWNER_ONLY = '見られる人を決められるのはオーナーと管理者だけです。'

export const GROUPS_UNAVAILABLE = 'Groups can be named only in a company without the shared folder'

export const WRITE_NEEDS_READ = 'A rule that lets someone edit must also let them read'

export const PRIVATE_RULES_REQUIRED = 'A private folder always keeps its own rules (who can see it); change them instead'

export const PRIVATE_SUBJECT_ERROR =
  'On a private folder, everyone and roles can neither read nor edit; add members as viewers or editors instead'

export const OUTDATED_CLIENTS_ERROR =
  'Some members who would lose edit access use a desktop app that cannot recover from a write restriction; ask them to update the app first'

const FULL_ACCESS_SUBJECT =
  'Owners and admins can always read and edit everything; a rule for them would have no effect'

const ROLE_LABELS: Record<string, string> = { owner: 'オーナー', admin: '管理者', member: 'メンバー' }

/** Where a path is relative to private folders. */
export interface PrivatePlace {
  /** The private folder at or above the path. */
  scopeId: string
  scopePath: string
  /** The path IS the private folder (read restriction allowed there). */
  root: boolean
}

/**
 * canRead must be absent or true, except where `readRestrictable` (a private folder itself, or a
 * place of a company without the shared folder: editor.readRestrictable), where it may be false;
 * canWrite a boolean.
 */
export function parseAccess(body: Record<string, unknown>, readRestrictable = false): { canRead: boolean; canWrite: boolean } | { error: string } {
  if ((body.canRead === false || body.read === false) && !readRestrictable) return { error: READ_RESTRICTION_UNAVAILABLE }
  const read = body.canRead ?? body.read
  if (read !== undefined && typeof read !== 'boolean') return { error: 'canRead must be a boolean when given' }
  const write = body.canWrite ?? body.write
  if (typeof write !== 'boolean') return { error: 'canWrite must be a boolean' }
  return { canRead: read !== false, canWrite: write }
}

/**
 * A rule on a private folder ITSELF: `everyone` and role rules must deny
 * both read and write — only user rules (viewers / editors) grant access,
 * exactly what PUT /private-folders/:id/members stores. Without this a
 * department manager could open their department's private folder to the
 * whole company from the permission editor. A user who may edit must also
 * read. Rules deeper inside need no check: resolveAccess lets them grant
 * nothing to anyone who cannot read the private folder itself (narrow only).
 */
export function privateRootRuleError(place: PrivatePlace | null, rule: { subjectType: SubjectType; canRead: boolean; canWrite: boolean }): string | null {
  if (!place?.root) return null
  if (rule.subjectType !== 'user') return rule.canRead || rule.canWrite ? PRIVATE_SUBJECT_ERROR : null
  return rule.canWrite && !rule.canRead ? 'An editor of a private folder must also be able to read it' : null
}

class OutdatedClientsBlock extends Error {
  constructor(readonly members: OutdatedMember[]) {
    super('OUTDATED_CLIENTS')
  }
}

function latestOf(...values: Array<string | null | undefined>): string | null {
  let best: string | null = null
  for (const v of values) if (v && (!best || v > best)) best = v
  return best
}

/** How a department rule reads: 「営業部に所属する人」. */
export function departmentSubjectLabel(name: string | undefined): string {
  return `${name ?? '（削除された部署）'}に所属する人`
}

/** How a group rule reads: 「〇〇（まとまり）の人」. */
export function groupSubjectLabel(name: string | undefined): string {
  return `${name ?? '（削除されたまとまり）'}の人`
}

function subjectLabel(
  r: Pick<ScopeRule, 'subjectType' | 'subjectId'>, users: Map<string, AccountSummary>,
  departmentName: (id: string) => string | undefined, groupName: (id: string) => string | undefined,
): string {
  if (r.subjectType === 'everyone') return '全員'
  if (r.subjectType === 'role') return ROLE_LABELS[r.subjectId ?? ''] ?? r.subjectId ?? ''
  if (r.subjectType === 'department') return departmentSubjectLabel(departmentName(r.subjectId ?? ''))
  if (r.subjectType === 'group') return groupSubjectLabel(groupName(r.subjectId ?? ''))
  const u = r.subjectId ? users.get(r.subjectId) : undefined
  return u?.name || u?.email || r.subjectId || ''
}

export interface PermissionEditorDeps {
  companyData: CompanyDataSource
  memberships: MembershipRepository
  clientActivity: ClientActivityRepository
  pushRejections: PushRejectionRepository
  accounts: AccountDirectory
  repoStore: RepoStore
  /** With or without the shared folder: without, the places that take rules are the company and its departments. */
  companyFolders: CompanyFolders
  transactions: Transactions
  clock: Clock
  /** A rule on a private folder decides who reads it: every rule change runs inside it (services/holding-tickets.ts). */
  trackReaderChange: TrackReaderChange
  /** Folders (NFC) of the departments the user manages (permission-views.ts). */
  managedFolders(companyId: string, userId: string): string[]
}

export function createPermissionEditorService(deps: PermissionEditorDeps) {
  const { companyData, memberships, clientActivity, pushRejections, accounts, repoStore, companyFolders, transactions, clock, managedFolders, trackReaderChange } = deps
  // Company handles (ports/company-data.ts): the company is always the member's / the one just checked.
  const scopesOf = (companyId: string) => companyData.forCompany(companyId).scopes
  const privateFoldersOf = (companyId: string) => companyData.forCompany(companyId).privateFolders

  /**
   * Without the shared folder the places that take rules are the departments and the places
   * made inside them (scope rows only, services/company-folder.ts): at the top the departments'
   * folders, inside a place the places one level below it that have rules, anywhere outside a
   * department null (not found).
   */
  function departmentPlaces(companyId: string, path: string): string[] | null {
    if (path === '') return companyData.forCompany(companyId).departments.list().map(d => d.folder)
    if (companyFolders.departmentPlaceOf(companyId, path) === null) return null
    const depth = path.split('/').length + 1
    return scopesOf(companyId).listWithRules()
      .filter(s => s.rules.length > 0 && s.path.split('/').length === depth && isSameOrAncestorPath(path, s.path))
      .map(s => s.path.split('/').pop()!)
  }

  /** Read-restricted places (a company without the shared folder) at or above `path`. */
  function restrictedAtOrAbove(companyId: string, path: string) {
    return scopesOf(companyId).listWithRules().filter(s => s.readRestricted === true && isSameOrAncestorPath(s.path, path))
  }

  /**
   * May the actor edit rules of the scope at `path`? A department manager never at or inside a
   * read-restricted place: only owners and admins change who reads one (owner decision
   * 2026-11-07), and a manager who cannot read it is not to learn it is there. Nor at a path that
   * names no place (placeKnown): every permission-editor route asks this first, so a restricted place
   * and a missing one get the same 403 before anything else is looked at (audit #4) — a manager therefore
   * makes no new place of a company without the shared folder (owners / admins do).
   */
  function canEditPath(actor: Member, path: string): boolean {
    return reach(actor, path) === 'edit'
  }

  /**
   * canEditPath with the one difference a route must answer: `missing` — the path is at or inside a
   * private folder the manager does not read (owner decision 2026-12-13, shared/core isHiddenFrom)
   * where they could otherwise edit. Nothing there is theirs to change (canEditPath is false: fail
   * closed), and every route answers it exactly as it answers a folder that does not exist there
   * (Codex review 2026-12-13), so the answer never tells that one is there.
   */
  function reach(actor: Member, path: string): 'edit' | 'missing' | 'refuse' {
    if (hasFullAccess(actor.role)) return 'edit'
    if (path === '') return 'refuse'
    if (restrictedAtOrAbove(actor.companyId, path).length > 0) return 'refuse'
    if (!managedFolders(actor.companyId, actor.userId).some(folder => isSameOrAncestorPath(folder, path))) return 'refuse'
    if (isHiddenFrom(scopesOf(actor.companyId).listWithRules(), path, actor.userId, actor.role)) return 'missing'
    return placeKnown(actor, path) ? 'edit' : 'refuse'
  }

  /** Can a rule at `path` deny read? A private folder itself, or a place of a company without the shared folder. */
  function readRestrictable(companyId: string, path: string, place: PrivatePlace | null): boolean {
    if (place?.root === true) return true
    if (path === '' || place !== null || companyFolders.has(companyId)) return false
    return companyFolders.departmentPlaceOf(companyId, path) !== null
  }

  const ruleShape = (r: Pick<ScopeRule, 'subjectType' | 'subjectId' | 'canRead' | 'canWrite'>) =>
    ({ subjectType: r.subjectType, subjectId: r.subjectId, canRead: r.canRead, canWrite: r.canWrite })

  /** Record a rule change (permission_history): the place's rules before and after. */
  function recordChange<T>(actor: Member, action: PermissionHistoryEntry['action'], paths: string[], mutate: () => NotPromise<T>): T {
    const scopes = scopesOf(actor.companyId)
    const rulesAt = (p: string) => {
      const s = scopes.getByPath(p)
      return s ? scopes.rulesOf(s.id).map(ruleShape) : []
    }
    // A rule on a private folder decides who reads it: holding tickets for whoever stops (services/holding-tickets.ts).
    return trackReaderChange(actor.companyId, { cause: 'rules', byUser: actor.userId }, () => {
      const before = paths.map(rulesAt)
      const result = mutate()
      companyData.forCompany(actor.companyId).permissionHistory.append({
        action,
        detail: { places: paths.map((path, i) => ({ path, before: before[i], after: rulesAt(path) })) },
        at: clock.now(),
        byUser: actor.userId,
      })
      return result
    })
  }

  function privatePlaceOf(companyId: string, path: string): PrivatePlace | null {
    if (path === '') return null
    const priv = findPrivateScope(scopesOf(companyId).listWithRules(), path)
    return priv ? { scopeId: priv.id, scopePath: priv.path, root: priv.path === path } : null
  }

  const departmentNameOf = (companyId: string) => (id: string) => companyData.forCompany(companyId).departments.find(id)?.name
  const groupNameOf = (companyId: string) => (id: string) => companyData.forCompany(companyId).groups.find(id)?.name

  function serializeRules(companyId: string, rules: ScopeRule[]) {
    const users = accounts.byIds(rules.filter(r => r.subjectType === 'user' && r.subjectId).map(r => r.subjectId!))
    return rules.map(r => ({
      id: r.id,
      subjectType: r.subjectType,
      subjectId: r.subjectId,
      subjectLabel: subjectLabel(r, users, departmentNameOf(companyId), groupNameOf(companyId)),
      canRead: r.canRead,
      canWrite: r.canWrite,
      // Who belongs / is in it, for the editor's preview (department: any member may read it; a
      // group: only owners/admins edit rules naming one, see parseSubject).
      ...(r.subjectType === 'department' || r.subjectType === 'group' ? { memberIds: [...(r.memberIds ?? [])] } : {}),
    }))
  }

  /**
   * Is `path` a place this actor may be told about (audit #4, decision B)? For owners / admins and in a
   * company with the shared folder, always (answers there are as before). Without the shared folder a
   * department manager gets the company, a department or a place with rules — never one at or inside a
   * read-restricted place (canEditPath refuses those): a path that names no place answers like a
   * restricted one, so the answer never tells which is which.
   */
  function placeKnown(actor: Member, path: string): boolean {
    if (hasFullAccess(actor.role) || companyFolders.has(actor.companyId) || path === '') return true
    if (companyData.forCompany(actor.companyId).departments.list().some(d => d.folder === path)) return true
    return scopesOf(actor.companyId).listWithRules().some(s => s.path === path && s.rules.length > 0)
  }

  /**
   * May the actor move the rules at `path` (and every scope inside it)? Not a manager when a read-restricted
   * place lies inside: moving its rules away would open it (audit #4, Codex review; only owners / admins
   * change who reads).
   */
  function canMoveRulesOf(actor: Member, path: string): boolean {
    if (hasFullAccess(actor.role)) return true
    return !scopesOf(actor.companyId).listWithRules().some(s => s.readRestricted === true && isSameOrAncestorPath(path, s.path))
  }

  return {
    canEditPath,
    reach,
    canMoveRulesOf,
    placeKnown,
    privatePlaceOf,
    readRestrictable,

    /**
     * A rule set that changes who reads a place — denies read to someone, or lands at or inside a
     * read-restricted place — is an owner's or admin's (owner decision 2026-11-07). null = allowed.
     */
    readersChangeRefusal(actor: Member, path: string, rules: Array<{ canRead: boolean }>): string | null {
      if (hasFullAccess(actor.role)) return null
      if (rules.some(r => !r.canRead) || restrictedAtOrAbove(actor.companyId, path).length > 0) return READERS_OWNER_ONLY
      return null
    },

    /** Without the shared folder, a rule that edits must also read (no write-only readers). */
    writeNeedsRead(companyId: string, rule: { canRead: boolean; canWrite: boolean }): boolean {
      return !companyFolders.has(companyId) && rule.canWrite && !rule.canRead
    },

    /** Owner/admin, or a manager of at least one department. */
    canEditAnything(actor: Member): boolean {
      return hasFullAccess(actor.role) || managedFolders(actor.companyId, actor.userId).length > 0
    },

    /** The subject of a rule; a user must be a member and not owner/admin. */
    parseSubject(actor: Member, body: Record<string, unknown>): { subjectType: SubjectType; subjectId: string | null } | { error: string } {
      const type = body.subjectType
      const id = body.subjectId ?? null
      if (type === 'everyone') {
        if (id !== null) return { error: 'subjectId must be empty for everyone' }
        return { subjectType: 'everyone', subjectId: null }
      }
      if (type === 'role') {
        if (id === 'owner' || id === 'admin') return { error: FULL_ACCESS_SUBJECT }
        if (id !== 'member') return { error: 'Unknown role' }
        return { subjectType: 'role', subjectId: 'member' }
      }
      if (type === 'department') {
        // A department of this company only (another company's id is unknown here, as is a deleted one).
        if (typeof id !== 'string' || id.length === 0 || id.length > 200) return { error: 'subjectId must be a department ID' }
        if (!companyData.forCompany(actor.companyId).departments.exists(id)) return { error: 'Unknown department' }
        return { subjectType: 'department', subjectId: id }
      }
      if (type === 'group') {
        // Groups are for read-restricted places (no shared folder), kept by owners/admins only.
        if (companyFolders.has(actor.companyId)) return { error: GROUPS_UNAVAILABLE }
        if (!hasFullAccess(actor.role)) return { error: READERS_OWNER_ONLY }
        if (typeof id !== 'string' || id.length === 0 || id.length > 200) return { error: 'subjectId must be a group ID' }
        if (!companyData.forCompany(actor.companyId).groups.find(id)) return { error: 'Unknown group' }
        return { subjectType: 'group', subjectId: id }
      }
      if (type === 'user') {
        if (typeof id !== 'string' || id.length === 0 || id.length > 200) return { error: 'subjectId must be a user ID' }
        const role = memberships.roleOf(actor.companyId, id)
        if (!role) return { error: 'Not a member of this company' }
        if (hasFullAccess(role)) return { error: FULL_ACCESS_SUBJECT }
        return { subjectType: 'user', subjectId: id }
      }
      return { error: 'subjectType must be everyone, role, department, group or user' }
    },

    /** Does the folder exist — in the company repository, or inside its private folder's repository? */
    async folderExists(companyId: string, path: string, place: PrivatePlace | null): Promise<boolean> {
      if (path === '') return true
      // Without the shared folder: a department's folder, or a place named inside one (scope rows only).
      if (!companyFolders.has(companyId)) return companyFolders.departmentPlaceOf(companyId, path) !== null
      if (!place) return (await repoStore.resolveFolder(companyId, path)) !== null
      if (place.root) return true
      const folder = privateFoldersOf(companyId).get(place.scopeId)
      return !!folder && (await repoStore.listPrivateSubfolders(companyId, folder, path)) !== null
    },

    /**
     * A move must not involve a private folder (or anything inside / around one) — of those the actor
     * knows of: one hidden from a manager below a destination answers as the rules below it do
     * (`TARGET_HAS_RULES`, as for any place with rules), one at or above as a missing folder (reach).
     * The source side is canMoveRulesOf's.
     */
    /** The source of a move: ANY private folder at, around or inside it refuses it (PRIVATE_FOLDER) — a hidden one too, or its rules would move. */
    sourceTouchesPrivate(companyId: string, path: string): boolean {
      return scopesOf(companyId).listWithRules().some(s => s.repoId !== null && (isSameOrAncestorPath(path, s.path) || isSameOrAncestorPath(s.path, path)))
    },

    touchesPrivate(actor: Member, path: string): boolean {
      return scopesKnownTo(scopesOf(actor.companyId).listWithRules(), actor.userId, actor.role)
        .some(s => s.repoId !== null && (isSameOrAncestorPath(path, s.path) || isSameOrAncestorPath(s.path, path)))
    },

    /** Does the folder (or one inside it) already have rules? */
    hasRulesAtOrBelow(companyId: string, path: string): boolean {
      return scopesOf(companyId).listWithRules().some(s => isSameOrAncestorPath(path, s.path) && s.rules.length > 0)
    },

    getScope: (companyId: string, scopeId: string) => scopesOf(companyId).getById(scopeId),
    getScopeByPath: (companyId: string, path: string) => scopesOf(companyId).getByPath(path),
    getRule: (companyId: string, ruleId: string) => scopesOf(companyId).ruleWithScope(ruleId),
    rulesOf: (actor: Member, scopeId: string) => scopesOf(actor.companyId).rulesOf(scopeId),

    // Every change is recorded (permission_history: who, when, the place's rules before / after).
    replaceRules: (actor: Member, path: string, rules: NewRule[]) =>
      recordChange(actor, 'rules-replace', [path], () => scopesOf(actor.companyId).replaceRules(path, rules, actor.userId)),
    upsertRule: (actor: Member, path: string, rule: NewRule) =>
      recordChange(actor, 'rule-set', [path], () => scopesOf(actor.companyId).upsertRule(path, rule, actor.userId)),
    updateRuleAccess: (actor: Member, ruleId: string, canRead: boolean, canWrite: boolean, path: string) =>
      recordChange(actor, 'rule-update', [path], () => scopesOf(actor.companyId).updateRuleAccess(ruleId, canRead, canWrite)),
    deleteRule: (actor: Member, ruleId: string, scope: ScopeRecord) =>
      recordChange(actor, 'rule-delete', [scope.path], () => scopesOf(actor.companyId).deleteRule(ruleId, scope)),
    clearRules: (actor: Member, scope: ScopeRecord) =>
      recordChange(actor, 'rules-clear', [scope.path], () => scopesOf(actor.companyId).clearRules(scope)),
    moveRules: (actor: Member, fromPath: string, toPath: string) =>
      recordChange(actor, 'rules-move', [fromPath, toPath], () => scopesOf(actor.companyId).moveRules(fromPath, toPath, actor.userId)),

    /** The scope and its rules as the editor shows them. */
    scopeView(companyId: string, scopeId: string) {
      const scope = scopesOf(companyId).getById(scopeId)
      const rules = scope ? scopesOf(companyId).rulesOf(scope.id) : []
      return {
        scope: scope ? { id: scope.id, path: scope.path, kind: scope.kind, inherited: rules.length === 0 } : null,
        rules: serializeRules(companyId, rules),
      }
    },

    /**
     * Run `mutate` in a transaction and keep it only when nobody who loses
     * write access under `roots` is on an app that cannot recover from
     * [WRITE_DENIED] (or `force`). Otherwise roll back and refuse with 409
     * OUTDATED_CLIENTS. Other errors propagate (after the rollback).
     */
    guardWrite<T>(actor: Member, force: boolean, roots: string[], mutate: () => NotPromise<T>): Outcome<T> {
      const companyId = actor.companyId
      // Without the shared folder nobody pushes, so no app can be stuck on a write refusal.
      const noPushes = !companyFolders.has(companyId)
      try {
        return ok(transactions.run(() => {
          const before = scopesOf(companyId).listWithRules()
          const result = mutate()
          if (force || noPushes) return result
          const members = memberships.listByCompany(companyId).map(m => ({ userId: m.user_id, role: m.role }))
          const losing = membersLosingWrite(companyId, members, before, scopesOf(companyId).listWithRules(), roots)
          if (losing.length === 0) return result
          const activity = clientActivity.forCompany(companyId)
          const blocked = losing.filter(id => !supportsWriteDeniedRecovery(activity.get(id)?.client_version))
          if (blocked.length === 0) return result
          const users = accounts.byIds(blocked)
          const roleOf = new Map(members.map(m => [m.userId, m.role]))
          throw new OutdatedClientsBlock(blocked.map(id => {
            const a = activity.get(id)
            return {
              userId: id,
              name: users.get(id)?.name ?? null,
              email: users.get(id)?.email ?? null,
              role: roleOf.get(id) ?? 'member',
              clientVersion: a?.client_version ?? null,
              version: a?.client_version ?? '不明',
              lastSeenAt: latestOf(a?.last_seen_at, a?.last_fetch_at, a?.last_push_at),
            }
          }))
        }))
      } catch (err) {
        if (!(err instanceof OutdatedClientsBlock)) throw err
        return refuse('conflict', OUTDATED_CLIENTS_ERROR, {
          code: 'OUTDATED_CLIENTS',
          members: err.members,
          canForce: hasFullAccess(actor.role),
        })
      }
    },

    /** Every member's access at a path, and which rule decided. */
    /**
     * Who may read and write at `path`, as `viewer` may know of it: the scopes at or inside a gate the
     * viewer cannot read are left out (scopesKnownTo), so a path inside a hidden private folder answers
     * exactly like a folder that does not exist there; for any other path nothing changes (a gate only
     * decides paths inside it).
     */
    effective(viewer: Member, path: string) {
      const companyId = viewer.companyId
      const all = scopesKnownTo(scopesOf(companyId).listWithRules(), viewer.userId, viewer.role)
      const governing = findGoverningScope(all, path)
      const repo: PermissionRepository = {
        getMemberRole: (cid, uid) => memberships.roleOf(cid, uid),
        listScopes: () => all,
      }
      const rows = memberships.listByCompany(companyId)
      const users = accounts.byIds([
        ...new Set([...rows.map(m => m.user_id), ...(governing?.rules ?? []).filter(r => r.subjectType === 'user' && r.subjectId).map(r => r.subjectId!)]),
      ])

      const members = rows.map(m => {
        const access = resolveAccess(companyId, m.user_id, path, repo)
        const decided = access.source.reason === 'role' || !governing ? [] : applicableRules(governing.rules, m.user_id, m.role)
        const u = users.get(m.user_id)
        return {
          userId: m.user_id,
          name: u?.name ?? null,
          email: u?.email ?? null,
          role: m.role,
          read: access.read,
          write: access.write,
          reason: access.source.reason,
          decidedBy: decided.length === 0 ? null : {
            scopeId: governing!.id,
            path: governing!.path,
            subjectType: decided[0].subjectType,
            subjectLabel: subjectLabel(decided[0], users, departmentNameOf(companyId), groupNameOf(companyId)),
          },
        }
      })

      return {
        path,
        governingScope: governing ? { id: governing.id, path: governing.path, inherited: governing.path !== path } : null,
        // Read restriction is real for private folders (their own repository) and, without the
        // shared folder, for read-restricted places (they decide who sees the records there).
        readRestrictionEnforced: findPrivateScope(all, path) !== null || restrictedAtOrAbove(companyId, path).length > 0,
        members,
      }
    },

    /**
     * Every sub-folder name of an existing folder ('' = the top), or null when it is not one — **unfiltered**: inside a
     * private folder its own repository's, elsewhere the company repository's plus every private folder directly under it
     * (without the shared folder: the department places). For a caller that filters by its own reader (a member's
     * proposal, services/job-proposals.ts): never answer it to anyone as it is.
     */
    async subfolders(companyId: string, path: string): Promise<string[] | null> {
      const place = privatePlaceOf(companyId, path)
      const privateFolder = place ? privateFoldersOf(companyId).get(place.scopeId) : null
      const names = !companyFolders.has(companyId)
        ? departmentPlaces(companyId, path)
        : privateFolder
        ? await repoStore.listPrivateSubfolders(companyId, privateFolder, path)
        : await repoStore.listSubfolders(companyId, path)
      if (names === null || place || !companyFolders.has(companyId)) return names
      const depth = path === '' ? 1 : path.split('/').length + 1
      const privateChildren = privateFoldersOf(companyId).paths()
        .filter(p => p.split('/').length === depth && isSameOrAncestorPath(path, p))
        .map(p => p.split('/').pop()!)
      return [...new Set([...names, ...privateChildren])]
    },

    /**
     * Sub-folders of a path to pick from. Inside a private folder: its own
     * repository. Elsewhere: the company repository, plus the private folders
     * directly under the path — only those the actor may edit rules of, so a
     * manager never sees another department's private folder names. null
     * when the folder does not exist.
     */
    async folders(actor: Member, path: string) {
      const place = privatePlaceOf(actor.companyId, path)
      const privateFolder = place ? privateFoldersOf(actor.companyId).get(place.scopeId) : null
      let names = !companyFolders.has(actor.companyId)
        ? departmentPlaces(actor.companyId, path)
        : privateFolder
        ? await repoStore.listPrivateSubfolders(actor.companyId, privateFolder, path)
        : await repoStore.listSubfolders(actor.companyId, path)
      if (names === null) return null
      // A manager is never told a read-restricted place's name, nor one inside it (decision B; restricted
      // places exist only without the shared folder). The places are scope rows: also no scopeId for one.
      if (!hasFullAccess(actor.role) && !companyFolders.has(actor.companyId)) {
        names = names.filter(name => restrictedAtOrAbove(actor.companyId, path ? `${path}/${name}` : name).length === 0)
      }
      if (!place) {
        const depth = path === '' ? 1 : path.split('/').length + 1
        const privateChildren = privateFoldersOf(actor.companyId).paths()
          .filter(p => p.split('/').length === depth && isSameOrAncestorPath(path, p) && canEditPath(actor, p))
          .map(p => p.split('/').pop()!)
        names = [...new Set([...names, ...privateChildren])].sort((a, b) => a.localeCompare(b, 'ja'))
      }
      const scoped = new Map(scopesOf(actor.companyId).listWithRules().map(s => [s.path, s]))
      return {
        path,
        folders: names
          .filter(name => isValidFolderName(name) || path !== '')
          .map(name => {
            const childPath = path ? `${path}/${name}` : name
            const scope = scoped.get(childPath)
            return { name, path: childPath, scopeId: scope?.id ?? null, hasRules: (scope?.rules.length ?? 0) > 0, private: scope?.repoId != null }
          }),
      }
    },

    /** Rejected pushes, filtered and paged, with every marker for the filter. */
    rejections(companyId: string, q: { userId?: string; marker?: string; limit: number; offset: number }) {
      const { rows, total } = pushRejections.query(companyId, q)
      const markers = pushRejections.markers(companyId)
      const users = accounts.byIds([...new Set(rows.map(r => r.userId))])
      return {
        total,
        markers,
        rejections: rows.map(r => ({
          ...r,
          name: users.get(r.userId)?.name ?? null,
          email: users.get(r.userId)?.email ?? null,
        })),
      }
    },
  }
}

export type PermissionEditorService = ReturnType<typeof createPermissionEditorService>
