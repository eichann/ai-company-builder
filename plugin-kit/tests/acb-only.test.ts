/**
 * The ACB-only form of a business plugin (no connector, records kept in ACB) on the core's real server: the kit's
 * second sample (sample-acb-only/, modelled on the FDE cost plugin) through `preview --real` / `test` / `inspect`.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { inspectCompany, renderInspect } from '../src/inspect'
import { parseCase } from '../src/real/cases'
import { startsBeside } from '../src/real/fixture'
import { readCases, runCases } from '../src/real/run-cases'
import { NO_OUTSIDE, startRealWorld, type RealWorld } from '../src/real/world'

const ROOT = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'sample-acb-only')
const DIR = join(ROOT, 'sample-time-sheet@0.1.0')
const DATA = join(ROOT, 'sample-time-sheet.sample.json')

let w: RealWorld
before(async () => { w = await startRealWorld({ pluginDir: DIR, fixturePath: DATA }) }, { timeout: 180_000 })
after(async () => { await w?.close() })

const api = () => `/api/companies/${w.companyId}`
const record = async (who: string, id: string) => (await w.as(who)('GET', `${api()}/records/item/${w.recordIds[id]}`)).data?.record

test('つなぎ先のないプラグインのテスト会社は、見本の記録を本体の作る道で作り、練習用のつなぎ先を持たない', async () => {
  // Two records share the title 聞き取り: made one by one, each keeps its own id (no import to find them by title).
  assert.deepEqual(Object.keys(w.recordIds).sort(), ['job-000001', 'job-000002', 'work_entry-000001', 'work_entry-000002', 'work_entry-000003', 'work_entry-000004'])
  // Person fields hold this company's members; a state several actions away is reached one action after another.
  assert.equal((await record('u-aoyama', 'job-000001'))?.fields.lead, w.userIds['u-aoyama'])
  assert.equal((await record('u-aoyama', 'job-000002'))?.state, 'done')
  const linked = await w.as('u-aoyama')('POST', `${api()}/plugin-bridge`, { pluginId: w.pluginId, version: '0.1.0', op: 'records.query', args: { type: 'work_entry', link: { name: 'job', id: w.recordIds['job-000001'] } } })
  assert.equal(linked.data?.total, 2, JSON.stringify(linked.body))
  assert.equal(w.hasOutside, false)
  assert.throws(() => w.sink, new RegExp(NO_OUTSIDE))
  assert.deepEqual(w.refusedOutside(), [])
})

test('つなぎ先のないプラグインの承認済みの受け入れのケースが、本物のサーバーで通る', { timeout: 180_000 }, async () => {
  const read = readCases(join(ROOT, 'acceptance'))
  assert.ok(read.length >= 2)
  const cases = read.map(r => {
    if (!r.parsed.ok) throw new Error(`${r.file}: ${r.parsed.problems.join(' / ')}`)
    assert.equal(r.parsed.value.approval, 'approved', r.file)
    return r.parsed.value
  })
  const results = await runCases(w, cases, '0.1.0')
  assert.deepEqual(results.filter(r => !r.pass).map(r => `${r.case.file} 手順 ${r.failure?.step}: ${JSON.stringify(r.failure)}`), [])
  await w.reset()
})

test('例のあるケースが、本物のサーバーで記録の欄の値まで比べて通る。違う値を書けば落ちる', { timeout: 180_000 }, async () => {
  const text = (hours: number) => `name: 直した時間が残る
kind: example
example: { says: 後から4時間に直した → 4時間と残る, story: { id: 作業時間の付け方, version: 1 }, start: ${basename(DATA)} }
steps:
  - { as: u-aoyama, act: fix_hours, record: work_entry-000001, args: { hours: 4 } }
  - { as: u-aoyama, read: work_entry-000001, expect: { fields: { hours: ${hours}, member: u-aoyama } } }
`
  const cases = [4, 5].map(h => {
    const p = parseCase(`${h}.yaml`, text(h), startsBeside(join(ROOT, 'acceptance')))
    if (!p.ok) throw new Error(p.problems.join())
    return p.value
  })
  const [right, wrong] = await runCases(w, cases, '0.1.0')
  assert.equal(right.pass, true, JSON.stringify(right.failure))
  assert.deepEqual([wrong.pass, wrong.failure?.step], [false, 2])
  await w.reset()
})

test('inspect は、つなぎ先のないプラグインの記録の動かし方（だれ・どこから）を出し、操作が無いことを「なし」で済ませない', async () => {
  const report = await inspectCompany(w.as('u-kitano'), w.companyId)
  assert.deepEqual(report.plugins.find(p => p.id === 'sample-time-sheet')?.types?.work_entry.actions.fix_hours.who, ['member', 'role:job_lead', 'admin'])
  const text = renderInspect(report)
  assert.match(text, /動かし方 fix_hours: だれ member, role:job_lead, admin／どこから 本体の画面（AI も可）、プラグインの画面（人だけ）/)
  assert.match(text, /つなぎ先への操作はありません（ACB の中だけのプラグイン/)
})

test('見本データとプラグインの形が合わないときは、テスト会社を作る前に止まる', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'acb-kit-form-'))
  try {
    // A connector plugin whose sample names no practice connector.
    const { real: _real, ...noReal } = JSON.parse(readFileSync(SAMPLE_DATA, 'utf8'))
    writeFileSync(join(tmp, 'connector-without.sample.json'), JSON.stringify(noReal))
    await assert.rejects(startRealWorld({ pluginDir: SAMPLE_DIR, fixturePath: join(tmp, 'connector-without.sample.json') }), /見本データの real\.connector/)
    // An ACB-only plugin whose sample names one.
    cpSync(join(SAMPLE_DIR, '..', 'connectors'), join(tmp, 'connectors'), { recursive: true })
    // (Titles made distinct: with a connector the import finds records by title, and the fixture says so first.)
    const acbOnly = JSON.parse(readFileSync(DATA, 'utf8')) as { records: Array<{ id: string; title: string }> }
    const records = acbOnly.records.map(r => ({ ...r, title: `${r.title} ${r.id}` }))
    writeFileSync(join(tmp, 'acb-only-with.sample.json'), JSON.stringify({ ...acbOnly, records, real: { connector: 'connectors/sample-hub@0.1.0' } }))
    await assert.rejects(startRealWorld({ pluginDir: DIR, fixturePath: join(tmp, 'acb-only-with.sample.json') }), /real\.connector を消してください/)
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

test('作る時に入れられない欄（on_create: refuse）に見本の値があっても、テスト会社は始まり、入れていないと言う', { timeout: 180_000 }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'acb-kit-on-create-'))
  let marked: RealWorld | null = null
  try {
    const dir = join(tmp, 'sample-time-sheet@0.1.0')
    cpSync(DIR, dir, { recursive: true })
    const type = join(dir, 'types', 'work_entry.md')
    const text = readFileSync(type, 'utf8')
    const next = text.replace('label: 時間, kind: number, source: server', 'label: 時間, kind: number, source: server, on_create: refuse')
    assert.notEqual(next, text)
    writeFileSync(type, next)
    marked = await startRealWorld({ pluginDir: dir, fixturePath: DATA })
    const r = await marked.as('u-aoyama')('GET', `/api/companies/${marked.companyId}/records/item/${marked.recordIds['work_entry-000001']}`)
    assert.equal(r.data?.record.fields.hours ?? null, null)
    assert.ok(marked.notes.some(n => n.includes('work_entry-000001') && n.includes('hours')), marked.notes.join('\n'))
  } finally { await marked?.close(); rmSync(tmp, { recursive: true, force: true }) }
})
