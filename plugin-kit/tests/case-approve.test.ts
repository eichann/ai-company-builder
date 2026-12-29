/**
 * The step where a person approves the acceptance cases (`acb-kit cases approve`; design 12/23). Guards: an approval is
 * only added, of exactly the steps the person was shown (a case changed since is not approved, nor one approved
 * already), under a name; the page answers only on 127.0.0.1 with its key, once, only for cases it showed and only
 * approves those that passed the test company; the command never runs in CI.
 */
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { answerOf, pageHtml, serveApprovePage, stepLine, type ShownCase } from '../src/case-approve-page'
import { casesApproveCommand } from '../src/case-approve-command'
import { approveCases, keepNotes, withApproval } from '../src/real/case-approve'
import { caseFingerprint, parseCase } from '../src/real/cases'
import { checkCaseFolder } from '../src/real/case-folder'
import { readCases } from '../src/real/run-cases'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const STEPS = '  - { as: u-tamura, compute: discount_approval, input: { discount_rate: 16 }, expect: { answer: { needs_approval: true } } }\n'
const CASE = `name: 値引きが15%を超えたら承認\nkind: example\nsteps:\n${STEPS}`
const fp = (text: string) => { const p = parseCase('a.yaml', text); assert.ok(p.ok); return p.value.fingerprint }
const folder = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'acb-kit-approve-'))
  roots.push(dir)
  for (const [n, t] of Object.entries(files)) writeFileSync(join(dir, n), t)
  return dir
}

test('an approval is added at the end of the list (or a new list), earlier ones kept as written', () => {
  const one = withApproval(CASE, { by: '山田（FDE）', on: '2026-12-23', fingerprint: fp(CASE) })
  const p1 = parseCase('a.yaml', one)
  assert.ok(p1.ok)
  assert.equal(p1.value.approval, 'approved')
  const changed = one.replace('discount_rate: 16', 'discount_rate: 17')
  const two = withApproval(changed + '\n', { by: '佐藤（営業）', on: '2026-12-24', fingerprint: fp(changed) })
  const p2 = parseCase('a.yaml', two)
  assert.ok(p2.ok)
  assert.deepEqual(p2.value.approved.map(a => a.by), ['山田（FDE）', '佐藤（営業）'])
  assert.equal(p2.value.approval, 'approved')
})

test('a list written on one line (empty, or with earlier approvals) gets the new one too, the earlier kept', () => {
  const earlier = `  - { by: 山田（FDE）, on: 2026-12-22, fingerprint: "${fp(CASE)}" }`
  const changed = CASE.replace('16', '17')
  const dir = folder({ 'a.yaml': `${CASE}approved: []\n`, 'b.yaml': `${changed}approved: [{ by: 山田（FDE）, on: 2026-12-22, fingerprint: "${fp(CASE)}" }]\n` })
  const r = approveCases(dir, [{ file: 'a.yaml', fingerprint: fp(CASE) }, { file: 'b.yaml', fingerprint: fp(changed) }], '佐藤', '2026-12-23')
  assert.deepEqual(r.map(x => x.ok), [true, true], JSON.stringify(r))
  const b = parseCase('b.yaml', readFileSync(join(dir, 'b.yaml'), 'utf8'))
  assert.ok(b.ok)
  assert.deepEqual(b.value.approved.map(a => a.by), ['山田（FDE）', '佐藤'])
  assert.match(readFileSync(join(dir, 'b.yaml'), 'utf8'), new RegExp(earlier.replace(/[()[\]{}.*+?^$|\\]/g, '\\$&')))
})

