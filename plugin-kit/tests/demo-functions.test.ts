/**
 * A 業務の関数 really computes inside the exported demo: the page holds each function file as a script its policy
 * allows, and runs it itself (page-functions.ts), held to the declared answer. The browser side of the same is each
 * sample's own demo played by test-ui.
 */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, test } from 'node:test'
import vm from 'node:vm'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { buildDemo } from '../src/demo/export'
import { pageFunctions } from '../src/demo/page-functions'
import type { PluginCompute } from '../src/contract'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const DECLARED = `  largest:
    label: いちばん大きい数
    reads: [deal]
    input: { add: { kind: number } }
    output: { count: { kind: number } }
    function: functions/largest.js
`
const RULE: PluginCompute = { label: 'いちばん大きい数', reads: ['deal'], input: { add: { kind: 'number', label: null } }, output: { count: { kind: 'number' } }, rule: { kind: 'function', file: 'functions/largest.js' } } as never
const ROWS = { deal: [{ id: 'deal-1', title: 'A', state: 'open', fields: {} }, { id: 'deal-2', title: 'B', state: 'open', fields: {} }] }

test('書き出したデモのページの中で、業務の関数が本当に計算する（決めた形でない答えは断る）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-demo-fn-'))
  roots.push(root)
  const dir = join(root, basename(SAMPLE_DIR))
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  mkdirSync(join(dir, 'functions'), { recursive: true })
  writeFileSync(join(dir, 'functions', 'largest.js'), 'let calls = 0\nfunction compute(input, rows) { calls++; return { count: input.add === 99 ? "</script>" : rows.deal.length + input.add + calls } }\n')
  const manifest = readFileSync(join(dir, 'plugin.yaml'), 'utf8')
  // Under the sample's own `compute:` (one key per declaration).
  writeFileSync(join(dir, 'plugin.yaml'), manifest.replace(/^( {2}bridge:) \d+/m, '$1 3').replace(/^compute:\n/m, () => `compute:\n${DECLARED}`))
  const script = join(root, 'script.yaml')
  writeFileSync(script, `title: 計算\nplugin: ${basename(SAMPLE_DIR).split('@')[0]}\nsteps:\n  - { title: 開く, screen: タブ「案件」 }\n`)
  const html = await buildDemo({ dir, data: SAMPLE_DATA, script })
  // The function's own script, exactly as the page's policy allows it, and before the app's script that uses it.
  const source = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(s => s.includes('__acbFunctions'))
  assert.ok(source, 'the function file is in the page')
  assert.ok(html.includes(`'sha256-${createHash('sha256').update(source, 'utf8').digest('base64')}'`))
  assert.ok(html.indexOf(source) < html.indexOf('<script type="module">'))
  vm.runInThisContext(source)
  try {
    // Twice the same: every run starts from the file afresh.
    assert.deepEqual(await pageFunctions(RULE, { add: 3 }, ROWS), { ok: true, answer: { count: 6 } })
    assert.deepEqual(await pageFunctions(RULE, { add: 3 }, ROWS), { ok: true, answer: { count: 6 } })
    assert.equal((await pageFunctions(RULE, { add: 99 }, ROWS)).ok, false)
  } finally { delete (globalThis as { __acbFunctions?: unknown }).__acbFunctions }
})
