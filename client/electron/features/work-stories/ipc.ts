// The card of a 「仕事の説明」 (client/shared/work-story-card.ts), from main: read, or pressed by the person before the main window.
// The server decides everything, with the member's session; nothing is kept here. After a press the story is read again:
// the card shows what it is, never what the press hoped for.
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { StoryVersion, StoryRead } from '../../../../shared/types/work-stories'
import { chooseStory, readStoryPress, STORY_ID_RE, STORY_WORDS as W, type StoryCardNow, type StoryCardResult, type StoryPress } from '../../../shared/work-story-card'

export interface WorkStoryDeps {
  baseUrl: () => string
  cookies: () => string[]
  userId: () => string | null
  /** Something was pressed: the lists read again. */
  pressed: (companyId: string) => void
  fetch?: typeof fetch
  timeoutMs?: number
}

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/
type Answer = { status: number; body: { data?: unknown; error?: unknown; code?: unknown } | null } | null

/** Where each press goes, and what goes with it: everything on it but its own name and address. */
function addressed(press: Exclude<StoryPress, { kind: 'read' }>): [path: string, body: unknown] {
  const body: Record<string, unknown> = { ...press }
  delete body.kind
  switch (press.kind) {
    case 'handOver': delete body.of; return ['/hand-over', { ...body, ...press.of }]
    case 'propose': return ['/propose', body]
    case 'agree': delete body.version; return [`/versions/${press.version}/agree`, body]
    case 'discard': return ['/discard-draft', body]
  }
}

export function createWorkStoryHttp(deps: WorkStoryDeps) {
  async function call(companyId: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await (deps.fetch ?? fetch)(`${base}/api/companies/${companyId}/work-stories/${path}`, {
        method, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, body: await res.json().catch(() => null) as NonNullable<Answer>['body'] }
    } catch { return null }
  }
  const got = <T>(a: Answer): T | null | undefined => (a?.status === 200 ? a.body?.data as T : a?.status === 404 ? null : undefined)

  /** null: the member does not see it (any more). undefined: not read. */
  async function now(companyId: string, id: string, asked?: number): Promise<StoryCardNow | null | undefined> {
    const me = deps.userId()
    const view = got<StoryRead>(await call(companyId, 'GET', id))
    if (!view || !me) return view === null ? null : undefined
    const choice = chooseStory(view, me, asked)
    const textOf = async (version: number | null) => (version === null ? { story: null } : got<StoryVersion>(await call(companyId, 'GET', `${id}/versions/${version}`)))
    const [shown, against] = await Promise.all([textOf(choice?.version ?? null), textOf(choice?.against ?? null)])
    if (!shown || !against) return undefined
    return { view, me, choice, story: choice?.version === null ? view.draft?.story ?? null : shown.story, against: against.story }
  }

  async function card(companyId: string, id: string, press: StoryPress): Promise<StoryCardResult> {
    if (press.kind === 'read') {
      const n = await now(companyId, id, press.version)
      return n === undefined ? { ok: false, said: W.failed } : { ok: true, now: n }
    }
    const [path, body] = addressed(press)
    const a = await call(companyId, 'POST', `${id}${path}`, body)
    deps.pressed(companyId)
    const n = await now(companyId, id)
    const done = a?.body?.data as { removed?: unknown; task?: unknown } | null | undefined
    if (a?.status === 200) return { ok: true, ...(n === undefined ? {} : { now: n }), ...(done?.removed === true ? { removed: true as const } : {}), ...(done?.task === null ? { untold: true as const } : {}) }
    // Only what the story's own rules say (with a code) is for the member; a guard's words (`Unauthorized`…) are not.
    const refused = a && a.status >= 400 && a.status < 500 && a.status !== 401 && typeof a.body?.code === 'string' ? a.body.error : undefined
    const said = typeof refused === 'string' && refused.length <= 300 ? refused : n === undefined ? W.failed : W.unsure
    return { ok: false, said, ...(n !== undefined ? { now: n } : {}), ...(typeof refused === 'string' ? {} : { unanswered: true as const }) }
  }
  return { card }
}

export function registerWorkStoryIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: ReturnType<typeof createWorkStoryHttp> & {
  fromMainWindow: (event: E) => boolean
}): void {
  ipc.handle('workStory:card', async (event, companyId, storyId, press): Promise<StoryCardResult> => {
    const p = readStoryPress(press)
    return typeof companyId === 'string' && COMPANY.test(companyId) && typeof storyId === 'string' && STORY_ID_RE.test(storyId) && p && deps.fromMainWindow(event)
      ? deps.card(companyId, storyId, p) : { ok: false, said: W.notHere }
  })
}
