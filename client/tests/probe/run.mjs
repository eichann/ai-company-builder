import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
const electron = createRequire(import.meta.url)('electron')
for (const [file, port] of [['network', 45872], ['input', 45871]]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'))
  fs.writeFileSync(path.join(dir, 'cert.cnf'), ['[req]', 'distinguished_name = dn', 'x509_extensions = ext', 'prompt = no', '[dn]', 'CN = op.test', '[ext]', 'subjectAltName = DNS:op.test, DNS:other.test'].join('\n'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', `${dir}/key.pem`, '-out', `${dir}/cert.pem`, '-config', `${dir}/cert.cnf`], { stdio: 'ignore' })
  spawnSync(electron, [`tests/probe/${file}.ts`], { stdio: 'inherit', timeout: 240000, killSignal: 'SIGKILL', env: { ...process.env, NODE_OPTIONS: '--import tsx', BROWSER_TEST_DIR: dir, BROWSER_TEST_PORT: String(port) } })
}
