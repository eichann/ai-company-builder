/**
 * The page around the AI's use of the browser window is always opened afresh (`openAfresh`, electron/browser-window.ts): when
 * the AI takes the window and when the person gets it back, in a real Electron window against a fictional local HTTPS site
 * (tests/browser-window-harness/fresh-page.ts). Runs where a window can be made (macOS in CI, `client-tests.mjs` MACOS).
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'
import { electronEnv } from './electron-env'
import { electronPath, skip } from './real-electron'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

interface Entered { run: string; url: string; entered: boolean; another: boolean; sameAddress: boolean; sameBack: boolean; storage: unknown; loggedIn: boolean; pressed: string; reached: string[] }
interface Left { run: string; url: string; pressed: string; during: string[]; another: boolean; sameAddress: boolean; sameBack: boolean; loggedIn: boolean; personSaves: unknown; after: string[] }
interface NotOpening { entered: boolean | null; pressed: string | null; ms: number; signingIn: boolean | null; stays: boolean; sameBack: boolean; url: string; another: boolean; told: string[]; reached: string[] }
interface Result {
  error?: string
  enter: Entered[]
  leave: Left[]
  forms: Array<{ url: string; entered: boolean; another: boolean; sameAddress: boolean; reached: string[] }>
  openedAtSecondTry: Record<'enter' | 'leave', NotOpening>
  cut: Record<'enter' | 'leave', NotOpening>
  askLogin: Record<'enter' | 'leave', NotOpening>
  neverEnds: NotOpening
  noAnswer: NotOpening
  openedForPerson: NotOpening
  notOpened: Record<'enter' | 'leave', NotOpening>
  notSeen: Record<'enterEmpty' | 'leaveEmpty' | 'enterPage' | 'leavePage', NotOpening>
  historyThrows: Record<'enter' | 'leave', NotOpening>
  gateGoes: Record<'enter' | 'leave' | 'before', NotOpening>
  noFragment: Record<'askLogin' | 'notOpened' | 'notSeen', NotOpening>
  workerStays: Record<'enter' | 'leave' | 'noAnswer', NotOpening>
  asksAsItOpens: { behind: { asked: unknown; ownPrint: unknown; boxes: string[]; prints: number }; turnedTo: string[] }
  slowStart: Array<{ at: string; ai: { registered: boolean; started: number }; pressed: string; person: { registered: boolean; started: number; ended: boolean; another: boolean }; after: { ended: boolean; sameAddress: boolean } }>
  withWorker: Array<{
    at: string; controlled: boolean; kept: unknown; entered: boolean; pressed: string; ms: number; cleared: unknown[]; reached: string[]
    ai: { registered: boolean; workers: number; kept: unknown; loggedIn: boolean }
    person: { registered: boolean; kept: unknown; loggedIn: boolean; sameBack: boolean }
    next: { workers: number; controlled: boolean; saves: unknown }
  }>
  notOffered: Record<'person' | 'ai' | 'again', string[]>
  sockets: { entered: boolean } & Record<'person' | 'ai' | 'changed' | 'again', { open: string[]; refused: string[] }>
  pageBoxes: Record<'before' | 'ai' | 'untouched' | 'after', { answer: string; box: string[] }>
  between: Array<{ at: string; tried: unknown; url: string; reached: string[]; evil: number }>
}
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

/** One run of the harness (a time limit of its own): the page opened afresh (`page`), or what happens when it is not (`not-opened`). */
async function harness(part: 'page' | 'not-opened'): Promise<Partial<Result>> {
  const dir = makeTempDir('acb-fresh-page-')
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test, DNS:evil.test, DNS:idp.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'cert.cnf')], { stdio: 'ignore' })
  const port = await freePort()
  const electron = electronPath()
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/browser-window-harness/fresh-page.ts')], {
      cwd: clientDir,
      env: electronEnv({ BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port), BROWSER_TEST_PART: part }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 300_000)
    child.on('close', () => { clearTimeout(timer); if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`)); else resolve(out.slice(-4000)) })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  const out = JSON.parse(text) as Partial<Result>
  assert.equal(out.error, undefined, out.error)
  return out
}

before(async () => {
  if (skip) return
  result = { ...await harness('page'), ...await harness('not-opened') } as Result
})

test('when the AI takes the window, the page is always opened afresh, whatever its address', { skip }, () => {
  assert.equal(result.enter.length, 9)
  for (const c of result.enter) {
    const label = `${c.run} at ${c.url}`
    assert.equal(c.entered, true, label)
    assert.equal(c.another, true, `${label}: a new document`)
    assert.equal(c.pressed, 'ok', label)
    assert.deepEqual(c.reached, [], `${label}: nothing of the earlier page reaches the site`)
  }
})

test('when the person gets the window back, the page is always opened afresh, whatever its address and its last press', { skip }, () => {
  assert.equal(result.leave.length, 10)
  for (const c of result.leave) {
    const label = `${c.run} at ${c.url}`
    assert.equal(c.pressed, 'ok', label)
    assert.deepEqual(c.during, c.run === 'work' ? ['approved by copy'] : [], label)
    assert.equal(c.another, true, `${label}: a new document`)
    assert.deepEqual(c.after, ['person by page'], `${label}: only what the person does next`)
    assert.equal(c.personSaves, 201, `${label}: the page works for the person`)
  }
})

test('opened afresh, the page is where it was: the same address to its fragment, the same 「戻る」, the login kept', { skip }, () => {
  for (const c of [...result.enter, ...result.leave]) {
    const label = `${c.run} at ${c.url}`
    assert.equal(c.sameAddress, true, label)
    assert.equal(c.sameBack, true, `${label}: no entry more or less`)
    assert.equal(c.loggedIn, true, label)
  }
  for (const c of result.enter) assert.equal(c.storage, 'yes', c.url)
})

test('a form\'s answer is opened afresh as a page: the form is never sent again', { skip }, () => {
  assert.deepEqual(result.forms.map(f => f.url), ['https://op.test/p/posted', 'https://op.test/p/posted#x'])
  for (const f of result.forms) assert.deepEqual({ ...f, url: '' }, { url: '', entered: true, another: true, sameAddress: true, reached: ['form by page'] }, f.url)
})

test('an address that does not open at once is asked once more; the window is never left empty: it is closed and the person told why', { skip }, () => {
  for (const [when, c] of [...Object.entries(result.openedAtSecondTry), ...Object.entries(result.cut)]) {
    assert.equal(c.url, 'https://op.test/p/a#sec', when)
    assert.equal(c.another, true, when)
    assert.deepEqual([c.told, c.reached], [[], []], when)
    assert.equal(c.sameBack, true, `${when}: the same 「戻る」`)
  }
  assert.equal(result.openedAtSecondTry.enter.entered, true)
  assert.equal(result.cut.enter.entered, true)
  for (const [when, c] of Object.entries(result.notOpened)) {
    assert.equal(c.url, 'closed', when)
    // The known reason (the site sent the window elsewhere), then what happened to the window.
    assert.match(c.told.at(-1)!, /^このサイトが、登録していないアドレスへ移ろうとしたため.*サイトの窓を閉じました/)
    assert.deepEqual(c.reached, [], when)
  }
  assert.equal(result.notOpened.enter.entered, false)
})

test('a page that does not open for the AI goes back to the person as they would open it, never closed for it: the AI does not start', { skip }, () => {
  const { enter } = result.askLogin
  // The site asks for a login: the person is on its sign-in page (the card then asks them to sign in).
  assert.deepEqual([enter.entered, enter.stays, enter.url, enter.signingIn], [false, true, 'https://idp.test/login/#sec', true])
  assert.deepEqual([enter.told, enter.reached], [[], []])
  // Its pages load without end, or it opened at the third try only.
  for (const c of [result.neverEnds, result.openedForPerson]) {
    assert.deepEqual([c.entered, c.stays, c.url, c.another, c.signingIn], [false, true, 'https://op.test/p/a#sec', true, false])
    assert.deepEqual([c.told, c.reached], [[], []])
    assert.equal(c.sameBack, true)
  }
  // A site that gives no answer: one wait for the AI's tries, one for the person's, then the window is closed.
  const { noAnswer } = result
  assert.deepEqual([noAnswer.entered, noAnswer.stays, noAnswer.told.length, noAnswer.reached], [false, false, 1, []])
  assert.ok(noAnswer.ms < 25_000, `two waits, not three (${noAnswer.ms} ms)`)
})

test('after the AI acted the window is closed when the site asks for a login, and the person is told a login is needed', { skip }, () => {
  const { leave } = result.askLogin
  assert.deepEqual([leave.url, leave.stays, leave.reached], ['closed', false, []])
  assert.deepEqual(leave.told, ['サイトへのログインが要りました。サイトのページを開き直せなかったため、サイトの窓を閉じました。もう一度開いて、ページを確かめてください。'])
})

test('a page not seen to be a new one is never taken for one: the AI does not start, the person does not get it back', { skip }, () => {
  const { enterEmpty, leaveEmpty, enterPage, leavePage } = result.notSeen
  // Nothing was seen to be emptied: the person's own page stays theirs, the same document.
  assert.deepEqual(enterEmpty.reached, ['waiting by page'])
  assert.deepEqual([enterEmpty.entered, enterEmpty.url, enterEmpty.another], [false, 'https://op.test/p/a#sec', false])
  assert.deepEqual([enterPage.entered, enterPage.url, enterPage.reached], [false, 'closed', []])
  // The reason is not known: none is given.
  assert.deepEqual(enterPage.told, ['サイトのページを開き直せなかったため、サイトの窓を閉じました。もう一度開いて、ページを確かめてください。'])
  for (const c of [leaveEmpty, leavePage]) {
    assert.equal(c.pressed, 'ok')
    assert.equal(c.url, 'closed')
    assert.deepEqual(c.reached, [])
  }
})

test('after the AI acted, a window closed instead of handed back always tells the person, with the reason when it is known', { skip }, () => {
  const CLOSED = 'サイトのページを開き直せなかったため、サイトの窓を閉じました。もう一度開いて、ページを確かめてください。'
  const { askLogin, notOpened, notSeen } = result.noFragment
  const unknown = [notSeen, result.notSeen.leaveEmpty, result.gateGoes.leave, result.gateGoes.before]
  for (const c of [askLogin, notOpened, ...unknown]) {
    assert.deepEqual([c.pressed, c.url, c.told.length, c.reached], ['ok', 'closed', 1, []])
  }
  assert.equal(askLogin.told[0], `サイトへのログインが要りました。${CLOSED}`)
  assert.match(notOpened.told[0]!, /^このサイトが、登録していないアドレスへ移ろうとしたため.*サイトの窓を閉じました/)
  // Not known, or of an earlier move of the page's: none is given.
  for (const c of unknown) assert.equal(c.told[0], CLOSED)
})

test('the page is opened without the site\'s service worker, for the AI and for the person: only its registration goes, and the site registers it again', { skip }, () => {
  const kept = ['yes', 'kept=yes', 'yes', 'yes']
  assert.deepEqual(result.withWorker.map(c => c.at), ['/w/a', '/w/a#sec'])
  for (const c of result.withWorker) {
    assert.deepEqual([c.controlled, c.kept], [true, kept], c.at)
    assert.deepEqual([c.entered, c.pressed], [true, 'ok'], c.at)
    assert.deepEqual(c.ai, { registered: false, workers: 0, kept, loggedIn: true }, c.at)
    assert.deepEqual(c.person, { registered: true, kept, loggedIn: true, sameBack: true }, c.at)
    assert.deepEqual(c.next, { workers: 1, controlled: true, saves: 201 }, `${c.at}: the site works for the person as before`)
    assert.deepEqual(c.cleared, [{ storages: ['serviceworkers'] }, { storages: ['serviceworkers'] }], `${c.at}: once each way`)
    assert.deepEqual(c.reached, ['person by page'], c.at)
    assert.ok(c.ms < 3000, `${c.at}: given back without a wait (${c.ms} ms)`)
  }
})

test('the window is the person\'s as the page comes: what the site registers and sends as it starts is refused to the AI\'s page only', { skip }, () => {
  assert.deepEqual(result.slowStart.map(c => c.at), ['/w/slow', '/w/slow#sec'])
  for (const c of result.slowStart) {
    assert.deepEqual([c.ai, c.pressed], [{ registered: false, started: 0 }, 'ok'], c.at)
    assert.deepEqual(c.person, { registered: true, started: 201, ended: false, another: true }, `${c.at}: before its load ended`)
    assert.deepEqual(c.after, { ended: true, sameAddress: true }, `${c.at}: the load is not stopped`)
  }
})

test('a registration not seen to go stops the handover: the AI does not start, the window is closed and the person told', { skip }, () => {
  const { enter, leave, noAnswer } = result.workerStays
  assert.deepEqual([enter.entered, enter.stays, enter.another, enter.told], [false, true, false, []])
  for (const c of [leave, noAnswer]) assert.deepEqual([c.pressed, c.url, c.told.length, c.reached], ['ok', 'closed', 1, []])
})

test('a page feature the site\'s window does not offer is absent from its pages and their frames', { skip }, () => {
  const absent = ['undefined', 'undefined']
  assert.deepEqual(result.notOffered, { person: absent, ai: absent, again: absent })
})

test('between the two pages the window\'s guards hold: nothing is sent, no other site is reached', { skip }, () => {
  const held = { at: 'about:blank', tried: ['refused', 'refused'], url: 'https://op.test/p/a#sec', reached: [], evil: 0 }
  assert.deepEqual(result.between, [held, held])
})

test('without the window\'s write gate the page is not handed over: the AI does not start, the person\'s window is closed', { skip }, () => {
  assert.equal(result.gateGoes.enter.entered, false)
  assert.equal(result.gateGoes.leave.pressed, 'ok')
  assert.equal(result.gateGoes.leave.url, 'closed')
  assert.deepEqual(result.gateGoes.leave.reached, [])
})

test('a 「戻る」 that cannot be tidied does not stop the handover: the page is a new one all the same', { skip }, () => {
  assert.equal(result.historyThrows.enter.entered, true)
  for (const [when, c] of Object.entries(result.historyThrows)) {
    assert.deepEqual([c.url, c.another, c.told, c.reached], ['https://op.test/p/a#sec', true, [], []], when)
  }
})

test('a page\'s own question comes up as a box while the window is the person\'s, and never while the AI has it', { skip }, () => {
  assert.deepEqual(result.pageBoxes.before, { answer: 'ok', box: ['続けますか'] })
  assert.deepEqual(result.pageBoxes.ai, { answer: 'dismissed', box: [] })
  // Given back behind the person's work: nothing comes before it until they turn to the window.
  assert.deepEqual(result.pageBoxes.untouched, { answer: 'dismissed', box: [] })
  assert.deepEqual(result.pageBoxes.after, { answer: 'ok', box: ['戻りますか'] })
})

test('a page that asks and prints as it opens puts nothing before the person when the window is given back behind their work', { skip }, () => {
  assert.deepEqual(result.asksAsItOpens, { behind: { asked: false, ownPrint: false, boxes: [], prints: 0 }, turnedTo: ['自分で押した'] })
})

test('while the AI has the window, a new WebSocket is refused to the page and to its shared worker; the person has them before and after', { skip }, () => {
  const { person, entered, ai, changed, again } = result.sockets
  const all = (who: string) => ['page', 'service', 'shared'].map(kind => `${who} ${kind}`)
  const opened = (who: string) => ({ open: all(who).map(n => `${n} by socket`), refused: [] })
  assert.equal(entered, true)
  assert.deepEqual(person, opened('person'))
  // Tried and refused, each of them, not merely never made; a service worker is not even started for the AI.
  const refusedAll = (who: string) => ({ open: [], refused: [`${who} page`, `${who} service, not started`, `${who} shared`] })
  assert.deepEqual(ai, refusedAll('ai'))
  assert.deepEqual(changed, refusedAll('changed'), 'the site\'s setting read again meanwhile')
  assert.deepEqual(again, opened('again'))
})
