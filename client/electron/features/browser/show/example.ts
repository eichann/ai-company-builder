// 「やって見せてください」 (client/shared/browser-show/example-card.ts), from main:
//   - `offer`: the consultation AI's ask (`browser_skill_draft` action `ask_example`). The site must be one of the member's
//     current sites; main reads what is still missing for that site (`GET /browser-readiness?host=`, the member's session
//     and this PC's key, as the write gate reads them) and draws the card. Then the AI's call **waits** for the member: it
//     is answered when the example was sent (with the member's own draft the server made from it), dropped, or after
//     `waitMs` — so the AI goes straight on to the draft, and nobody has to say 「送りました」.
//   - `browserShow:example`: the card's presses, from the window showing that consultation (or the main window) only.
//     That window may start, stop, edit, send or discard the member's recording in this company — the same one Settings
//     shows (features/browser/recording.ts) — as Settings may. A recording's end answers only the ask whose card started
//     it (`startedBy`); stopping or closing the consultation ends its wait (the turn's signal).
// The AI has no path to the presses: its tool only draws the card and waits.
// Part of the browser show/ module (ブラウザの「初回の見本から2周目の自動まで」): the one place this flow lives in main.
import { BROWSER_DEVICE_HEADER } from '../../../../../shared/core/browser-device'
import type { BrowserReadinessView } from '../../../../../shared/types/browser-readiness'
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../../ipc/registrar'
import { appCardPart, type AppCardSink } from '../../../../shared/app-card'
import { BROWSER_COMPANY_ID_RE } from '../../../../shared/browser-plans'
import type { BrowserRecordingResult } from '../../../../shared/browser-recorder'
import {
  SHOW_EXAMPLE_CARD, SHOW_EXAMPLE_WORDS as W, readShowExampleCall, type ShowExampleCardRef, type ShowExampleLine, type ShowExampleTest,
} from '../../../../shared/browser-show/example-card'
import type { BrowserRecordings, BrowserRecordingSettled } from '../recording'

/** What the AI is told (fixed words). */
export const SHOW_EXAMPLE_AI_WORDS = Object.freeze({
  notASite: (host: string) => `「${host}」は、このユーザーが使えるブラウザ操作のサイトにありません。サイトの名前を確かめるか、管理者にサイトを足してもらうよう伝えてください。`,
  busy: 'このユーザーは、いま別の見本を見せている途中です。終わってから、もう一度頼んでください。',
  sent: (draftId: string) => `見本が届き、下書き ${draftId} ができました。show で読み、ユーザーに2〜4問だけ聞いてから SKILL.md を書いて save し、offer してください。`,
  sentNoDraft: '見本は届きましたが、下書きはできませんでした（記録が短すぎるなど）。list で確かめ、必要ならもう一度見せてもらってください。',
  dropped: 'ユーザーは見本を見せるのをやめました（何も送られていません）。無理に勧めず、どうしたいか聞いてください。',
  waiting: 'カードを出しました。ユーザーはまだ見せている途中です。終わったと言われたら、list で新しい下書きを読んでください。',
})

type Answer<T> = { kind: 'ok'; value: T } | { kind: 'no-answer' }

export interface ShowExampleDeps {
  baseUrl: () => string
  cookies: () => string[]
  deviceKey: () => string | null
  /** The member's current sites (hosts) in the company. */
  sites: (companyId: string) => string[]
  recordings: Pick<BrowserRecordings, 'view' | 'start' | 'stop' | 'edit' | 'send' | 'discard'>
  newId: () => string
  now: () => string
  fetch?: typeof fetch
  /** How long the AI's call waits for the member (default 10 minutes, as a login the work waits for). */
  waitMs?: number
}

