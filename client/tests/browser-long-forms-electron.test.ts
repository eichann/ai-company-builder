/**
 * Two long forms that are not alike go through the app's real browser window by their declarations alone
 * (tests/browser-window-harness/long-forms.ts; the sites and all that is theirs: form-sites.ts): what a person confirms
 * before a write names every field it carries, however many, with the empty ones in one row.
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'
import { BROWSER_WORK_CARD_WORDS as CW } from '../shared/browser-frame-writes'
import { FAIR_ENTRY, REQUEST } from './browser-window-harness/form-sites'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const canRun = process.platform === 'darwin' || (process.platform === 'linux' && !!process.env.DISPLAY)
const skip = canRun ? false : 'needs a window (macOS, or Linux with a display)'

interface Card { verb: string; items: Array<{ label: string; value: string }> }
interface Through { done: string[]; cards: Card[]; records: Array<{ outcome: string; why: string | null }>; sent: Array<{ path: string; fields: Record<string, string>; fileNames: string[] }>; end: string }
interface Result { error?: string; request: Through; fair: Through; draft: Through }
let result: Result

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
    server.on('error', reject)
  })
}

before(async () => {
  if (!canRun) return
  const dir = makeTempDir('acb-long-forms-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = createRequire(import.meta.url)('electron') as string
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/long-forms.ts')], {
      cwd: clientDir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', NODE_OPTIONS: '--import tsx', BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    // On a timeout the child is killed and its end awaited before failing, so the folder it writes in can be
    // removed after it (`shared/testing/temp-dirs.ts`).
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 230_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as Result
  assert.equal(result.error, undefined, result.error)
})

const row = (card: Card, label: string) => card.items.find(i => i.label === label)?.value

test('a form of 56 fields goes through a page to check: every field explained, the ones left empty named in one row, its five files sent once pressed', { skip }, () => {
  const r = result.request
  assert.deepEqual(r.done, REQUEST.steps.map(() => 'ok'))
  assert.deepEqual(r.records.map(x => x.outcome), ['done', 'done'])
  assert.deepEqual(r.cards.map(c => c.verb), ['確認へ進む', '申請する'])
  const [first, last] = r.cards as [Card, Card]
  for (const c of [first, last]) {
    assert.equal(row(c, '金額（一時）'), '48,000 円')
    assert.equal(row(c, '規定'), 'R-2 10万円まで', 'chosen from the layer over the page')
    assert.equal(row(c, '区分'), '計画')
    assert.equal(row(c, '趣旨'), '新人の研修で使う教材です。\n12冊を買います。')
    assert.ok(c.items.length <= 16, `a card a person can read (${c.items.length} rows)`)
  }
  // Nothing the site got is missing from the last card: a value of its own, or its heading among the empty ones.
  const empty = row(last, CW.pressEmpty)!.split('、')
  const sent = r.sent[1]!
  assert.equal(Object.keys(sent.fields).length, 51)
  assert.equal(Object.values(sent.fields).filter(v => v === '').length, empty.length)
  assert.ok(empty.includes('関連5の旧番号'))
  assert.deepEqual(r.sent.map(s => s.fileNames), [[1, 2, 3, 4, 5].map(n => `a${n}: 資料${n}.pdf`), []])
  assert.match(r.end, /R-1042/)
})

test('a form that is not alike (60 labelled fields, one page, JSON by script, a choice from a dialog) goes through by its declaration alone', { skip }, () => {
  const r = result.fair
  assert.deepEqual(r.done, FAIR_ENTRY.steps.map(() => 'ok'))
  assert.deepEqual(r.cards.map(c => c.verb), ['申し込む'])
  assert.equal(row(r.cards[0]!, '売る物の種類'), '木の器')
  assert.equal(row(r.cards[0]!, '出店料'), '6,000 円')
  assert.equal(row(r.cards[0]!, CW.pressEmpty)!.split('、').length, 55)
  assert.equal(Object.keys(r.sent[0]!.fields).length, 60)
  assert.match(r.end, /受け付けました/)
})

test('a button of the form the declaration does not name (keeping a draft) sends nothing', { skip }, () => {
  assert.deepEqual(result.draft.sent, [])
  assert.deepEqual(result.draft.cards, [])
  assert.deepEqual(result.draft.records.map(x => [x.outcome, x.why]), [['refused', 'outside-frames']])
})
