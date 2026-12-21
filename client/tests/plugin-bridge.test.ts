// The bridge of a plugin's screen (stage 4b A5, .claude/rules/plugin-frame.md): a call is
// `{ id, op, args }` with one of bridge 1's ops and exactly the keys B6's route takes; main forwards
// it to the server with the member's session and the plugin of the frame the app created (never
// what the frame says), only for a package the app keeps for that company; a frame's page never
// navigates.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseBridgeMessage, pluginFrameNavigationAllowed } from '../shared/plugin-bridge'
import { createPluginBridgeApi } from '../electron/features/plugins/bridge-ipc'
import { PLUGIN_BRIDGE_OPS, PLUGIN_BRIDGE_REFUSED, PLUGIN_BRIDGE_V2_OPS } from '../../shared/types/plugin-bridge'
import { bridgeArgKeys } from '../../shared/types/plugin-bridge-args'
import { BRIDGE_OPS } from '../shared/plugin-bridge-ops'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const quiet = { warn: () => {} }
const REC = 'program_plan-abc123'

test('only bridge 1\'s ops with exactly their keys are read; anything else is refused with a reason', () => {
  // The server's ops (B6) and the core screen's ui.open; nothing else.
  assert.deepEqual([...BRIDGE_OPS].sort(), [...PLUGIN_BRIDGE_OPS, 'ui.open'].sort())
  const ok = (op: string, args: unknown) => parseBridgeMessage({ id: 1, op, args })
  assert.equal(ok('records.query', { type: 'program_plan', state: ['open'], limit: 20 }).ok, true)
  assert.equal(ok('records.get', { recordId: REC }).ok, true)
  assert.equal(ok('records.act', { recordId: REC, action: 'choose', expectedVersion: 3, args: { note_text: 'a' } }).ok, true)
  assert.equal(ok('approvals.request', { operation: 'update_plan', recordId: REC, input: { expectedVersion: 1, fields: {} } }).ok, true)
  assert.equal(ok('approvals.request', { operation: 'create_plan', recordId: null, input: {} }).ok, true)
  assert.equal(ok('ui.open', { target: 'file', path: '企画/構成.md' }).ok, true)

  const refused = (data: unknown) => { const r = parseBridgeMessage(data); assert.equal(r.ok, false, JSON.stringify(data)); return r as Extract<typeof r, { ok: false }> }
  // Approving, sending, files, network, settings: not bridge operations.
  for (const op of ['approvals.approve', 'outbound.send', 'fs.read', 'net.fetch', 'settings.get', 'records.delete', 'deliverables.read', '__proto__', 'toString']) {
    assert.equal(refused({ id: 'a', op, args: {} }).code, 'UNKNOWN_OP', op)
  }
  // The plugin cannot speak for the person or the AI, attach files or claim a decision's basis.
  for (const extra of [{ actor: { kind: 'ai' } }, { proposedBy: 'ai' }, { attachments: [] }, { via: 'screen' }, { conversationId: 'x' }]) {
    assert.equal(refused({ id: 2, op: 'records.act', args: { recordId: REC, action: 'choose', expectedVersion: 1, ...extra } }).code, 'BAD_REQUEST')
  }
  // The plugin cannot name itself either.
  assert.equal(refused({ id: 3, op: 'records.get', args: { recordId: REC }, plugin: 'other' }).code, 'BAD_REQUEST')
  assert.equal(refused({ id: 4, op: 'records.get', args: { recordId: '../x' } }).code, 'BAD_REQUEST')
  assert.equal(refused({ id: 5, op: 'records.query', args: { state: ['open'] } }).code, 'BAD_REQUEST')
  assert.equal(refused({ id: 6, op: 'approvals.request', args: { operation: 'update_plan', recordId: REC } }).code, 'BAD_REQUEST')
  assert.equal(refused({ id: 9, op: 'ui.open', args: { target: 'file', path: '../.env' } }).code, 'BAD_REQUEST')
  assert.equal(refused({ id: 7, op: 'ui.open', args: { target: 'url', url: 'https://example.com' } }).code, 'BAD_REQUEST')
  assert.equal(refused({ id: 8, op: 'records.query', args: { text: 'x'.repeat(70_000) } }).code, 'BAD_REQUEST')
  // No usable id: no answer at all.
  for (const bad of [null, [], 'x', { op: 'records.get' }, { id: {}, op: 'records.get' }, { id: 'a b', op: 'records.get' }]) assert.equal(refused(bad).id, null)
})

