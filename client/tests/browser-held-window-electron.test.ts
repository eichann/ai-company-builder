/**
 * A held window in the real Electron (electron/browser-send-hold.ts, browser-window.ts): work is shown on two made-up sites
 * built differently, pressed to the end, and what the person did not let go never reaches the site. The windows are never
 * shown. The rules without a window: browser-send-hold.test.ts.
 */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { browserRecordingProblem, type BrowserRecordingContent } from '../../shared/core/browser-recording'
import { browserSkillDraftFrom } from '../../shared/core/browser-skill-draft'
import { BROWSER_RECORDING_MAIN_WORDS } from '../electron/features/browser/recording'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'
import { SITES, startSites } from './browser-held-window/sites'

const canRun = process.platform === 'darwin' || (process.platform === 'linux' && !!process.env.DISPLAY)
const skip = canRun ? false : 'needs a window (macOS, or Linux with a display)'
const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
let root = ''
let port = 0
let sites: ReturnType<typeof startSites> | null = null
let runs = 0

before(async () => {
  if (!canRun) return
  root = makeTempDir('acb-held-window-')
  fs.writeFileSync(path.join(root, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = held', '[ext]', `subjectAltName = ${SITES.map(s => `DNS:${s.host}`).join(', ')}`].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(root, 'key.pem'), '-out', path.join(root, 'cert.pem'), '-config', path.join(root, 'cert.cnf')], { stdio: 'ignore' })
  port = await new Promise<number>(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)) }) })
  sites = startSites({ key: fs.readFileSync(path.join(root, 'key.pem')), cert: fs.readFileSync(path.join(root, 'cert.pem')) }, port)
})
after(() => { sites?.close() })

/** One run of the app: its answer, and every request but a GET that reached a site meanwhile. */
async function run(scenario: { host: string; kind: string }) {
  const dir = path.join(root, `run-${++runs}`)
  fs.mkdirSync(dir)
  fs.copyFileSync(path.join(root, 'cert.pem'), path.join(dir, 'cert.pem'))
  const from = sites!.hits.length
  const child = spawn(createRequire(import.meta.url)('electron') as string, [path.join(clientDir, 'tests/browser-held-window/app.ts')], {
    cwd: clientDir, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '', NODE_OPTIONS: '--import tsx', HELD_DIR: dir, HELD_PORT: String(port), HELD_SCENARIO: JSON.stringify(scenario) },
  })
  stopWithTempDirs(child)
  let out = ''
  child.stdout.on('data', c => { out += c })
  child.stderr.on('data', c => { out += c })
  const timer = setTimeout(() => child.kill('SIGKILL'), 90_000)
  await new Promise(resolve => child.on('close', resolve))
  clearTimeout(timer)
  const file = path.join(dir, 'result.json')
  assert.ok(fs.existsSync(file), `no result:\n${out.slice(-3000)}`)
  const result = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  assert.equal(result.error, undefined, String(result.error))
  return { result, reached: sites!.hits.slice(from).map(h => `${h.method} ${h.path}`) }
}

