// The exception registry (exceptions.mjs, exceptions.json): what grows is found, what shrinks or moves passes,
// only the owner's label after the latest push lets growth through, and no list stays undeclared.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { APPROVAL_LABEL, REGISTRY, approvalStands, countAt, gitTree, grownBetween, literalOf } from './exceptions.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, REGISTRY), 'utf8'))

const tree = files => ({ read: f => files[f], grep: () => 0 })
const LIST = { id: 'a', how: 'literal', file: 't.ts', const: 'KNOWN' }
const reg = (lists = [LIST], notExceptions = []) => JSON.stringify({ lists, notExceptions })
const at = (text, lists, more = {}, notExceptions) => tree({ [REGISTRY]: reg(lists, notExceptions), 't.ts': text, ...more })
const known = (...names) => `const KNOWN = { ${names.map(n => `'${n}': 'why'`).join(', ')} }`
const grown = (base, head) => grownBetween(base, head, ROOT).map(g => `${g.id.split('（')[0]} ${g.before}→${g.after}`)

test('例外が1つ増えると分かる。減る・消える・一覧を移すは通る', () => {
  assert.deepEqual(grown(at(known('x')), at(known('x', 'y'))), ['a 1→2'])
  assert.deepEqual(grown(at(known('x', 'y')), at(known('x'))), [])
  assert.deepEqual(grown(at(known('x')), at('', [])), [])
  const moved = { ...LIST, file: 'u.ts' }
  assert.deepEqual(grown(at(known('x')), at('', [moved], { 'u.ts': known('x') })), [])
})

test('数え先を別の場所に向ける・一覧を対象から外す・新しい一覧を作る・「例外でない」に移す、でも通らない', () => {
  const decoy = { ...LIST, file: 'u.ts' }
  assert.deepEqual(grown(at(known('x')), at(known('x', 'y'), [decoy], { 'u.ts': known() })), ['a 1→2'])
  assert.deepEqual(grown(at(known('x')), at(known('x', 'y'), [])), ['a 1→2'])
  assert.deepEqual(grown(at(known('x')), at(known('x'), [])), ['a 1→1'])
  const second = { id: 'b', how: 'literal', file: 'u.ts', const: 'KNOWN' }
  assert.deepEqual(grown(at(known('x')), at(known('x'), [LIST, second], { 'u.ts': known('z') })), ['b 0→1'])
  assert.deepEqual(grown(at(known('x')), at(known('x'), [LIST], {}, [{ file: 'u.ts' }])), ['not-exception-declarations 0→1'])
  assert.throws(() => grownBetween(at(known('x')), tree({ 't.ts': known('x') }), ROOT), /cannot be removed/)
})

test('同じ基準の書き換えでは、種類ごとに数える。丸ごと外す行は別に数える', () => {
  const kv = { id: 'k', how: 'kv', file: 'b.txt' }
  const base = tree({ [REGISTRY]: reg([kv]), 'b.txt': '# c=9\nf.ts x=2 y=1\n' })
  assert.deepEqual(grown(base, tree({ [REGISTRY]: reg([kv]), 'b.txt': 'f.ts x=1 y=2\n' })), ['k:y 1→2'])
  const areas = registry.lists.find(l => l.id === 'service-area-allowances')
  const allowed = n => tree({ [REGISTRY]: reg([areas]), [areas.file]: `edge a→b +${n}  # 理由: +9 x\nentry a b#c  # 理由: x\n` })
  assert.deepEqual(grown(allowed(1), allowed(100)), ['service-area-allowances 2→101'])
  const whole = registry.lists.find(l => l.id === 'browser-middle-not-counted.whole-files')
  const count = text => countAt(tree({ [whole.file]: text }), whole)['']
  assert.equal(count('a.ts#one | why\n'), 0)
  assert.equal(count('a.ts | why\n'), 1)
})

