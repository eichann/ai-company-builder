/** Only real-electron.ts starts a real Electron from a test, and it opens no window on a computer in use unless asked. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { whyNoRealWindow } from './real-electron'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

test('no window opens unless GitHub Actions runs the test or ACB_REAL_WINDOWS=1 asks for it; the reason says how to', () => {
  for (const platform of ['darwin', 'win32'] as const) {
    for (const env of [{}, { CI: 'true' }, { ACB_REAL_WINDOWS: '0' }, { DISPLAY: ':0' }]) assert.match(String(whyNoRealWindow(env, platform)), /飛ばしました.*ACB_REAL_WINDOWS=1/)
    assert.equal(whyNoRealWindow({ GITHUB_ACTIONS: 'true' }, platform), false)
    assert.equal(whyNoRealWindow({ ACB_REAL_WINDOWS: '1' }, platform), false)
  }
  assert.equal(whyNoRealWindow({ GITHUB_ACTIONS: 'true', DISPLAY: ':0' }, 'linux'), false)
  assert.match(String(whyNoRealWindow({ GITHUB_ACTIONS: 'true' }, 'linux')), /needs a window/)
})

test('a test that asks for Electron without looking at `skip` gets the reason, not a window', () => {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.GITHUB_ACTIONS
  delete env.ACB_REAL_WINDOWS
  const ran = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `import { electronPath } from ${JSON.stringify(pathToFileURL(path.join(root, 'client/tests/real-electron.ts')).href)}; console.log('PATH', electronPath())`], { cwd: path.join(root, 'client'), env, encoding: 'utf-8' })
  assert.match(ran.stderr, /飛ばしました/)
  assert.ok(!ran.stdout.includes('PATH'), ran.stdout)
})

/** Files that hold a way to Electron for another reason, each with it. */
const NOT_A_START: Record<string, string> = {
  'client/tests/real-electron.ts': 'the door',
  'client/tests/browser-operator-meter/run.mjs': 'a tool started by its own name, never by a test run',
  'client/tests/html-review-demo/run.mjs': 'a tool started by its own name, never by a test run',
  'client/tests/html-review-demo/main.ts': 'runs inside Electron',
}
/** Electron's package or binary taken as a value: `require('electron')`, its default import, a path into it, or Playwright's launcher. */
const START = /\(\s*(['"`])electron(?:\/cli(?:\.js)?)?\1\s*\)(?!\.contextBridge)|\bimport\s+(?!type\b)\w+\s+from\s*['"]electron['"]|\b_electron\b|node_modules\/electron\/|\belectron\/dist\b|\.bin\/electron\b|\bnpx['", ]+electron\b/

const code = (file: string) => fs.readFileSync(path.join(root, file), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
const walk = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e =>
  e.name === 'node_modules' ? [] : e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.(ts|tsx|mts|mjs|cjs|js)$/.test(e.name) ? [`${dir}/${e.name}`] : [])
const files = ['client/tests', 'client/src', 'shared', 'server/tests', 'admin/tests', 'plugin-kit/tests', 'plugin-kit/src', 'plugin-kit/ui-test'].flatMap(walk)

test('no test file starts Electron by itself: it takes it from real-electron.ts', () => {
  const holding = files.filter(f => START.test(code(f))).sort()
  assert.deepEqual(holding, Object.keys(NOT_A_START).sort(), 'take electronPath() and skip from tests/real-electron.ts')
})

test('no test sets ELECTRON_RUN_AS_NODE for itself: even an empty one starts plain Node on Windows (electron-env.ts leaves it out)', () => {
  const own = ['client/tests/electron-env.ts', 'client/tests/real-windows.test.ts', ...Object.keys(NOT_A_START)]
  assert.deepEqual(files.filter(f => !own.includes(f) && code(f).includes('ELECTRON_RUN_AS_NODE')), [])
})

test('a file that takes Electron from it is named *-electron.test.ts, which the Mac run starts one at a time and checks', () => {
  const taking = files.filter(f => f !== 'client/tests/real-windows.test.ts' && /from\s*['"][./\w]*\/real-electron(\.ts)?['"]/.test(code(f))).sort()
  assert.deepEqual(taking.filter(f => !/^client\/tests\/[^/]+-electron\.test\.ts$/.test(f)), [])
  assert.deepEqual(files.filter(f => f.endsWith('-electron.test.ts')).sort(), taking)
})