test('bridge 2\'s ops are read with exactly their keys: counts and sums, names, my roles, a declared create', () => {
  const ok = (op: string, args: unknown) => parseBridgeMessage({ id: 1, op, args })
  const bad = (op: string, args: unknown) => { const r = parseBridgeMessage({ id: 1, op, args }); assert.equal(r.ok, false, `${op} ${JSON.stringify(args)}`); return (r as { code: string }).code }
  assert.equal(ok('records.count', { type: 'mentor_resource', by: 'mentor', state: ['open'], fields: { kind: 'a' } }).ok, true)
  assert.equal(ok('records.sum', { type: 'mentor_resource', field: 'hours', by: 'mentor' }).ok, true)
  assert.equal(ok('people.names', { ids: ['u-1', 'u_2'] }).ok, true)
  assert.equal(ok('me.roles', {}).ok, true)
  assert.equal(ok('records.create', { type: 'mentor_resource', title: '面談の枠', requestId: 'req-00000001', fields: { hours: 2 }, links: { mentor: REC }, folder: '営業部' }).ok, true)
  assert.equal(bad('records.sum', { type: 'mentor_resource' }), 'BAD_REQUEST')
  assert.equal(bad('people.names', { ids: [] }), 'BAD_REQUEST')
  assert.equal(bad('people.names', { ids: ['../x'] }), 'BAD_REQUEST')
  assert.equal(bad('me.roles', { userId: 'someone-else' }), 'BAD_REQUEST')
  // A create names no actor, owner, state or place outside the declared ones, and always carries its own id.
  assert.equal(bad('records.create', { type: 'mentor_resource', title: '面談の枠' }), 'BAD_REQUEST')
  assert.equal(bad('records.create', { type: 'mentor_resource', title: '面談の枠', requestId: 'short' }), 'BAD_REQUEST')
  // Holes in a list are not ids (JSON would send them as null), however the list is dressed.
  assert.equal(bad('people.names', { ids: new Array(1) }), 'BAD_REQUEST')
  assert.equal(bad('people.names', { ids: Object.assign(new Array(1), { info: true }) }), 'BAD_REQUEST')
  // Bounds: 200 ids, a request id of 8–64, a title by the engine's rule, field and group names.
  assert.equal(ok('people.names', { ids: Array.from({ length: 200 }, (_, i) => `u-${i}`) }).ok, true)
  assert.equal(bad('people.names', { ids: Array.from({ length: 201 }, (_, i) => `u-${i}`) }), 'BAD_REQUEST')
  const create = (extra: Record<string, unknown>) => ({ type: 'mentor_resource', title: '面談の枠', requestId: 'req-00000001', ...extra })
  assert.equal(ok('records.create', create({ requestId: 'r'.repeat(64) })).ok, true)
  assert.equal(bad('records.create', create({ requestId: 'r'.repeat(65) })), 'BAD_REQUEST')
  for (const title of ['', '   ', '二行の\n件名', 'x'.repeat(201)]) assert.equal(bad('records.create', create({ title })), 'BAD_REQUEST', JSON.stringify(title))
  assert.equal(ok('records.create', create({ fields: { labels: ['営業', '至急'] } })).ok, true)
  assert.equal(bad('records.create', create({ fields: { 'Bad-Name': 1 } })), 'BAD_REQUEST')
  assert.equal(bad('records.create', create({ fields: { nested: { a: 1 } } })), 'BAD_REQUEST')
  assert.equal(bad('records.count', { type: 'mentor_resource', by: 'Not A Field' }), 'BAD_REQUEST')
  // Each new op's keys, exactly (the server's contract is compared below once it lists them).
  assert.deepEqual(Object.fromEntries(PLUGIN_BRIDGE_V2_OPS.map(op => [op, bridgeArgKeys(op)])), {
    'records.count': { keys: ['type', 'by', 'state', 'fields'], required: ['type'] },
    'records.sum': { keys: ['type', 'field', 'by', 'state', 'fields'], required: ['type', 'field'] },
    'people.names': { keys: ['ids'], required: ['ids'] },
    'me.roles': { keys: [], required: [] },
    'records.create': { keys: ['type', 'title', 'requestId', 'fields', 'links', 'folder', 'computed'], required: ['type', 'title', 'requestId'] },
  })
  // Bridge 3: a 業務の関数 takes its name and plain values only (never a record, a list or another plugin).
  assert.deepEqual(bridgeArgKeys('compute.run'), { keys: ['name', 'input'], required: ['name'] })
  // The answer a screen showed rides on the action, create or request it confirms (the server computes it again).
  const computed = { name: 'discount_approval', input: { discount_rate: 16 }, answer: { needs_approval: true } }
  assert.equal(ok('records.act', { recordId: 'deal-000001', action: 'win', expectedVersion: 1, computed }).ok, true)
  assert.equal(ok('approvals.request', { recordId: null, operation: 'update_deal', input: {}, computed }).ok, true)
  for (const bad2 of [{ ...computed, extra: 1 }, { name: 'Bad Name', answer: {} }, { name: 'x', answer: [1] }, { name: 'x', input: { a: { b: 1 } }, answer: {} }]) {
    assert.equal(bad('records.act', { recordId: 'deal-000001', action: 'win', expectedVersion: 1, computed: bad2 }), 'BAD_REQUEST', JSON.stringify(bad2))
  }
  assert.equal(ok('compute.run', { name: 'discount_approval', input: { discount_rate: 16, customer: 'A社', urgent: false, note: null } }).ok, true)
  for (const args of [{}, { name: 'Bad Name' }, { name: 'x', input: { nested: { a: 1 } } }, { name: 'x', input: { rows: [1, 2] } }, { name: 'x', input: [] }, { name: 'x', pluginId: 'other' }, { name: 'x', recordId: 'deal-000001' }]) {
    assert.equal(bad('compute.run', args), 'BAD_REQUEST', JSON.stringify(args))
  }
  for (const extra of [{ state: 'done' }, { personal: true }, { members: ['u-1'] }, { place: 'company' }, { actor: { kind: 'ai' } }, { folder: '../x' }, { owner: 'u-1' }, { pluginId: 'other' }]) {
    assert.equal(bad('records.create', { type: 'mentor_resource', title: '面談の枠', requestId: 'req-00000001', ...extra }), 'BAD_REQUEST', JSON.stringify(extra))
  }
})

