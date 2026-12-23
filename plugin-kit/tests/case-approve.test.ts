/**
 * The step where a person approves the acceptance cases (`acb-kit cases approve`; design 12/23). Guards: an approval is
 * only added, of exactly the steps the person was shown (a case changed since is not approved, nor one approved
 * already), under a name; the page answers only on 127.0.0.1 with its key, once, only for cases it showed and only
 * approves those that passed the test company; the command never runs in CI.
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { answerOf, serveApprovePage, type ShownCase } from '../src/case-approve-page'
import { casesApproveCommand } from '../src/case-approve-command'
import { approveCases, keepNotes, withApproval } from '../src/real/case-approve'
import { caseFingerprint, parseCase } from '../src/real/cases'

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
