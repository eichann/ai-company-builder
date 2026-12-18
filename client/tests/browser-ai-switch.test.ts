/**
 * The switch of 「ブラウザ操作」 as main composes it since D5 (agent-browser.md "This PC's registration"): on only while
 * the server last said this PC is `enabled` for the signed-in member. Nothing on this PC turns it on by itself: an old
 * hand-placed opt-in file (`<userData>/browser-ai-this-pc.json`, the transition's) has no effect, and a registration
 * stopped in the middle of a run stops the run before anything more is asked.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { lstepConnector } from '../connectors/lstep'
import { BROWSER_AI_BUILD_SWITCH } from '../shared/browser-ai'
import { createRegisteredPcSwitch, type BrowserAiSwitch } from '../electron/features/browser/ai-switch'
import { createBrowserDevice, createBrowserDeviceKey } from '../electron/features/browser/device'
import { wireBrowserPlans } from '../electron/features/browser/wire'
import type { IpcInvokeEvent, IpcRegistrar } from '../electron/ipc/registrar'
import type { SecretBox } from '../electron/services/api-key-store'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const SERVER = 'https://acb.example'
const USER = 'user_owner_1'
const COMPANY = 'company-1'
const PLAN = `bp_${'a'.repeat(32)}`
const HASH = `sha256:${'c'.repeat(64)}`
const SITE = { host: 'manager.linestep.net', level: 'write' as const, assetHosts: [] }
const lstep = lstepConnector()
/** The transition's opt-in file and a text that once turned the switch on for this member on this server. */
const OLD_OPT_IN_FILE = 'browser-ai-this-pc.json'
const oldOptIn = () => JSON.stringify({ browserAi: 'this-pc', server: SERVER, userId: USER, until: new Date(Date.now() + 86_400_000).toISOString() })

const box: SecretBox = {
  available: () => true,
  encrypt: (text: string) => Buffer.from(`sealed:${Buffer.from(text).toString('hex')}`),
  decrypt: (data: Buffer) => Buffer.from(data.toString().slice(7), 'hex').toString(),
}

