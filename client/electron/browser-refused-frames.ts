/**
 * The empty frames a page is left with when the app refused to load them: a sandboxed one has no origin, so the write
 * gate does not count it as the site's and the AI cannot operate the page (`foreignFrameCount`). Their elements are taken
 * out once, after the page is loaded afresh for the AI and before it is first read. The guard itself is not changed: a
 * frame left here, or made again, stops the AI as before.
 *
 * Only an element that is all of these: an iframe of the page itself (shadow roots included, closed ones too) with a
 * `sandbox` without `allow-same-origin`; whose frame asked for an address the app refused a frame in this load; whose
 * document is still the empty one; and which measures 0 by 0.
 */

/** One DevTools command on the page; null: not done. */
type Command = (method: string, params: Record<string, unknown>) => Promise<unknown>

interface DomNode {
  nodeName?: string
  backendNodeId?: number
  frameId?: string
  attributes?: string[]
  documentURL?: string
  childNodeCount?: number
  children?: DomNode[]
  shadowRoots?: DomNode[]
  contentDocument?: DomNode
}

/** Run in a world of the app's own: the page's scripts cannot change what it measures. Checked and removed in one go. */
const MEASURE_AND_REMOVE = `function (remove) {
  const width = this.clientWidth, height = this.clientHeight
  const gone = remove && width === 0 && height === 0 && this.hasAttribute('sandbox') && !this.sandbox.contains('allow-same-origin')
  if (gone) this.remove()
  return { width, height, gone }
}`

/** How many times in one use of the AI the frames are taken out after the guard stopped on them. */
const AGAIN_LIMIT = 3
/**
 * How long one look at the frames may take, all of it: a page that answers nothing holds up no one. Given up on, nothing
 * more is asked of the page and the guard stops it as before.
 */
const SWEEP_MS = 2_000

/** The initial document of a frame nothing was loaded into or written to. */
function stillEmpty(doc: DomNode | undefined): boolean {
  if (doc?.documentURL !== 'about:blank') return false
  const root = doc.children ?? []
  if (root.length !== 1 || root[0].nodeName !== 'HTML') return false
  return (root[0].children ?? []).every(part =>
    (part.nodeName === 'HEAD' || part.nodeName === 'BODY') && !part.childNodeCount && !part.children?.length && !part.shadowRoots?.length)
}

function sandboxedApart(attributes: string[]): boolean {
  for (let i = 0; i < attributes.length; i += 2) {
    if (attributes[i] === 'sandbox') return !attributes[i + 1].toLowerCase().split(/\s+/).includes('allow-same-origin')
  }
  return false
}

interface Facts {
  requested: boolean
  refused: boolean
  empty: 'yes' | 'no' | 'unseen'
}

/** The page's own iframe elements sandboxed apart (a frame's document is not walked into). */
function sandboxed(node: DomNode, found: number[] = []): number[] {
  if (node.nodeName === 'IFRAME' && node.backendNodeId !== undefined && sandboxedApart(node.attributes ?? [])) found.push(node.backendNodeId)
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) sandboxed(child, found)
  return found
}

/**
 * One use of the AI's frames: what each asked to load and what the app refused are noted as they happen (nothing of the
 * page is watched), and the elements are taken out only when asked.
 *
 * @param o.heard what DevTools reported before now has been heard
 * @param o.removing called before an element may go: from then on the page is one the AI's use has changed
 * @param o.stopped the AI's use was stopped: nothing more is asked of the page
 */