test('only what the person saw is approved: a case changed since, or approved already, is left as it is', () => {
  const approvedText = withApproval(CASE, { by: '山田（FDE）', on: '2026-12-22', fingerprint: fp(CASE) })
  const dir = folder({ 'a.yaml': CASE, 'b.yaml': CASE, 'c.yaml': approvedText })
  const shownB = fp(CASE)
  writeFileSync(join(dir, 'b.yaml'), CASE.replace('16', '18')) // the AI changed it after the page was made
  const r = approveCases(dir, [{ file: 'a.yaml', fingerprint: fp(CASE) }, { file: 'b.yaml', fingerprint: shownB }, { file: 'c.yaml', fingerprint: fp(CASE) }, { file: '../x.yaml', fingerprint: fp(CASE) }], '山田（FDE）', '2026-12-23')
  assert.deepEqual(r.map(x => x.ok), [true, false, false, false])
  assert.match((r[1] as { why: string }).why, /見せた後で/)
  assert.match((r[2] as { why: string }).why, /もう認められています/)
  assert.equal(readFileSync(join(dir, 'b.yaml'), 'utf8'), CASE.replace('16', '18'))
  assert.equal(readFileSync(join(dir, 'c.yaml'), 'utf8'), approvedText)
  const a = parseCase('a.yaml', readFileSync(join(dir, 'a.yaml'), 'utf8'))
  assert.ok(a.ok && a.value.approval === 'approved' && a.value.approved[0].by === '山田（FDE）' && a.value.approved[0].on === '2026-12-23')
  // No name, or one that would break the line: nothing written.
  const d2 = folder({ 'a.yaml': CASE })
  assert.equal(approveCases(d2, [{ file: 'a.yaml', fingerprint: fp(CASE) }], ' ', '2026-12-23')[0].ok, false)
  assert.equal(approveCases(d2, [{ file: 'a.yaml', fingerprint: fp(CASE) }], 'a }, x: {', '2026-12-23')[0].ok, false)
  assert.equal(readFileSync(join(d2, 'a.yaml'), 'utf8'), CASE)
})

test('what was marked wrong is kept beside the cases for the AI, not in a case file', () => {
  const dir = folder({ 'a.yaml': CASE })
  const path = keepNotes(dir, '2026-12-23', '山田', [{ c: { file: 'a.yaml', name: '値引き' }, note: '16%ではなく15%から' }])!
  assert.equal(path, join(dir, '.notes', '2026-12-23.md'))
  assert.match(readFileSync(path, 'utf8'), /## a\.yaml: 値引き\n\n違う（山田）: 16%ではなく15%から/)
  assert.equal(keepNotes(dir, '2026-12-24', '山田', []), null)
})

const shown = (): ShownCase[] => {
  const a = parseCase('a.yaml', CASE); const b = parseCase('b.yaml', CASE.replace('16', '20'))
  assert.ok(a.ok && b.ok)
  return [{ c: a.value, pass: true, failure: null }, { c: b.value, pass: false, failure: '手順 1' }]
}

test('the page takes only cases it showed, approves only ones that passed, each once', () => {
  const s = shown()
  const ok = { file: 'a.yaml', fingerprint: s[0].c.fingerprint }
  assert.deepEqual(answerOf({ by: '山田', ok: [ok], wrong: [{ file: 'b.yaml', note: 'x' }] }, s), { by: '山田', ok: [ok], wrong: [{ file: 'b.yaml', note: 'x' }] })
  assert.equal(typeof answerOf({ by: '山田', ok: [{ file: 'b.yaml', fingerprint: s[1].c.fingerprint }], wrong: [] }, s), 'string', 'a failing case')
  assert.equal(typeof answerOf({ by: '山田', ok: [{ file: 'c.yaml', fingerprint: s[0].c.fingerprint }], wrong: [] }, s), 'string', 'not shown')
  assert.equal(typeof answerOf({ by: '山田', ok: [{ file: 'a.yaml', fingerprint: caseFingerprint([]) }], wrong: [] }, s), 'string', 'other steps')
  assert.equal(typeof answerOf({ by: '山田', ok: [ok], wrong: [{ file: 'a.yaml', note: '' }] }, s), 'string', 'twice')
})

function call(url: URL, method: string, body?: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port: url.port, path: url.pathname, method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, res => {
      let text = ''
      res.setEncoding('utf8').on('data', c => { text += c }).on('end', () => resolve({ status: res.statusCode ?? 0, text }))
    })
    r.on('error', reject)
    r.end(body)
  })
}

