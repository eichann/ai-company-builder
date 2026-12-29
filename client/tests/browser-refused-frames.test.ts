import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRefusedFrames } from '../electron/browser-refused-frames'

// The shapes are what Chromium answers for such frames (seen with a headless Chromium); the window itself is not run here.
const REFUSED = 'https://other.test/frame'
const emptyDocument = () => ({
  documentURL: 'about:blank',
  children: [{ nodeName: 'HTML', childNodeCount: 2, children: [{ nodeName: 'HEAD', childNodeCount: 0 }, { nodeName: 'BODY', childNodeCount: 0 }] }],
})
const frame = (over: Record<string, unknown> = {}) => ({
  nodeName: 'IFRAME', backendNodeId: 7, frameId: 'F', attributes: ['sandbox', 'allow-scripts', 'src', REFUSED], contentDocument: emptyDocument(), ...over,
})

function uses(element: () => unknown, o: { size?: [number, number]; later?: unknown } = {}) {
  const seen = { marked: false, removeAsked: false, gone: 0, lines: [] as string[] }
  const frames = createRefusedFrames({
    heard: async () => {},
    removing: () => { seen.marked = true },
    log: line => { seen.lines.push(line) },
    async command(method, params) {
      if (method === 'DOM.getDocument') return { root: { nodeName: '#document', children: [element()] } }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 3 }
      if (method === 'DOM.resolveNode') return { object: { objectId: 'o' } }
      if (method === 'DOM.describeNode') return { node: o.later ?? frame() }
      if (method === 'Runtime.callFunctionOn') {
        const [{ value: remove }] = params.arguments as [{ value: boolean }]
        if (remove) { seen.removeAsked = true; assert.equal(seen.marked, true, 'the page is marked as changed before anything can go') }
        // The function the page would run, run here on a stand-in element.
        const [clientWidth, clientHeight] = o.size ?? [0, 0]
        const standIn = { clientWidth, clientHeight, hasAttribute: () => true, sandbox: { contains: () => false }, remove: () => { seen.gone++ } }
        const fn = new Function(`return (${params.functionDeclaration as string})`)() as (this: unknown, remove: boolean) => unknown
        return { result: { value: fn.call(standIn, remove) } }
      }
      return null
    },
  })
  return { frames, seen }
}

async function run(element: unknown, o: { asked?: [string, string][]; refused?: string[]; size?: [number, number]; later?: unknown } = {}) {
  // Asked again about one element, the page answers with the iframe itself, also when it sits in a shadow root.
  type Node = { nodeName: string; children?: Node[]; shadowRoots?: Node[] }
  const inner = (node: Node): Node => node.nodeName === 'IFRAME' ? node : inner((node.shadowRoots ?? node.children)![0])
  const { frames, seen } = uses(() => element, { size: o.size, later: o.later ?? inner(element as Node) })
  for (const [id, address] of o.asked ?? [['F', REFUSED]]) frames.asked(id, address)
  for (const address of o.refused ?? [REFUSED]) frames.refusedFrame(address)
  await frames.afterLoad()
  return { removed: seen.gone, marked: seen.marked, asksToRemove: seen.removeAsked }
}

const kept = { removed: 0, marked: false, asksToRemove: false }

test('a refused, empty frame sandboxed apart is taken out, also one in a closed shadow root', async () => {
  const gone = { removed: 1, marked: true, asksToRemove: true }
  assert.deepEqual(await run(frame()), gone)
  assert.deepEqual(await run({ nodeName: 'DIV', shadowRoots: [{ nodeName: '#document-fragment', children: [frame()] }] }), gone)
})

test('a frame that keeps its origin, or has no sandbox, stays', async () => {
  assert.deepEqual(await run(frame({ attributes: ['sandbox', 'allow-scripts Allow-Same-Origin'] })), kept)
  assert.deepEqual(await run(frame({ attributes: ['src', REFUSED] })), kept)
})

test('a frame with anything in it, or whose document is not there to see, stays', async () => {
  const written = emptyDocument()
  written.children[0].children[1].childNodeCount = 1
  assert.deepEqual(await run(frame({ contentDocument: written })), kept)
  assert.deepEqual(await run(frame({ contentDocument: { ...emptyDocument(), documentURL: REFUSED } })), kept)
  assert.deepEqual(await run(frame({ contentDocument: undefined })), kept)
})

test('a frame the app is not known to have refused stays', async () => {
  assert.deepEqual(await run(frame(), { refused: ['https://other.test/another'] }), kept)
  assert.deepEqual(await run(frame(), { asked: [] }), kept)
  assert.deepEqual(await run(frame(), { asked: [['G', REFUSED]] }), kept)
})

test('a frame with a width or a height stays', async () => {
  assert.equal((await run(frame(), { size: [1, 0] })).removed, 0)
  assert.equal((await run(frame(), { size: [0, 1] })).removed, 0)
})

test('a frame that changed after it was picked stays', async () => {
  assert.deepEqual(await run(frame(), { later: frame({ contentDocument: { ...emptyDocument(), documentURL: REFUSED } }) }), kept)
})

test('after the guard stopped, frames are taken out at most three times in one use', async () => {
  const { frames, seen } = uses(() => frame())
  frames.asked('F', REFUSED)
  frames.refusedFrame(REFUSED)
  await frames.afterLoad()
  for (let i = 0; i < 5; i++) await frames.afterUnclean()
  assert.equal(seen.gone, 4, 'once after the load, then three times')
  assert.match(seen.lines.at(-1)!, /no more/)
})

test('a frame left in place is logged with what did not hold, never an address', async () => {
  const said = async (o: { asked?: boolean; refused?: boolean; size?: [number, number] }) => {
    const { frames, seen } = uses(() => frame(), { size: o.size })
    if (o.asked !== false) frames.asked('F', REFUSED)
    if (o.refused !== false) frames.refusedFrame(REFUSED)
    await frames.afterUnclean()
    assert.equal(seen.lines.join().includes('other.test'), false)
    return seen.lines.join()
  }
  assert.match(await said({ asked: false }), /requested=no refused=no empty=yes size=0x0/)
  assert.match(await said({ refused: false }), /requested=yes refused=no empty=yes size=0x0/)
  assert.match(await said({ size: [1, 1] }), /requested=yes refused=yes empty=yes size=1x1/)
  const none = uses(() => frame({ attributes: ['src', REFUSED] }))
  await none.frames.afterUnclean()
  assert.match(none.seen.lines.join(), /no frame element of the page is sandboxed apart/)
})