for (const site of SITES) {
  test(`${site.host}: already logged in, it is held at once; pressed to the end, only what was let go arrives, the recording says what was stopped, and a Skill's draft comes of it`, { skip }, async () => {
    const { result, reached } = await run({ host: site.host, kind: 'show' })
    assert.equal(result.first, 'recording held', JSON.stringify(result))
    assert.deepEqual(reached, site.presses.filter(p => p.answer === 'pass').map(p => `POST ${p.send}`), JSON.stringify(result))
    assert.equal(result.asked, site.presses.length, 'a save of the page\'s own is stopped without a question')
    assert.deepEqual(result.questions, site.presses.map(p => ({ pressed: p.label, to: p.send, nth: 1 })), 'each question names its press')
    assert.deepEqual([result.title, result.carried], [`送る前に止めています — ${site.host}`, ['deep', 'sid']], 'only the cookies this site is sent')
    const content = (result.sent as { content: BrowserRecordingContent }).content
    assert.equal(browserRecordingProblem(content, site.host), null)
    const sends = content.steps.flatMap(s => (s.kind === 'send' && s.method !== 'GET' ? [s] : []))
    for (const p of site.presses) {
      const line = sends.filter(s => s.address === p.send)
      assert.deepEqual(line.map(s => s.held), [p.answer === 'stop'], `${p.send} in ${JSON.stringify(result.lines)}`)
      assert.deepEqual(line[0].fields?.map(f => f.name).sort(), site.fields.map(f => f.name).sort(), 'the names of what would have been sent')
    }
    // The send no site ever saw is one of the draft's writes, said to be so.
    const drafted = browserSkillDraftFrom([content])
    assert.ok(drafted.ok, JSON.stringify([drafted, sends]))
    const writes = drafted.draft.writes.map(w => ({ held: w.held === true, addresses: w.seen.map(at => content.steps.flatMap(s => (s.kind === 'send' && s.id === at.step ? [s.address] : []))).flat() }))
    for (const p of site.presses.filter(x => x.answer === 'stop')) assert.ok(writes.some(w => w.held && w.addresses.includes(p.send)), `${p.send} in ${JSON.stringify([writes, drafted.draft.heldOut])}`)
    assert.deepEqual([result.windows, result.heldCookies, result.ordinaryCookies], [0, 0, 3], 'the window and its login are gone, the member\'s own stay')
  })

  test(`${site.host}: a login is asked for first and goes through; nothing is said to be held before the person starts`, { skip }, async () => {
    const { result, reached } = await run({ host: site.host, kind: 'login' })
    assert.deepEqual([result.first, result.before, result.after], ['opened', 'opened', 'recording held'], JSON.stringify(result))
    assert.deepEqual(result.titles, [`まだ止めていません — ${site.host}`, `送る前に止めています — ${site.host}`])
    // Nor a connection made before it is held, which would still be open afterwards.
    assert.deepEqual(reached, ['POST /login'])
    assert.doesNotMatch(String(result.text), /合言葉/)
  })

  test(`${site.host}: a hold that does not hold is found out: it does not start, the window closes, and the send made to find out reaches nothing`, { skip }, async () => {
    const { result, reached } = await run({ host: site.host, kind: 'broken' })
    assert.deepEqual(result, { first: 'none', ok: false, message: BROWSER_RECORDING_MAIN_WORDS.cannotHold, windows: 0 })
    assert.deepEqual(reached, [])
  })
}

test('no way of sending gets out of a held window, nor one still waiting as it closes', { skip }, async () => {
  const { result, reached } = await run({ host: SITES[0].host, kind: 'ways' })
  assert.deepEqual([result.first, result.waiting, result.state], ['recording held', true, 'none'], JSON.stringify(result))
  // Started, and refused there: not merely never tried.
  assert.deepEqual(result.tried, ['sharedSocket', 'worker', 'workerSocket'])
  assert.deepEqual(result.elsewhere, { pressed: null, to: '/ways/plain', nth: 1 })
  assert.ok((result.noted as string[]).includes(BROWSER_RECORDING_MAIN_WORDS.socketRefused), 'the window stays, and the card says why the page may stand still')
  assert.deepEqual(reached, [])
})

test('a send carrying a file from the disk, stopped, still says the names of its fields; by a form and by the page\'s own call', { skip }, async () => {
  const { result, reached } = await run({ host: SITES[0].host, kind: 'attach' })
  assert.deepEqual([result.picked, result.asked], [1, 2], JSON.stringify(result))
  assert.deepEqual(reached, [])
  const sends = (result.sent as { content: BrowserRecordingContent }).content.steps.flatMap(s => (s.kind === 'send' && s.method === 'POST' ? [s] : []))
  assert.deepEqual(sends.map(s => [s.address, s.held, s.fields?.map(f => f.name).sort()]), [['/attach/page', true, ['quote', 'title']], ['/attach/form', true, ['quote', 'title']]], JSON.stringify(sends))
})

test('a site whose background program passes the page\'s requests on: the send is asked about, stopped and recorded as the page\'s own', { skip }, async () => {
  const { result, reached } = await run({ host: SITES[1].host, kind: 'relay' })
  assert.deepEqual([result.questions, reached], [Array(8).fill({ pressed: '申請する', to: '/relayed/send', nth: 1 }), []], JSON.stringify(result))
  const sends = (result.sent as { content: BrowserRecordingContent }).content.steps.flatMap(s => (s.kind === 'send' && s.method === 'POST' ? [s] : []))
  assert.deepEqual(sends.map(s => [s.address, s.held, s.fields?.map(f => f.name)]), Array(8).fill(['/relayed/send', true, ['title']]))
})

test('a held window has only the kinds of connection its hook is asked about: a page using another ends the showing, and says so', { skip }, async () => {
  const { result } = await run({ host: SITES[0].host, kind: 'other-kind' })
  assert.deepEqual([result.first, result.state, result.windows], ['recording held', 'none', 0], JSON.stringify(result))
  assert.ok(String(result.message).startsWith(BROWSER_RECORDING_MAIN_WORDS.notHeld))
})