test('the page: only this machine, with its key, answered once; another site\'s page cannot post to it', async () => {
  const s = shown()
  const page = await serveApprovePage(s, '山田', () => null)
  const url = new URL(page.url)
  try {
    assert.equal((await call(url, 'GET')).status, 200)
    assert.match((await call(url, 'GET')).text, /この .* 件で進める|進める/)
    assert.equal((await call(new URL(`${url.origin}/${'0'.repeat(48)}`), 'GET')).status, 404, 'a wrong key')
    assert.equal((await call(url, 'GET', undefined, { host: `localhost:${url.port}` })).status, 404, 'another host name')
    const body = JSON.stringify({ by: '山田', ok: [{ file: 'a.yaml', fingerprint: s[0].c.fingerprint }], wrong: [] })
    assert.equal((await call(new URL(`${page.url}/answer`), 'POST', body, { origin: 'https://example.com' })).status, 404, 'another site')
    assert.equal((await call(new URL(`${page.url}/answer`), 'POST', body)).status, 200)
    const got = await page.opened
    assert.ok('answer' in got && got.answer.ok[0].file === 'a.yaml')
    assert.equal((await call(new URL(`${page.url}/answer`), 'POST', body).catch(() => ({ status: 0, text: '' }))).status === 200, false, 'a second answer')
  } finally { page.close() }
})

test('the page stops by itself, writing nothing', async () => {
  const page = await serveApprovePage(shown(), '山田', () => null, 0.0005)
  assert.deepEqual(await page.opened, { stopped: 'timeout' })
  page.close()
})

test('never in CI: a person approves at their own screen', async () => {
  const before = process.env.CI
  process.env.CI = 'true'
  const dir = folder({ 'a.yaml': CASE })
  try { assert.equal(await casesApproveCommand('x@0.1.0', dir, 'x.json', '0.1.0'), 2) } finally { if (before === undefined) delete process.env.CI; else process.env.CI = before }
  assert.equal(existsSync(join(dir, '.notes')), false)
})

const SAYS = '16%の値引きを頼んだ → 部長の承認が要ると出る'
const WITH_EXAMPLE = `name: 値引き\nkind: example\nexample:\n  says: ${SAYS}\n  story: { id: 値引きの決め方, version: 3 }\n  start: p.sample.json\nsteps:\n${STEPS}`
/** A plugin's folder: its cases, and the sample company (with the company's own mapping) beside them. */
function tied(text = WITH_EXAMPLE) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-tied-'))
  roots.push(root)
  const dir = join(root, 'acceptance')
  mkdirSync(dir)
  const put = (name: string, t: string) => writeFileSync(join(root, name), t)
  put('p.sample.json', JSON.stringify({ people: [], records: [{ id: 'deal-000001', fields: { amount: 1 } }], real: { mapping: 'm.yaml' } }))
  put('m.yaml', 'deal: {}\n')
  put('acceptance/a.yaml', text)
  const now = () => { const p = readCases(dir)[0].parsed; assert.ok(p.ok, JSON.stringify(p)); return p.value }
  return { dir, put, now, approve: () => approveCases(dir, [{ file: 'a.yaml', fingerprint: now().fingerprint }], '山田', '2026-12-29')[0] }
}

