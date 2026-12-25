/**
 * `acb-kit upgrade-test` (src/real/upgrade.ts, src/upgrade-compare.ts): what a new version takes from the people using
 * the old one is named, from the packages alone and on a test company moved to the new version and back.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, test } from 'node:test'
import { checkFolder } from '../src/checker'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { parseTypeFile } from '../../shared/core/record-types'
import { compareVersions } from '../src/upgrade-compare'
import { parseCase, type AcceptanceCase } from '../src/real/cases'
import { readCases } from '../src/real/run-cases'
import { changes, factsOf, type Mark } from '../src/real/company-use'
import { upgradeTest, type UpgradeOptions } from '../src/real/upgrade'
import { startRealWorld } from '../src/real/world'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOURS_ROOT = join(KIT, 'sample-acb-only')
const HOURS_DIR = join(HOURS_ROOT, 'sample-time-sheet@0.1.0')
const HOURS_DATA = join(HOURS_ROOT, 'sample-time-sheet.sample.json')

const made: string[] = []
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })

/** A 0.2.0 made from a sample's 0.1.0 with these replacements (file → [from, to][]), each of which must match. */
function nextVersion(dir: string, edits: Record<string, Array<[string, string]>>): string {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-upgrade-'))
  made.push(root)
  const to = join(root, dir.split('/').pop()!.replace('@0.1.0', '@0.2.0'))
  cpSync(dir, to, { recursive: true })
  for (const [file, pairs] of Object.entries({ ...edits, 'plugin.yaml': [['version: 0.1.0', 'version: 0.2.0'] as [string, string], ...(edits['plugin.yaml'] ?? [])] })) {
    let text = readFileSync(join(to, file), 'utf8')
    for (const [a, b] of pairs) {
      assert.ok(text.includes(a), `${file} has "${a}"`)
      text = text.replace(a, b)
    }
    writeFileSync(join(to, file), text)
  }
  return to
}
const V2: [string, string] = ['version: 1', 'version: 2']
const packageOf = (dir: string) => {
  const c = checkFolder(dir)
  assert.ok(c.manifest, JSON.stringify(c.findings))
  return { manifest: c.manifest, types: c.types }
}
const compareDeal = (...edits: Array<[string, string]>) => compareVersions(packageOf(SAMPLE_DIR), packageOf(nextVersion(SAMPLE_DIR, { 'types/deal.md': [V2, ...edits] })))
const casesOf = (dir: string, files: string[]): AcceptanceCase[] => readCases(dir).filter(r => files.includes(r.file)).map(r => {
  if (!r.parsed.ok) throw new Error(r.parsed.problems.join(' / '))
  return r.parsed.value
})

const LOSE = 'lose:                 { label: 失注にする, from: [open], to: lost, who: [assignee, role:sales_manager], note: required, via: [screen, plugin] }'
const SET_CONFIDENCE = '  set_confidence:       { label: 確度を変える, from: [open], who: [assignee], args: { confidence: choice }, via: [screen, plugin] }\n'
const REASON_FIELD: [string, string] = ['  purpose:', '  lost_reason: { label: 失注の理由, kind: text, source: server }\n  purpose:']

test('新しい版で操作を消した・引数を消した・足した・メモを必須にした時は、どの操作かを名指しで落とす', () => {
  assert.deepEqual(compareDeal(REASON_FIELD).breaking, [], 'a new optional field breaks nothing')
  assert.match(compareDeal([SET_CONFIDENCE, '']).breaking.join('\n'), /型「deal」: 操作「set_confidence」を消す/)
  assert.match(compareDeal(['who: [assignee, ai], args: { next_step: text }', 'who: [assignee, ai], links: [customer]']).breaking.join('\n'), /型「deal」の操作「set_next」: 引数「next_step」を消しています/)
  const linking = nextVersion(SAMPLE_DIR, { 'types/deal.md': [[SET_CONFIDENCE, SET_CONFIDENCE.replace('via:', 'links: [customer], via:')]] })
  assert.match(compareVersions(packageOf(linking), packageOf(SAMPLE_DIR)).breaking.join('\n'), /型「deal」の操作「set_confidence」: 決められるつながりから「customer」を消しています/)
  assert.match(compareDeal(REASON_FIELD, [LOSE, LOSE.replace('note: required', 'note: required, args: { lost_reason: text }')]).breaking.join('\n'), /型「deal」の操作「lose」: 必須の引数「lost_reason」を足しています/)
  assert.match(compareDeal(['decision: true, via: [screen, plugin] }\n  lose', 'decision: true, note: required, via: [screen, plugin] }\n  lose']).breaking.join('\n'), /型「deal」の操作「win」: メモ（note）を必須に/)
})

