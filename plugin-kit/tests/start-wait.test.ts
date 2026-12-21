/** Waiting for a test company's processes (src/real/start-wait.ts, processes.ts): how long, and what a late or dead one is told as. */
import { strict as assert } from 'node:assert'
import { spawn, spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { waitFor, type Running } from '../src/real/processes'
import { lateWords } from '../src/real/start-wait'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** A process that never becomes ready, as processes.ts holds one. */
function idle(log: string[]): Running {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const gone = new Promise<void>(r => child.once('close', () => r()))
  return { child, log, stop: async () => { child.kill('SIGKILL'); await gone } }
}

test('時間切れの時は、待った秒数・最後に書いた物・PC の負荷・延ばし方を言い、プロセスを残さない', async t => {
  const p = idle(['starting'])
  t.after(() => p.stop())
  await assert.rejects(waitFor('サーバー', p, async () => false, 300), /サーバーが 0\.3 秒で起動しませんでした。\n起動の途中だったので、キットが止めました。最後に書いた物:\n    starting\nこの PC の負荷は \d+（CPU \d+ 個）です。.*\n.*--wait 3/s)
  assert.notEqual(p.child.signalCode, null)
})

test('外から止められたプロセス（メモリ不足など）は、時間いっぱい待たずに「止まりました」と言う', async () => {
  const p = idle([])
  const t0 = Date.now()
  setTimeout(() => p.child.kill('SIGKILL'), 50)
  await assert.rejects(waitFor('サーバー', p, async () => false, 60_000), /サーバーが止まりました/)
  assert.ok(Date.now() - t0 < 30_000)
})

test('「混んでいるようです」と言うのは、負荷が CPU の数を超えている時だけ', () => {
  assert.match(lateWords(90_000, [], { load: 56, cores: 10 }), /まだ何も書いていないうちに.*\n.*混んでいるようです\n.*--wait 270/s)
  assert.doesNotMatch(lateWords(90_000, [], { load: 4, cores: 10 }), /混んでいる/)
})

test('--wait の秒数がそのまま使われ、秒数でなければ始める前に断る', { timeout: 120_000 }, () => {
  const kit = (wait: string[], env = {}) => {
    const r = spawnSync(process.execPath, [join(KIT, 'bin', 'acb-kit.mjs'), 'test', join(KIT, 'sample-acb-only', 'sample-time-sheet@0.1.0'), ...wait], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60_000 })
    return { status: r.status, out: r.stdout + r.stderr }
  }
  // One second is too short for any PC: the server is only being read.
  const short = kit(['--wait', '1'])
  assert.equal(short.status, 1)
  assert.match(short.out, /1 秒で起動しませんでした/)
  for (const bad of [['--wait', 'abc'], ['--wait', '0'], ['--wait']]) assert.match(kit(bad).out, /待つ秒数（--wait・ACB_KIT_WAIT）は 1〜3600 の整数です/)
  // Refused before a server is started: one left behind would keep the command from ending.
  assert.equal(kit([], { ACB_KIT_WAIT: '5m' }).status, 1)
})
