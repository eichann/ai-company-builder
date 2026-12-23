/**
 * `acb-kit core-test` (src/real/core-test.ts): a core that breaks a plugin people use is not released.
 *
 * The runs on a company start the core several times each, so they are not part of the ordinary test run (the
 * command itself is run by hand before a release too). After changing core-test.ts:
 *
 *   ACB_KIT_CORE_TEST=1 npx tsx --test tests/core-test.test.ts
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { checkFolder } from '../src/checker'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { parseCase, type AcceptanceCase } from '../src/real/cases'
import { coreTest, takeovers } from '../src/real/core-test'
import { CORE } from '../src/real/processes'

test('AI の手順を引き取れるのは、本体の画面から人が、引数なしで、その状態の外へ動かせる操作だけ', () => {
  const deal = checkFolder(SAMPLE_DIR).types.deal
  // finish_after_meeting is the AI's; take_back is the assignee's.
  assert.deepEqual(takeovers(deal, 'after_meeting'), ['take_back'])
  assert.deepEqual(takeovers({ ...deal, actions: { ...deal.actions, take_back: { ...deal.actions.take_back, via: ['plugin'] } } }, 'after_meeting'), [])
})

const heavy = process.env.ACB_KIT_CORE_TEST ? false : 'ACB_KIT_CORE_TEST=1 で動かす（本体を何度も起動するため）'
const made: string[] = []
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })

/** This core with one line of its server changed: everything but server/src is this checkout's own (links). */
function brokenCore(file: string, from: string, to: string): string {
  const core = mkdtempSync(join(tmpdir(), 'acb-kit-core-'))
  made.push(core)
  const linkAll = (rel: string, except: string) => {
    mkdirSync(join(core, rel), { recursive: true })
    for (const name of readdirSync(join(CORE, rel))) if (name !== except && name !== '.git') symlinkSync(join(CORE, rel, name), join(core, rel, name))
  }
  linkAll('', 'server')
  linkAll('server', 'src')
  cpSync(join(CORE, 'server', 'src'), join(core, 'server', 'src'), { recursive: true })
  const path = join(core, 'server', 'src', file)
  const text = readFileSync(path, 'utf8')
  assert.equal(text.split(from).length, 2, `${file} has "${from}" once`)
  writeFileSync(path, text.replace(from, to))
  return core
}

const CASES: AcceptanceCase[] = ([
  ['screen.yaml', '- { as: u-tamura, screen: { op: records.query, args: { type: deal } }, expect: { status: 200, total: 3 } }'],
  ['next.yaml', '- { as: u-tamura, act: set_next, record: deal-000001, args: { next_step: 電話する }, expect: { status: 200 } }'],
  ['amount.yaml', '- { as: u-tamura, operation: update_deal, record: deal-000001, fields: { amount: 1500000 }, expect: { status: 202 } }'],
  // Its `input` is newer than app 0.8.10: not run (nor failed) the way it was sent then.
  ['input.yaml', '- { as: u-tamura, operation: update_deal, record: deal-000001, fields: { next_step: 電話する }, input: {}, expect: { status: 200 } }'],
] as const).map(([file, step]) => {
  const c = parseCase(file, `name: ${file}\nkind: example\nsteps:\n  ${step}\n`)
  if (!c.ok) throw new Error(c.problems.join(' / '))
  return c.value
})

/** The commit app 0.8.10 was built from (needs the repository's history). */
const APP_0_8_10 = '96546264c'

async function run(afterCore: string, apps: string[] = []) {
  const bad: string[] = []
  const notes: string[] = []
  const good = await coreTest({ pluginDir: SAMPLE_DIR, fixturePath: SAMPLE_DATA, cases: CASES, beforeCore: CORE, afterCore, apps, say: (mark, text) => { if (mark === 'bad') bad.push(text); if (mark === 'note') notes.push(text) } })
  assert.equal(good, bad.length === 0)
  // Work was under way when the core changed, else its checks say nothing.
  assert.match(notes.join('\n'), /承認待ち 1 件、始めた AI の手順 1 件/)
  return bad.join('\n')
}

test('変わっていない本体では、途中の承認待ちと AI の手順も続き、1つも落ちない', { skip: heavy, timeout: 300_000 }, async () => {
  assert.equal(await run(CORE), '')
})

test('画面の操作を1つ消した本体は、その操作を使うケースで落ちる', { skip: heavy, timeout: 300_000 }, async () => {
  const bad = await run(brokenCore('services/operations/registry.ts', '= [recordsQuery, ', '= ['), [APP_0_8_10])
  assert.match(bad, /前からのやり方.*\n.*screen\.yaml 手順 1/)
  assert.match(bad, /アプリ 96546264c の時のキットの送り方で.*\n.*screen\.yaml 手順 1/)
  assert.doesNotMatch(bad, /input\.yaml|next\.yaml/)
})

test('記録の操作に必須の引数を足した本体は、前からの操作と、AI からの引き取りで落ちる', { skip: heavy, timeout: 300_000 }, async () => {
  const bad = await run(brokenCore('routes/records.ts', '  return answer(c, await recordEngine.act(', "  if (!body.reasonCode) return c.json({ error: 'reasonCode is required', code: 'ARG_REQUIRED' }, 400)\n  return answer(c, await recordEngine.act("))
  assert.match(bad, /next\.yaml 手順 1/)
  assert.match(bad, /「after_meeting」を、人が引き取れません.*take_back: HTTP 400 ARG_REQUIRED/)
})

test('前からの承認待ちを承認できなくする本体は、承認待ちで落ちる', { skip: heavy, timeout: 300_000 }, async () => {
  const bad = await run(brokenCore('services/plugins/plugin-operation-approvals.ts', 'plugin.fingerprint !== payload.plugin.fingerprint', 'true'))
  assert.match(bad, /前からの承認待ち 1 件.*\n.*update_deal（deal-000001）: 承認できません（HTTP 409 APPROVAL_STALE）/)
})

test('起動した時に承認を待たずに外へ書く本体と、役割の人が消える本体は、入れ替えの所で落ちる', { skip: heavy, timeout: 300_000 }, async () => {
  const early = await run(brokenCore('index.ts', "import './env'\n", "import './env'\nawait fetch(`${process.env.ACB_FAKE_HUBSPOT_URL}/crm/objects/2026-03/deals`, { method: 'POST' })\n"))
  assert.match(early, /入れ替えただけでは、外に何も書かない.*\n.*外への書き込みが出ました/)
  const fewer = await run(brokenCore('routes/plugins.ts', 'pluginRoles.roles(member, c.req.param(\'pluginId\'))', "{ ok: true, value: { roles: [] } } as never"))
  assert.match(fewer, /変わらない.*\n.*役割/)
})

test('起動しない本体は、起動の所で落ちる', { skip: heavy, timeout: 300_000 }, async () => {
  assert.match(await run(brokenCore('index.ts', "import './env'\n", "import './env'\nthrow new Error('broken at start')\n")), /候補の本体が起動し.*\n.*止まりました/)
})