test('省いてよい引数を足す・そのまま・省いてよくするのは止めず、省けなくするのと、渡さない呼び方が断られるのは止める', () => {
  const at = (version: number, args: string, to = 'to: lost, ') => packageOf(nextVersion(SAMPLE_DIR, { 'types/deal.md': [
    ['version: 1', `version: ${version}`], REASON_FIELD, [LOSE, LOSE.replace('to: lost, ', to).replace('note: required', `note: required${args}`)],
  ] }))
  const [required, may] = [', args: { lost_reason: text }', ', args: { lost_reason: text }, optional: [lost_reason]']
  assert.deepEqual(compareVersions(at(2, ''), at(3, may)).breaking, [])
  assert.deepEqual(compareVersions(at(2, may), at(3, may)).breaking, [])
  assert.deepEqual(compareVersions(at(2, required), at(3, may)).breaking, [])
  assert.match(compareVersions(at(2, may), at(3, required)).breaking.join('\n'), /省いてよい引数「lost_reason」を必須に/)
  // It no longer moves the record, and nothing it still does must be given.
  assert.match(compareVersions(at(2, may), at(3, may, '')).breaking.join('\n'), /「lose」: 引数を渡さない呼び方が断られるようになります/)
  assert.deepEqual(compareVersions(at(2, may, ''), at(3, may, '')).breaking, [])
})

test('型の版の番号を上げ忘れた変更と、消したつなぎ先への操作も落とす', () => {
  const kept = nextVersion(SAMPLE_DIR, { 'types/deal.md': [REASON_FIELD] })
  assert.match(compareVersions(packageOf(SAMPLE_DIR), packageOf(kept)).breaking.join('\n'), /型「deal」: 定義を変えたときは version を上げて/)
  const gone = nextVersion(SAMPLE_DIR, { 'plugin.yaml': [['  refresh_deal:\n    who: [viewer, ai]\n', '']] })
  assert.match(compareVersions(packageOf(SAMPLE_DIR), packageOf(gone)).breaking.join('\n'), /つなぎ先への操作「refresh_deal」がなくなっています/)
})

test('できる人・始められる状態がせまくなる変更は、落とさずに「わざとか確かめる」と言う', () => {
  const c = compareDeal(['from: [won, lost], to: open', 'from: [lost], to: open'], ['who: [assignee, ai], args: { next_step: text }', 'who: [ai], args: { next_step: text }'])
  assert.deepEqual(c.breaking, [])
  assert.match(c.notes.join('\n'), /「set_next」: できる人から assignee が外れます/)
  assert.match(c.notes.join('\n'), /「reopen」: 始められる状態から won が外れます/)
})

const AI_DRAFT = (from: string) => `  draft_plan: { label: 次の一手の案を出す, ${from}who: [ai], args: { next_step: text }, via: [run] }\n`
const aiTurnNotes = (notes: string[]) => notes.filter(n => n.includes('AI の番'))