/** This PC's registration as main composes it (device.ts), against a server that says `state` for this PC. */
function device(dir: string) {
  const answer = { state: 'none' as 'none' | 'pending' | 'enabled' | 'revoked' }
  const fetchFn = (async (input: string | URL | Request) => {
    const p = new URL(String(input)).pathname
    const data = p.endsWith('/browser-lines-mine') ? { lines: [] }
      : answer.state === 'none' ? { state: 'none' } : { id: 'bd_1', label: 'my PC', state: answer.state, userId: USER }
    return new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  const key = createBrowserDeviceKey({ box, dir: () => dir, server: () => SERVER })
  key.ensure()
  const pc = createBrowserDevice({ key, baseUrl: () => SERVER, cookies: () => ['s=1'], userId: () => USER, computerName: () => 'Mac', fetch: fetchFn })
  return { pc, answer }
}

function wired(dir: string, aiSwitch: BrowserAiSwitch, o: { fetch?: (url: string, init: RequestInit) => Promise<Response> } = {}) {
  const handlers = new Map<string, (event: IpcInvokeEvent, ...args: unknown[]) => Promise<unknown>>()
  const ipc = { handle: (c: string, h: (event: IpcInvokeEvent, ...args: unknown[]) => Promise<unknown>) => { handlers.set(c, h) }, on() {} } as unknown as IpcRegistrar
  const touched: string[] = []
  const wiring = wireBrowserPlans(ipc, {
    aiSwitch,
    fromMainWindow: () => true, baseUrl: () => SERVER, cookies: () => ['s=1'], userId: () => USER, userDataDir: () => dir,
    // The company's setting is on and lists the site; the AI is not stopped.
    windows: {
      siteNow: () => SITE,
      runWindow: () => { touched.push('run window'); return null },
      previewWindow: () => { touched.push('preview window'); return null },
    },
    stopped: () => false,
    connectors: { declarations: [lstep.declaration], checkers: lstep.checkers, readers: lstep.readers },
    operator: () => { touched.push('operator'); return null },
    cliPath: () => { touched.push('cli'); return '/bin/false' },
    parentEnv: () => ({}),
    fetch: (async (url: string, init: RequestInit) => {
      touched.push(`fetch ${new URL(url).pathname}`)
      if (o.fetch) return o.fetch(url, init)
      throw new Error('no server here')
    }) as unknown as typeof fetch,
    log: { warn() {} },
  })
  const event = { sender: { id: 1, isDestroyed: () => false, send() {} } } as unknown as IpcInvokeEvent
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args)
  return { wiring, call, touched }
}

test('an old opt-in file on disk turns nothing on: without an enabled registration the wiring reaches no site, operator or server', async () => {
  const dir = makeTempDir('acb-switch-')
  try {
    assert.equal(BROWSER_AI_BUILD_SWITCH, false, 'no build is on for everyone')
    fs.writeFileSync(path.join(dir, OLD_OPT_IN_FILE), oldOptIn())
    const { pc, answer } = device(dir)
    const aiSwitch = createRegisteredPcSwitch({ registered: () => pc.enabledHere() })
    for (const state of ['none', 'pending', 'revoked'] as const) {
      answer.state = state
      await pc.view(COMPANY)
      const { wiring, call, touched } = wired(dir, aiSwitch)
      assert.deepEqual(await call('browserPlans:run', COMPANY, PLAN, HASH), { ok: true, result: { outcome: 'refused', reason: 'off' } }, state)
      assert.deepEqual(await call('browserPlans:list', COMPANY), { ok: true, inbox: { plans: [], unsure: [] } }, state)
      assert.equal(wiring.requestAvailable(), false, `${state}: the consultation gets no request tool`)
      assert.deepEqual(await wiring.request({ companyId: COMPANY, conversationId: null, site: 'lstep', operation: 'reminder_step_add_template', hints: { targetHints: {}, changeHints: {}, reason: '' }, signal: new AbortController().signal }),
        { outcome: 'not-made', why: 'off' }, state)
      assert.deepEqual(touched, [], state)
    }
    // The same PC once enabled is on — the file plays no part either way.
    answer.state = 'enabled'
    await pc.view(COMPANY)
    assert.equal(aiSwitch(), true)
    fs.rmSync(path.join(dir, OLD_OPT_IN_FILE))
    assert.equal(aiSwitch(), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a switch whose registration check throws is off, never a throw into the caller', () => {
  const sw = createRegisteredPcSwitch({ registered: () => { throw new Error('the device store is gone') } })
  assert.equal(sw(), false)
})

test('ブラウザ操作の切り替えは、この PC の登録が有効なときだけ入る（アプリが自分で入れる道は無い）', () => {
  assert.equal(BROWSER_AI_BUILD_SWITCH, false)
  assert.equal(createRegisteredPcSwitch({ registered: () => false })(), false)
  assert.equal(createRegisteredPcSwitch({ registered: () => true })(), true)
})

test('with this PC enabled it is on (the tool exists, the inbox asks the server), and the registration stopped mid-run stops the run before anything more is asked', async () => {
  const dir = makeTempDir('acb-switch-')
  try {
    let registered = true
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    const { wiring, call, touched } = wired(dir, createRegisteredPcSwitch({ registered: () => registered }), {
      fetch: async url => {
        const p = new URL(url).pathname
        // An admin stops this PC while the approval is on its way.
        if (p.endsWith('/approve')) { registered = false; return json(200, { data: { state: 'approved' } }) }
        if (p.endsWith('/browser-plans-open')) return json(200, { data: { items: [], more: false } })
        if (p.endsWith('/browser-executions-waiting')) return json(200, { data: { items: [], next: null } })
        return json(500, {})
      },
    })
    assert.equal(wiring.requestAvailable(), true)
    await call('browserPlans:list', COMPANY)
    assert.deepEqual(touched.splice(0).sort(), [`fetch /api/companies/${COMPANY}/browser-executions-waiting`, `fetch /api/companies/${COMPANY}/browser-plans-open`])
    // ［任せる］: the approval is asked; then the switch is off — no claim, no window, no permit, nothing sent.
    assert.deepEqual(await call('browserPlans:run', COMPANY, PLAN, HASH), { ok: true, result: { outcome: 'refused', reason: 'context-changed' } })
    assert.deepEqual(touched, [`fetch /api/companies/${COMPANY}/browser-plans/${PLAN}/approve`])
    assert.equal(wiring.requestAvailable(), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
