// 「サイトを使えるようにする」 (client/shared/browser-access.ts), from main: the card the AI may only draw, the asker's presses and an
// owner / admin's. The server decides everything (the member's session; server/src/services/browser-access-requests.ts):
//   - `offer`: the AI's `browser_site_ask`. The server reads the addresses first: no door there, or an address it cannot
//     read → no card, fixed words.
//   - `browserAccess:mine` (a window showing that consultation, or the main window): read / ask / withdraw / went on.
//     **What goes is what was on the card**: the press names the preview on screen; only the reason may differ (the person
//     wrote it there). This PC, when it is not registered, is registered with the press, as ［この PC を登録する］ does; the
//     card is then read again and nothing goes when anything else on it changed.
//   - `browserAccess:decide` (the main window only): the request as it is now, 使えるようにする on what was read, 見送る.
// A small file keeps which request each card became and its consultation, so the decision's notice opens that consultation;
// without it (another PC) the card can be pressed again and the server answers the same request while it waits.
import fs from 'node:fs'
import type { BrowserAccessAsk, BrowserAccessPreview, BrowserAccessRequestView, BrowserAccessRequestsView } from '../../../../shared/types/browser-access-requests'
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import { appCardPart, type AppCardSink } from '../../../shared/app-card'
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import type { BrowserPcResult, BrowserPcView } from '../../../shared/browser-device'
import type { BrowserPcAnswer } from './device'
import {
  accessFacts, accessSettled, registersPc, wholePreview, BROWSER_ACCESS_CARD, BROWSER_ACCESS_REQUEST_ID_RE, BROWSER_ACCESS_WORDS as W, readAccessAskCall,
  type BrowserAccessAskCall, type BrowserAccessAskState, type BrowserAccessCardRef, type BrowserAccessDecideResult, type BrowserAccessPressResult,
} from '../../../shared/browser-access'

/** A card's request, on this PC. `requestId` null: pressed, and the answer never came — or (`wentOn`) there was nothing to ask. */
export interface AskedCard { cardId: string; companyId: string; userId: string; conversationId: string | null; requestId: string | null; asks: BrowserAccessAsk[]; hosts: string[]; wentOn?: true }
export interface AskedCards { all(): AskedCard[]; put(card: AskedCard): void }
const KEPT = 200

