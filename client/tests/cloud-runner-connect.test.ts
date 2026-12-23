// ［クラウドに自分の契約をつなぐ］ in main (electron/features/cloud-runner/ipc.ts): main opens exactly the runner's connect page
// the server named, in the system browser, and the renderer never gets that URL (its one-time pass would let another page
// connect a login to the member's runner) nor any server text; anything but a runner's connect page is never opened. The
// section reads only whether it is connected, which subscription, and until when (client/shared/cloud-runner.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCloudRunnerApi } from '../electron/features/cloud-runner/ipc'
import { cloudRunnerSectionView } from '../shared/cloud-runner'

const PASS = 'acbr.' + 'p'.repeat(80)
const RUNNER_URL = `https://runner.example.workers.dev/connect#t=${PASS}`

function harness(answer: { status: number; body: unknown } | 'offline') {
  const opened: string[] = []
  const logs: string[] = []
  const requests: Array<{ url: string; method: string; cookie: string | null }> = []
  const api = createCloudRunnerApi({
    baseUrl: () => 'https://acb.test',
    cookies: () => ['session=abc'],
    shell: { openExternal: async (url: string) => { opened.push(url) } },
    log: { warn: (line: string, fields?: unknown) => logs.push(`${line} ${JSON.stringify(fields ?? {})}`) },
    fetch: (async (url: string, init: RequestInit) => {
      if (answer === 'offline') throw new TypeError(`fetch failed ${RUNNER_URL}`)
      requests.push({ url, method: String(init.method ?? 'GET'), cookie: new Headers(init.headers).get('cookie') })
      return new Response(JSON.stringify(answer.body), { status: answer.status })
    }) as unknown as typeof fetch,
  })
  return { api, opened, logs, requests }
}

test('connect opens the runner\'s connect page in the browser and answers only { success: true }', async () => {
  const h = harness({ status: 200, body: { success: true, data: { url: RUNNER_URL } } })
  const r = await h.api.connect('co1')
  assert.deepEqual(r, { success: true })
  assert.deepEqual(h.opened, [RUNNER_URL])
  assert.deepEqual(h.requests, [{ url: 'https://acb.test/api/companies/co1/me/cloud-runner/connect', method: 'POST', cookie: 'session=abc' }])
  assert.ok(!JSON.stringify(r).includes(PASS))
  assert.ok(!h.logs.join('\n').includes(PASS))
})

test('a URL that is not a runner\'s connect page is never opened', async () => {
  for (const url of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'http://runner.example/connect', // http only on this machine
    'https://runner.example/somewhere-else',
    'https://user:pass@runner.example/connect',
    'https://runner.example/connect', // no one-time pass: not the runner's page
    `https://runner.example/connect?next=https://evil.example#t=${PASS}`,
    `https://runner.example/connect#t=${PASS}&x=<script>`,
    42,
    null,
  ]) {
    const h = harness({ status: 200, body: { data: { url } } })
    const r = await h.api.connect('co1')
    assert.equal(r.success, false, String(url))
    assert.deepEqual(h.opened, [], String(url))
  }
  const local = harness({ status: 200, body: { data: { url: `http://127.0.0.1:8787/connect#t=${PASS}` } } })
  assert.deepEqual(await local.api.connect('co1'), { success: true })
})

test('a refusal or an offline server answers a sentence built from the status and codes only, never the server\'s text', async () => {
  const refused = harness({ status: 503, body: { error: `secret ${PASS}`, code: 'CLOUD_NOT_SET_UP' } })
  const r = await refused.api.connect('co1')
  assert.deepEqual(r, { success: false, offline: false, error: 'この会社では、まだクラウドで動かせません。管理者に相談してください。' })
  assert.deepEqual(refused.opened, [])
  const off = harness('offline')
  const o = await off.api.status('co1')
  assert.equal(o.success, false)
  assert.ok(!JSON.stringify(o).includes(PASS) && !off.logs.join('\n').includes(PASS))
})