test('書き出していない一覧は数えられないとして落ちる（広げる・後から足す・組み立てる）', () => {
  const read = text => () => literalOf(text, 'KNOWN', 't.ts', ROOT)
  assert.throws(read('const MORE = { b: 1 }\nconst KNOWN = { a: 1, ...MORE }'), /spreads/)
  assert.throws(read('const KNOWN = [...build()]'), /spreads/)
  assert.throws(read('const KNOWN = build()'), /cannot be counted/)
  assert.throws(read("const KNOWN = ['a']\nKNOWN.push('b')"), /added to/)
  assert.throws(read("const KNOWN = {}\nKNOWN['b'] = 'why'"), /added to/)
  assert.deepEqual(literalOf("const ONE = ['a', 'b']\nconst KNOWN: Record<string, string[]> = { f: ONE }", 'KNOWN', 't.ts', ROOT), { f: [1, 1] })
})

test('オーナーのラベルは、最後の push より後に付けた時だけ効く', () => {
  const labeled = (at, login = 'owner-login') => ({ event: 'labeled', label: { name: APPROVAL_LABEL }, actor: { login }, created_at: at })
  const runCreatedAt = '2026-12-31T10:00:00Z'
  const stands = (labels, events) => approvalStands({ labels, events, runCreatedAt, owner: 'owner-login' })
  assert.equal(stands([APPROVAL_LABEL], [labeled('2026-12-31T11:00:00Z')]), true)
  assert.equal(stands([APPROVAL_LABEL], [labeled('2026-12-31T09:00:00Z')]), false)
  assert.equal(stands([APPROVAL_LABEL], [labeled('2026-12-31T11:00:00Z'), labeled('2026-12-31T09:00:00Z')]), true)
  assert.equal(stands([], [labeled('2026-12-31T11:00:00Z')]), false)
  assert.equal(stands([APPROVAL_LABEL], []), false)
  assert.equal(stands([APPROVAL_LABEL], [labeled('2026-12-31T11:00:00Z', 'someone-else')]), false)
})

test('守りの試験と確かめた型は、ファイルごとに減ると落ちる（消す・名前を変える・一覧から外す・別のファイルで足す、でも）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-'))
  try {
    const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, stdio: 'pipe' })
    const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
    const [guards, types] = ['guard-tests', 'checked-types'].map(id => registry.kept.find(k => k.id === id))
    const file = 'server/tests/security/x.test.ts'
    const gate = 'shared/guardrails/gates/x.mjs'
    const one = "it('a', f)\n"
    git('init', '-q')
    write(REGISTRY, JSON.stringify({ lists: [], notExceptions: [], kept: [guards, types] }))
    write(file, one + "  test.each([1])('b', f)\n")
    write(gate, "types: ['A', 'B']\n")
    git('add', '.'); git('commit', '-qm', 'base')
    const fell = () => grownBetween(gitTree(dir, 'HEAD'), gitTree(dir), ROOT).map(g => `${g.id} ${g.before}→${g.after}`)
    assert.deepEqual(fell(), [])
    write(file, one)
    write('server/tests/security/y.test.ts', one + one)
    git('add', '.')
    assert.deepEqual(fell(), [`guard-tests:${file} 2→1`])
    write(REGISTRY, JSON.stringify({ lists: [], notExceptions: [] }))
    write(gate, "types: ['A']\n")
    fs.rmSync(path.join(dir, file))
    assert.deepEqual(fell(), [`guard-tests:${file} 2→0`, `checked-types:${gate} 2→1`])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('試験を止める書き方は、どれも数える', () => {
  const skips = registry.lists.find(l => l.id === 'test-skips')
  const found = new RegExp(skips.pattern)
  // Put together here so these lines are not counted as skips themselves.
  for (const [call, how] of [['it', 'skip'], ['describe', 'only'], ['test', 'todo'], ['it', 'skipIf'], ['test.describe', 'skip'], ['test', 'fixme'], ['t', 'skip']]) {
    assert.match(`${call}.${how}('x', f)`, found)
  }
  assert.match(`test('x', { ${'skip'}: true }, f)`, found)
  assert.match(`x${'it'}('x', f)`, found)
  assert.doesNotMatch("it('skips a file', f)", found)
})

