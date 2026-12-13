// A business plugin's package that needs a newer app (`min_app_build`, plugins.md "A package that needs a newer
// app"; agy review of #1213, 2026-12-14): below it nothing of the package runs on this PC — the store does not keep
// it (so the procedure reader, the bridge and the frame's files find none), its AI turns and outside works are not
// listed or claimed, a person's step is refused before the server is asked — and its tab says to update the app
// instead of vanishing. One rule (`packageNeedingNewerApp`), asked once by the store; the entry points ask the
// store's `needsNewerApp`, and main hands it to each of them (the inventory below).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { pluginFingerprintV2 } from '../../shared/core/plugin-fingerprint'
import type { DistributedPlugin } from '../../shared/types/plugins'
import { sha256Hex, type PluginFetchResult } from '../electron/features/plugins/fetch'
import { createPluginPackageStore } from '../electron/features/plugins/store'
import { createPluginScreens } from '../electron/features/plugins/screens'
import { createAiTurnClaims } from '../electron/features/ai-turns/claims'
import { createOutsideWorkRuns } from '../electron/features/ai-turns/outside-work-runs'
import { registerPluginStepsIpc } from '../electron/features/plugin-steps/ipc'
import { createRecordsApi } from '../electron/records/api'
import { createRunRegistry } from '../electron/records/runs'
import type { IpcRegistrar } from '../electron/ipc/registrar'
import { packageNeedingNewerApp, PLUGIN_NEEDS_NEWER_APP_TEXT, PLUGIN_STEP_NEEDS_NEWER_APP_TEXT } from '../shared/plugin-app-build'
import { PluginTabPanel } from '../src/features/plugins/components/PluginSlots'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const OLD_APP = '0.0.1+abc1234.20261213000000'
const NEW_APP = '0.0.1+def5678.20261215000000'
const MIN = '20261214000000'
const enc = (s: string) => new TextEncoder().encode(s)
const MANIFEST = (min: string | null) => `id: sample-flow\n${min === null ? '' : `min_app_build: ${min}\n`}label: 見本の業務\nversion: 0.2.0\ncontract: 2\nui:\n  bridge: 1\n  tab: { label: 案件, icon: Briefcase, entry: ui/index.html }\n`
const filesOf = (min: string | null) => [
  { path: 'plugin.yaml', bytes: enc(MANIFEST(min)) },
  { path: 'steps/proposal.md', bytes: enc('# 提案書を用意する\n') },
  { path: 'ui/index.html', bytes: enc('<p>x</p>\n') },
]
const entryOf = (min: string | null): DistributedPlugin => ({ id: 'sample-flow', version: '0.2.0', fingerprint: pluginFingerprintV2(filesOf(min), sha256Hex), use: 'current' })
const quiet = { log: () => {}, warn: () => {}, info: () => {} }

test('the rule: a min_app_build this build is before (or unknown, dev, unreadable) needs a newer app; none or reached does not', () => {
  assert.equal(packageNeedingNewerApp(MANIFEST(null), OLD_APP), null)
  assert.deepEqual(packageNeedingNewerApp(MANIFEST(`"${MIN}"`), OLD_APP), { label: '見本の業務', tab: { label: '案件', icon: 'Briefcase' } })
  for (const app of [undefined, '0.0.1+nogit.00000000000000', 'not-a-build']) assert.ok(packageNeedingNewerApp(MANIFEST(`"${MIN}"`), app), String(app))
  for (const min of [`"${MIN}"`, MIN]) assert.equal(packageNeedingNewerApp(MANIFEST(min), NEW_APP), null, min)
  // A tab label the full parser takes (longer than a file action's 30) keeps the tab, so the notice shows.
  const long = 'あ'.repeat(40)
  assert.equal(packageNeedingNewerApp(MANIFEST(`"${MIN}"`).replace('label: 案件', `label: ${long}`), OLD_APP)?.tab?.label, long)
  // A value that is no commit date: the safe side.
  for (const min of ['"2026-12-14"', 'yes', '[1]']) assert.ok(packageNeedingNewerApp(MANIFEST(min), NEW_APP), min)
})

