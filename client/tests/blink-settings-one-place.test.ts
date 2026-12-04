/**
 * The app's Blink settings are written in one place (electron-adapter.ts `applyBlinkSettings`): Chromium keeps
 * only the last value of a command-line switch, so a second `blink-settings` anywhere in the app would silently
 * drop `dnsPrefetchingEnabled=false` — and with it the DNS guard of every page (plugin-frame.md "What leaves
 * the computer"). Also checks main.ts applies it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? (e.name === 'node_modules' ? [] : files(path.join(dir, e.name))) : /\.(ts|tsx|mjs|js|cjs)$/.test(e.name) ? [path.join(dir, e.name)] : [])

test('only electron-adapter.ts writes the blink-settings switch, and it keeps DNS prefetch off', () => {
  // Everything of the app that could hand Chromium a switch: its code, its scripts, its package (electron-builder's arguments).
  const writers = ['electron', 'shared', 'src', 'scripts', 'connectors', 'connector-maps', 'browser-lines'].flatMap(d => files(path.join(clientDir, d)))
    .concat([path.join(clientDir, 'package.json')])
    .filter(f => fs.readFileSync(f, 'utf8').includes('blink-settings'))
    .map(f => path.relative(clientDir, f))
  assert.deepEqual(writers, [path.join('electron', 'electron-adapter.ts')])
  // electron-adapter.ts imports Electron, so it is read, not imported.
  const adapter = fs.readFileSync(path.join(clientDir, 'electron', 'electron-adapter.ts'), 'utf8')
  const list = /export const BLINK_SETTINGS: readonly string\[\] = \[([^\]]*)\]/.exec(adapter)?.[1] ?? ''
  assert.match(list, /'dnsPrefetchingEnabled=false'/)
  assert.match(adapter, /appendSwitch\('blink-settings', BLINK_SETTINGS\.join\(','\)\)/)
})

test('main.ts applies the Blink settings before the app is ready', () => {
  const main = fs.readFileSync(path.join(clientDir, 'electron', 'main.ts'), 'utf8')
  const at = main.indexOf('\napplyBlinkSettings()')
  assert.ok(at > 0, 'main.ts calls applyBlinkSettings()')
  assert.ok(at < main.indexOf('app.whenReady('), 'before app.whenReady()')
})
