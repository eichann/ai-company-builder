// 「動くまでの準備」 (管理画面の整理 段4, design memo §7): each row from its own facts, never done because of another
// row's problem; the four states; nothing promised as a count. The cases the staging company walked through.
import { describe, expect, it } from 'vitest'

import type { BrokerKeySummary, OutsideWorkRouteView, PluginListItem, PluginPackageView } from '@/lib/api'
import { leftToDo, nextStep, progressOf, runningIssues, setupPath, type SetupFacts } from '@/lib/setup-path'

const pkg = (over: Partial<PluginPackageView>): PluginPackageView => ({
  id: 'x', label: 'x', version: '1.0.0', kind: 'official', role: 'connector', description: null, service: '', host: '', scopes: [], operationScopes: {},
  types: [], operations: [], fingerprint: 'f', stopped: false, connector: null, ...over,
})
const install = (over: Partial<NonNullable<PluginListItem['install']>> = {}): NonNullable<PluginListItem['install']> => ({
  version: '1.0.0', enabled: true, keyId: null, mappingVersion: 0, connectionId: 'c', accountId: null, managedSince: null, updatedAt: 'x', updatedBy: 'u', problem: null, ...over,
})
const connectorPkg = pkg({ id: 'portal', label: 'サポート受付', service: 'portal', host: 'portal.example', requiresReadScope: false, intake: { webhook: false, polls: [{ name: 'events', every: '5m' }] } })
const businessPkg = pkg({
  id: 'care', label: '問い合わせ対応', role: 'business', connector: { id: 'portal', minVersion: '1.0.0', label: 'サポート受付', records: false },
  works: [{ name: 'reply', label: '返事の下書き', startOn: ['mail_arrived'] }],
})
const key = (over: Partial<BrokerKeySummary> = {}) => ({ id: 'k1', scope: 'company', service: 'portal', status: 'active', destinations: { hosts: ['portal.example'], pathPrefixes: [], models: [] }, ...over }) as BrokerKeySummary
const route = (over: Partial<OutsideWorkRouteView> = {}) => ({
  pluginId: 'care', work: 'reply', label: '返事の下書き', startOn: ['mail_arrived'], responsibleUserId: 'u1', enabled: true, enabledAt: 'x', dailyCap: 50,
  madeToday: 0, waiting: 0, problem: null, backupUserIds: [], handoverMinutes: 5, ...over,
}) as OutsideWorkRouteView

const facts = (over: Partial<SetupFacts> = {}): SetupFacts => ({
  business: { id: 'care', versions: [businessPkg], install: install() },
  connector: { id: 'portal', versions: [connectorPkg], install: install({ keyId: 'k1' }) },
  keys: [key()], readScope: { departmentIds: [], userIds: [] }, roles: null, audienceChosen: null, stepJobs: null, routes: [route()], endpoints: [], ...over,
})
const state = (f: SetupFacts) => Object.fromEntries(setupPath(f).map((r) => [r.id, r.state]))

