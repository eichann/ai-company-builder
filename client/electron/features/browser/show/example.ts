// 「やって見せてください」 (client/shared/browser-show/example-card.ts), from main:
//   - `offer`: the consultation AI's ask (`browser_skill_draft` action `ask_example`). The site must be one of the member's
//     current sites; main reads what is still missing for that site (`GET /browser-readiness?host=`, read by the PC module
//     with the member's session and this PC's key) and draws the card. Then the AI's call **waits** for the member: it
//     is answered when the example was sent (with the member's own draft the server made from it), dropped, or after
//     `waitMs` — so the AI goes straight on to the draft, and nobody has to say 「送りました」.
//   - `browserShow:example`: the card's presses, from the window showing that consultation (or the main window) only.
//     A card sees and acts on the recording it started itself, no other: the company has one at a time, and one started
//     from another consultation's card or from Settings is only said to be under way (Settings has its own buttons for its
//     own). The recording knows who started it (features/browser/recording.ts `startedBy`), and its end answers only that
//     card's ask; stopping or closing the consultation ends its wait (the turn's signal).
// The AI has no path to the presses: its tool only draws the card and waits.
// Part of the browser show/ module (ブラウザの「初回の見本から2周目の自動まで」): the one place this flow lives in main.
import type { BrowserReadinessView } from '../../../../../shared/types/browser-readiness'
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../../ipc/registrar'
import { appCardPart, type AppCardSink } from '../../../../shared/app-card'
import { BROWSER_RECORDING_HELD_FORMAT } from '../../../../../shared/core/browser-recording'
import type { BrowserRecordingResult, BrowserRecordingView } from '../../../../shared/browser-recorder'
import {
  SHOW_EXAMPLE_CARD, SHOW_EXAMPLE_WORDS as W, readShowExampleCall, type ShowExampleCardRef, type ShowExampleLine, type ShowExampleTest,
} from '../../../../shared/browser-show/example-card'
import type { BrowserRecordings, BrowserRecordingSettled } from '../recording'

/** What the AI is told (fixed words). */
export const SHOW_EXAMPLE_AI_WORDS = Object.freeze({
  notASite: (host: string) => `「${host}」は、このユーザーが使えるブラウザ操作のサイトにありません。サイトの名前を確かめてください。名前が合っていてまだ登録されていないなら、browser_site_ask でユーザーが管理者に頼むカードを出してください（その道具が無ければ、管理者にサイトを足してもらうよう伝えてください）。`,
  busy: 'このユーザーは、いま別の見本を見せている途中です。終わってから、もう一度頼んでください。',
  sent: (draftId: string) => `見本が届き、下書き ${draftId} ができました。show で読み、まだ見せてもらうサイトがあれば次の ask_example を出してください。無ければ、分からないことをまとめて聞き、SKILL.md を書いて save し、offer してください。`,
  sentNoDraft: '見本は届きましたが、下書きはできませんでした（記録が短すぎるなど）。list で確かめ、必要ならもう一度見せてもらってください。',
  /** Dropped after showing: what the member did on the site stands, and only that something was sent is known. */
  dropped: (writes: number) => `ユーザーは見本を捨てました。記録はあなたに渡っていません。${writes > 0
    ? `見せている間に、ユーザーがサイトへ送る操作が${writes}回ありました。届いたかは確かめていないので、サイトの一覧で確かめてもらってください。`
    : '見せている間にサイトでした操作は、取り消されていません。'}無理に勧めず、どうしたいか聞いてください。`,
  /** ［やめる］ before showing. */
  declined: 'ユーザーは、見本を見せる前にやめました。無理に勧めず、どうしたいか聞いてください。',
  waiting: 'カードを出しました。ユーザーはまだ見せている途中です。終わったと言われたら、list で新しい下書きを読んでください。',
})

export interface ShowExampleDeps {
  /** The server's 準備の1枚 for the site, as it answered (the PC module's read: features/browser/device.ts); null = no answer. */
  readiness: (companyId: string, host: string) => Promise<BrowserReadinessView | null>
  /**
   * ［管理者に頼む］ for the site (the PC module's `askAdmins`: the server decides what is asked of whom, once a day per
   * need). Asked by itself when what is missing is the admins' part, so the member never has to pass it on.
   */
  askAdmins?: (companyId: string, host: string) => Promise<{ ok: boolean; message: string }>
  /** The member's current sites (hosts) in the company. */
  sites: (companyId: string) => string[]
  recordings: Pick<BrowserRecordings, 'view' | 'startedBy' | 'start' | 'startHeld' | 'begin' | 'front' | 'stop' | 'edit' | 'send' | 'discard'>
  newId: () => string
  now: () => string
  /** How long the AI's call waits for the member (default 10 minutes, as a login the work waits for). */
  waitMs?: number
}

/** How the AI's waiting call ends: the recording's own end, or ［やめる］ before one began. */
type ShowExampleEnd = BrowserRecordingSettled | { kind: 'declined' }

/** The server reads a recording that says which sends were stopped: it says the newest format it takes with its 準備の1枚 (an older server says nothing). */
const readsHeld = (r: BrowserReadinessView | null): boolean => (r?.recordingFormat ?? 0) >= BROWSER_RECORDING_HELD_FORMAT

