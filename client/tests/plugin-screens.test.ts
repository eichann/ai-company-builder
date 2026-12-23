// The four slots' screens (stage 4b A6, .claude/rules/plugin-frame.md "The four slots"): main
// answers the renderer only screens read from a kept package's own declaration through the same
// check the frame's files are served with — listed for that company now, the folder equal to its
// fingerprint — so a plugin turned off, stopped (no longer listed) or not matching shows no slot.
import { test } from 'node:test'
import { APP_UI_VERSION } from '../shared/plugin-bridge-ops'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pluginFingerprintV2 } from '../../shared/core/plugin-fingerprint'
import type { DistributedPlugin } from '../../shared/types/plugins'
import { sha256Hex } from '../electron/features/plugins/fetch'
import { createPluginFileServer } from '../electron/features/plugins/protocol'
import { createPluginScreens, screensOfPackage } from '../electron/features/plugins/screens'
import { createPluginPackageStore } from '../electron/features/plugins/store'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const quiet = { warn: () => {}, info: () => {} }
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'plugins', 'slots-sample')

function fixtureFiles(): Array<{ path: string; bytes: Uint8Array }> {
  const out: Array<{ path: string; bytes: Uint8Array }> = []
  const walk = (dir: string, rel: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(path.join(dir, e.name), r)
      else out.push({ path: r, bytes: fs.readFileSync(path.join(dir, e.name)) })
    }
  }
  walk(FIXTURE, '')
  return out
}
const FILES = fixtureFiles()
const FP = pluginFingerprintV2(FILES, sha256Hex)
const MANIFEST = fs.readFileSync(path.join(FIXTURE, 'plugin.yaml'), 'utf8')
const REF = { id: 'slots-sample', version: '0.1.0' }
const ENTRY: DistributedPlugin = { ...REF, fingerprint: FP, use: 'current' }
const ALL_FILES = new Set(FILES.map(f => f.path))

test('a package\'s declaration gives the four slots; anything this app cannot show gives none', () => {
  const s = screensOfPackage(REF, MANIFEST, ALL_FILES)
  assert.deepEqual(s, {
    plugin: REF, label: '見本の番組企画', uiApp: 1,
    tab: { label: '番組', icon: 'FilmSlate', entry: 'ui/index.html' },
    peek: { implements: 'work', stateGroup: 'mine' },
    recordSections: [{ type: 'program_plan', label: '構成', entry: 'ui/plan.html' }, { type: 'task', label: '番組のメモ', entry: 'ui/plan.html' }],
    fileActions: [{ label: '企画の資料にする', entry: 'ui/attach.html', kinds: ['pdf', 'markdown'] }],
  })
  // Contract 3 keeps contract 2's screens.
  assert.deepEqual(screensOfPackage(REF, MANIFEST.replace('contract: 2', 'contract: 3'), ALL_FILES), s)
  // The part it asks of the app, from the verified declaration: what decides whether its changes need a press.
  assert.equal(screensOfPackage(REF, MANIFEST.replace('bridge: 1', 'bridge: 4\n  app: 3'), ALL_FILES)?.uiApp, 3)
  // Another package's name or version than the folder it was kept as.
  assert.equal(screensOfPackage({ ...REF, version: '0.2.0' }, MANIFEST, ALL_FILES), null)
  assert.equal(screensOfPackage({ ...REF, id: 'other' }, MANIFEST, ALL_FILES), null)
  // A frame entry missing from the verified files.
  assert.equal(screensOfPackage(REF, MANIFEST, new Set([...ALL_FILES].filter(p => p !== 'ui/attach.html'))), null)
  // A connector, contract 1, no `ui`.
  assert.equal(screensOfPackage(REF, `${MANIFEST}\nservice: crm\n`, ALL_FILES), null)
  assert.equal(screensOfPackage(REF, `${MANIFEST}\nbrowser: { site: x }\n`, ALL_FILES), null)
  assert.equal(screensOfPackage(REF, MANIFEST.replace('contract: 2', 'contract: 1'), ALL_FILES), null)
  assert.equal(screensOfPackage(REF, MANIFEST.replace(/\nui:[\s\S]*$/, '\n'), ALL_FILES), null)
})

test('a word this app does not know hides nothing: the bridge\'s version, the contract\'s, a new key anywhere', () => {
  const s = screensOfPackage(REF, MANIFEST, ALL_FILES)
  for (const [from, to] of [
    ['bridge: 1', 'bridge: 4'], ['bridge: 1', 'bridge: 1\n  app: 1'], ['bridge: 1', 'bridge: 1\n  later: { a: 1 }'], ['contract: 2', 'contract: 4'],
    ['contract: 2', 'contract: 2\nlater: [1]'], ['\nui:', '\nroles:\n  someone: { later: true }\nui:'],
  ]) {
    assert.ok(MANIFEST.includes(from), from)
    assert.deepEqual(screensOfPackage(REF, MANIFEST.replace(from, to), ALL_FILES), s, to)
  }
})

