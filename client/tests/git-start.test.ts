/**
 * When the app's git does not answer (services/app-git.ts): slow, not running at all, or cut short. That is never
 * "this folder is another server's", the login's token goes nowhere, and only a git known not to run is replaced by
 * the computer's own.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createAppGit } from '../electron/services/app-git'
import { GIT_NOT_STARTED_MESSAGE, ORIGIN_NOT_ANSWERED_MESSAGE, originRefusal, OTHER_SERVER_MESSAGE } from '../electron/sync/remote'
import { createGitSync } from '../electron/sync/git-sync'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { writeFakeGit } from './fake-git'
import { World } from './sync-harness/world'

const SERVER = 'https://acb.example.com'
const ANSWERS = 'if (args.includes("token")) { print("[" + (process.env.GIT_TOKEN ?? "") + "]\\n"); process.exit() } else asReal()'
/** Where the app looks for the git it brings (dugite). */
const BUNDLED = process.platform === 'win32' ? 'cmd' : 'bin'

/** The app with `bundled` as the git it brings and `own` as the computer's; asked once about a folder of `origin`. Waited for long, unless `limitsMs` says so: this computer may be busy. */
async function ask(bundled: string, own?: string, { origin = `${SERVER}/api/git-http/co.git`, limitsMs = {} }: { origin?: string; limitsMs?: { start?: number; origin?: number } } = {}) {
  const base = makeTempDir('acb-git-start-')
  const git = (dir: string, source: string) => {
    fs.mkdirSync(path.join(base, dir), { recursive: true })
    return writeFakeGit(path.join(base, dir), 'git', source)
  }
  git(`bundled/${BUNDLED}`, bundled)
  const computers = own === undefined ? [] : [git('own', own)]
  const folder = path.join(base, 'company')
  execFileSync('git', ['init', '-q', folder])
  execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', origin])
  const kept = process.env.LOCAL_GIT_DIRECTORY
  process.env.LOCAL_GIT_DIRECTORY = path.join(base, 'bundled')
  try {
    const app = createAppGit({ token: () => 'tok', serverUrl: () => SERVER, appGitDir: () => path.join(base, 'app'), systemGits: () => computers, limitsMs: { start: 60_000, origin: 60_000, ...limitsMs } })
    const verdict = app.originVerdict(folder)
    return { verdict, words: originRefusal(verdict)?.message, bundled: app.binaryStatus().bundled, token: (await app.create(folder).raw(['token']).catch(() => '')).trim() || '[]' }
  } finally {
    if (kept === undefined) delete process.env.LOCAL_GIT_DIRECTORY; else process.env.LOCAL_GIT_DIRECTORY = kept
  }
}

test('a first start that takes long is waited out with the app\'s own git', async () => {
  // Told by what it is asked, not by a mark it leaves: on a busy computer it may be ended before it leaves one.
  const slowStart = `if (args[0] === '--version') hang(); ${ANSWERS}`
  assert.deepEqual(await ask(slowStart, ANSWERS, { limitsMs: { start: 1_500 } }), { verdict: 'on-server', words: undefined, bundled: true, token: '[tok]' })
})

test('the computer\'s git is used only when the app\'s is known not to run, and when it runs itself', async () => {
  assert.deepEqual(await ask('process.exit(1)', ANSWERS), { verdict: 'on-server', words: undefined, bundled: false, token: '[tok]' })
  const none = { verdict: 'git-not-started', words: GIT_NOT_STARTED_MESSAGE, bundled: true, token: '[]' }
  // A Mac without the developer tools: its git is there and ends with 1.
  assert.deepEqual(await ask('process.exit(1)', 'complain("xcode-select: note: no developer tools were found\\n"); process.exit(1)'), none)
  assert.deepEqual(await ask('process.exit(1)'), none)
})

test('an answer that did not come, or came in part, is not another server, and gets no token', async () => {
  const when = (answer: string) => `if (args.includes('get-url')) { ${answer} } ${ANSWERS}`
  const unknown = { verdict: 'no-answer', words: ORIGIN_NOT_ANSWERED_MESSAGE, bundled: true, token: '[]' }
  assert.deepEqual(await ask(when('hang()'), undefined, { limitsMs: { origin: 1_000 } }), unknown)
  for (const answer of [`print('${SERVER}/api\\n'); cutOff()`, 'process.exit(0)', 'complain("fatal: bad config line 1\\n"); process.exit(128)']) {
    assert.deepEqual(await ask(when(answer)), unknown, answer)
  }
  // The address for sending is half of the answer.
  assert.deepEqual(await ask(`if (args.includes('--push')) process.exit(128); ${ANSWERS}`), unknown)
})

test('a folder that git says is another server\'s is still refused as that', async () => {
  assert.deepEqual(await ask(ANSWERS, undefined, { origin: 'https://old.example.com/api/git-http/co.git' }), { verdict: 'other-server', words: OTHER_SERVER_MESSAGE, bundled: true, token: '[]' })
})

test('sync: while git does not answer nothing is sent or taken in, the edit stays, and the next sync sends it', { timeout: 120_000 }, async t => {
  let refused: ReturnType<typeof originRefusal> = originRefusal('no-answer')
  const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n' }, impl: deps => createGitSync({ ...deps, originRefusal: () => refused }) })
  const [a, b] = world.members
  a.write('x.md', 'a\n')
  const before = a.git(['rev-parse', 'HEAD', 'origin/main'])
  for (const verdict of ['no-answer', 'git-not-started'] as const) {
    refused = originRefusal(verdict)
    const { result } = await a.sync()
    assert.deepEqual(result, { success: false, errorType: 'unknown', error: refused!.message })
    assert.equal(String(a.read('x.md')), 'a\n')
    assert.equal(a.git(['rev-parse', 'HEAD', 'origin/main']), before)
  }
  refused = null
  assert.equal((await a.sync()).result.success, true)
  assert.equal((await b.sync()).result.success, true)
  assert.equal(String(b.read('x.md')), 'a\n')
})