export function createRefusedFrames(o: {
  command: Command
  heard: () => Promise<void>
  removing: () => void
  log: (line: string) => void
  stopped: () => boolean
  limitMs?: number
}) {
  /** By frame id, the address it last asked for (DevTools `Page.frameRequestedNavigation`). */
  const asked = new Map<string, string>()
  const refused = new Set<string>()
  let again = 0

  const factsOf = (node: DomNode | undefined): Facts => {
    const address = node?.frameId === undefined ? undefined : asked.get(node.frameId)
    return {
      requested: address !== undefined,
      refused: address !== undefined && refused.has(address),
      empty: !node?.contentDocument ? 'unseen' : stillEmpty(node.contentDocument) ? 'yes' : 'no',
    }
  }

  /** Each element looked at: gone, or why it stays (fixed words and sizes, never an address). */
  async function sweep(): Promise<{ removed: number; left: string[] }> {
    const none = { removed: 0, left: [] as string[] }
    const until = Date.now() + (o.limitMs ?? SWEEP_MS)
    let givenUp = false
    const over = () => (givenUp ||= o.stopped() || Date.now() >= until)
    /** `ask`, unless given up; null also when its answer did not come in time. */
    const within = async <T>(ask: () => Promise<T>): Promise<T | null> => {
      if (over()) return null
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([ask(), new Promise<null>(resolve => { timer = setTimeout(() => { givenUp = true; resolve(null) }, until - Date.now()) })])
      } finally {
        clearTimeout(timer)
      }
    }
    const command: Command = (method, params) => within(() => o.command(method, params))
    const gaveUp = () => ({ removed: 0, left: ['given up: no answer in time, or the AI was stopped'] })
    await within(o.heard)
    const doc = await command('DOM.getDocument', { depth: -1, pierce: true }) as { root?: DomNode } | null
    if (over()) return gaveUp()
    if (!doc?.root) return { ...none, left: ['the page could not be read'] }
    const nodes = sandboxed(doc.root)
    if (nodes.length === 0) return none
    const tree = await command('Page.getFrameTree', {}) as { frameTree?: { frame?: { id?: string } } } | null
    const frameId = tree?.frameTree?.frame?.id
    const world = frameId ? await command('Page.createIsolatedWorld', { frameId, worldName: 'acb-refused-frames' }) as { executionContextId?: number } | null : null
    if (over()) return gaveUp()
    if (world?.executionContextId === undefined) return { ...none, left: ['no world of our own could be made'] }
    let removed = 0
    const left: string[] = []
    for (const backendNodeId of nodes) {
      const node = await command('DOM.resolveNode', { backendNodeId, executionContextId: world.executionContextId }) as { object?: { objectId?: string } } | null
      // Asked right before, not taken from the page read above. The function below cannot ask it: the page's world does
      // not look into such a frame.
      const now = await command('DOM.describeNode', { backendNodeId, depth: -1, pierce: true }) as { node?: DomNode } | null
      if (over()) { left.push(...gaveUp().left); break }
      if (!node?.object?.objectId) { left.push('the element is gone or cannot be reached'); continue }
      const facts = factsOf(now?.node)
      const remove = facts.refused && facts.empty === 'yes'
      if (remove) o.removing()
      const answer = await command('Runtime.callFunctionOn', { objectId: node.object.objectId, functionDeclaration: MEASURE_AND_REMOVE, arguments: [{ value: remove }], returnByValue: true }) as { result?: { value?: { width?: number; height?: number; gone?: boolean } } } | null
      const value = answer?.result?.value
      if (value?.gone === true) { removed++; continue }
      left.push(`requested=${facts.requested ? 'yes' : 'no'} refused=${facts.refused ? 'yes' : 'no'} empty=${facts.empty} size=${Number(value?.width)}x${Number(value?.height)}`)
    }
    return { removed, left }
  }

  const tellRemoved = (removed: number, when: string) => {
    if (removed > 0) o.log(`[browser] empty frames the app had refused to load were taken out ${when}: ${removed}`)
  }

  return {
    asked: (frameId: string, address: string) => { asked.set(frameId, address) },
    /** A frame's move as the window saw it after its guards: kept only when they prevented it. */
    navigated: (event: { url: string; isMainFrame: boolean; defaultPrevented: boolean }) => {
      if (!event.isMainFrame && event.defaultPrevented) refused.add(event.url)
    },
    /** After the page was loaded afresh for the AI, before it is first read. */
    async afterLoad(): Promise<void> {
      // Nothing refused: nothing to take out, and nothing is asked of the page.
      if (refused.size === 0) return
      tellRemoved((await sweep()).removed, 'before the AI reads the page')
    },
    /** The guard stopped on a frame: taken out if it is one of these, at most `AGAIN_LIMIT` times; why not is logged. */
    async afterUnclean(): Promise<void> {
      if (again >= AGAIN_LIMIT) { o.log(`[browser] frames were taken out ${AGAIN_LIMIT} times in this use; no more`); return }
      if (refused.size === 0) { o.log('[browser] no frame was taken out: the app refused no frame in this use'); return }
      const { removed, left } = await sweep()
      if (removed > 0) { again++; tellRemoved(removed, 'after the guard stopped on them'); return }
      o.log(`[browser] no frame was taken out: ${left.length > 0 ? left.slice(0, 8).join('; ') : 'no frame element of the page is sandboxed apart'}`)
    },
  }
}