test('a place this app cannot show stays, without a frame: a later ui.app, a place written another way, a file outside ui/', () => {
  const s = screensOfPackage(REF, MANIFEST, ALL_FILES)!
  const without = <P extends { entry: string | null }>(p: P) => ({ ...p, entry: null })
  assert.deepEqual(screensOfPackage(REF, MANIFEST.replace('bridge: 1', `bridge: 1\n  app: ${APP_UI_VERSION + 1}`), ALL_FILES), {
    ...s, uiApp: APP_UI_VERSION + 1, tab: without(s.tab!), recordSections: s.recordSections.map(without), fileActions: s.fileActions.map(without),
  })
  // Only the place that cannot be read is without its frame.
  const outside = screensOfPackage(REF, MANIFEST.replace('entry: ui/index.html', 'entry: steps/x.md'), ALL_FILES)!
  assert.deepEqual([outside.tab, outside.recordSections], [without(s.tab!), s.recordSections])
  for (const entry of ['ui/../plugin.yaml', 'https://example.com/a.html', 'plugin.yaml']) {
    assert.equal(screensOfPackage(REF, MANIFEST.replace('entry: ui/index.html', `entry: ${entry}`), ALL_FILES)?.tab?.entry, null, entry)
  }
  // `ui` itself, or a place with no name to put it under: the plugin's own name, on a tab.
  const named = { label: s.label, icon: 'PuzzlePiece', entry: null }
  assert.deepEqual(screensOfPackage(REF, MANIFEST.replace(/\nui:[\s\S]*$/, '\nui: later\n'), ALL_FILES), { ...s, tab: named, peek: null, recordSections: [], fileActions: [] })
  for (const ui of ['record_sections: later', 'file_actions: [{ label: 見る, entry: ui/a.html, kinds: [hologram] }]', `app: ${APP_UI_VERSION + 1}\n  sidebar: { entry: ui/a.html }`, `app: ${APP_UI_VERSION + 1}\n  peek: { implements: work, state_group: mine }`]) {
    assert.deepEqual(screensOfPackage(REF, MANIFEST.replace(/\nui:[\s\S]*$/, `\nui:\n  bridge: 1\n  ${ui}\n`), ALL_FILES)?.tab, named, ui)
  }
})

function world() {
  const dir = makeTempDir('acb-plugin-screens-')
  const changed: string[] = []
  const store = createPluginPackageStore({
    dir: () => dir, userId: () => 'u1', log: quiet, onChanged: companyId => changed.push(companyId),
    fetchPackage: async () => ({ ok: true, files: FILES }),
  })
  const files = createPluginFileServer({ packages: { keptPackage: (id, v, c) => store.keptPackage(id, v, c) }, log: quiet })
  const listed: Record<string, DistributedPlugin[]> = {}
  const screens = createPluginScreens({
    listed: async companyId => listed[companyId] ?? null,
    settled: () => store.idle(),
    declaration: (companyId, ref) => files.declaration(companyId, ref),
    isMainWindow: () => true,
  })
  return { dir, store, listed, changed, screens, folder: path.join(dir, 'slots-sample@0.1.0') }
}

test('only a verified package the company lists now has screens: off, stopped, another company or a changed folder → none', async () => {
  const w = world()
  try {
    w.listed.co1 = [ENTRY]
    await w.store.sync('co1', [ENTRY])
    const ok = await w.screens.list('co1')
    assert.deepEqual(ok.success && ok.screens.map(s => s.plugin), [REF])

    // Another company of the account that does not list it.
    assert.deepEqual(await w.screens.list('co2'), { success: true, screens: [] })
    // A pinned version is kept for older work only: no slot.
    w.listed.co1 = [{ ...ENTRY, use: 'pinned' }]
    assert.deepEqual(await w.screens.list('co1'), { success: true, screens: [] })
    w.listed.co1 = [ENTRY]

    // A file of the kept folder changed after it was verified: no screens until it matches again.
    fs.appendFileSync(path.join(w.folder, 'ui', 'attach.html'), '<script>1</script>')
    assert.deepEqual(await w.screens.list('co1'), { success: true, screens: [] })
    fs.writeFileSync(path.join(w.folder, 'ui', 'attach.html'), FILES.find(f => f.path === 'ui/attach.html')!.bytes)
    assert.equal((await w.screens.list('co1') as { screens: unknown[] }).screens.length, 1)

    // Turned off or stopped: the policy no longer lists it and the store removes it.
    w.listed.co1 = []
    await w.store.sync('co1', [])
    assert.deepEqual(await w.screens.list('co1'), { success: true, screens: [] })
    // Even if a stale policy still named it, the store keeps nothing for the company now.
    w.listed.co1 = [ENTRY]
    assert.deepEqual(await w.screens.list('co1'), { success: true, screens: [] })
  } finally {
    fs.rmSync(w.dir, { recursive: true, force: true })
  }
})

test('the renderer is told only when what a company keeps changed (no refresh loop on an equal policy)', async () => {
  const w = world()
  try {
    await w.store.sync('co1', [ENTRY])
    await w.store.sync('co1', [ENTRY])
    await w.store.sync('co1', [ENTRY])
    assert.deepEqual(w.changed, ['co1'])
    await w.store.sync('co1', [])
    assert.deepEqual(w.changed, ['co1', 'co1'])
    await w.store.sync('co1', [])
    assert.deepEqual(w.changed, ['co1', 'co1'])
  } finally {
    fs.rmSync(w.dir, { recursive: true, force: true })
  }
})