test('the store keeps no package that needs a newer app: nothing reads its folder, it is not fetched again, and it is said', async () => {
  const dir = makeTempDir('acb-plugins-newer-')
  try {
    let files = filesOf(`"${MIN}"`)
    let fetched = 0
    const changed: string[] = []
    const storeOn = (appVersion: string) => createPluginPackageStore({
      dir: () => dir, userId: () => 'u1', log: quiet, appVersion, onChanged: c => changed.push(c),
      fetchPackage: async (): Promise<PluginFetchResult> => { fetched++; return { ok: true, files } },
    })
    const store = storeOn(OLD_APP)
    const entry = entryOf(`"${MIN}"`)
    await store.sync('co1', [entry])
    assert.equal(fs.existsSync(path.join(dir, 'sample-flow@0.2.0')), false)
    assert.equal(store.folderOf('co1', 'sample-flow', '0.2.0'), null)
    assert.equal(store.keptPackage('sample-flow', '0.2.0', 'co1'), null)
    assert.equal(store.keptPackage('sample-flow', '0.2.0'), null)
    assert.equal(store.needsNewerApp('co1', 'sample-flow'), true)
    assert.deepEqual(store.needingNewerApp('co1', { id: 'sample-flow', version: '0.2.0' }), { label: '見本の業務', tab: { label: '案件', icon: 'Briefcase' } })
    assert.deepEqual(changed, ['co1'])
    // The same fingerprint again: not fetched again (nothing would change).
    await store.sync('co1', [entry])
    assert.equal(fetched, 1)
    // Another company of the account that does not list it: nothing to say there.
    assert.equal(store.needsNewerApp('co2', 'sample-flow'), false)
    // No longer listed: forgotten.
    await store.sync('co1', [])
    assert.equal(store.needsNewerApp('co1', 'sample-flow'), false)

    // The app updated: the same fingerprint is judged again by the new build (not left as "needs a newer app").
    await store.sync('co1', [entry])
    const newer = storeOn(NEW_APP)
    await newer.sync('co1', [entry])
    assert.ok(newer.folderOf('co1', 'sample-flow', '0.2.0'))
    assert.equal(newer.needsNewerApp('co1', 'sample-flow'), false)
    // Back to an older build (or a folder kept before this rule): the kept folder is judged again and not used.
    const back = storeOn(OLD_APP)
    await back.sync('co1', [entry])
    assert.equal(back.folderOf('co1', 'sample-flow', '0.2.0'), null)
    assert.equal(back.needsNewerApp('co1', 'sample-flow'), true)
    await back.sync('co1', [])
    // A package without it, on the old app: kept.
    files = filesOf(null)
    const plain = storeOn(OLD_APP)
    await plain.sync('co1', [entryOf(null)])
    assert.ok(plain.folderOf('co1', 'sample-flow', '0.2.0'))
    assert.equal(plain.needsNewerApp('co1', 'sample-flow'), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('its tab says to update the app (no frame, no peek, sections or file actions); other screens are unchanged', async () => {
  const screens = createPluginScreens({
    listed: async () => [entryOf(`"${MIN}"`)],
    settled: async () => {},
    declaration: async () => null,
    isMainWindow: () => true,
    needingNewerApp: (_c, ref) => (ref.id === 'sample-flow' ? { label: '見本の業務', tab: { label: '案件', icon: 'Briefcase' } } : null),
  })
  const r = await screens.list('co1')
  assert.ok(r.success)
  assert.equal(r.screens.length, 1)
  const s = r.screens[0]
  assert.equal(s.needsNewerApp, true)
  assert.deepEqual({ tab: s.tab?.label, peek: s.peek, sections: s.recordSections, actions: s.fileActions }, { tab: '案件', peek: null, sections: [], actions: [] })
  const html = renderToStaticMarkup(React.createElement(PluginTabPanel, { companyId: 'co1', screen: s, onOpen: () => ({ ok: true, data: null }) }))
  assert.ok(html.includes(PLUGIN_NEEDS_NEWER_APP_TEXT), html)
  assert.ok(!html.includes('iframe'), html)
})

const COMPANY = 'acme'
const DEAL = 'deal-0a1b2c3d4e5f'
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test("its AI turns are not listed or claimed here (another PC with a newer app takes them): the server is never asked to claim", async () => {
  const calls: string[] = []
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    if (url.pathname === `/api/companies/${COMPANY}/me/plugin-step-turns`) {
      return json(200, { data: { turns: [{ recordId: DEAL, version: 4, pluginId: 'sample-flow', step: 'work', label: '案件を進める', start: 'ai_turn', tools: [], connectorRoles: [] }] } })
    }
    return json(404, { code: 'NOT_FOUND' })
  }) as typeof fetch
  const base = { baseUrl: () => 'https://acb.example', cookies: () => ['s=1'] }
  const runs = createRunRegistry()
  const claims = createAiTurnClaims({
    ...base, records: createRecordsApi({ ...base, fetch, runOf: runs.runOf }), runs, deviceId: 'device-newer-1', renewEveryMs: 3_600_000, fetch,
    agent: () => 'claude-code', windowOpen: () => true, aiAllowed: () => true, stopPolicyConfirmed: async () => true, log: { warn: () => {} },
    readProcedure: async () => '# 手順\n',
    needsNewerApp: (_c, pluginId) => pluginId === 'sample-flow',
  })
  assert.deepEqual(await claims.pluginTurns(COMPANY), [])
  const result = await claims.claim(COMPANY, DEAL, 4, 'conv-newer-0001')
  assert.equal(result.claimed, false)
  assert.ok(!calls.some(c => c.includes('ai-run-claims')), calls.join('\n'))
})

test('its outside works are not listed or claimed here', async () => {
  const calls: string[] = []
  const runs = createOutsideWorkRuns({
    deviceId: 'device-newer-2',
    session: async (_c, method, p) => {
      calls.push(`${method} ${p}`)
      if (p === '/me/outside-work-turns') return { status: 200, data: { turns: [{ id: 'w1', pluginId: 'sample-flow', label: '返事の下書き', subject: 'T-1', state: 'open' }, { id: 'w2', pluginId: 'sample-desk', label: '返事の下書き', subject: 'T-2', state: 'open' }] } }
      return null
    },
    hold: () => ({}), confirm: async () => true, holds: () => true, clockStamp: () => ({ mono: 0, wall: 0 }),
    finishRun: async () => ({ status: 200 }), stopTurn: () => {},
    needsNewerApp: (_c, pluginId) => pluginId === 'sample-flow',
  })
  const turns = await runs.turns(COMPANY)
  // Another plugin's work stays.
  assert.deepEqual(turns.map(t => t.workId), ['w2'])
  assert.equal(runs.isWork(COMPANY, 'ow:w2'), true)
  assert.equal(runs.isWork(COMPANY, 'ow:w1'), false)
  assert.equal((await runs.claim(COMPANY, 'ow:w1', 'conv-newer-0002')).claimed, false)
  assert.ok(!calls.some(c => c.includes('outside-work-claims')))
})

test("a person's start of its step is refused before the server is asked, in plain words", async () => {
  const calls: string[] = []
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) } } as unknown as IpcRegistrar
  registerPluginStepsIpc(ipc, {
    baseUrl: () => 'https://acb.example', cookies: () => ['s=1'],
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => { calls.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`); return json(404, {}) }) as typeof fetch,
    readProcedure: async () => '# 手順\n',
    paths: { validate: (p: string) => p, add: () => {}, rootOf: () => null },
    needsNewerApp: (_c, pluginId) => pluginId === 'sample-flow',
  })
  const r = await handlers.get('pluginSteps:start')!({ sender: { id: 1 } }, COMPANY, DEAL, 'sample-flow', 'prepare', null) as { ok: boolean; error?: string }
  assert.deepEqual(r, { ok: false, error: PLUGIN_STEP_NEEDS_NEWER_APP_TEXT })
  assert.deepEqual(calls, [])
})

test('the inventory: main hands the store’s one gate to every plugin entry point, and the readers of kept packages go through the store', () => {
  const main = fs.readFileSync(path.join(import.meta.dirname, '..', 'electron', 'main.ts'), 'utf8')
  const call = (name: string) => {
    const at = main.indexOf(`${name}(`)
    assert.ok(at >= 0, `${name} is called in main.ts`)
    let depth = 0
    for (let i = main.indexOf('(', at); i < main.length; i++) {
      if (main[i] === '(') depth++
      else if (main[i] === ')' && --depth === 0) return main.slice(at, i + 1)
    }
    throw new Error(name)
  }
  // Starting work: each asks the gate itself.
  for (const name of ['createAiTurnClaims', 'registerPluginStepsIpc']) {
    assert.match(call(name), /needsNewerApp: \(companyId, pluginId\) => agentControl\.pluginPackages\.needsNewerApp\(companyId, pluginId\)/, name)
  }
  assert.match(call('registerPluginScreensIpc'), /needingNewerApp: \(companyId, ref\) => agentControl\.pluginPackages\.needingNewerApp\(companyId, ref\)/)
  // Reading a package (procedures, the frame's files, the bridge): only what the store keeps, which never holds such a package.
  assert.match(call('createProcedureReader'), /agentControl\.pluginPackages\.folderOf\(/)
  assert.match(call('createPluginFileServer'), /agentControl\.pluginPackages\.keptPackage\(/)
  assert.match(call('registerPluginBridgeIpc'), /agentControl\.pluginPackages\.keptPackage\(/)
  // The store is given this app's build (wire.ts).
  const wire = fs.readFileSync(path.join(import.meta.dirname, '..', 'electron', 'features', 'agent-control', 'wire.ts'), 'utf8')
  assert.match(wire, /createPluginPackageStore\(\{(?:(?!\n {2}\}\))[\s\S])*appVersion: BUILD_INFO\.version/)
})
