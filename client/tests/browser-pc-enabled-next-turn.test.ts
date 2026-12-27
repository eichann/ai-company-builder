/**
 * This PC made usable by an administrator while the app stays open (the 12/23 run-through, gap 22): the very next
 * consultation turn has the browser tools — the registration is asked again before the turn decides its tools, instead
 * of only by the periodic refresh that no turn waits for. Asked only when it can change something (a key here, the
 * switch off), and not on every turn of a PC that stays waiting.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createBrowserDevice, createBrowserDeviceKey } from '../electron/features/browser/device'
import { createFreshBeforeTurn, createRegisteredPcSwitch } from '../electron/features/browser/ai-switch'
import type { SecretBox } from '../electron/services/api-key-store'
import { createChatServerConfig, type ChatServerConfigDeps } from '../electron/features/chat/server-config'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const SERVER = 'https://acb.example'
const CO = 'co-1'

const box = (): SecretBox => ({
  available: () => true,
  encrypt: (text: string) => Buffer.from(`sealed:${Buffer.from(text).toString('hex')}`),
  decrypt: (data: Buffer) => Buffer.from(data.toString().slice(7), 'hex').toString(),
})

function world(opts: { withKey: boolean }) {
  const dir = makeTempDir('acb-pc-next-turn-')
  let state = 'pending'
  const asked: string[] = []
  const fetchFn = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname
    asked.push(path)
    const data = path.endsWith('/browser-devices-me') ? { id: 'bd_1', label: 'pc', state } : { lines: [] }
    return new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  const key = createBrowserDeviceKey({ box: box(), dir: () => dir, server: () => SERVER })
  if (opts.withKey) key.ensure()
  const device = createBrowserDevice({ key, baseUrl: () => SERVER, cookies: () => ['s=1'], userId: () => 'u1', computerName: () => 'pc', fetch: fetchFn })
  const aiSwitch = createRegisteredPcSwitch({ registered: () => device.enabledHere() })
  let now = 0
  const fresh = createFreshBeforeTurn({ on: device.enabledFor, hasKey: () => key.header() !== null, ask: c => device.view(c), now: () => now })
  return {
    device, aiSwitch, fresh, asked,
    enable: () => { state = 'enabled' },
    later: (ms: number) => { now += ms },
    done: () => fs.rmSync(dir, { recursive: true, force: true }),
  }
}

test('an administrator makes this PC usable while the app is open: the next turn has the browser tools, no restart', async () => {
  const w = world({ withKey: true })
  try {
    await w.device.view(CO)
    assert.equal(w.aiSwitch(), false, 'waiting for the administrator: no tools')
    w.enable()
    w.later(60_000)
    await w.fresh(CO)
    assert.equal(w.aiSwitch(), true, 'the turn right after the administrator\'s press decides its tools with the PC usable')
  } finally { w.done() }
})

test('asked only when it can change something, and a waiting PC is not asked on every turn', async () => {
  const none = world({ withKey: false })
  try {
    await none.fresh(CO)
    assert.equal(none.asked.length, 0, 'no key: there is no registration to ask about')
  } finally { none.done() }

  const w = world({ withKey: true })
  try {
    await w.fresh(CO)
    const first = w.asked.length
    assert.ok(first > 0)
    await w.fresh(CO)
    assert.equal(w.asked.length, first, 'a second turn moments later does not ask again')
    w.later(10_000)
    w.enable()
    await w.fresh(CO)
    assert.equal(w.aiSwitch(), true)
    const after = w.asked.length
    w.later(10_000)
    await w.fresh(CO)
    assert.equal(w.asked.length, after, 'usable already: nothing is asked before a turn')
  } finally { w.done() }
})

test('usable in another company is no answer for this one: it is asked for the turn\'s own company', async () => {
  const asked: string[] = []
  const fresh = createFreshBeforeTurn({ on: c => c === 'co-2', hasKey: () => true, ask: async (c) => { asked.push(c) } })
  await fresh('co-2')
  await fresh(CO)
  assert.deepEqual(asked, [CO])
})

test('a server that does not answer in time never holds the turn up for long', async () => {
  const fresh = createFreshBeforeTurn({ on: () => false, hasKey: () => true, ask: () => new Promise(() => {}), budgetMs: 20 })
  const started = Date.now()
  await fresh(CO)
  assert.ok(Date.now() - started < 1_000)
})

test('the chat server\'s before-turn step waits for that answer (with or without the emergency stop wired), so the tools are decided after it', async () => {
  for (const withStop of [true, false]) {
    let answered = false
    const deps = {
      ...(withStop ? { agentStop: { prepareTurn: async () => ({ toolStopped: () => null }), oneShotAiAllowed: () => true } } : {}),
      browserFreshBeforeTurn: async () => { await new Promise(r => setTimeout(r, 20)); answered = true },
      claudeCli: {}, config: { load: () => ({}) }, shellEnv: { env: () => ({}) },
    } as unknown as ChatServerConfigDeps
    const config = createChatServerConfig(deps)
    const stop = await config.prepareAgentStop!(CO)
    assert.equal(answered, true, withStop ? 'with the stop' : 'without the stop')
    assert.equal(stop.refused, undefined)
    assert.equal(stop.toolStopped('other'), null)
  }
})