test('例のあるケースの承認は、手順・例の文・説明の版・見本の会社のどれかが変わると、認め直しになる', () => {
  const changes: Array<[string, (f: ReturnType<typeof tied>, text: string) => void]> = [
    ['steps', (f, t) => f.put('acceptance/a.yaml', t.replace('discount_rate: 16', 'discount_rate: 17'))],
    ['says', (f, t) => f.put('acceptance/a.yaml', t.replace('部長の', '課長の'))],
    ['story version', (f, t) => f.put('acceptance/a.yaml', t.replace('version: 3', 'version: 4'))],
    ['story', (f, t) => f.put('acceptance/a.yaml', t.replace('id: 値引きの決め方', 'id: ほかの説明'))],
    ['the example taken away', (f, t) => f.put('acceptance/a.yaml', t.replace(/example:\n(?: {2}.*\n)+/, ''))],
    ['a starting value', f => f.put('p.sample.json', JSON.stringify({ people: [], records: [{ id: 'deal-000001', fields: { amount: 2 } }], real: { mapping: 'm.yaml' } }))],
    ['the company\'s mapping', f => f.put('m.yaml', 'deal: { import: {} }\n')],
  ]
  for (const [what, change] of changes) {
    const f = tied()
    assert.deepEqual(f.approve(), { file: 'a.yaml', ok: true })
    assert.equal(f.now().approval, 'approved')
    change(f, readFileSync(join(f.dir, 'a.yaml'), 'utf8'))
    assert.equal(f.now().approval, 'changed', what)
    assert.equal(checkCaseFolder(f.dir, null).problems.length, 1, what)
    assert.equal(f.approve().ok, true, `${what}: approved again`)
    assert.equal(f.now().approval, 'approved', what)
  }
})

test('見本のファイルの改行と字下げだけなら認め直しにならず、並び順が変われば認め直し（どちらを先に読むかで値が変わりうる）', () => {
  const f = tied()
  f.approve()
  f.put('p.sample.json', JSON.stringify(JSON.parse(readFileSync(join(f.dir, '..', 'p.sample.json'), 'utf8')), null, 2))
  assert.equal(f.now().approval, 'approved')
  f.put('p.sample.json', JSON.stringify({ real: { mapping: 'm.yaml' }, records: [{ id: 'deal-000001', fields: { amount: 1 } }], people: [] }))
  assert.equal(f.now().approval, 'changed')
})

test('見せた後で見本が変わった例は認められず、見本を読めない例・確かめていない例は承認済みにならない', () => {
  const f = tied()
  const { fingerprint } = f.now()
  f.put('p.sample.json', '{"people":[],"records":[]}')
  assert.equal(approveCases(f.dir, [{ file: 'a.yaml', fingerprint }], '山田', '2026-12-29')[0].ok, false)
  assert.equal(readFileSync(join(f.dir, 'a.yaml'), 'utf8'), WITH_EXAMPLE)
  f.put('p.sample.json', 'not json')
  assert.equal(readCases(f.dir)[0].parsed.ok, false)
  // Nobody looked at the start: even an approval written of exactly that is not taken.
  const unread = parseCase('a.yaml', withApproval(WITH_EXAMPLE, { by: '山田', on: '2026-12-29', fingerprint: fp(WITH_EXAMPLE) }))
  assert.ok(unread.ok)
  assert.equal(unread.value.approval, 'changed')
})

test('例の書き方が足りない・余る・フォルダの外の見本を指すものは断る', () => {
  for (const [from, to] of [['  says: ' + SAYS + '\n', ''], ['version: 3', 'version: 0'], ['start: p.sample.json', 'start: ../p.sample.json'], ['version: 3', 'version: 3, more: x']] as const) {
    const p = parseCase('a.yaml', WITH_EXAMPLE.replace(from, to))
    assert.match(p.ok ? '' : p.problems.join(), /example は/, to)
  }
})

test('認めるページの手順は、空（null）と「null」という文字、数と数の文字を書き分ける', () => {
  assert.equal(stepLine({ a: null, b: 'null', c: 4, d: '4', e: '2026-12-01' }), '{ a: null, b: "null", c: 4, d: "4", e: 2026-12-01 }')
})

test('認めるページは、例の文と説明の版を、開いた手順と並べて出す', () => {
  const html = pageHtml([{ c: tied().now(), pass: true, failure: null }], '山田', 'n')
  assert.ok(html.includes(SAYS) && html.includes('値引きの決め方（第 3 版）') && html.includes('<details open>'))
})
