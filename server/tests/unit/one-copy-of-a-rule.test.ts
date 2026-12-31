/**
 * Rules that have one home: their words may be written there and nowhere else, so a change is made once. This finds the
 * same spelling only — a copy written another way is for review. A listed file is one still to move; the list only shrinks.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { join, resolve } from 'path'

const ROOT = resolve(__dirname, '../../..')
const DIRS = ['shared/core', 'server/src', 'plugin-kit/src', 'client/electron', 'client/shared']

const files = DIRS.flatMap(dir => readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
  .filter(f => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.includes('node_modules'))
  .map(f => `${dir}/${f}`))
const sources = new Map(files.map(f => [f, readFileSync(join(ROOT, f), 'utf8')]))

const RULES: ReadonlyArray<{ rule: string; spelling: RegExp; home: string; stillToMove?: string[]; only?: string }> = [
  { rule: 'the line where an outside text was cut', spelling: /【長いため、ここから先は省きました】/, home: 'shared/core/outside-text.ts', stillToMove: ['server/src/services/google-drive.ts'] },
  { rule: 'the line where a middle was skipped', spelling: /は、長いため省きました……）/, home: 'shared/core/outside-text.ts' },
  { rule: 'the headers that change a request’s method', spelling: /['"]x-method-override['"]/, home: 'shared/core/upstream-path.ts' },
  // shared/core only: the server and the app also build git trees and disk paths of their own.
  { rule: 'a Skill’s folder at a place', spelling: /\}\/?\.claude\/skills\/\$\{|`\.claude\/skills\/\$\{/, home: 'shared/core/names.ts', only: 'shared/core/', stillToMove: ['shared/core/browser-skill.ts', 'shared/core/jobs.ts'] },
  { rule: 'the file names of a plugin package', spelling: /\(\?:html\|js\|mjs\|css\|json\|svg\|/, home: 'shared/core/plugin-package-paths.ts' },
]

describe('a rule with one home is written there only', () => {
  it.each(RULES)('$rule', ({ spelling, home, stillToMove = [], only = '' }) => {
    const found = files.filter(f => f.startsWith(only) && spelling.test(sources.get(f)!))
    expect(found.sort()).toEqual([home, ...stillToMove].sort())
  })
})
