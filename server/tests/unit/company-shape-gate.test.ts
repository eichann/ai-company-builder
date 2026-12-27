// これを外すと起きる事故：組み立てに漏れが1つ入っただけで、会社の名前や外の道具の名前が書き出しの答えに乗る
/**
 * The last guard of the company's shape (services/plugins/company-shape.ts `shapeLeak`): every key and value of the
 * answer is a form word, a declared name, a placeholder of this export or a fixed form, or nothing is answered and
 * nothing is recorded. The building itself is tested end to end (tests/integration/company-shape.test.ts); here a
 * reading that slips a name in (a mapping read wrongly) must be stopped by the guard alone.
 */
import { describe, expect, it } from 'vitest'
import { createCompanyShape, shapeLeak } from '../../src/services/plugins/company-shape'

const NAMES = new Set(['sample-sales', 'deal', 'title', 'sales_manager'])
const FP = 'f'.repeat(64)
const plugin = {
  id: 'sample-sales', version: '0.1.0', fingerprint: FP, kind: 'business', enabled: true, onShelf: true, pinned: [],
  roles: { sales_manager: { holders: ['p-ab2c-01'], notMembers: 0, bundleOverrides: 0 } },
  audience: [{ type: 'everyone' }, { type: 'department', id: 'd-ab2c-01' }], users: null, readScope: null, writeBack: { deal: { title: false } },
}
const ok = {
  shapeVersion: 1, takenAt: '2026-12-22T01:02:03.456Z',
  people: [{ id: 'p-ab2c-01', role: 'member', departments: ['d-ab2c-01'], manages: [] }], departments: ['d-ab2c-01'],
  features: { taskList: true, meetings: true, inbox: true, decisions: true, projects: true, afterMeeting: false, workStories: false },
  plugins: [plugin], notOnShelf: 0,
  omitted: ['company-types', 'task-settings', 'field-policies', 'money-batches', 'plugin-settings', 'mapping-outside', 'private-folders'],
}
const withPlugin = (change: Record<string, unknown>) => ({ ...ok, plugins: [{ ...plugin, ...change }] })

describe('shapeLeak', () => {
  it('lets exactly the form through', () => {
    expect(shapeLeak(ok, NAMES, 'ab2c')).toBeNull()
  })

  it('stops anything out of its place: an undeclared name, a word, another export\'s placeholder, a placeholder of the wrong sort, a big number, an extra key', () => {
    expect(shapeLeak(withPlugin({ writeBack: { deal: { canary_prop: true } } }), NAMES, 'ab2c')).toBe('plugins')
    expect(shapeLeak({ ...ok, people: [{ id: 'p-ab2c-01', role: '営業部', departments: [], manages: [] }] }, NAMES, 'ab2c')).toBe('people')
    expect(shapeLeak(ok, NAMES, 'zz9z')).not.toBeNull()
    expect(shapeLeak(withPlugin({ audience: [{ type: 'department', id: 'p-ab2c-01' }] }), NAMES, 'ab2c')).toBe('plugins')
    expect(shapeLeak({ ...ok, notOnShelf: 99887766 }, NAMES, 'ab2c')).toBe('notOnShelf')
    expect(shapeLeak({ ...ok, notOnShelf: 1.5 }, NAMES, 'ab2c')).toBe('notOnShelf')
    expect(shapeLeak({ ...ok, privateFolders: 1 }, NAMES, 'ab2c')).toBe('shape')
    expect(shapeLeak(withPlugin({ hasSecret: true }), NAMES, 'ab2c')).toBe('plugins')
    // A declared name only where one belongs, a version only where a version does.
    expect(shapeLeak({ ...ok, departments: ['deal'] }, NAMES, 'ab2c')).toBe('departments')
    expect(shapeLeak(withPlugin({ id: '1.2.3' }), NAMES, 'ab2c')).toBe('plugins')
    expect(shapeLeak(withPlugin({ roles: { sales_manager: { holders: [], notMembers: 0, bundleOverrides: 0, id: 12345 } } }), NAMES, 'ab2c')).toBe('plugins')
  })
})

describe('the export stops on a leak', () => {
  it('answers nothing and records nothing when a reading slips an undeclared name in, or when it cannot be recorded', () => {
    const appended: unknown[] = []
    const install = { pluginId: 'sample-sales', version: '0.1.0', fingerprint: 'f'.repeat(64), service: '', connectionId: '', accountId: null, enabled: true, managedSince: null, keyId: null, mappingVersion: 1, updatedAt: '', updatedBy: '' }
    const pkg = { manifest: { id: 'sample-sales', role: 'business', roles: {}, objects: { deal: {} }, uses: null }, types: { deal: { fields: { title: {} } } } }
    const handle = {
      departments: { list: () => [] },
      groups: { list: () => [] },
      tasks: { departmentMemberIds: () => [] },
      scopes: { departmentManagerIds: () => [] },
      plugins: { installs: () => [install], install: () => install, audience: () => null, users: () => null, readScope: () => [] },
      pluginRoles: { assignments: () => ({}), overrides: () => [] },
      pluginSteps: { pluginPins: () => [] },
      records: { audience: () => null },
      permissionHistory: { append: (e: unknown) => { appended.push(e) } },
    }
    const shelfPackage = { pkg, fingerprint: install.fingerprint }
    let members: Array<{ userId: string; role: 'owner' | 'member' }> = [{ userId: 'u1', role: 'owner' }]
    let recordFails = false
    handle.permissionHistory.append = (e: unknown) => { if (recordFails) throw new Error('disk full'); appended.push(e) }
    const shape = (writeBack: Record<string, Record<string, boolean>>) => createCompanyShape({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      companyData: { forCompany: () => handle } as any,
      transactions: { run: fn => fn() },
      clock: { now: () => '2026-12-22T01:02:03.456Z', nowMs: () => 0 },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      shelf: { find: () => shelfPackage, packagesFor: () => [shelfPackage] } as any,
      members: () => members,
      featuresOf: () => ({ taskList: true, meetings: true, inbox: true, decisions: true, projects: true, afterMeeting: false, workStories: false }),
      writeBackOf: () => writeBack,
      // The shuffle's draws: always the first place (with max - 1 it would keep the order).
      randomInt: () => 0,
    }).shape({ companyId: 'c1', userId: 'u1', role: 'owner' })

    expect(shape({ deal: { title: true } }).ok).toBe(true)
    expect(appended).toHaveLength(1)
    const stopped = shape({ deal: { canary_outside_prop: true } })
    expect(stopped).toMatchObject({ ok: false, kind: 'unavailable', body: { code: 'SHAPE_NOT_SAFE' } })
    expect(JSON.stringify(stopped)).not.toMatch(/canary/)
    expect(appended).toHaveLength(1)
    // Placeholders follow a shuffled order, not the members' order (the first member is the company's first owner).
    members = [{ userId: 'u1', role: 'owner' }, { userId: 'u2', role: 'member' }, { userId: 'u3', role: 'member' }]
    const people = (shape({ deal: { title: true } }) as { ok: true; value: { people: Array<{ id: string; role: string }> } }).value.people
    expect(people.find(p => p.id.endsWith('-01'))?.role).toBe('member')
    // An export that cannot be recorded is not answered.
    recordFails = true
    expect(shape({ deal: { title: true } })).toMatchObject({ ok: false, kind: 'unavailable', body: { code: 'SHAPE_NOT_SAFE' } })
  })
})
