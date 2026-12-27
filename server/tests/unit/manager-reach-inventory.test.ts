/**
 * Inventory: every place in server/src that grants something for BEING a department manager
 * (部署の管理役) — it asks who manages what (`managedDepartmentIds`, `managedFolders`,
 * `departmentManagerIds`, `canManagePath`, `managesAnyDepartment`, `canManagePrivateFolder`).
 *
 * Owner decision 2026-12-13 (private-folders.md "Names never leak"): a manager who is not a reader
 * of a private folder of their department must learn nothing of it on any path, and its management
 * is the owners' / admins'. Each file below was checked to keep that: it either asks the one check
 * (`isHiddenFrom` in shared/core, through `canManagePrivateFolder` / `canEditPath` / `scopesKnownTo`),
 * or acts only on something the manager already reads, or never names a place. A new file that asks
 * who manages what fails here until it is checked the same way and listed with its reason.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

const SRC = resolve(__dirname, '../../src')
const ASKS = /\b(managedDepartmentIds|managedFolders|departmentManagerIds|canManagePath|managesAnyDepartment|canManagePrivateFolder)\s*\(/

const REVIEWED: Record<string, string> = {
  'adapters/sqlite/permission-store.ts': 'storage of department_managers',
  'adapters/sqlite/scopes.ts': 'storage of department_managers',
  'ports/scopes.ts': 'the port',
  'composition.ts': 'wiring: hands canManagePrivateFolder to the holding review',
  'routes/git-http.ts': 'push snapshot: instruction / skill files; a private folder is pushed only by its readers',
  'routes/private-folders.ts': 'creation only (canManagePath: the parent is checked by checkParent, unreadable = missing); existing folders go through canManagePrivateFolder',
  'services/private-folders.ts': 'canManagePrivateFolder: isHiddenFrom + read + department (detail, members, list)',
  'services/holding-review.ts': 'reviewable: canManagePrivateFolder',
  'services/permission-editor.ts': 'canEditPath: isHiddenFrom; its folder lists filter by canEditPath',
  'services/permission-views.ts': '/permissions: scopesKnownTo; capabilities name department folders only',
  'services/admin-home.ts': 'manager home: no paths (blocked syncs without paths), holding via the review',
  'services/agent-events.ts': 'AI activity: every path filtered by the manager\'s own read (resolveAccess)',
  'services/approvals.ts': 'dept_manager approver: only a manager who reads the record',
  'cli/handed-counts.ts': 'the operator\'s read-only count: hands the managed folders to services/approval-access.ts as composition.ts does, and prints totals only',
  'services/approval-access.ts': 'dept_manager standing (who reads / approves a request): isHiddenFrom on the request\'s folder, and the place is read first (recordReader)',
  'services/absences.ts': 'department people, no place',
  'services/departments.ts': 'owner/admin routes; lists managers of a department',
  'services/plugins/plugins.ts': 'notifies department managers of a plugin, no place',
  'services/plugins/company-shape.ts': 'owner / admin export only: who manages which department, as placeholders (no name, folder or private folder)',
  'services/plugins/plugin-roles.ts': 'a まとまり the member reads (recordReader) first',
  'services/plugin-operation-checks.ts': 'dept_manager on a record the actor reads',
  'services/record-engine/act.ts': 'dept_manager on a record the actor reads',
  'services/record-engine/create.ts': 'a 非公開 案件 only in a private folder placeFolder lets the reader place (unreadable = FOLDER_NOT_PLACEABLE)',
  'services/record-engine/external-writer.ts': 'ok_by dept_manager of a plugin write (authorOks → writerOk): a direct write\'s writer reads the record (plugin-operation-checks.ts recordChecks), its place read again when asked; an approver is held to the request\'s place by readsNow / approverNow (isHiddenFrom for a self / dept_manager standing); a refusal carries the rule\'s words and the role\'s label, never a holder or a place',
  'services/record-engine/make-private.ts': 'only into a private folder the member just made and reads',
  'services/record-engine/share.ts': 'whether the member manages any department (no place)',
  'services/record-engine/type-rules.ts': 'ok_by dept_manager: the writer of a record they read now (act and undo read it first; a create places only where placeFolder lets them)',
  'services/plugins/skill-shelf.ts': 'Skill shelf of a company without the shared folder (no private folders there)',
  'services/task-acceptance.ts': 'task asks between people, no place',
  'services/task-settings.ts': 'department settings, no place',
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsFiles(p)
    return p.endsWith('.ts') ? [p] : []
  })
}

describe('department manager reach (owner decision 2026-12-13)', () => {
  it('every file that grants something for being a manager is reviewed against private folders they do not read', () => {
    const asking = tsFiles(SRC).map(f => relative(SRC, f).split('\\').join('/')).filter(f => ASKS.test(readFileSync(join(SRC, f), 'utf8'))).sort()
    expect(asking.filter(f => !(f in REVIEWED)), 'new manager checks: make sure isHiddenFrom applies, then list the file with its reason').toEqual([])
    expect(Object.keys(REVIEWED).filter(f => !asking.includes(f)), 'listed files that no longer ask: remove them').toEqual([])
  })
})
