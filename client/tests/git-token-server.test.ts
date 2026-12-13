// The login's git token goes only to this computer's server (audit 2026-12-05 High #3, residual ①):
// a company folder cloned from another server (the app was pointed elsewhere since) gets no token
// from the app's git, whatever runs in it, and its origin is judged from the repository's own
// config without running git. Sync's refusal through main.ts: ipc-server-address.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import http from 'node:http'
import { createAppGit } from '../electron/services/app-git'
import { onServer, originVerdict } from '../electron/sync/remote'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const SERVER = 'https://acb.example.com'

function repo(name: string, ...setup: string[][]): string {
  const base = makeTempDir('acb-git-token-')
  const dir = path.join(base, name)
  fs.mkdirSync(dir)
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  for (const args of setup) execFileSync('git', args, { cwd: dir })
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

test('the origin is judged from the repository\'s config: every url and pushurl, and a rewrite or include is never trusted', () => {
  assert.equal(originVerdict(repo('fresh'), SERVER), 'no-origin')
  assert.equal(originVerdict(path.join(makeTempDir('acb-git-token-'), 'missing'), SERVER), 'no-origin')
  assert.equal(originVerdict(repo('ours', ['remote', 'add', 'origin', `${SERVER}/api/git-http/co.git`]), SERVER), 'on-server')
  assert.equal(originVerdict(repo('theirs', ['remote', 'add', 'origin', 'https://old.example.com/api/git-http/co.git']), SERVER), 'other-server')
  assert.equal(originVerdict(repo('push', ['remote', 'add', 'origin', `${SERVER}/api/git-http/co.git`],
    ['config', 'remote.origin.pushurl', 'https://old.example.com/co.git']), SERVER), 'other-server')
  assert.equal(originVerdict(repo('rewrite', ['remote', 'add', 'origin', `${SERVER}/api/git-http/co.git`],
    ['config', `url.https://evil.example/.insteadOf`, `${SERVER}/`]), SERVER), 'other-server')
  assert.equal(originVerdict(repo('include', ['remote', 'add', 'origin', `${SERVER}/api/git-http/co.git`],
    ['config', 'include.path', '/elsewhere/config']), SERVER), 'other-server')
  // A `.git` file pointing at the repository (a submodule-style layout).
  const real = repo('real', ['remote', 'add', 'origin', 'https://old.example.com/co.git'])
  const linked = path.join(path.dirname(real), 'linked')
  fs.mkdirSync(linked)
  fs.writeFileSync(path.join(linked, '.git'), `gitdir: ${path.join(real, '.git')}\n`)
  assert.equal(originVerdict(linked, SERVER), 'other-server')
})

// Two git servers on this computer that only ask for a password and record what was sent.
async function askingServer(): Promise<{ url: string; sent: string[]; close: () => Promise<void> }> {
  const sent: string[] = []
  const server = http.createServer((req, res) => {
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
    assert.deepEqual(theirs.sent.filter(pair => pair.includes('tok-123')), [], 'the other server never gets it')
  } finally {
    await ours.close()
    await theirs.close()
  }
})