describe('動くまでの準備', () => {
  it('everything in place: every row done; a connector the relay is closed to needs no readers', () => {
    expect(state(facts())).toEqual({
      'business-version': 'done', 'business-on': 'done', 'connector-install': 'done', 'connector-version': 'done', 'connector-key': 'done',
      'connector-readers': 'na', 'connector-on': 'done', 'work:reply': 'done', endpoint: 'na',
    })
    expect(leftToDo(setupPath(facts()))).toEqual([])
    // The mock's count: not-needed rows apart (読める人, 受け口 of a connector that reads its list).
    expect(progressOf(setupPath(facts()))).toEqual({ done: 7, total: 7 })
  })

  it('a business whose records everyone sees, as nobody chose: choosing who sees them is next, though everything runs', () => {
    expect(nextStep(setupPath(facts({ audienceChosen: false })))?.id).toBe('audience')
    expect(state(facts({ audienceChosen: true })).audience).toBe('done')
  })

  it('a connector off with no key: the key row is not done because the problem said only 「off」', () => {
    const f = facts({ connector: { id: 'portal', versions: [connectorPkg], install: install({ enabled: false, keyId: null, problem: 'off' }) } })
    expect(state(f)['connector-key']).toBe('todo')
    expect(state(f)['connector-on']).toBe('waiting')
  })

  it('a key chosen but stopped (the problem may say 「off」 first): not done', () => {
    const f = facts({ keys: [key({ status: 'disabled' })], connector: { id: 'portal', versions: [connectorPkg], install: install({ keyId: 'k1', enabled: false, problem: 'off' }) } })
    expect(state(f)['connector-key']).toBe('todo')
  })

  it('a key of another service, or one that goes elsewhere (also while the server says only 「off」): not done', () => {
    expect(state(facts({ keys: [key({ service: 'other' })] }))['connector-key']).toBe('todo')
    const elsewhere = key({ destinations: { hosts: ['other.example'], pathPrefixes: [], models: [] } })
    const off = { id: 'portal', versions: [connectorPkg], install: install({ keyId: 'k1', enabled: false, problem: 'off' as const }) }
    expect(state(facts({ keys: [elsewhere], connector: off }))['connector-key']).toBe('todo')
    expect(state(facts({ keys: [key({ destinations: { hosts: ['portal.example'], pathPrefixes: [], models: [] } })], connector: off }))['connector-key']).toBe('done')
    const f = facts({ connector: { id: 'portal', versions: [connectorPkg], install: install({ keyId: 'k1', problem: 'key-destination' }) } })
    expect(state(f)['connector-key']).toBe('todo')
  })

  it('the connector installed, but its version does not fit this business (connector-mismatch): 入れる done, 版を選ぶ left', () => {
    const f = facts({ business: { id: 'care', versions: [businessPkg], install: install({ problem: 'connector-mismatch' }) } })
    expect(state(f)['connector-install']).toBe('done')
    expect(state(f)['connector-version']).toBe('todo')
    // Not installed at all: 入れる left, the version waits.
    const none = facts({ connector: { id: 'portal', versions: [connectorPkg], install: null } })
    expect(state(none)['connector-install']).toBe('todo')
    expect(state(none)['connector-version']).toBe('waiting')
  })

  it('a connector switched on that the operator stopped is not 「on」: its switch row is left, its kinds of work wait', () => {
    const stopped = { id: 'portal', versions: [connectorPkg], install: install({ keyId: 'k1', enabled: true, problem: 'stopped' as const }) }
    expect(state(facts({ connector: stopped, routes: [] }))['connector-on']).toBe('todo')
    expect(state(facts({ connector: stopped, routes: [] }))['work:reply']).toBe('waiting')
  })

  it('a connector through the relay needs readers named (by department or member), before it can be turned on', () => {
    const relayed = { ...connectorPkg, requiresReadScope: true }
    const off = { id: 'portal', versions: [relayed], install: install({ keyId: 'k1', enabled: false, problem: 'off' as const }) }
    expect(state(facts({ connector: off }))['connector-readers']).toBe('todo')
    expect(state(facts({ connector: off }))['connector-on']).toBe('waiting')
    expect(state(facts({ connector: off, readScope: { departmentIds: ['d1'], userIds: [] } }))['connector-on']).toBe('todo')
    // Not known (the list has no detail): the switch is not held back by them.
    expect(state(facts({ connector: off, readScope: null }))['connector-on']).toBe('todo')
    // An older server does not say: readers needed, as before.
    const unknown = { ...off, versions: [{ ...connectorPkg, requiresReadScope: undefined }] }
    expect(state(facts({ connector: unknown }))['connector-readers']).toBe('todo')
  })

  it('a business without a connector has no connector rows at all', () => {
    const inside = { ...businessPkg, connector: null, works: [] }
    expect(Object.keys(state(facts({ business: { id: 'care', versions: [inside], install: install() }, routes: [] })))).toEqual(['business-version', 'business-on'])
  })

  it('roles: recommended, never 「まだ」 — the business runs without them', () => {
    const rows = setupPath(facts({ roles: [{ name: 'a', label: '対応担当', description: null, userIds: [] }] }))
    expect(rows.find((r) => r.id === 'roles')).toMatchObject({ state: 'recommended', note: 'まだ：対応担当' })
    expect(progressOf(rows).total).toBe(progressOf(setupPath(facts())).total)
    expect(leftToDo(rows).map((r) => r.id)).not.toContain('roles')
    expect(state(facts({ roles: [{ name: 'a', label: '対応担当', description: null, userIds: ['u1'] }] })).roles).toBe('done')
  })

  it('a step that starts at a time: 動かす人を決める, with the way to the 「手順」 tab; done once someone is chosen; waits while the business is off', () => {
    const rowOf = (f: SetupFacts) => setupPath(f).find((r) => r.id === 'step:morning')
    const step = (responsible: string | null) => [{ step: 'morning', label: '朝の確かめ', responsible }]
    expect(rowOf(facts({ stepJobs: step(null) }))).toMatchObject({ label: '時刻で動く手順「朝の確かめ」：動かす人を決める', state: 'todo', place: { page: 'business', tab: 'steps' } })
    expect(rowOf(facts({ stepJobs: step('u1') }))?.state).toBe('done')
    const off = facts({ stepJobs: step(null) })
    off.business = { ...off.business, install: install({ enabled: false }) }
    expect(rowOf(off)).toMatchObject({ state: 'waiting', note: '業務がオンになってから' })
    // Not known yet (or not installed): no row, never 「済み」.
    expect(rowOf(facts({ stepJobs: null }))).toBeUndefined()
  })

  it('a kind of work: done only when its route is on and nothing in the way; waits for the business and its connector', () => {
    expect(state(facts({ routes: [route({ problem: 'not-set', enabled: false, responsibleUserId: null })] }))['work:reply']).toBe('todo')
    expect(state(facts({ routes: [route({ problem: 'responsible-not-allowed' })] }))['work:reply']).toBe('todo')
    // A failed read is 「いまの動き」, not setup: the route is set.
    expect(state(facts({ routes: [route({ problem: 'poll-failed' })] }))['work:reply']).toBe('done')
    // Not running yet: no route from the server, the version's declaration still says the kind exists.
    const off = facts({ business: { id: 'care', versions: [businessPkg], install: install({ enabled: false, problem: 'off' }) }, routes: [] })
    expect(state(off)['work:reply']).toBe('waiting')
  })

  it("a poll that failed while its route is off is still said (「いまの動き」), and so is the day's cap", () => {
    const issues = runningIssues(facts().business, facts().connector, [route({ problem: 'poll-failed', enabled: false }), route({ work: 'x', problem: 'daily-cap-reached' })])
    expect(issues.map((i) => i.problem)).toEqual(['poll-failed', 'daily-cap-reached'])
    expect(runningIssues({ ...facts().business, install: install({ problem: 'stopped' }) }, null, []).map((i) => i.problem)).toEqual(['stopped'])
  })

  it('受け口: 要りません for a connector that reads its list (also when it could take one); needed for one that only takes an endpoint', () => {
    expect(setupPath(facts()).find((r) => r.id === 'endpoint')).toMatchObject({ state: 'na', note: '要りません（このつなぎ先は5分ごとに読みにいきます）' })
    const both = { id: 'portal', versions: [{ ...connectorPkg, intake: { webhook: true, polls: [{ name: 'events', every: '5m' }] } }], install: install({ keyId: 'k1' }) }
    expect(state(facts({ connector: both })).endpoint).toBe('na')
    const pushOnly = { ...both, versions: [{ ...connectorPkg, intake: { webhook: true, polls: [] } }] }
    expect(state(facts({ connector: pushOnly })).endpoint).toBe('todo')
    expect(state(facts({ connector: pushOnly, endpoints: [{ pluginId: 'portal', problem: null } as never] })).endpoint).toBe('done')
    // An older server does not say how events come: no row.
    const unknown = { ...both, versions: [{ ...connectorPkg, intake: undefined }] }
    expect(state(facts({ connector: unknown })).endpoint).toBeUndefined()
  })

  it('n / m: not-needed rows apart, a recommended row only once done; the next step is the first left', () => {
    const f = facts({ connector: { id: 'portal', versions: [connectorPkg], install: install({ keyId: null, enabled: false, problem: 'off' }) },
      roles: [{ name: 'a', label: '対応担当', description: null, userIds: [] }] })
    const rows = setupPath(f)
    expect(progressOf(rows)).toEqual({ done: 5, total: 7 })
    expect(nextStep(rows)?.id).toBe('connector-key')
    // A not-needed row is never the next step: with the key chosen, after 読める人 (要りません) comes turning it on.
    const keyed = setupPath(facts({ connector: { id: 'portal', versions: [connectorPkg], install: install({ keyId: 'k1', enabled: false, problem: 'off' }) } }))
    expect(nextStep(keyed)?.id).toBe('connector-on')
  })

  it('a business not used yet: the version to choose, everything after it waits', () => {
    const fresh = facts({ business: { id: 'care', versions: [businessPkg], install: null }, connector: { id: 'portal', versions: [connectorPkg], install: null }, routes: [] })
    expect(state(fresh)).toMatchObject({ 'business-version': 'todo', 'business-on': 'waiting', 'connector-install': 'todo', 'connector-key': 'waiting', 'work:reply': 'waiting' })
  })
})