test('the app reads each server op with the keys the server\'s released contract lists (none more, at least its required ones)', () => {
  const contract = JSON.parse(readFileSync(join(import.meta.dirname, '../../shared/types/operations-contract.json'), 'utf8')) as {
    operations: Array<{ name: string; surfaces: string[]; input: { properties?: Record<string, unknown>; required?: string[] } }>
  }
  const bridgeOps = contract.operations.filter(o => o.surfaces.includes('bridge'))
  // Every op the server answers on the bridge is one this app reads (an op it does not know would be refused here).
  for (const o of bridgeOps) assert.ok((PLUGIN_BRIDGE_OPS as readonly string[]).includes(o.name), o.name)
  for (const o of bridgeOps) {
    const app = bridgeArgKeys(o.name as (typeof PLUGIN_BRIDGE_OPS)[number])
    assert.deepEqual([...app.keys].sort(), Object.keys(o.input.properties ?? {}).sort(), `${o.name}: keys`)
    // What the server requires, the app requires too (the app may ask more: records.act's expectedVersion, the engine's).
    for (const k of o.input.required ?? []) assert.ok(app.required.includes(k), `${o.name}: ${k} required`)
  }
})

function bridge(answer: { status: number; body: unknown } | 'down', kept = true) {
  const sent: Array<{ url: string; init: RequestInit }> = []
  const api = createPluginBridgeApi({
    baseUrl: () => 'https://acb.example',
    cookies: () => ['session=s1'],
    keeps: (id, version, companyId) => kept && id === 'planning' && version === '0.1.0' && companyId === 'c1',
    isMainWindow: () => true,
    log: quiet,
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, init })
      if (answer === 'down') throw new Error('ECONNREFUSED')
      return new Response(JSON.stringify(answer.body), { status: answer.status })
    }) as unknown as typeof fetch,
  })
  return { api, sent }
}

