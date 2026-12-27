import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { electronEnv } from './electron-env'
import { electronPath, skip } from './real-electron'

void test('the trial window works on a made-up form', { skip, timeout: 150_000 }, async () => {
  const client = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const dir = makeTempDir('acb-form-')
  fs.writeFileSync(path.join(dir, 'c.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = docs.google.com', '[ext]', 'subjectAltName = DNS:docs.google.com'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', path.join(dir, 'c.cnf')], { stdio: 'ignore' })
  await new Promise(resolve => {
    spawn(electronPath(), [path.join(client, 'tests/form-trial/check.ts')], { cwd: client, stdio: 'inherit', env: electronEnv({ FORM_TRIAL_DIR: dir, FORM_TRIAL_CLIENT: client, FORM_PORT: '45871' }) }).on('close', resolve)
  })
  const read = (f: string) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : 'none')
  console.log(read('check.json'), '\n', read('result.txt'))
  const c = JSON.parse(read('check.json')) as Record<string, unknown>
  assert.deepEqual([c.stayed, c.stopped, c.passed], ['/forms/', 0, 1])
  assert.match(read('result.txt'), /entry\.1001 = 文字4字/)
  assert.doesNotMatch(read('result.txt'), /見本商事|1234567/)
})
