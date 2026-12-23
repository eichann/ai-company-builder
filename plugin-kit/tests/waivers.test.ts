/**
 * Waivers (owner decision 2026-12-18): the plugin-repo CI fails on warnings too, and a warning may be let through only
 * by an entry in the plugin repository's acb-kit.waivers.json that names the rule and the location and says why.
 * The waived warning and its reason are printed with the check. An entry with no reason, or one that matches no
 * warning any more, fails the check.
 */
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
import { checkFolder, type Finding } from '../src/checker'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { WAIVERS_FILE, applyWaiverFile } from '../src/waivers'

const BIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'acb-kit.mjs')
const FOLDER = 'sample-corporate-sales@0.1.0'
const UNUSED = { rule: 'setting-unread', where: 'plugin.yaml: settings.unused_knob' }

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

/** A plugin repository holding the sample with one setting nothing mentions (one warning), and its waiver file. */
function repo(waivers?: unknown): { root: string; dir: string; findings: Finding[] } {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-waivers-'))
  roots.push(root)
  const dir = join(root, FOLDER)
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const yaml = join(dir, 'plugin.yaml')
  const text = readFileSync(yaml, 'utf8')
  assert.ok(text.includes('settings:\n'))
  writeFileSync(yaml, text.replace('settings:\n', 'settings:\n  unused_knob: { label: 使わない設定, kind: boolean, default: false }\n'))
  cpSync(SAMPLE_DATA, join(root, 'sample-corporate-sales.sample.json'))
  if (waivers !== undefined) writeFileSync(join(root, WAIVERS_FILE), typeof waivers === 'string' ? waivers : JSON.stringify(waivers))
  return { root, dir, findings: checkFolder(dir, join(root, 'sample-corporate-sales.sample.json')).findings }
}

const apply = (r: ReturnType<typeof repo>) => applyWaiverFile(join(r.root, WAIVERS_FILE), FOLDER, r.findings)
const waiverErrors = (fs: Finding[]) => fs.filter(f => f.rule === 'waiver' && f.severity === 'error')

function cli(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [BIN, 'check', dir, '--strict', ...args], { cwd: dirname(dir), encoding: 'utf8' })
  return { code: r.status, out: r.stdout + r.stderr }
}

test('without a waiver, --strict fails on the warning', () => {
  const r = repo()
  assert.equal(r.findings.filter(f => f.severity === 'warning' && f.rule === UNUSED.rule && f.where === UNUSED.where).length, 1)
  assert.equal(cli(r.dir).code, 1)
})

test('a justified entry lets the warning through and the check prints it with its reason', () => {
  const reason = '次の版で画面に出すまで既定値のまま使う'
  const r = repo({ [FOLDER]: [{ ...UNUSED, reason }] })
  const a = apply(r)
  assert.deepEqual(waiverErrors(a.findings), [])
  assert.equal(a.findings.some(f => f.rule === UNUSED.rule && f.where === UNUSED.where), false)
  assert.equal(a.waived.length, 1)
  const run = cli(r.dir, '--github')
  assert.equal(run.code, 0, run.out)
  assert.match(run.out, /理由を書いて通す \[setting-unread\] plugin\.yaml: settings\.unused_knob/)
  assert.ok(run.out.includes(`理由: ${reason}`))
  assert.match(run.out, /::notice title=acb-kit setting-unread/)
  assert.match(run.out, /理由を書いて通したもの 1/)
})

test('an entry without a reason fails, and the warning stays', () => {
  for (const reason of [undefined, '', '   ']) {
    const r = repo({ [FOLDER]: [{ ...UNUSED, ...(reason === undefined ? {} : { reason }) }] })
    const a = apply(r)
    assert.equal(waiverErrors(a.findings).length, 1)
    assert.match(waiverErrors(a.findings)[0].message, /reason/)
    assert.ok(a.findings.some(f => f.severity === 'warning' && f.where === UNUSED.where))
  }
  // The failure does not depend on --strict.
  const r = repo({ [FOLDER]: [{ ...UNUSED, reason: '' }] })
  const run = spawnSync(process.execPath, [BIN, 'check', r.dir], { cwd: r.root, encoding: 'utf8' })
  assert.equal(run.status, 1)
})

test('an entry that matches no warning any more (stale) fails', () => {
  const r = repo({ [FOLDER]: [{ ...UNUSED, reason: '理由は書いた' }, { rule: 'setting-unread', where: 'plugin.yaml: settings.gone', reason: '昔の設定のため' }] })
  const a = apply(r)
  assert.equal(waiverErrors(a.findings).length, 1)
  assert.match(waiverErrors(a.findings)[0].message, /settings\.gone.*もうありません/)
  assert.equal(cli(r.dir).code, 1)
})

test('an error cannot be waived', () => {
  const r = repo()
  const error: Finding = { rule: 'dead-end', severity: 'error', where: 'types/deal.md: x', message: 'stuck' }
  writeFileSync(join(r.root, WAIVERS_FILE), JSON.stringify({ [FOLDER]: [{ rule: 'dead-end', where: 'types/deal.md: x', reason: '直さずに出したい' }] }))
  const a = applyWaiverFile(join(r.root, WAIVERS_FILE), FOLDER, [...r.findings, error])
  assert.ok(a.findings.includes(error))
  assert.match(waiverErrors(a.findings)[0].message, /直すところは通せません/)
})

test('a malformed file, unknown keys, a repeated entry or a key naming no version folder fails', () => {
  const cases: Array<[unknown, RegExp]> = [
    ['{ not json', /読めません/],
    [[], /形にしてください/],
    [{ [FOLDER]: { ...UNUSED, reason: 'ちゃんと理由' } }, /配列/],
    [{ [FOLDER]: [{ ...UNUSED, reason: 'ちゃんと理由', until: '2027-01-01' }] }, /知らない項目/],
    [{ [FOLDER]: [{ where: UNUSED.where, reason: 'ちゃんと理由' }] }, /rule/],
    [{ [FOLDER]: [{ ...UNUSED, reason: 'ちゃんと理由' }, { ...UNUSED, reason: 'もう一度書いた' }] }, /もう書いてあります/],
    [{ [FOLDER]: [{ ...UNUSED, reason: 'ちゃんと理由' }], 'sample-corporate-sales@9.9.9': [] }, /9\.9\.9.*ありません/],
  ]
  for (const [file, msg] of cases) {
    const a = apply(repo(file))
    assert.ok(waiverErrors(a.findings).some(f => msg.test(f.message)), `${JSON.stringify(file)}: ${JSON.stringify(waiverErrors(a.findings))}`)
  }
})

test('only the checked version folder\'s entries apply', () => {
  const r = repo({ 'other@0.1.0': [{ ...UNUSED, reason: '別の版の理由' }] })
  cpSync(r.dir, join(r.root, 'other@0.1.0'), { recursive: true })
  const a = apply(r)
  assert.deepEqual(waiverErrors(a.findings), [])
  assert.equal(a.waived.length, 0)
  assert.ok(a.findings.some(f => f.severity === 'warning' && f.where === UNUSED.where))
})
