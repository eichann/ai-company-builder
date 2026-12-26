/**
 * The frame host's demo hook (`pluginPreview` / `demoStandIns`: a screen's local copy and the run contract's core ops
 * answered by the plugin kit) is handed in by the kit's demo page alone (tests/plugin-demo/main.tsx). The app only
 * passes it along: no file of the app may create it, so a member's ACB never answers an op it does not have.
 */
import { strict as assert } from 'node:assert'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { slashed } from '../../shared/testing/paths'

const CLIENT = resolve(import.meta.dirname, '..')
/** The files that carry the hook from AppShell down to the frame host, and nothing else. */
const CARRIERS = new Set([
  'src/app/AppShell.tsx',
  'src/app/pluginSlots.tsx',
  'src/features/plugins/components/PluginSlots.tsx',
  'src/features/plugins/components/PluginFrame.tsx',
  'src/features/plugins/bridge-host.ts',
])

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

test('the demo hook (pluginPreview / demoStandIns) appears in the app only in the files that carry it to the frame host', () => {
  const found = ['src', 'electron', 'shared'].flatMap(d => files(join(CLIENT, d)))
    .filter(f => /\b(pluginPreview|demoStandIns)\b/.test(readFileSync(f, 'utf8')))
    .map(f => slashed(relative(CLIENT, f)))
  assert.deepEqual(found.filter(f => !CARRIERS.has(f)), [])
})

test('the app renders its shell without the demo hook', () => {
  const app = readFileSync(join(CLIENT, 'src/App.tsx'), 'utf8')
  const shells = app.match(/<AppShell\b[^>]*>/g) ?? []
  assert.ok(shells.length > 0)
  for (const tag of shells) assert.doesNotMatch(tag, /pluginPreview/)
})