export function createShowExample(deps: ShowExampleDeps) {
  const doFetch = deps.fetch ?? fetch
  const waitMs = deps.waitMs ?? 10 * 60_000
  /** The AI's call waiting per company (one at a time: a second ask while one waits is refused). */
  const waiting = new Map<string, { cardId: string; done: (o: BrowserRecordingSettled) => void }>()
  /** Each company's recordings that ended as sent, counted: a press of ［送る］ claims 「送りました」 only when one ended so. */
  const sentCount = new Map<string, number>()
  /** Which card started the company's recording now under way (a start from Settings: none). Its end answers that card's ask only. */
  const startedBy = new Map<string, string>()

  async function readiness(companyId: string, host: string): Promise<Answer<BrowserReadinessView>> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0 || !BROWSER_COMPANY_ID_RE.test(companyId)) return { kind: 'no-answer' }
    const headers: Record<string, string> = { Cookie: cookies.join('; ') }
    const key = deps.deviceKey()
    if (key) headers[BROWSER_DEVICE_HEADER] = key
    try {
      const res = await doFetch(`${base}/api/companies/${companyId}/browser-readiness?host=${encodeURIComponent(host)}`, {
        method: 'GET', redirect: 'error', cache: 'no-store', headers, signal: AbortSignal.timeout(30_000),
      })
      const json = await res.json().catch(() => null) as { data?: BrowserReadinessView } | null
      return res.ok && json?.data && typeof json.data.ready === 'boolean' ? { kind: 'ok', value: json.data } : { kind: 'no-answer' }
    } catch {
      return { kind: 'no-answer' }
    }
  }

  return {
    /** The AI's `ask_example`: the card, then the wait for the member. */
    async offer(input: { companyId: string; conversationId: string | null; host: string; test: ShowExampleTest; onAppCard: AppCardSink; signal?: AbortSignal }): Promise<string> {
      const host = input.host.toLowerCase()
      if (!deps.sites(input.companyId).includes(host)) return SHOW_EXAMPLE_AI_WORDS.notASite(host)
      if (input.signal?.aborted) return SHOW_EXAMPLE_AI_WORDS.waiting
      if (waiting.has(input.companyId) || deps.recordings.view(input.companyId).state !== 'none') return SHOW_EXAMPLE_AI_WORDS.busy
      // Reserved before anything is awaited: a second ask meanwhile (another consultation) is told busy.
      const cardId = deps.newId()
      const settled = new Promise<BrowserRecordingSettled | null>(resolve => {
        let timer: ReturnType<typeof setTimeout> | null = null
        let stopped: (() => void) | null = null
        const done = (o: BrowserRecordingSettled | null) => {
          if (timer) clearTimeout(timer)
          if (stopped) input.signal?.removeEventListener('abort', stopped)
          if (waiting.get(input.companyId)?.done === done) waiting.delete(input.companyId)
          resolve(o)
        }
        // The consultation stopped or closed: the wait ends now (the card stays; what it sends lands as a draft).
        stopped = () => done(null)
        input.signal?.addEventListener('abort', stopped, { once: true })
        timer = setTimeout(() => done(null), waitMs)
        waiting.set(input.companyId, { cardId, done })
      })
      const r = await readiness(input.companyId, host)
      // Not known (no answer): the card says nothing is missing rather than guess; the start itself checks again.
      const lines: ShowExampleLine[] = r.kind === 'ok' && !r.value.ready ? [{ who: r.value.next.who, words: r.value.next.words }] : []
      const card: ShowExampleCardRef = { id: cardId, companyId: input.companyId, conversationId: input.conversationId, host, test: input.test, lines, at: deps.now() }
      input.onAppCard(appCardPart(SHOW_EXAMPLE_CARD, card))
      const o = await settled
      if (!o) return SHOW_EXAMPLE_AI_WORDS.waiting
      if (o.kind === 'dropped') return SHOW_EXAMPLE_AI_WORDS.dropped
      return o.draftId ? SHOW_EXAMPLE_AI_WORDS.sent(o.draftId) : SHOW_EXAMPLE_AI_WORDS.sentNoDraft
    },

    /** The recorder's `settled` (features/browser/recording.ts): answers the AI's waiting call, if any. */
    settled(companyId: string, outcome: BrowserRecordingSettled): void {
      if (outcome.kind === 'sent') sentCount.set(companyId, (sentCount.get(companyId) ?? 0) + 1)
      const by = startedBy.get(companyId)
      startedBy.delete(companyId)
      // Only the ask whose card started this recording: a left-over card's recording never answers a newer ask.
      const w = waiting.get(companyId)
      if (w && by === w.cardId) w.done(outcome)
    },

    /** A press on the card. */
    async press(companyId: string, call: unknown): Promise<BrowserRecordingResult> {
      const c = readShowExampleCall(call)
      if (!c) return { ok: false, message: W.failed }
      const rec = deps.recordings
      switch (c.kind) {
        case 'get': return { ok: true, view: rec.view(companyId) }
        case 'start': {
          const r = await rec.start(companyId, c.host)
          if (r.ok && r.view.state !== 'none') startedBy.set(companyId, c.cardId)
          return r
        }
        case 'stop': return rec.stop(companyId)
        case 'edit': return rec.edit(companyId, c.change)
        case 'send': {
          // 「送りました」 only for a send that happened: a card left over (the window closed, discarded in Settings) is told so.
          const before = sentCount.get(companyId) ?? 0
          const r = await rec.send(companyId)
          if (!r.ok || r.view.state !== 'none' || (sentCount.get(companyId) ?? 0) > before) return r
          return { ok: false, message: W.gone }
        }
        case 'discard': return rec.discard(companyId)
        case 'decline': {
          // Only while nothing is being recorded: a recording under way ends with its own ［やめる］ (the card is told so).
          const view = rec.view(companyId)
          if (view.state !== 'none') return { ok: false, message: W.stillRecording }
          // Only this card's own wait: a card left from an earlier ask never ends a newer consultation's.
          const w = waiting.get(companyId)
          if (w && w.cardId === c.cardId) w.done({ kind: 'dropped' })
          return { ok: true, view }
        }
      }
    },
  }
}
export type ShowExample = ReturnType<typeof createShowExample>

const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200

export function registerShowExampleIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: {
  showExample: Pick<ShowExample, 'press'>
  /** The event comes from the window showing that consultation of that company, or the main window (chat-windows' one rule). */
  showsConsultation: (event: E, companyId: string, conversationId: string | null) => boolean
}): void {
  ipc.handle('browserShow:example', async (event, companyId, conversationId, call): Promise<BrowserRecordingResult> =>
    (id(companyId) && (conversationId === null || id(conversationId)) && deps.showsConsultation(event, companyId, conversationId)
      ? deps.showExample.press(companyId, call)
      : { ok: false, message: W.failed }))
}