test('実際の git で、例外を1行足した変更は CLI が落とし、基準が読めない時も落ちる', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exceptions-'))
  try {
    const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir, stdio: 'pipe' })
    const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
    git('init', '-q')
    write(REGISTRY, reg([{ id: 'g', how: 'grep', pattern: 'eslint-disable', paths: ['*.ts'] }, { id: 'l', how: 'lines', file: 'a.txt' }]))
    write('a.txt', 'one\n')
    write('x.ts', '// nothing\n')
    git('add', '.'); git('commit', '-qm', 'base')
    const judge = (ref = 'HEAD') => spawnSync('node', [path.join(ROOT, 'shared/guardrails/exceptions.mjs'), '--root', dir, '--base', ref], { encoding: 'utf8', env: { PATH: process.env.PATH } })
    assert.equal(judge().status, 0)
    write('x.ts', '// eslint-disable\n')
    assert.match(judge().stderr, /g: 0 → 1/)
    write('x.ts', '// nothing\n'); write('a.txt', 'one\ntwo\n')
    assert.equal(judge().status, 1)
    assert.notEqual(judge('no-such-ref').status, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('宣言した一覧は、どれも今の木で数えられる（名前を変えたら宣言も直す）', () => {
  const here = gitTree(ROOT)
  for (const entry of registry.lists) {
    if (entry.how === 'literal') assert.notEqual(literalOf(here.read(entry.file) ?? '', entry.const, entry.file, ROOT), undefined, `${entry.id}: ${entry.const} is not in ${entry.file}`)
    else if (entry.how !== 'grep') assert.notEqual(here.read(entry.file), undefined, `${entry.id}: ${entry.file} is gone`)
    countAt(here, entry, ROOT)
  }
})

/** Names an exception list is usually given, and the files one is usually kept in. A list named otherwise is not found. */
const LIST_NAME = /^\s*(?:export )?const ([A-Z0-9_]*(?:EXCEPTION|ALLOW|KNOWN|BASELINE|WAIVER|EXEMPT|UNSCOPED|REVIEWED|NOT_YET)[A-Z0-9_]*)\b[^=\n]*=\s*(?:\[|\{|new (?:Set|Map)\b|`|\d)/gm
const LIST_PLACE = /(^|\/)tests\/|\.test\.(ts|mjs)$|^shared\/guardrails\/|eslint\.config\.mjs$|^client\/scripts\/|^\.github\/scripts\//
const LIST_FILE = /(baseline|allowlist|allowances|waivers|not-counted|-found)\.(txt|json)$|\.known\.ts$/

test('例外らしい名前の一覧・ファイルは、すべて exceptions.json に宣言されている', () => {
  const declared = new Set([...registry.lists, ...registry.notExceptions].map(e => `${e.file}#${e.const ?? ''}`))
  const files = new Set([...registry.lists, ...registry.notExceptions].map(e => e.file))
  const missing = []
  for (const file of execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)) {
    // service-areas-baseline.json is measured structure held by its own check; what it may grow by is the allowances file.
    if (LIST_FILE.test(file) && !files.has(file) && file !== 'server/tests/unit/service-areas-baseline.json') missing.push(file)
    if (!LIST_PLACE.test(file) || !/\.(ts|tsx|mjs|js)$/.test(file) || file.startsWith('shared/guardrails/exceptions') || !fs.existsSync(path.join(ROOT, file))) continue
    for (const [, name] of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(LIST_NAME)) {
      if (!declared.has(`${file}#${name}`)) missing.push(`${file}#${name}`)
    }
  }
  assert.deepEqual(missing, [], '例外の一覧は shared/guardrails/exceptions.json の lists に足す（例外でなければ理由つきで notExceptions に）')
})

test('CI の Lint の仕事が、基準の版の数え役でこの点検を流す', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')
  const lint = ci.slice(ci.indexOf('\n  lint-changed:'))
  assert.match(lint, /git show "\$BASE:shared\/guardrails\/exceptions\.mjs"/)
  assert.match(lint, /node "\$judge" --root \. --base "\$BASE"/)
})

test('期限の前に分かる：切れる14日前から落ち、切れた後は --check の側が落とす', async () => {
  const { findExceptions, expiringWithin } = await import('./rule-map.mjs')
  const found = findExceptions({ 'server/tests/unit/service-areas-allowances.txt': 'edge a→b +1  # 理由: x 期限: 2027-03-31 承認: オーナー\n' }, new Set(), '2027-03-01')
  const soon = today => expiringWithin(found, today, 14).length
  assert.equal(soon('2027-03-16'), 0)
  assert.equal(soon('2027-03-17'), 1)
  assert.equal(soon('2027-03-31'), 1)
  assert.equal(soon('2027-04-01'), 0)
})
