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
const ok = { shapeVersion: 1, takenAt: '2026-12-22T01:02:03.456Z', people: [{ id: 'p-ab2c-01', role: 'member', departments: ['d-ab2c-01'], manages: [] }], plugins: [{ id: 'sample-sales', version: '0.1.0', writeBack: { deal: { title: false } }, roles: { sales_manager: { holders: ['p-ab2c-01'], notMembers: 0 } } }] }

describe('shapeLeak', () => {
  it('lets the form, declared names, this export\'s placeholders and fixed forms through', () => {
    expect(shapeLeak(ok, NAMES, 'ab2c')).toBeNull()
  })

  it('stops an undeclared key, an undeclared value, another export\'s placeholder, a fraction, a long number', () => {
    expect(shapeLeak({ ...ok, plugins: [{ writeBack: { deal: { canary_prop: true } } }] }, NAMES, 'ab2c')).not.toBeNull()
    expect(shapeLeak({ ...ok, people: [{ id: 'p-ab2c-01', role: '営業部' }] }, NAMES, 'ab2c')).not.toBeNull()
    expect(shapeLeak(ok, NAMES, 'zz9z')).not.toBeNull()
    expect(shapeLeak({ ...ok, notOnShelf: 1.5 }, NAMES, 'ab2c')).not.toBeNull()
    expect(shapeLeak({ ...ok, notOnShelf: 99887766 }, NAMES, 'ab2c')).not.toBeNull()
  })
})

describe('the export stops on a leak', () => {
  it('answers nothing and records nothing when a reading slips an undeclared name in', () => {
    const appended: unknown[] = []
    const install = { pluginId: 'sample-sales', version: '0.1.0', fingerprint: 'f'.repeat(64), service: '', connectionId: '', accountId: null, enabled: true, managedSince: null, keyId: null, mappingVersion: 1, updatedAt: '', updatedBy: '' }
    const pkg = { manifest: { id: 'sample-sales', role: 'business', roles: {}, objects: { deal: {} }, uses: null }, types: { deal: { fields: { title: {} } } } }
    const handle = {
      departments: { list: () => [] },
      tasks: { departmentMemberIds: () => [] },
      scopes: { departmentManagerIds: () => [] },
      plugins: { installs: () => [install], install: () => install, audience: () => null, users: () => null, readScope: () => [] },
      pluginRoles: { assignments: () => ({}), overrides: () => [] },
      pluginSteps: { pluginPins: () => [] },
      records: { audience: () => null },
      permissionHistory: { append: (e: unknown) => { appended.push(e) } },
    }
    const shelfPackage = { pkg, fingerprint: install.fingerprint }
    const shape = (writeBack: Record<string, Record<string, boolean>>) => createCompanyShape({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      companyData: { forCompany: () => handle } as any,
      transactions: { run: fn => fn() },
      clock: { now: () => '2026-12-22T01:02:03.456Z', nowMs: () => 0 },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      shelf: { find: () => shelfPackage, packagesFor: () => [shelfPackage] } as any,
      members: () => [{ userId: 'u1', role: 'owner' }],
      featuresOf: () => ({ taskList: true, meetings: true, inbox: true, decisions: true, projects: true, afterMeeting: false }),
      writeBackOf: () => writeBack,
      randomInt: max => max - 1,
    }).shape({ companyId: 'c1', userId: 'u1', role: 'owner' })

    expect(shape({ deal: { title: true } }).ok).toBe(true)
    expect(appended).toHaveLength(1)
    const stopped = shape({ deal: { canary_outside_prop: true } })
    expect(stopped).toMatchObject({ ok: false, kind: 'unavailable', body: { code: 'SHAPE_NOT_SAFE' } })
    expect(JSON.stringify(stopped)).not.toMatch(/canary/)
    expect(appended).toHaveLength(1)
  })
})
