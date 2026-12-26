import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { VoiceHelperPool } from '../electron/voice-helper'
import { listDevices, probeCapabilities, PROBE_MESSAGES, VOICE_HELPER_ENV } from '../electron/voice-probe'
import { makeTempDir } from '../../shared/testing/temp-dirs'

// Fake helpers speak the acb-speech stdout protocol. `body` runs as node.
function withHelper(body: string, run: (cli: string) => Promise<void>) {
  const dir = makeTempDir('acb-voice-probe-')
  const cli = path.join(dir, 'helper')
  writeFileSync(cli, `#!${process.execPath}\nconst out = v => console.log(JSON.stringify(v));\n${body}\n`, { mode: 0o700 })
  return run(cli).finally(() => rmSync(dir, { recursive: true, force: true }))
}
const hang = 'setTimeout(() => {}, 60_000)'

test('probe: available, and the launch line is not mistaken for an answer', () => withHelper(
  `out({type:'launch',execToMainMs:12}); out({type:'available'})`,
  async cli => assert.deepEqual(await probeCapabilities(cli, 5000), { available: true })))

test('probe: a timeout is reported as a timeout and is retryable', () => withHelper(hang, async cli => {
  const started = Date.now()
  const caps = await probeCapabilities(cli, 300)
  assert.ok(Date.now() - started < 5000)
  assert.deepEqual(caps, { available: false, reason: PROBE_MESSAGES.timeout, retryable: true })
  assert.match(caps.reason!, /30秒以内に終わりませんでした/)
}))

test('probe: a helper that dies without saying why is a retryable failure, not a timeout', () => withHelper(
  'process.exit(1)',
  async cli => assert.deepEqual(await probeCapabilities(cli, 5000), { available: false, reason: PROBE_MESSAGES.failed, retryable: true })))

test('probe: helper-reported errors keep their message; only macOS < 26 is permanent', async () => {
  await withHelper(`out({type:'error',message:'日本語の音声認識モデルが未インストールです',code:2}); process.exit(1)`,
    async cli => assert.deepEqual(await probeCapabilities(cli, 5000), { available: false, reason: '日本語の音声認識モデルが未インストールです', retryable: true }))
  await withHelper(`out({type:'error',message:'音声入力にはmacOS 26以降が必要です',code:10}); process.exit(1)`,
    async cli => assert.deepEqual(await probeCapabilities(cli, 5000), { available: false, reason: '音声入力にはmacOS 26以降が必要です', retryable: false }))
})

test('probe: a missing helper is permanent (no retry offered)', async () => {
  assert.deepEqual(await probeCapabilities('/nonexistent/acb-speech', 5000), { available: false, reason: PROBE_MESSAGES.missing })
})

test('devices: list, timeout and failure are distinguished', async () => {
  await withHelper(`out({type:'launch',execToMainMs:3}); out({type:'devices',devices:[{id:'usb',name:'USB',isDefault:true},{id:7,name:'bad',isDefault:false}]})`,
    async cli => assert.deepEqual(await listDevices(cli, 5000), { ok: true, devices: [{ id: 'usb', name: 'USB', isDefault: true }] }))
  await withHelper(hang, async cli => assert.deepEqual(await listDevices(cli, 300), { ok: false, error: 'timeout' }))
  await withHelper(`out({type:'error',message:'x',code:5}); process.exit(1)`,
    async cli => assert.deepEqual(await listDevices(cli, 5000), { ok: false, error: 'failed' }))
  assert.deepEqual(await listDevices('/nonexistent/acb-speech', 5000), { ok: false, error: 'failed' })
})

test('every start of the helper hands over only the names it reads, never a key or a token of the app', async () => {
  const planted = { GITHUB_TOKEN: 'x', AWS_SECRET_ACCESS_KEY: 'x', AUTH_SECRET: 'x', ACB_SESSION: 'x', SSH_AUTH_SOCK: 'x', DYLD_LIBRARY_PATH: '/x', NODE_OPTIONS: '' }
  Object.assign(process.env, planted)
  try {
    await withHelper(`require('node:fs').writeFileSync(__dirname + '/env' + process.argv[2], JSON.stringify(Object.keys(process.env))); if (process.argv[2] === '--standby') { out({type:'standby-ready'}); process.stdin.resume() }`, async cli => {
      await probeCapabilities(cli, 30_000)
      await listDevices(cli, 30_000)
      const pool = new VoiceHelperPool(cli)
      const names = (mode: string) => { try { return JSON.parse(readFileSync(path.join(path.dirname(cli), `env${mode}`), 'utf8')) as string[] } catch { return null } }
      try {
        pool.warmUp()
        for (let i = 0; i < 1500 && !names('--standby'); i++) await delay(20)
        // /bin/sh, which starts it, sets these of its own.
        const allowed = new Set<string>([...VOICE_HELPER_ENV, 'PWD', 'OLDPWD', 'SHLVL', '_'])
        for (const mode of ['--probe', '--devices', '--standby']) {
          const got = names(mode)
          assert.ok(got?.includes('HOME'), mode)
          assert.deepEqual(got.filter(name => !allowed.has(name)), [], mode)
        }
      } finally { pool.dispose() }
    })
  } finally { for (const name of Object.keys(planted)) delete process.env[name] }
})
