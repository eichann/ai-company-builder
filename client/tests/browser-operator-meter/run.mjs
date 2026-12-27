#!/usr/bin/env node
/**
 * Measures how the browser operator does ordinary site work: steps, time, how much it is given, re-asks, the person's presses.
 * Run by hand, before and after a change to what the operator is told or given; no test run and no CI job starts it.
 *
 *   node client/tests/browser-operator-meter/run.mjs                              every task, a fixed list of presses (no AI)
 *   node client/tests/browser-operator-meter/run.mjs --ai --tasks apply --times 3 the real operator CLI (uses the signed-in plan)
 *
 * Also: --cli <path> (default: `claude` on the PATH), --minutes <n> (stops after; default 30), --keep (materials and answers
 * too), --shown (the window is on the screen, behind every other; otherwise it is on no screen). It runs the app's real window, loops and guards of this checkout against a fictional site (`op.test`, this Mac only)
 * and a fake server. A task passes by what the site received, never by the AI's words. The rows and the run's own window
 * data stay in a new folder of the system's temporary folder, printed first; it holds nothing real.
 */
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Left out, never '': on Windows an empty one still starts Electron as plain Node.
delete process.env.ELECTRON_RUN_AS_NODE

const here = path.dirname(fileURLToPath(import.meta.url))
const client = path.resolve(here, '../..')
const flag = (name) => process.argv.includes(`--${name}`)
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i < 0 ? fallback : process.argv[i + 1]
}
const ai = flag('ai')

function certificate(dir) {
  const config = path.join(dir, 'cert.cnf')
  fs.writeFileSync(config, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=op.test\n[ext]\nsubjectAltName=DNS:op.test\n')
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-config', config,
  ], { stdio: 'ignore' })
}

const freePort = () => new Promise((resolve) => {
  const s = net.createServer()
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address()
    s.close(() => resolve(port))
  })
})

async function runElectron(dir, out) {
  const electron = createRequire(path.join(client, 'package.json'))('electron')
  const child = spawn(electron, [path.join(here, 'meter.ts')], {
    cwd: client, stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env, NODE_OPTIONS: '--import tsx',
      METER_DIR: dir, METER_PORT: String(await freePort()), METER_OUT: out, METER_MODE: ai ? 'ai' : 'script',
      METER_TASKS: arg('tasks', ''), METER_TIMES: arg('times', '1'), METER_KEEP: flag('keep') ? '1' : '', METER_SHOWN: flag('shown') ? '1' : '',
      METER_CLI: ai ? arg('cli') ?? execFileSync(process.platform === 'win32' ? 'where' : 'which', ['claude']).toString().split('\n')[0].trim() : '',
    },
  })
  let err = ''
  child.stderr.on('data', (chunk) => { err = (err + chunk).slice(-3000) })
  const timer = setTimeout(() => child.kill('SIGKILL'), Number(arg('minutes', '30')) * 60_000)
  const code = await new Promise((resolve) => child.on('close', resolve))
  clearTimeout(timer)
  if (code !== 0) console.error(err)
  return code ?? 1
}

const avg = (list, of) => (list.length ? Math.round(list.reduce((sum, x) => sum + of(x), 0) / list.length) : 0)

function row(r) {
  if (r.error) return r.error
  const s = r.steps
  const billed = s.filter((x) => x.usage)
  return [
    `${r.task} ${r.n}`, r.ok ? 'OK' : 'NG', `手数 ${s.length}（下見 ${s.filter((x) => x.prompt === 'work-preview').length}）`,
    `${Math.round(r.ms / 1000)}秒`, `1手 ${avg(s, (x) => x.ms) / 1000}秒`,
    `指示文 ${avg(s, (x) => x.systemChars)}字`, `材料 平均${avg(s, (x) => x.materialChars)}・最大${Math.max(0, ...s.map((x) => x.materialChars))}字`,
    `言い直し ${s.filter((x) => x.retry).length}`, `前置きつき ${s.filter((x) => x.prefaced).length}`, `断られた手 ${s.at(-1)?.refused ?? 0}`,
    `人の押し ${r.approvals + r.presses + r.asks}`,
    ...(billed.length ? [`出力 ${avg(billed, (x) => x.usage.out)} token/手`, `$${billed.reduce((sum, x) => sum + x.usage.usd, 0).toFixed(3)}`] : []),
    s.map((x) => x.did).join('>'),
  ].join(' | ')
}

const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acb-operator-meter-'))
const out = path.join(dir, 'runs.jsonl')
console.log(out)
certificate(dir)
const code = await runElectron(dir, out)
if (fs.existsSync(out)) for (const line of fs.readFileSync(out, 'utf8').trim().split('\n')) console.log(row(JSON.parse(line)))
process.exit(code)
