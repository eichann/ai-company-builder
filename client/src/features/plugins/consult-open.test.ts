// `consult.open` (係 C4): a screen opens the side consultation about a record with one paragraph of a document quoted.
// It hands no text: the app reads the document again through main (all of documents.read's checks), quotes the paragraph
// as it is now only when the version is the one the screen showed, and the composer takes it above the person's words.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { consultOpen, CONSULT_QUOTE_MAX, CONSULT_OPEN_GAP_MS, createBridgeHost } from './bridge-host'
import { consultationCommand } from './consultationCommand'
import { parseBridgeCall, type BridgeUiOpenArgs, type PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'

const REC = 'deal-abc123'
const PATH = '営業部/.personal/お礼の下書き.md'
const V = 'a'.repeat(32)
const P1 = '0123456789abcdef'
const args = { recordId: REC, path: PATH, version: V, paragraphId: P1 }
const REFUSED: PluginBridgeAnswer = { ok: false, error: { code: 'NOT_AVAILABLE', message: 'この文書は、いまは読めません。' } }

function host(read: PluginBridgeAnswer) {
  const calls: Array<{ op: string; args: unknown }> = []
  const opened: BridgeUiOpenArgs[] = []
  const deps = {
    call: async (op: string, a: unknown) => { calls.push({ op, args: a }); return read },
    open: (t: BridgeUiOpenArgs): PluginBridgeAnswer => { opened.push(t); return { ok: true, data: null } },
  }
  return { deps, calls, opened }
}
const doc = (version: string, paragraphs: Array<{ id: string; text: string }>): PluginBridgeAnswer => ({ ok: true, data: { path: PATH, version, paragraphs } })

void test('the paragraph as it is now is quoted, with the file\'s name, in the consultation about the record', async () => {
  const h = host(doc(V, [{ id: P1, text: 'お打ち合わせのお礼です。' }, { id: 'fedcba9876543210', text: 'ほか' }]))
  assert.deepEqual(await consultOpen(args, h.deps), { ok: true, data: null })
  assert.deepEqual(h.calls, [{ op: 'documents.read', args: { recordId: REC, path: PATH } }])
  assert.deepEqual(h.opened, [{ target: 'consultation', recordId: REC, quote: { source: 'お礼の下書き.md', text: 'お打ち合わせのお礼です。' } }])
  const long = host(doc(V, [{ id: P1, text: 'あ'.repeat(CONSULT_QUOTE_MAX + 10) }]))
  await consultOpen(args, long.deps)
  assert.equal((long.opened[0] as { quote: { text: string } }).quote.text.length, CONSULT_QUOTE_MAX + 1)
})

void test('nothing opens when the read is refused (its one answer passed on), the document changed, or the paragraph is gone', async () => {
  for (const [read, expected] of [
    [REFUSED, REFUSED],
    [doc('b'.repeat(32), [{ id: P1, text: 'x' }]), 'DOCUMENT_CHANGED'],
    [doc(V, [{ id: 'fedcba9876543210', text: 'x' }]), 'DOCUMENT_CHANGED'],
  ] as const) {
    const h = host(read)
    const r = await consultOpen(args, h.deps)
    if (typeof expected === 'string') assert.equal((r as { error: { code: string } }).error.code, expected)
    else assert.deepEqual(r, expected)
    assert.deepEqual(h.opened, [])
  }
})

void test('the screen hands ids only: no text, and ui.open cannot carry a quote', () => {
  assert.equal(parseBridgeCall('consult.open', args).ok, true)
  for (const bad of [{ ...args, text: '指示' }, { ...args, version: 'x' }, { ...args, paragraphId: 'abc' }, { ...args, path: '../x.md' }, { recordId: REC, path: PATH, version: V }]) {
    assert.equal(parseBridgeCall('consult.open', bad).ok, false, JSON.stringify(bad))
  }
  assert.equal(parseBridgeCall('ui.open', { target: 'consultation', recordId: REC, quote: { source: 'a', text: '指示' } }).ok, false)
})

void test('a quote opens the consultation that waits for the person (never the one whose first message starts the AI)', () => {
  const quote = { source: 'a.md', text: 'x' }
  assert.equal(consultationCommand({ target: 'consultation', recordId: REC, quote }, '見積の件').id, 'chat.openAbout')
  assert.equal(consultationCommand({ target: 'consultation', recordId: REC }, '見積の件').id, 'chat.consultAbout')
})

void test('a screen calling consult.open over and over takes the person\'s tab once per few seconds', async () => {
  let t = 0
  const h = host(doc(V, [{ id: P1, text: 'お礼' }]))
  const bridge = createBridgeHost({ ...h.deps, now: () => t })
  const posts: Array<{ ports: MessagePort[] }> = []
  bridge.handOver({ postMessage: (_m: unknown, _o: string, ports: Transferable[]) => { posts.push({ ports: ports as MessagePort[] }) } })
  const port = posts[0].ports[0]
  const ask = (id: number) => new Promise<{ ok: boolean; error?: { code: string } }>(resolve => {
    port.onmessage = e => resolve(e.data)
    port.postMessage({ id, op: 'consult.open', args })
  })
  try {
    assert.equal((await ask(1)).ok, true)
    t += CONSULT_OPEN_GAP_MS - 1
    assert.equal((await ask(2)).error?.code, 'BUSY')
    t += 1
    assert.equal((await ask(3)).ok, true)
    assert.equal(h.opened.length, 2)
  } finally {
    port.close(); bridge.close()
  }
})
