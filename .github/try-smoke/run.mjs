import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import * as lib from '../../staging/try/lib.mjs'

const repo = path.resolve(import.meta.dirname, '../..')
const electron = createRequire(path.join(repo, 'client', 'package.json'))('electron')
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'try-smoke-')))
const root = path.join(home, 'acb-try')
const url = lib.publicUrlOf({})
for (const d of ['userdata', 'logs', 'home', 'app/client']) fs.mkdirSync(path.join(root, d), { recursive: true })
fs.writeFileSync(path.join(root, 'app/client/index.html'), '<!DOCTYPE html><title>page</title><body>x</body>')
lib.copyTool(repo, path.join(root, 'tool'))
const env = lib.appEnv(process.env, { root, home, nodeDir: path.dirname(process.execPath), url, branch: 'smoke/試し', sitesOpen: false })
const args = lib.appArgs({ root }).map(a => (a === '.' ? import.meta.dirname : a))
for (const [name, serverUrl] of [['good', url], ['bad config (must stop, exit 9)', 'https://acb.example.com']]) {
  fs.writeFileSync(path.join(root, 'userdata', 'config.json'), JSON.stringify({ serverUrl }))
  console.log(`== ${name}`)
  const r = spawnSync(electron, args, { env: { ...env, HOME: home }, encoding: 'utf8', timeout: 120_000 })
  console.log(r.stdout, r.stderr, 'exit', r.status)
}