test('新しい版で消えた・ゆるんだ決まりは「守りが弱くなる」と言い、足す決まりは「合っていない今の記録」を先に数える', async () => {
  const rule = (need: string): [string, string] => ['actions:\n', `rules:\n  high_first: { when: { confidence: b }, need: ${need}, say: 見本 }\nactions:\n`]
  const at = (...edits: Array<[string, string]>) => packageOf(nextVersion(SAMPLE_DIR, { 'types/deal.md': edits }))
  const both = '{ next_step: { filled: true }, close_date: { filled: true } }'
  const notes = (a: ReturnType<typeof packageOf>, b: ReturnType<typeof packageOf>) => compareVersions(a, b).notes.filter(n => n.includes('決まり')).join('\n')
  assert.match(notes(at(rule(both)), at(V2)), /型「deal」の決まり「high_first」がなくなり、守りが弱くなります/)
  assert.match(notes(at(rule(both)), at(V2, rule('{ next_step: { filled: true } }'))), /「high_first」が変わり、守りが弱くなることがあります/)
  assert.equal(notes(at(rule('{ next_step: { filled: true } }')), at(V2, rule(both))), '')

  // The count is said from the packages alone, before any server starts: an upgrade that stops there still says it.
  const said: string[] = []
  const afterDir = nextVersion(SAMPLE_DIR, { 'types/deal.md': [V2, rule(both), ['  ' + LOSE + '\n', '']] })
  assert.equal(await upgradeTest({ beforeDir: SAMPLE_DIR, afterDir, fixturePath: SAMPLE_DATA, cases: [], say: (_m, t) => said.push(t) }), false)
  assert.match(said.join('\n'), /合っていない今の記録 1件（見本の会社で）[\s\S]*deal-000001[\s\S]*受注予定日/)
})

test('人の番だった状態が新しい版で「AI の番」になる時は、型・状態・その操作の名前を言う（落とさない）', () => {
  const c = compareDeal([SET_CONFIDENCE, SET_CONFIDENCE + AI_DRAFT('from: [open], ')])
  assert.deepEqual(c.breaking, [])
  assert.equal(aiTurnNotes(c.notes).length, 1, c.notes.join('\n'))
  assert.match(c.notes.join('\n'), /型「deal」の状態「open（進めている）」が、新しく「AI の番」になります（AI だけの操作 draft_plan が/)
  // From any state: every state a person was working in, not the final ones nor the one that was the AI's already.
  assert.equal(aiTurnNotes(compareDeal([SET_CONFIDENCE, SET_CONFIDENCE + AI_DRAFT('')]).notes).length, 1)
  // An action that was for a person too, now the AI's alone.
  assert.match(aiTurnNotes(compareDeal(['who: [assignee, ai], args: { next_step: text }', 'who: [ai], args: { next_step: text }']).notes).join(), /set_next/)
})

test('「あなたの番」から消えると言うのは、そこに出る型（work）だけ', () => {
  const before = packageOf(SAMPLE_DIR)
  const after = packageOf(nextVersion(SAMPLE_DIR, { 'types/deal.md': [V2, [SET_CONFIDENCE, SET_CONFIDENCE + AI_DRAFT('from: [open], ')]] }))
  const asWork = (p: typeof before) => ({ ...p, types: { ...p.types, deal: { ...p.types.deal, implements: ['bundle', 'work'] } } })
  assert.doesNotMatch(aiTurnNotes(compareVersions(before, after).notes).join(), /あなたの番/)
  assert.match(aiTurnNotes(compareVersions(asWork(before), asWork(after)).notes).join(), /「あなたの番」に出ている記録は、入れ替えた時にそこから消えます/)
})

test('前から AI の番の状態・人もできる操作・新しく足した状態なら、「AI の番になる」とは言わない', () => {
  assert.deepEqual(aiTurnNotes(compareDeal([SET_CONFIDENCE, SET_CONFIDENCE + AI_DRAFT('from: [after_meeting], ')]).notes), [])
  assert.deepEqual(aiTurnNotes(compareDeal([SET_CONFIDENCE, SET_CONFIDENCE + AI_DRAFT('from: [open], ').replace('[ai]', '[assignee, ai]')]).notes), [])
  assert.deepEqual(aiTurnNotes(compareDeal(['states: [open,', 'states: [open, planning,'], [SET_CONFIDENCE, SET_CONFIDENCE + AI_DRAFT('from: [planning], ')]).notes), [])
})

async function run(o: Omit<UpgradeOptions, 'say'>) {
  const lines: Array<{ mark: Mark; text: string }> = []
  const good = await upgradeTest({ ...o, say: (mark, text) => lines.push({ mark, text }) })
  return { good, bad: lines.filter(l => l.mark === 'bad').map(l => l.text), all: lines.map(l => l.text).join('\n') }
}

