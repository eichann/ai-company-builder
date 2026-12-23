/**
 * The kit's explanations say what the kit does now: the README is the one place for how to use it, and the plugin
 * repository's template points there (a trial build was led astray by a template that still said an ACB-only plugin
 * could not be tested, and listed the first five bridge ops only).
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { BRIDGE_OPS, COMPUTE_LIMITS } from '../src/contract'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (...p: string[]) => readFileSync(join(KIT, ...p), 'utf8')
const README = read('README.md')
const TEMPLATES = ['README.md', 'CLAUDE.md', '.claude/skills/build-business-plugin/SKILL.md'].map(f => [f, read('templates', 'plugin-repo', f)] as const)

test('画面から呼べる操作は、どれもキットの README で説明している', () => {
  for (const op of BRIDGE_OPS) assert.ok(README.includes(op), op)
})

test('雛形は使い方を書かずにキットの README を指す（橋の操作の一覧を持たない）', () => {
  for (const [file, text] of TEMPLATES) {
    assert.ok(text.includes('../core/plugin-kit/README.md'), file)
    for (const op of BRIDGE_OPS) assert.ok(!text.includes(`\`${op}\``), `${file}: ${op}`)
  }
})

test('README と雛形に書いたコマンドは、キットに実際にある', () => {
  const commands = new Set([...read('src', 'cli.ts').matchAll(/^ {4}case '([\w-]+)':/gm)].map(m => m[1]))
  for (const [file, text] of [['kit README', README] as const, ...TEMPLATES]) {
    for (const m of text.matchAll(/acb-kit(?:\.mjs)? ([a-z][\w-]*)(?!:|[\w-])/g)) assert.ok(commands.has(m[1]), `${file}: acb-kit ${m[1]}`)
  }
})

test('README に書いた業務の関数の上限は、本体の値と同じ', () => {
  assert.ok(README.includes(`\`reads\` は${COMPUTE_LIMITS.reads}つの型まで、1つの型は ${COMPUTE_LIMITS.rowsPerType} 件・読む型を合わせて ${COMPUTE_LIMITS.rowsPerFunction} 件まで`))
  const { functionBytes, runMs, answerBytes, listItems, textChars } = COMPUTE_LIMITS
  assert.ok(README.includes(`関数のファイルは ${functionBytes / 1024} KB、1回の計算は ${runMs / 1000} 秒、答えは全部で ${answerBytes / 1024} KB・並び1つに ${listItems} 件・文字1つに ${textChars} 字まで`))
})

test('雛形が指すキットのファイルは、どれも実際にある', () => {
  for (const [file, text] of TEMPLATES) {
    for (const m of text.matchAll(/\.\.\/core\/plugin-kit\/([\w./@-]+)/g)) assert.ok([m[1], `${m[1]}.ts`].some(f => existsSync(join(KIT, f))), `${file}: ${m[1]}`)
  }
})

test('Skill が名指しする雛形のファイル（本体への提案など）は、Skill の横に実際にある', () => {
  const dir = join(KIT, 'templates', 'plugin-repo', '.claude', 'skills', 'build-business-plugin')
  const skill = readFileSync(join(dir, 'SKILL.md'), 'utf8')
  const named = [...skill.matchAll(/`([\w-]+\.md)`/g)].map(m => m[1]).filter(f => f !== 'SKILL.md')
  assert.ok(named.includes('proposal-template.md'))
  for (const f of named) assert.ok(existsSync(join(dir, f)), f)
})
