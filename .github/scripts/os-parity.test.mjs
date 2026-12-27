import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { added, comparison, filesRunBy, pageOf, problemsOf, readList } from './os-parity.mjs'

const FILE = 'tests/a.test.ts'
const ran = (tests, more = {}) => [{ file: FILE, tests: Object.entries(tests).map(([name, status]) => ({ name, status })), ...more }]
const list = (names, kind = 'app') => readList(JSON.stringify(names.length ? { [FILE]: [{ kind, why: 'why', tests: names }] } : {}))
const RAN = new Set([FILE])
const problems = (results, listed, exists = true) => problemsOf(results, listed, () => exists, [FILE]).map(p => p.text)

test('what does not pass and is not listed is told: failed, skipped, or a file that broke', () => {
  assert.deepEqual(problems(ran({ x: 'passed' }), list([])), [])
  assert.match(problems(ran({ x: 'failed' }), list([])).join(), /not listed: .* > x$/)
  assert.match(problems(ran({ x: 'skipped' }), list([])).join(), /not listed: .* > x$/)
  assert.match(problems(ran({ x: 'passed' }, { broke: 'did not end' }), list([])).join(), /the file itself/)
  assert.deepEqual(problems(ran({ x: 'failed' }), list(['x'])), [])
})

test('a listed test that passes, or that no test is called, has to leave the list', () => {
  assert.match(problems(ran({ x: 'passed' }), list(['x'])).join(), /take it off the list/)
  assert.match(problems(ran({ y: 'passed' }), list(['x'])).join(), /no test has that name/)
  assert.match(problems(ran({ x: 'failed' }), list(['x']), false).join(), /is gone/)
})

test('a file with no result is told, not taken as fine', () => {
  assert.match(problems([], list([])).join(), /was not run/)
})

test('two tests of one name pass only together', () => {
  const twice = [{ file: FILE, tests: [{ name: 'x', status: 'failed' }, { name: 'x', status: 'passed' }] }]
  assert.match(problems(twice, list([])).join(), /not listed/)
})

test('the list grows only by what Windows cannot or need not have', () => {
  assert.deepEqual(added(list(['x']), list(['x']), RAN), [])
  assert.deepEqual(added(list(['x']), list([]), RAN), [])
  assert.deepEqual(added(list(['x']), list(['x', 'y']), RAN), [`${FILE} > y`])
  assert.deepEqual(added(list([]), list(['y'], 'not-needed'), RAN), [])
})

test('a file the version before never ran on Windows may bring its tests to the list, once', () => {
  assert.deepEqual(added(list([]), list(['x', 'y']), new Set(['tests/other.test.ts'])), [])
  // From the next change on it has been run.
  assert.deepEqual(added(list(['x', 'y']), list(['x', 'y', 'z']), RAN), [`${FILE} > z`])
})

test('a file that was run already brings none, be it one test, and be the file itself new to the list', () => {
  assert.deepEqual(added(list([]), list(['x']), RAN), [`${FILE} > x`])
  assert.deepEqual(added(list(['x']), list(['x', 'y']), new Set()), [`${FILE} > y`], 'listed before: it was run')
})

test('what a version ran is asked of its own GROUPS, over the files here now; one that cannot say is refused, not taken as none', async () => {
  const source = fs.readFileSync(new URL('./os-parity.mjs', import.meta.url), 'utf-8')
  const whole = await filesRunBy(source)
  assert.ok(whole.has('tests/real-windows.test.ts') && whole.has('tests/doc-frame-electron.test.ts'))
  const narrower = await filesRunBy(source.replace(/^  window: .*$/m, ''))
  assert.ok(narrower.has('tests/real-windows.test.ts') && !narrower.has('tests/doc-frame-electron.test.ts'))
  await assert.rejects(filesRunBy(source.replace('const GROUPS', 'const OTHERS')))
  await assert.rejects(filesRunBy('const GROUPS = {}'), /runs no file/)
})

test('a count stands for tests not named: exactly that many do not pass, and it only goes down', () => {
  const counted = count => readList(JSON.stringify({ [FILE]: [{ kind: 'app', why: 'why', count }] }))
  assert.deepEqual(problems(ran({ x: 'failed', y: 'passed' }), counted(1)), [])
  assert.match(problems(ran({ x: 'failed', y: 'failed' }), counted(1)).join(), /2 tests .* the list says 1/)
  assert.match(problems(ran({ x: 'passed', y: 'passed' }), counted(1)).join(), /0 tests .* the list says 1/)
  assert.deepEqual(added(counted(2), counted(1), RAN), [])
  assert.equal(added(counted(1), counted(2), RAN).length, 1)
  assert.equal(added(readList('{}'), counted(1), RAN).length, 1)
})

test('the number: of what passes on the Mac, what passes on Windows; a skip, or a file never run, is not a pass', () => {
  const mac = ran({ a: 'passed', b: 'passed', c: 'passed', d: 'skipped', e: 'failed' })
  assert.deepEqual(comparison(mac, ran({ a: 'passed', b: 'skipped', d: 'passed', e: 'passed' })), { total: 3, same: 1 })
  assert.deepEqual(comparison(mac, []), { total: 3, same: 0 })
})

test('the names of the new failures come first, in the errors and on the page: before files that did not run, before the list', () => {
  const listed = list(['old', 'fixed'])
  const found = problemsOf(ran({ old: 'failed', fixed: 'passed', 'a `new` one\n~~~~ <b>': 'failed' }), listed, () => true, ['tests/never.test.ts', FILE])
  assert.deepEqual(found.map(p => p.kind), ['new', 'not-run', 'list'])
  const page = pageOf(found, listed)
  const at = text => { const i = page.indexOf(text); assert.notEqual(i, -1, text); return i }
  assert.match(page.split('\n')[0], /一覧に無い試験：1 件/)
  // As it is, on one line: a name neither ends the block nor becomes part of the page.
  assert.ok(at('  - a `new` one ~~~~ <b>') < at('tests/never.test.ts'))
  assert.ok(at('tests/never.test.ts') < at('> fixed'))
  assert.equal(page.includes('> old'), false)
  assert.match(page, /まだ通らない試験：2 本/)
  assert.match(pageOf([], listed), /^## .*ありません\n/)
})

test('more failures than a count says are new, fewer are not', () => {
  const counted = readList(JSON.stringify({ [FILE]: [{ kind: 'test', why: 'why', count: 1 }] }))
  const kinds = tests => problemsOf(ran(tests), counted, () => true, [FILE]).map(p => p.kind)
  assert.deepEqual(kinds({ x: 'failed', y: 'failed' }), ['new'])
  assert.deepEqual(kinds({ x: 'passed' }), ['list'])
})

test('a file that broke is never one of the tests a count or a name allows', () => {
  const counted = readList(JSON.stringify({ [FILE]: [{ kind: 'test', why: 'why', count: 1 }] }))
  assert.match(problems(ran({}, { broke: 'ended with 1' }), counted).join(), /the file itself\) ended with 1/)
  assert.match(problems(ran({ x: 'failed' }, { broke: 'ended with 1' }), counted).join(), /the file itself\) ended with 1/)
  assert.match(problems(ran({}, { broke: 'ended with 1' }), list(['(the file itself)'])).join(), /does not pass on Windows/)
})
