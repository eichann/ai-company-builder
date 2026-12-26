// The login's git token goes only to this computer's server (audit 2026-12-05 High #3, residual ①):
// a company folder cloned from another server (the app was pointed elsewhere since) gets no token
// from the app's git, whatever runs in it (origin as git itself reads it, asked without the token),
// first setup uses only an address on this server, and git follows no redirect. Sync's refusal through main.ts: ipc-server-address.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import http from 'node:http'
import { resolveGitBinary } from 'dugite'
import { createAppGit } from '../electron/services/app-git'
import { explicitRemoteAllowed, onServer } from '../electron/sync/remote'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const SERVER = 'https://acb.example.com'
// A Windows computer need not have a git of its own: the app's is used to prepare the folders too.
const GIT = process.platform === 'win32' ? resolveGitBinary() : 'git'

function repo(name: string, ...setup: string[][]): string {
  const base = makeTempDir('acb-git-token-')
  const dir = path.join(base, name)
  fs.mkdirSync(dir)
  execFileSync(GIT, ['init', '-q', '-b', 'main'], { cwd: dir })
  for (const args of setup) execFileSync(GIT, args, { cwd: dir })
  return dir
}

test('a remote is on the server when scheme, host and port are the same (a user name aside; this computer\'s names are one)', () => {
  assert.equal(onServer('https://acb.example.com/api/git-http/co.git', SERVER), true)
  assert.equal(onServer('https://member@ACB.example.com/api/git-http/co.git', SERVER), true)
  assert.equal(onServer('https://acb.example.com:443/x.git', SERVER), true)
  assert.equal(onServer('http://127.0.0.1:3001/api/git-http/co.git', 'http://localhost:3001'), true)
  for (const other of ['https://evil.example/api/git-http/co.git', 'https://acb.example.com.evil.example/x.git', 'http://acb.example.com/x.git',
    'https://acb.example.com:8443/x.git', 'git@acb.example.com:co.git', '/srv/repos/co.git', 'file:///srv/co.git', '']) {
    assert.equal(onServer(other, SERVER), false, other)
  }
})

// What git itself says origin is (every config file, includes, rewrites), asked without the token.
function verdictOf(dir: string, server = SERVER) {
  return createAppGit({ token: () => 'tok', serverUrl: () => server, appGitDir: () => path.join(path.dirname(dir), 'appgit') }).originVerdict(dir)
}
const appendConfig = (dir: string, text: string) => fs.appendFileSync(path.join(dir, '.git', 'config'), text)

test('origin is what git itself would use: every url and pushurl, rewrites, includes and odd spellings', () => {
  assert.equal(verdictOf(repo('fresh')), 'no-origin')
  assert.equal(verdictOf(path.join(makeTempDir('acb-git-token-'), 'missing')), 'no-origin')
  assert.equal(verdictOf(makeTempDir('acb-git-token-')), 'no-origin') // a plain folder (ls-remote by URL runs in one)
  assert.equal(verdictOf(repo('ours', ['remote', 'add', 'origin', `${SERVER}/api/git-http/co.git`])), 'on-server')
  assert.equal(verdictOf(repo('ssh', ['remote', 'add', 'origin', 'git@acb.example.com:co.git'])), 'on-server', 'an old ssh clone of this server (sync moves it)')
  assert.equal(verdictOf(repo('theirs', ['remote', 'add', 'origin', 'https://old.example.com/api/git-http/co.git'])), 'other-server')
  assert.equal(verdictOf(repo('push', ['remote', 'add', 'origin', `${SERVER}/api/git-http/co.git`],
    ['config', 'remote.origin.pushurl', 'https://old.example.com/co.git'])), 'other-server')
  assert.equal(verdictOf(repo('rewrite', ['remote', 'add', 'origin', `${SERVER}/api/git-http/co.git`],
    ['config', 'url.https://evil.example/.insteadOf', `${SERVER}/`])), 'other-server')
  // Spellings a hand-written parser missed (Codex review): git reads all of them.
  const dotted = repo('dotted'); appendConfig(dotted, '[remote.origin]\n\turl = https://old.example.com/co.git\n')
  assert.equal(verdictOf(dotted), 'other-server')
  const inline = repo('inline'); appendConfig(inline, '[remote "origin"] url = https://old.example.com/co.git\n')
  assert.equal(verdictOf(inline), 'other-server')
  const escaped = repo('escaped'); appendConfig(escaped, '[remote "ori\\gin"]\n\turl = https://old.example.com/co.git\n')
  assert.equal(verdictOf(escaped), 'other-server')
  // A rewrite in an included file.
  const included = repo('included', ['remote', 'add', 'origin', `${SERVER}/api/git-http/co.git`])
  const extra = path.join(path.dirname(included), 'extra.config')
  fs.writeFileSync(extra, `[url "https://evil.example/"]\n\tinsteadOf = ${SERVER}/\n`)
  execFileSync(GIT, ['config', 'include.path', extra], { cwd: included })
  assert.equal(verdictOf(included), 'other-server')
})