export function createShowExample(deps: ShowExampleDeps) {
  const waitMs = deps.waitMs ?? 10 * 60_000
  /** The AI's call waiting per company (one at a time: a second ask while one waits is refused). */
  const waiting = new Map<string, { cardId: string; done: (o: ShowExampleEnd) => void }>()
  /** Each company's recordings that ended as sent, counted: a press of ［送る］ claims 「送りました」 only when one ended so. */
  const sentCount = new Map<string, number>()

  return {
    /** The AI's `ask_example`: the card, then the wait for the member. */
    async offer(input: { companyId: string; conversationId: string | null; host: string; test: ShowExampleTest; onAppCard: AppCardSink; signal?: AbortSignal }): Promise<string> {
      const host = input.host.toLowerCase()
      if (!deps.sites(input.companyId).includes(host)) return SHOW_EXAMPLE_AI_WORDS.notASite(host)
      if (input.signal?.aborted) return SHOW_EXAMPLE_AI_WORDS.waiting
      if (waiting.has(input.companyId) || deps.recordings.view(input.companyId).state !== 'none') return SHOW_EXAMPLE_AI_WORDS.busy
      // Reserved before anything is awaited: a second ask meanwhile (another consultation) is told busy.
      const cardId = deps.newId()
      const settled = new Promise<ShowExampleEnd | null>(resolve => {
        let timer: ReturnType<typeof setTimeout> | null = null
        let stopped: (() => void) | null = null
        const done = (o: ShowExampleEnd | null) => {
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
      const r = await deps.readiness(input.companyId, host).catch(() => null)
      // Not known (no answer): the card says nothing is missing rather than guess; the start itself checks again.
      const lines: ShowExampleLine[] = r && !r.ready ? [{ who: r.next.who, words: r.next.words }] : []
      // The admins' part, and not one the member may do themselves: asked before the card is drawn (the card then says
      // so). Only a confirmed ask is said; otherwise the line above still says who does it.
      const ask = r && !r.ready && r.next.who === 'admin' && r.next.canAct !== true && deps.askAdmins
        ? await deps.askAdmins(input.companyId, host).catch(() => null) : null
      const card: ShowExampleCardRef = {
        id: cardId, companyId: input.companyId, conversationId: input.conversationId, host, test: input.test, lines,
        ...(ask?.ok && ask.message ? { asked: ask.message.slice(0, 300) } : {}), ...(readsHeld(r) ? { hold: true as const } : {}), at: deps.now(),
      }
      input.onAppCard(appCardPart(SHOW_EXAMPLE_CARD, card))
      const o = await settled
      if (!o) return SHOW_EXAMPLE_AI_WORDS.waiting
      if (o.kind === 'declined') return SHOW_EXAMPLE_AI_WORDS.declined
      if (o.kind === 'dropped') return SHOW_EXAMPLE_AI_WORDS.dropped(o.writes)
      return o.draftId ? SHOW_EXAMPLE_AI_WORDS.sent(o.draftId) : SHOW_EXAMPLE_AI_WORDS.sentNoDraft
    },

    /** The recorder's `settled` (features/browser/recording.ts): answers the AI's waiting call, if any. */
    settled(companyId: string, outcome: BrowserRecordingSettled, startedBy: string | null): void {
      if (outcome.kind === 'sent') sentCount.set(companyId, (sentCount.get(companyId) ?? 0) + 1)
      // Only the ask whose card started this recording: a left-over card's recording never answers a newer ask.
      const w = waiting.get(companyId)
      if (w && startedBy === w.cardId) w.done(outcome)
    },

    /** A press on the card. */
    async press(companyId: string, call: unknown): Promise<BrowserRecordingResult> {
      const c = readShowExampleCall(call)
      if (!c) return { ok: false, message: W.failed }
      const rec = deps.recordings
      // The one check of whose recording it is, before any press reaches it.
      const by = rec.startedBy(companyId)
      const elsewhere = by !== undefined && by !== c.cardId
      if (elsewhere && c.kind !== 'get' && c.kind !== 'decline') return { ok: false, message: W.elsewhere }
      const view = (): BrowserRecordingView => (elsewhere ? { state: 'none', message: W.elsewhere, notes: [] } : rec.view(companyId))
      switch (c.kind) {
        case 'get': return { ok: true, view: view() }
        case 'start': {
          if (!c.hold) return rec.start(companyId, c.host, c.cardId)
          // Asked again now: the card may be old, and a window is never opened to send what the card said is stopped.
          return readsHeld(await deps.readiness(companyId, c.host).catch(() => null)) ? rec.startHeld(companyId, c.host, c.cardId) : { ok: false, message: W.holdNotNow }
        }
        case 'begin': return rec.begin(companyId)
        case 'front': return rec.front(companyId)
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
          // Not while this card's own recording is under way: that one ends with its own ［やめる］ (the card is told so).
          if (view().state !== 'none') return { ok: false, message: W.stillRecording }
          // Only this card's own wait: a card left from an earlier ask never ends a newer consultation's.
          const w = waiting.get(companyId)
          if (w && w.cardId === c.cardId) w.done({ kind: 'declined' })
          return { ok: true, view: view() }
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
}): { changed(companyId: string): void } {
  /** The windows showing a card, by company: told when the recording changed by itself (a consultation may have a window of its own). */
  const showing = new Map<IpcInvokeEvent['sender'], string>()
  ipc.handle('browserShow:example', async (event, companyId, conversationId, call): Promise<BrowserRecordingResult> => {
    if (!id(companyId) || !(conversationId === null || id(conversationId)) || !deps.showsConsultation(event, companyId, conversationId)) return { ok: false, message: W.failed }
    showing.set(event.sender, companyId)
    return deps.showExample.press(companyId, call)
  })
  return {
    changed(companyId) {
      for (const [sender, company] of [...showing]) {
        if (sender.isDestroyed()) showing.delete(sender)
        else if (company === companyId) sender.send('browser:changed', { companyId })
      }
    },
  }
}
