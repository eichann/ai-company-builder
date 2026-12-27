/**
 * The AI's own program on the member's computer: which file may be started (one rule for every use), and what says that
 * it never ran. Really starting one: program-start-run.test.ts (a Mac), host-process-windows.test.ts.
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isProgramFile, neverRan } from '../electron/host-process'
import { createClaudeCli } from '../electron/services/claude-cli'
import { findCodex } from '../electron/agents/codex-rpc'
import { withoutComments } from '../../shared/testing/module-imports'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { programName } from './fake-program'

const posix = { skip: process.platform === 'win32' ? 'files a Mac would start' : false }
let dir: string
const file = (name: string, text: string, mode = 0o755) => {
  const at = path.join(dir, name)
  fs.mkdirSync(path.dirname(at), { recursive: true })
  fs.writeFileSync(at, text, { mode })
  return at
}
before(() => { dir = makeTempDir('acb-program-start-') })
after(() => fs.rmSync(dir, { recursive: true, force: true }))

test('a program that may be started is a full path to a file that can be executed', posix, () => {
  const good = file('good', '#!/bin/sh\n')
  const link = path.join(dir, 'link')
  fs.symlinkSync(good, link)
  assert.deepEqual([good, link, file('plain', '#!/bin/sh\n', 0o644), dir, path.join(dir, 'missing'), path.relative(process.cwd(), good)].map(isProgramFile),
    [true, true, false, false, false, false])
})

test('Claude Code is looked for past what cannot be started', t => {
  t.mock.method(os, 'homedir', () => dir)
  const windows = process.platform === 'win32'
  const [folder, claude] = windows
    ? ['.local/bin/claude.exe', 'AppData/Roaming/npm/claude.cmd']
    : ['.nvm/versions/node/v24/bin/claude', '.nvm/versions/node/v22/bin/claude']
  fs.mkdirSync(path.join(dir, folder), { recursive: true })
  if (!windows) file('.nvm/versions/node/v23/bin/claude', '#!/bin/sh\n', 0o644)
  const there = file(claude, '#!/bin/sh\n')
  const found = createClaudeCli().status().cliPath
  // A machine with Claude Code in a common place finds that one first (on Windows every place is in the member's own folder).
  assert.ok(found === there || (!windows && found !== null && !found.startsWith(dir) && isProgramFile(found)), String(found))
})

test('Codex is looked for past what cannot be started', () => {
  const name = programName('codex')
  fs.mkdirSync(path.join(dir, 'folder', name), { recursive: true })
  if (process.platform !== 'win32') file('off/codex', '#!/bin/sh\n', 0o644)
  const codex = file(`on/${name}`, '#!/bin/sh\n')
  assert.equal(findCodex({ PATH: ['folder', 'off', 'on'].map(d => path.join(dir, d)).join(path.delimiter) }), codex)
})

test('an exit says "never ran" only as the shell says it, an error only when it is the start\'s', () => {
  const shell = process.platform !== 'win32' // no shell starts a program there
  assert.deepEqual([126, 127, 0, 1, 130, null].map(neverRan), [shell, shell, false, false, false, false])
  const error = (syscall?: string) => Object.assign(new Error('x'), { code: 'ENOENT', syscall })
  assert.deepEqual([error('spawn /x'), error('open'), error()].map(neverRan), [true, false, false])
})

test('what a failed write means is decided in one place', () => {
  const root = new URL('../electron/', import.meta.url)
  const own = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'))
    .filter(f => /\bstdin\s*[!?]?\s*\.\s*(on|once|addListener)\(\s*['"]error/.test(withoutComments(fs.readFileSync(new URL(f, root), 'utf8'), f)))
  // The voice helper says the same words whichever comes first, and one that takes no input must not be handed a recording.
  assert.deepEqual(own.sort(), ['host-process.ts', 'voice-helper.ts'], 'use onInputRefused (host-process.ts)')
})