test('an address given to git explicitly (first setup) is used only on this server, or as a local path', () => {
  assert.equal(explicitRemoteAllowed(`${SERVER}/api/git-http/co.git`, SERVER), true)
  assert.equal(explicitRemoteAllowed('https://old.example.com/api/git-http/co.git', SERVER), false)
  assert.equal(explicitRemoteAllowed('git@old.example.com:co.git', SERVER), false)
  assert.equal(explicitRemoteAllowed('ext::sh -c evil', SERVER), false)
  assert.equal(explicitRemoteAllowed('/srv/repos/co.git', SERVER), true)
  assert.equal(explicitRemoteAllowed('C:\\repos\\co.git', SERVER), true)
  assert.equal(explicitRemoteAllowed('file:///srv/repos/co.git', SERVER), true)
})

// Two git servers on this computer that only ask for a password and record what was sent.
async function askingServer(redirectTo?: () => string): Promise<{ url: string; sent: string[]; close: () => Promise<void> }> {
  const sent: string[] = []
  const server = http.createServer((req, res) => {
    if (redirectTo) {
      res.writeHead(302, { Location: `${redirectTo()}${req.url}` }).end()
      return
    }
    if (req.headers.authorization) sent.push(Buffer.from(req.headers.authorization.replace(/^Basic /, ''), 'base64').toString())
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="acb"' }).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}`, sent, close: () => new Promise(resolve => server.close(() => resolve())) }
}

test('the app\'s git sends the token only to this computer\'s server, never to the server a folder came from', async () => {
  const ours = await askingServer()
  const theirs = await askingServer()
  try {
    const appGit = createAppGit({ token: () => 'tok-123', serverUrl: () => ours.url, appGitDir: () => path.join(makeTempDir('acb-git-token-'), 'git') })
    const lsRemote = (dir: string) => appGit.create(dir).raw(['ls-remote', 'origin']).catch(() => '')
    await lsRemote(repo('ours', ['remote', 'add', 'origin', `${ours.url}/api/git-http/co.git`]))
    assert.ok(ours.sent.some(pair => pair.includes('tok-123')), 'this server gets the token')
    await lsRemote(repo('theirs', ['remote', 'add', 'origin', `${theirs.url}/api/git-http/co.git`]))
    await lsRemote(repo('rewritten', ['remote', 'add', 'origin', `${ours.url}/api/git-http/co.git`],
      ['config', `url.${theirs.url}/.insteadOf`, `${ours.url}/`]))
    // An address given on the command line (no repository: first setup's ls-remote, a clone) — the helper
    // answers only for this server, whatever address git ends up asking for.
    await appGit.create(makeTempDir('acb-git-token-')).raw(['ls-remote', `${theirs.url}/api/git-http/co.git`]).catch(() => '')
    assert.deepEqual(theirs.sent.filter(pair => pair.includes('tok-123')), [], 'the other server never gets it')
  } finally {
    await ours.close()
    await theirs.close()
  }
})

test('a server that redirects git elsewhere never makes it hand the token to the other host (even when redirects are allowed for that address)', async () => {
  const theirs = await askingServer()
  const ours = await askingServer(() => theirs.url)
  try {
    const appGit = createAppGit({ token: () => 'tok-123', serverUrl: () => ours.url, appGitDir: () => path.join(makeTempDir('acb-git-token-'), 'git') })
    await appGit.create(repo('redirected', ['remote', 'add', 'origin', `${ours.url}/api/git-http/co.git`])).raw(['ls-remote', 'origin']).catch(() => '')
    // A more specific http.<url>.followRedirects outranks the app's general setting (Codex review): the helper still refuses.
    await appGit.create(repo('redirect-allowed', ['remote', 'add', 'origin', `${ours.url}/api/git-http/co.git`],
      ['config', `http.${ours.url}/.followRedirects`, 'true'])).raw(['ls-remote', 'origin']).catch(() => '')
    assert.deepEqual(theirs.sent, [])
  } finally {
    await ours.close()
    await theirs.close()
  }
})
