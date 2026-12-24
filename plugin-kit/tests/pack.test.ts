/**
 * `acb-kit pack`: the program it makes stands alone. Run here from a folder outside the repository, by a bare `node` with
 * nothing on its path, on copies of samples unlike each other: it must write the very demo the kit writes.
 */
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { buildDemo, demoScriptFor } from '../src/demo/export'
import { sampleBeside } from '../src/load'
import { pack, PROGRAM } from '../src/pack'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(join(tmpdir(), 'acb-kit-pack-'))
after(() => { rmSync(root, { recursive: true, force: true }) })
const program = join(root, 'kit', PROGRAM)
before(async () => { await pack(join(root, 'kit')) })

function ask(args: string[]) {
  const r = spawnSync(process.execPath, [program, ...args], { cwd: root, env: { PATH: '' }, encoding: 'utf8' })
  assert.equal(r.stderr, '')
  return { status: r.status, answer: JSON.parse(r.stdout) }
}
let copies = 0
/** A sample's folder copied out of the repository; where its version folder is there. */
function copied(sample: string, version: string): string {
  const at = join(root, `plugin-${++copies}`)
  cpSync(join(KIT, sample), at, { recursive: true })
  return join(at, version)
}

// With an outside service and 業務の関数; with a site sample; in ACB only.
for (const [sample, version] of [['sample', 'sample-corporate-sales@0.1.0'], ['sample-approval', 'sample-buying@0.1.0'], ['sample-acb-only', 'sample-time-sheet@0.1.0']]) {
  test(`固めた道具は、キットの外でも、キットと同じデモを書く（${version}）`, async () => {
    const dir = copied(sample, version)
    const out = join(root, `${version}.html`)
    const { status, answer } = ask([dir, '--out', out])
    assert.deepEqual([status, answer.ok, answer.played], [0, true, false])
    assert.equal(readFileSync(out, 'utf8'), await buildDemo({ dir, data: sampleBeside(dir)!, script: demoScriptFor(dir, existsSync)! }))
  })
}

test('直すところがあれば、デモを書かずに、直すところを返す', () => {
  const dir = copied('sample-acb-only', 'sample-time-sheet@0.1.0')
  const out = join(root, 'refused.html')
  writeFileSync(join(dir, 'ui', 'index.js'), `${readFileSync(join(dir, 'ui', 'index.js'), 'utf8')}\nalert('x')\n`)
  const checked = ask([dir, '--out', out])
  assert.equal(checked.status, 1)
  assert.ok(checked.answer.findings.length > 0)
  rmSync(dir, { recursive: true, force: true })
  cpSync(join(KIT, 'sample-acb-only', 'sample-time-sheet@0.1.0'), dir, { recursive: true })
  const script = join(dirname(dir), 'demo', 'script.yaml')
  writeFileSync(script, `${readFileSync(script, 'utf8')}`.replace(/^plugin: .+/m, 'plugin: another'))
  const scripted = ask([dir, '--out', out])
  assert.deepEqual([scripted.status, scripted.answer.ok], [1, false])
  assert.ok(scripted.answer.problems.length > 0)
  assert.equal(existsSync(out), false)
})

test('確かめられない物（ui-src の画面）は、黙って通さずに断る', () => {
  const dir = copied('sample-acb-only', 'sample-time-sheet@0.1.0')
  mkdirSync(join(dirname(dir), 'ui-src', 'sample-time-sheet@0.1.0'), { recursive: true })
  const { status, answer } = ask([dir, '--out', join(root, 'x.html')])
  assert.equal(status, 1)
  assert.match(answer.problems.join(), /ui-src/)
})

test('自分が書いた物だけのフォルダは書き直し、ほかの物があるフォルダは（demo の中にあっても）消さない', async () => {
  const made = join(root, 'made')
  await pack(made)
  await pack(made)
  assert.deepEqual(readdirSync(made).sort(), [PROGRAM, 'demo'].sort())
  // A plugin's repository has a `demo` folder too.
  for (const [folder, file] of [['', 'memo.txt'], ['demo', 'script.yaml'], ['demo/sites', 'site.yaml']]) {
    const mine = mkdtempSync(join(root, 'mine-'))
    mkdirSync(join(mine, folder), { recursive: true })
    writeFileSync(join(mine, folder, file), 'x')
    await assert.rejects(pack(mine), /ほかのファイル/)
    assert.equal(readFileSync(join(mine, folder, file), 'utf8'), 'x')
  }
})