test('壊す変更は、テスト会社を作る前に止まる', async () => {
  // No such fixture: starting a company would throw.
  const r = await run({ beforeDir: SAMPLE_DIR, afterDir: nextVersion(SAMPLE_DIR, { 'types/deal.md': [V2, [SET_CONFIDENCE, '']] }), fixturePath: '/nowhere.json', cases: [] })
  assert.equal(r.good, false)
  assert.match(r.bad.join('\n'), /set_confidence/)
  await assert.rejects(run({ beforeDir: SAMPLE_DIR, afterDir: SAMPLE_DIR, fixturePath: SAMPLE_DATA, cases: [] }), /大きい番号/)
})

test('欄と操作を足しただけの版は、入れ替えても戻しても無事で、承認待ちのやり直しの数を先に言う', { timeout: 600_000 }, async () => {
  const afterDir = nextVersion(SAMPLE_DIR, { 'types/deal.md': [V2, REASON_FIELD, [LOSE, `${LOSE}\n  lose_with_reason: { label: 理由を選んで失注にする, from: [open], to: lost, who: [assignee], args: { lost_reason: text }, via: [screen, plugin] }`]] })
  const own = (file: string, action: string) => {
    const c = parseCase(file, `name: ${file}\nkind: example\nsteps:\n  - { as: u-tamura, act: ${action}, record: deal-000001, args: { lost_reason: 予算 }, expect: { status: 200 } }\n`)
    if (!c.ok) throw new Error(c.problems.join(' / '))
    return c.value
  }
  const cases = [...casesOf(join(SAMPLE_DIR, '..', 'acceptance'), ['m2-4-approver-must-hold-the-role.yaml']), own('new-way.yaml', 'lose_with_reason'), own('broken.yaml', 'no_such_action')]
  const r = await run({ beforeDir: SAMPLE_DIR, afterDir, fixturePath: SAMPLE_DATA, cases })
  // The new version's own way is kept when the company goes back; a case that holds on neither version is not passed over.
  assert.match(r.all, /new-way\.yaml を 0\.2\.0 で行ったあとの記録が、戻しても変わらない/)
  assert.deepEqual(r.bad.length, 1, r.bad.join('\n'))
  assert.match(r.bad[0], /^broken\.yaml .*\n.*0\.2\.0 でも通らないケース/)
  assert.equal(r.good, false)
  // Said before the change, then checked after it.
  const said = r.all.indexOf('承認待ち 1 件'), changed = r.all.indexOf('新しい版（0.2.0）にする')
  assert.ok(said > 0 && said < changed, r.all)
  assert.match(r.all, /前からの承認待ち 1 件は、承認しても外に出ずお願いし直しになる/)
})

test('前はできた人ができなくなる版は、通らなくなったケースを名指しで落とす', { timeout: 600_000 }, async () => {
  const afterDir = nextVersion(HOURS_DIR, { 'types/work_entry.md': [V2, ['who: [member, role:job_lead, admin]', 'who: [member]']] })
  const cases = readCases(join(HOURS_ROOT, 'acceptance')).flatMap(c => (c.parsed.ok && c.parsed.value.steps.some(s => s.action === 'act' && s.raw.act === 'fix_hours') ? [c.parsed.value] : []))
  assert.equal(cases.length, 1)
  const r = await run({ beforeDir: HOURS_DIR, afterDir, fixturePath: HOURS_DATA, cases })
  assert.equal(r.good, false)
  // After the change, and after going back too: the type stays the new one.
  assert.match(r.bad.join('\n'), new RegExp(`が 0\\.2\\.0 でも通る\\n.*${cases[0].file} 手順 3`))
  assert.match(r.bad.join('\n'), new RegExp(`戻したあとの 0\\.1\\.0 でも通る\\n.*${cases[0].file} 手順 3`))
})