test('status reads the member\'s own runner and keeps only the facts the screen shows', async () => {
  const data = { setUp: true, connected: true, cli: 'claude', expiresAt: '2027-01-20T00:00:00.000Z', quotaWaitUntil: null, lastRunAt: null, login: 'never-shown' }
  const h = harness({ status: 200, body: { success: true, data } })
  const r = await h.api.status('co1')
  assert.deepEqual(h.requests, [{ url: 'https://acb.test/api/companies/co1/me/cloud-runner', method: 'GET', cookie: 'session=abc' }])
  assert.deepEqual(r, { success: true, data: { setUp: true, connected: true, cli: 'claude', expiresAt: '2027-01-20T00:00:00.000Z', quotaWaitUntil: null, lastRunAt: null, removing: false } })
})

test('the section says whether it is connected, which subscription, and offers the button in plain words', () => {
  const now = Date.parse('2026-12-21T00:00:00.000Z')
  const off = cloudRunnerSectionView({ setUp: true, connected: false, cli: null, expiresAt: null, quotaWaitUntil: null, lastRunAt: null, removing: false }, now)
  assert.equal(off.state, 'まだつないでいません。')
  assert.equal(off.connectLabel, 'クラウドに自分の契約をつなぐ')
  const on = cloudRunnerSectionView({ setUp: true, connected: true, cli: 'claude', expiresAt: '2027-01-20T00:00:00.000Z', quotaWaitUntil: null, lastRunAt: null, removing: false }, now)
  assert.equal(on.state, 'Claude の契約がつながっています。')
  assert.ok(on.details.some(d => d.startsWith('つながりの期限：')))
  const expired = cloudRunnerSectionView({ setUp: true, connected: true, cli: 'codex', expiresAt: '2026-12-01T00:00:00.000Z', quotaWaitUntil: null, lastRunAt: null, removing: false }, now)
  assert.ok(expired.details.some(d => d.includes('期限が切れています')))
  assert.equal(cloudRunnerSectionView({ setUp: false }, now).connectLabel, null)
  for (const v of [off, on, expired]) assert.ok(!/[A-Z_]{3,}|token|OAuth|トークン/.test([v.state, ...v.details].join('')))
})

test('disconnect says the login is gone only when the server says the cloud confirmed it; not yet, unreachable and an old server each say so', async () => {
  const done = harness({ status: 200, body: { success: true, data: { removed: true } } })
  assert.deepEqual(await done.api.disconnect('co1'), { success: true, removed: true })
  assert.deepEqual(done.requests, [{ url: 'https://acb.test/api/companies/co1/me/cloud-runner', method: 'DELETE', cookie: 'session=abc' }])
  assert.deepEqual(await harness({ status: 200, body: { success: true, data: { removed: false } } }).api.disconnect('co1'), { success: true, removed: false })
  assert.equal((await harness({ status: 200, body: { success: true, data: {} } }).api.disconnect('co1')).success, false)
  assert.equal((await harness('offline').api.disconnect('co1')).success, false)
  const old = await harness({ status: 404, body: null }).api.disconnect('co1')
  assert.ok(!old.success && old.error.includes('サーバーの更新が必要'))
})

test('while the removal is not confirmed the section says so, connected again or not, and the button is there only for something to cut', () => {
  const now = Date.parse('2026-12-21T00:00:00.000Z')
  const base = { setUp: true, connected: false, cli: null, expiresAt: null, quotaWaitUntil: null, lastRunAt: null, removing: true } as const
  const cut = cloudRunnerSectionView(base, now)
  assert.ok(cut.state.startsWith('つながりを切りました'))
  assert.ok(cut.details.some(d => d.includes('まだ消えたと確かめられていません')))
  assert.equal(cut.canDisconnect, false)
  const again = cloudRunnerSectionView({ ...base, connected: true, cli: 'claude' }, now)
  assert.equal(again.state, 'Claude の契約がつながっています。')
  assert.ok(again.details.some(d => d.includes('まだ消えたと確かめられていません')))
  assert.equal(again.canDisconnect, true)
})

test('the cloud not answering is told apart from the server not answering: only then can the member still disconnect', async () => {
  const r = await harness({ status: 503, body: { code: 'RUNNER_NOT_ANSWERED' } }).api.status('co1')
  assert.equal(!r.success && r.unanswered, true)
  const other = await harness({ status: 503, body: { code: 'CLOUD_NOT_SET_UP' } }).api.status('co1')
  assert.ok(!other.success && other.unanswered === undefined)
})