test('main sends B6\'s request with the session and the plugin of the frame the app created', async () => {
  const b = bridge({ status: 200, body: { success: true, data: { total: 0, records: [] } } })
  const answer = await b.api.call('c1', { id: 'planning', version: '0.1.0' }, 'records.query', { type: 'program_plan' })
  assert.deepEqual(answer, { ok: true, data: { total: 0, records: [] } })
  assert.equal(b.sent.length, 1)
  assert.equal(b.sent[0].url, 'https://acb.example/api/companies/c1/plugin-bridge')
  assert.equal((b.sent[0].init.headers as Record<string, string>).Cookie, 'session=s1')
  assert.deepEqual(JSON.parse(String(b.sent[0].init.body)), { pluginId: 'planning', version: '0.1.0', op: 'records.query', args: { type: 'program_plan' } })
})

test('main refuses before the server: a package the company does not list, an unknown op, ui.open, bad arguments', async () => {
  const notKept = bridge({ status: 200, body: {} }, false)
  assert.equal(((await notKept.api.call('c1', { id: 'planning', version: '0.1.0' }, 'records.get', { recordId: REC })) as { error: { code: string } }).error.code, 'NOT_AVAILABLE')
  const b = bridge({ status: 200, body: {} })
  assert.equal(((await b.api.call('c2', { id: 'planning', version: '0.1.0' }, 'records.get', { recordId: REC })) as { error: { code: string } }).error.code, 'NOT_AVAILABLE')
  assert.equal(((await b.api.call('c1', { id: 'planning', version: '0.1.0' }, 'approvals.approve', {})) as { error: { code: string } }).error.code, 'UNKNOWN_OP')
  assert.equal(((await b.api.call('c1', { id: 'planning', version: '0.1.0' }, 'ui.open', { target: 'record', recordId: REC })) as { error: { code: string } }).error.code, 'UNKNOWN_OP')
  assert.equal(((await b.api.call('c1', { id: 'planning', version: '0.1.0' }, 'records.act', { recordId: REC })) as { error: { code: string } }).error.code, 'BAD_REQUEST')
  assert.equal(((await b.api.call('../c1', { id: 'planning', version: '0.1.0' }, 'records.get', { recordId: REC })) as { error: { code: string } }).error.code, 'BAD_REQUEST')
  assert.equal(b.sent.length + notKept.sent.length, 0)
})

test('the server\'s refusal reaches the frame as its code and words; a server down is 「つながっていません」', async () => {
  const refused = bridge({ status: 403, body: PLUGIN_BRIDGE_REFUSED })
  assert.deepEqual(await refused.api.call('c1', { id: 'planning', version: '0.1.0' }, 'records.get', { recordId: REC }), { ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: PLUGIN_BRIDGE_REFUSED.error } })
  const down = bridge('down')
  const answer = await down.api.call('c1', { id: 'planning', version: '0.1.0' }, 'records.get', { recordId: REC })
  assert.equal(answer.ok, false)
  assert.equal((answer as { error: { code: string } }).error.code, 'OFFLINE')
})

test('a frame showing a plugin\'s page navigates nowhere; only the app\'s own frame loads one', () => {
  const page = 'acb-plugin://planning/0.1.0/ui/index.html'
  assert.equal(pluginFrameNavigationAllowed('', page), true)
  assert.equal(pluginFrameNavigationAllowed('about:blank', page), true)
  assert.equal(pluginFrameNavigationAllowed('', 'acb-plugin://planning/0.1.0/plugin.yaml'), false)
  for (const target of ['acb-plugin://planning/0.1.0/ui/other.html', 'acb-plugin://other/1.0.0/ui/index.html', 'https://example.com/', 'file:///etc/passwd', 'about:blank']) {
    assert.equal(pluginFrameNavigationAllowed(page, target), false, target)
  }
  // Other frames (the PDF preview) are not this rule's.
  assert.equal(pluginFrameNavigationAllowed('blob:file:///x', 'blob:file:///y'), true)
})