export function fileAskedCards(file: () => string): AskedCards {
  const all = (): AskedCard[] => {
    try {
      const v = JSON.parse(fs.readFileSync(file(), 'utf8')) as unknown
      return Array.isArray(v) ? v.filter((c): c is AskedCard => !!c && typeof c === 'object' && typeof (c as AskedCard).cardId === 'string'
        && typeof (c as AskedCard).userId === 'string' && Array.isArray((c as AskedCard).asks) && Array.isArray((c as AskedCard).hosts)) : []
    } catch { return [] }
  }
  return {
    all,
    put(card) {
      const next = [...all().filter(c => c.cardId !== card.cardId), card].slice(-KEPT)
      const tmp = `${file()}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 })
      fs.renameSync(tmp, file())
    },
  }
}

export interface BrowserAccessDeps {
  baseUrl: () => string
  cookies: () => string[]
  userId: () => string | null
  /** This PC, as Settings registers it (features/browser/device.ts, which alone sends its key: the preview and the ask name this PC). */
  pc: { siteAccess(companyId: string, step: 'preview' | 'requests', body: unknown): Promise<BrowserPcAnswer>; view(companyId: string): Promise<BrowserPcView>; register(companyId: string, label: unknown, asking: true): Promise<BrowserPcResult> }
  /** The company's setting and this PC read again, so the consultation's next turn has the site. */
  usable: (companyId: string) => Promise<unknown>
  kept: AskedCards
  newId: () => string
  now: () => string
  fetch?: typeof fetch
  timeoutMs?: number
}

type Answer<T> = { kind: 'ok'; value: T } | { kind: 'refused'; code: string | null; error: string | null } | { kind: 'no-answer' }
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export function createBrowserAccess(deps: BrowserAccessDeps) {
  const doFetch = deps.fetch ?? fetch
  /** What each preview handed to a screen said (its `seen` → the facts), so a press names what was read. */
  const shown = new Map<string, { facts: string; registers: boolean }>()
  const pressing = new Set<string>()

  async function call<T>(companyId: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer<T>> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0 || !BROWSER_COMPANY_ID_RE.test(companyId)) return { kind: 'no-answer' }
    try {
      const res = await doFetch(`${base}/api/companies/${companyId}${path}`, {
        method, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      const json = await res.json().catch(() => null) as Record<string, unknown> | null
      if (res.ok && isMap(json?.data)) return { kind: 'ok', value: json.data as T }
      if (res.status >= 400 && res.status < 500) {
        return { kind: 'refused', code: typeof json?.code === 'string' ? json.code : null, error: typeof json?.error === 'string' && json.error.length <= 1000 ? json.error : null }
      }
      return { kind: 'no-answer' }
    } catch { return { kind: 'no-answer' } }
  }
  const fromThisPc = async <T>(companyId: string, step: 'preview' | 'requests', body: unknown): Promise<Answer<T>> => {
    const a = await deps.pc.siteAccess(companyId, step, body)
    return a.kind !== 'ok' ? a : isMap(a.value) ? { kind: 'ok', value: a.value as T } : { kind: 'no-answer' }
  }
  const said = (a: Exclude<Answer<unknown>, { kind: 'ok' }>) => (a.kind === 'refused' && a.error ? a.error : W.failed)
  const preview = async (companyId: string, sites: BrowserAccessAsk[]): Promise<Answer<BrowserAccessPreview>> => {
    const a = await fromThisPc<BrowserAccessPreview>(companyId, 'preview', { sites })
    // A server that does not say whether the press decides: nothing is offered on a guess.
    return a.kind !== 'ok' || wholePreview(a.value) ? a : { kind: 'refused', code: null, error: W.askAdmin }
  }

  const keptOf = (companyId: string, cardId: string) => deps.kept.all().find(c => c.cardId === cardId && c.companyId === companyId && c.userId === deps.userId())

  function keep(card: AskedCard): void {
    // Not kept (a full disk): the card can still be read and pressed; the server holds the request.
    try { deps.kept.put(card) } catch { /* see above */ }
  }

  /**
   * The request a press made whose answer never came: the asker's newest for the same content that no other card is of, or
   * one another card on this PC waits for that covers this one (the server answers such a press with it).
   */
  async function findSent(card: AskedCard): Promise<Answer<BrowserAccessRequestView | null>> {
    const a = await call<BrowserAccessRequestsView>(card.companyId, 'GET', '/browser-access-requests')
    if (a.kind !== 'ok') return a
    const others = new Set(deps.kept.all().filter(c => c.cardId !== card.cardId).map(c => c.requestId))
    const want = JSON.stringify(card.asks.map((s, i) => [card.hosts[i], s.level, s.purpose]))
    const covers = (r: BrowserAccessRequestView) => card.asks.every((s, i) => r.asks.some(x => x.host === card.hosts[i] && x.level === s.level))
    const same = a.value.requests.filter(r => r.mine && (others.has(r.id) ? r.state === 'pending' && covers(r)
      : (r.state === 'pending' || r.state === 'applied') && JSON.stringify(r.asks.map(s => [s.host, s.level, s.purpose])) === want))
    return { kind: 'ok', value: same.sort((x, y) => (x.requestedAt < y.requestedAt ? 1 : -1))[0] ?? null }
  }

  async function askedState(card: AskedCard, request: BrowserAccessRequestView): Promise<BrowserAccessAskState> {
    if ((request.state === 'applied' || accessSettled(request)) && !card.wentOn) await deps.usable(card.companyId).catch(() => undefined)
    return { kind: 'asked', request, wentOn: card.wentOn === true }
  }

  async function read(companyId: string, cardId: string, asks: BrowserAccessAsk[]): Promise<BrowserAccessAskState> {
    const kept = keptOf(companyId, cardId)
    // Gone on without a request (the sites were usable already): nothing to look for.
    if (kept && (kept.requestId || !kept.wentOn)) {
      const a = kept.requestId ? await call<BrowserAccessRequestView>(companyId, 'GET', `/browser-access-requests/${kept.requestId}`) : await findSent(kept)
      if (a.kind === 'no-answer') return { kind: 'refused', text: kept.requestId ? W.failed : W.unsure, retry: true }
      if (a.kind === 'ok' && a.value) {
        if (!kept.requestId) keep({ ...kept, requestId: a.value.id })
        return askedState(kept, a.value)
      }
      // No such request (it never arrived, or is no longer the member's to read): the card can be pressed again.
    }
    const [p, pc] = await Promise.all([preview(companyId, asks), deps.pc.view(companyId)])
    if (p.kind !== 'ok') return { kind: 'refused', text: said(p), retry: p.kind === 'no-answer' }
    if (p.value.ready) await deps.usable(companyId).catch(() => undefined)
    if (shown.size > 500) shown.clear()
    shown.set(p.value.seen, { facts: accessFacts(p.value), registers: registersPc(p.value) })
    return { kind: 'ask', preview: p.value, pcLabel: registersPc(p.value) ? pc.suggestedLabel : null, wentOn: kept?.wentOn === true }
  }

  async function ask(companyId: string, conversationId: string | null, c: Extract<BrowserAccessAskCall, { kind: 'ask' }>): Promise<BrowserAccessPressResult> {
    const userId = deps.userId()
    const was = shown.get(c.seen)
    const again = async (words: string): Promise<BrowserAccessPressResult> => ({ ok: false, said: words, state: await read(companyId, c.cardId, c.asks) })
    if (!userId || !was) return again(W.changed)
    const { facts, registers } = was
    // What this press does goes under the name of the member who made it, or not at all.
    const same = () => deps.userId() === userId
    const gone = { ok: false as const, said: W.signedOut }
    // Looked at before anything is changed: a card that is out of date, or never said so, registers no PC either.
    let now = await preview(companyId, c.asks)
    if (now.kind !== 'ok') return { ok: false, said: said(now) }
    if (accessFacts(now.value) !== facts || (registersPc(now.value) && !registers)) return again(W.changed)
    if (registersPc(now.value)) {
      const pc = await deps.pc.view(companyId)
      if (!same()) return gone
      const r = await deps.pc.register(companyId, pc.suggestedLabel, true)
      if (!r.ok) return { ok: false, said: r.message }
      now = await preview(companyId, c.asks)
      if (now.kind !== 'ok') return { ok: false, said: said(now) }
      if (accessFacts(now.value) !== facts) return again(W.changed)
    }
    if (!same()) return gone
    const card: AskedCard = { cardId: c.cardId, companyId, userId, conversationId, requestId: null, asks: c.asks, hosts: now.value.sites.map(s => s.host) }
    // Before it goes: an answer that never comes is looked for, not sent again blindly.
    keep(card)
    const a = await fromThisPc<BrowserAccessRequestView>(companyId, 'requests', { sites: c.asks, seen: now.value.seen })
    if (a.kind === 'no-answer') return { ok: false, said: W.unsure, state: { kind: 'refused', text: W.unsure, retry: true } }
    if (a.kind === 'refused') {
      // What stands in the way is on the card read again, in the reader's own words (the server's are for an admin).
      const onCard = a.code === 'BROWSER_ACCESS_CHANGED' || (a.code === 'BROWSER_ACCESS_STOPPED' && !now.value.decides)
      return again(onCard ? W.changed : said(a))
    }
    keep({ ...card, requestId: a.value.id })
    return { ok: true, state: await askedState(card, a.value) }
  }

  return {
    async offer(input: { companyId: string; conversationId: string | null; asks: BrowserAccessAsk[]; onAppCard: AppCardSink }): Promise<string> {
      const p = await preview(input.companyId, input.asks)
      // An address the server cannot read is the AI's to put right; a server without the door, or none: as before this card.
      if (p.kind === 'refused' && p.code === 'BROWSER_ACCESS_BAD' && p.error) return W.ai.refused(p.error)
      if (p.kind !== 'ok') return W.ai.noCard
      if (p.value.ready) { await deps.usable(input.companyId).catch(() => undefined); return W.ai.ready }
      const card: BrowserAccessCardRef = { id: deps.newId(), companyId: input.companyId, conversationId: input.conversationId, asks: input.asks, at: deps.now() }
      input.onAppCard(appCardPart(BROWSER_ACCESS_CARD, card))
      return W.ai.shown
    },

    async mine(companyId: string, conversationId: string | null, raw: unknown): Promise<BrowserAccessPressResult> {
      const c = readAccessAskCall(raw)
      if (!c) return { ok: false, said: W.failed }
      if (c.kind === 'read') return { ok: true, state: await read(companyId, c.cardId, c.asks) }
      if (pressing.has(c.cardId)) return { ok: false, said: W.busy }
      pressing.add(c.cardId)
      try {
        if (c.kind === 'ask') return await ask(companyId, conversationId, c)
        const kept = keptOf(companyId, c.cardId)
        if (c.kind === 'wentOn') {
          const userId = deps.userId()
          if (!userId) return { ok: false, said: W.failed }
          keep({ ...(kept ?? { cardId: c.cardId, companyId, userId, conversationId, requestId: null, asks: c.asks, hosts: [] }), wentOn: true })
          return { ok: true, state: await read(companyId, c.cardId, c.asks) }
        }
        if (!kept?.requestId) return { ok: false, said: W.failed }
        const a = await call<BrowserAccessRequestView>(companyId, 'POST', `/browser-access-requests/${kept.requestId}/withdraw`, {})
        return a.kind === 'ok' ? { ok: true, state: await askedState(kept, a.value) } : { ok: false, said: said(a), state: await read(companyId, c.cardId, kept.asks) }
      } finally { pressing.delete(c.cardId) }
    },

    /** The consultation a request was asked from on this PC (null: not known here). */
    consultationOf(companyId: string, requestId: string): string | null {
      return deps.kept.all().find(c => c.requestId === requestId && c.companyId === companyId && c.userId === deps.userId())?.conversationId ?? null
    },

    /** An owner / admin's card: read, or pressed on what they read (`seen`). */
    async decide(companyId: string, requestId: string, press: { kind: 'read' } | { kind: 'approve'; seen: string } | { kind: 'decline' }): Promise<BrowserAccessDecideResult> {
      const get = () => call<BrowserAccessRequestView>(companyId, 'GET', `/browser-access-requests/${requestId}`)
      const a = press.kind === 'read' ? await get()
        : await call<BrowserAccessRequestView>(companyId, 'POST', `/browser-access-requests/${requestId}/${press.kind}`, press.kind === 'approve' ? { seen: press.seen } : {})
      if (a.kind === 'ok') return { ok: true, request: a.value }
      if (press.kind === 'read') return { ok: false, said: said(a) }
      // Refused, or no answer: what the request is now is read, never guessed.
      const now = await get()
      return { ok: false, said: a.kind === 'refused' ? said(a) : W.failed, ...(now.kind === 'ok' ? { request: now.value } : {}) }
    },
  }
}
export type BrowserAccess = ReturnType<typeof createBrowserAccess>

const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200
const decidePress = (v: unknown): Parameters<BrowserAccess['decide']>[2] | null => {
  if (!isMap(v)) return null
  if (v.kind === 'read' || v.kind === 'decline') return { kind: v.kind }
  return v.kind === 'approve' && id(v.seen) ? { kind: 'approve', seen: v.seen } : null
}

export function registerBrowserAccessIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: {
  access: Pick<BrowserAccess, 'mine' | 'decide' | 'consultationOf'>
  /** The event comes from the window showing that consultation of that company, or the main window (chat-windows' one rule). */
  showsConsultation: (event: E, companyId: string, conversationId: string | null) => boolean
  fromMainWindow: (event: E) => boolean
}): void {
  ipc.handle('browserAccess:mine', async (event, companyId, conversationId, call): Promise<BrowserAccessPressResult> =>
    (id(companyId) && (conversationId === null || id(conversationId)) && deps.showsConsultation(event, companyId, conversationId)
      ? deps.access.mine(companyId, conversationId, call) : { ok: false, said: W.notHere }))
  ipc.handle('browserAccess:decide', async (event, companyId, requestId, press): Promise<BrowserAccessDecideResult> => {
    const p = decidePress(press)
    return id(companyId) && typeof requestId === 'string' && BROWSER_ACCESS_REQUEST_ID_RE.test(requestId) && p && deps.fromMainWindow(event)
      ? deps.access.decide(companyId, requestId, p) : { ok: false, said: W.notHere }
  })
  ipc.handle('browserAccess:consultation', async (event, companyId, requestId): Promise<string | null> =>
    (id(companyId) && id(requestId) && deps.fromMainWindow(event) ? deps.access.consultationOf(companyId, requestId) : null))
}