test('比べる中身は、記録の欄・見られる人・役割の人が1つでも変わると名前で言う', { timeout: 180_000 }, async () => {
  const w = await startRealWorld({ pluginDir: HOURS_DIR, fixturePath: HOURS_DATA })
  try {
    const facts = () => factsOf(w, ['job', 'work_entry'], ['job_lead'])
    const start = await facts()
    assert.deepEqual(changes(start, await facts()), [])
    const api = `/api/companies/${w.companyId}`
    const id = w.recordIds['work_entry-000001']
    const now = (await w.as('u-aoyama')('GET', `${api}/records/item/${id}`)).data.record
    assert.equal((await w.as('u-aoyama')('POST', `${api}/records/item/${id}/actions/fix_hours`, { expectedVersion: now.version, args: { hours: 7 } })).status, 200)
    assert.match(changes(start, await facts()).join('\n'), /work_entry-000001 の欄「hours」: .* → 7/)
    assert.equal((await w.as('kit-owner')('PUT', `${api}/plugins/${w.pluginId}/roles/job_lead`, { userIds: [w.userIds['u-aoyama']] })).status, 200)
    const revision = (await w.as('kit-owner')('GET', `${api}/plugins/${w.pluginId}/audience`)).data.revision
    assert.equal((await w.as('kit-owner')('PUT', `${api}/plugins/${w.pluginId}/audience`, { subjects: [{ type: 'user', id: w.userIds['u-aoyama'] }], revision })).status, 200)
    const said = changes(start, await facts()).join('\n')
    assert.match(said, /役割「job_lead」の人/)
    assert.match(said, /u-kitano に見える job: .* → \[\]/)
  } finally { await w.close() }
})

test('作れる人を絞る・同じ物は1つだけを足す版は、止めずに「わざとか」を言う', () => {
  const create = (who: string): [string, string] => ['actions:\n', `create_who: ${who}\nactions:\n`]
  const unique = (fields: string): [string, string] => ['actions:\n', `unique:\n  one_purpose: { fields: ${fields} }\nactions:\n`]
  const at = (...edits: Array<[string, string]>) => packageOf(nextVersion(SAMPLE_DIR, { 'types/deal.md': edits }))
  const said = (a: ReturnType<typeof packageOf>, b: ReturnType<typeof packageOf>) => {
    const c = compareVersions(a, b)
    assert.deepEqual(c.breaking, [])
    return c.notes.filter(n => n.includes('作れる人') || n.includes('1つだけ')).join('\n')
  }
  assert.match(said(packageOf(SAMPLE_DIR), at(V2, create('[admin, ai]'))), /作れる人を admin、ai だけにします/)
  assert.match(said(at(create('[admin, ai]')), at(V2, create('[admin]'))), /作れる人から ai が外れます/)
  assert.equal(said(at(create('[admin]')), at(V2, create('[admin, ai]'))), '')
  assert.match(said(packageOf(SAMPLE_DIR), at(V2, unique('[purpose, next_step]'))), /「purpose×next_step」が同じ記録は1つだけ（one_purpose）になります/)
  assert.equal(said(at(unique('[purpose, next_step]')), at(V2, unique('[purpose, next_step]'))), '')
  assert.match(said(at(unique('[purpose]')), at(V2, unique('[purpose, next_step]'))), /に変わります/)
})

test('待ち（waits）を足す・変える・なくす版は、止めずに、いま待っている記録がどうなるかを言う', () => {
  const type = (waits: string) => {
    const r = parseTypeFile('loan', `---\nlabel: 貸し出し\nversion: 1\nstorage: server\nfields:\n  keeper: { label: 係, kind: person }\nstates: [lent, returned]\nstate_labels: { lent: 貸し出し中 }\nfinal: [returned]\n${waits}---\n`, { rules: true })
    if (!r.ok) throw new Error(r.errors.join('\n'))
    return r.definition
  }
  const wait = (days: number) => `waits:\n  not_back: { state: lent, after: { business_days: ${days} }, notify: [keeper], say: 戻るのを待っています }\n`
  const base = packageOf(SAMPLE_DIR)
  const said = (a: string, b: string) => {
    const c = compareVersions({ ...base, types: { loan: type(a) } }, { ...base, types: { loan: { ...type(b), version: 2 } } })
    assert.deepEqual(c.breaking, [])
    return c.notes.filter(n => n.includes('待ち')).join('\n')
  }
  assert.match(said('', wait(2)), /「not_back」が増えます。いまその状態の記録も数えます。入れた時点でもう時間が過ぎている物は、1件ずつでなく/)
  assert.match(said(wait(2), wait(3)), /「not_back」が変わります/)
  assert.match(said(wait(2), ''), /「not_back」がなくなります。いま待っている記録も、時間がたっても知らせません/)
  assert.equal(said(wait(2), wait(2)), '')
})
