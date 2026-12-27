// 「ブラウザ操作」 の記録 in the app (agent-browser.md "Recording"): the member presses 「記録する」 on a site in Settings, does
// the work once in the site's window, stops, looks through the lines (deleting what they do not want) and sends it to the
// company. No Electron: the window comes in as the controller's `recordWindow` (the shell's debugger owner observes; this
// module never attaches or detaches anything), the server as `BrowserRecordingsHttp`.
//
// - One recording per member and company, in main's memory only (never on disk); sign-out, the window closing, the
//   connection lost or a start that fails discard it. Nothing is sent until the person presses ［送る］.
// - What it holds is the core's kept form from the first observation on (client/shared/browser-recorder.ts): each value
//   becomes a symbol through a keyed hash whose key is made fresh for this recording (`newDigest`), so symbols of two
//   recordings have nothing to do with each other and no value is held.
// - Starting needs what the server will ask when it is sent: the site in the member's current policy (the controller) and
//   this PC allowed to use 「ブラウザ操作」 (`mayRecord`: this PC's enabled registration) — the server
//   decides again on ［送る］. A recording and the AI's operation never run together: the window's debugger owner refuses
//   to start one while the other holds it (browser-window.ts).
// - This PC's key goes only on the send (`X-ACB-Browser-Device`, the server's gate), never on the other calls.
import { createHmac, randomBytes } from 'node:crypto'
import { BROWSER_DEVICE_HEADER } from '../../../../shared/core/browser-device'
import {
  browserRecordingHide, browserRecordingHideable, browserRecordingLine, browserRecordingWithout, browserRecordingWithoutHost,
  type BrowserRecordingContent,
} from '../../../../shared/core/browser-recording'
import {
  browserRecordingLeftWords, createBrowserRecorder,
  type BrowserRecorder, type BrowserRecordingEdit, type BrowserRecordingResult, type BrowserRecordingView, type BrowserRecordSurface,
} from '../../../shared/browser-recorder'
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import type { BrowserActionResult } from '../../../shared/browser-operation'

/** Main's sentences for the member (the screen's own button words are `BROWSER_RECORDING_APP_WORDS`). */
export const BROWSER_RECORDING_MAIN_WORDS = {
  recordNote: 'いつもの作業を、サイトの窓で1回通してやってください。押したボタンと入力した欄の見出し、開いたページの形だけを記録します。入力した値・パスワード・ログインの情報は記録しません。',
  recording: (host: string, lines: number) => `${host} を記録しています（${lines}行）。作業が終わったら［記録を止める］を押してください。`,
  namesWarning: 'ボタンや欄の見出し、ページのアドレスに、お客さまなどの名前が入っていることがあります。送る前に下の「伏せる言葉」で、名前を押して伏せてください。要らない行は［消す］で消せます。',
  reviewNote: '送った記録は、あなたと会社のオーナー・管理者だけが見られ、30日で消えます。あなたの相談の AI も、Skill の下書きを作るために読みます（ほかの人の AI は読みません）。',
  full: '長いので、ここで記録を止めました（500行まで）。',
  reviewTitle: (host: string) => `送る前に確かめてください（${host}）`,
  wordsTitle: '伏せる言葉（押すと、すべての行で {x} になります）',
  hostsTitle: '窓が読み込もうとした、ほかのサイト',
  estimated: (text: string) => `（推定）${text}`,
  sent: '記録を送りました。管理者に「記録を送りました」と伝えてください。',
  /** The server made a Skill's draft from it (agent-browser.md "A Skill's draft from a recording"). */
  sentWithDraft: '記録を送りました。Skill の下書きができました。相談に戻って、AI に「記録を送った」と伝えてください。',
  /** The server kept it without a draft, and said why (its own plain sentence); the admins' path stays as before. */
  sentWithoutDraft: (why: string) => `記録を送りました。管理者に「記録を送りました」と伝えてください。${why}`,
  discarded: '記録を捨てました。',
  closed: 'サイトの窓を閉じたので、記録を捨てました。',
  lost: 'サイトの窓とのつながりが切れたので、記録を捨てました。',
  /** The window moved to a company account screen while recording (「ログインの時に移る先」). */
  signIn: 'ログインの画面へ移ったので、記録を捨てました。ログインを済ませてから、もう一度記録してください。',
  /** Not started: the window is on a company account screen. */
  signingIn: 'サイトの窓がログインの途中です。ログインを済ませてから、もう一度記録してください。',
  cannotStart: '記録を始められませんでした。AI がこの窓を使っているときは記録できません。もう一度お試しください。',
  /** A held window: open, nothing stopped or recorded yet. */
  opened: 'まだ止めていません。ログインだけしてください。済んだら［見せ始める］を押してください。',
  opening: 'サイトの窓を開いています。',
  /** The hold could not be shown to work: not started, the window closed. */
  cannotHold: '送る前に止められることを確かめられなかったので、始めませんでした。窓は閉じました。もう一度押しても同じときは、このサイトでは使えません。',
  /** It can hold, but the site's page did not open. */
  notOpened: 'サイトのページが開かなかったので、始めませんでした。窓は閉じました。通信を確かめてから、もう一度押してください。',
  /** The site's page uses a kind of connection a held window does not have. */
  notHeld: 'このサイトの作りでは、送る前に止められません。窓を閉じ、記録は捨てました。',
  /** A held window refused its page a connection kept open: a site using it only for its news goes on as usual. */
  socketRefused: 'この窓では、サイトの通信の一部を止めています。画面が途中で進まなくなるときは、このサイトの作りでは使えません。［捨てる］を押してください。',
  empty: '記録する行がなかったので、記録を捨てました。',
  noPc: '記録するには、この PC を使えるようにしてもらう必要があります（下の「この PC」）。',
  notAllowed: 'このサイトは、いまは記録できません。会社の設定が変わった可能性があります。',
  busy: 'ほかのサイトを記録中です。先にそちらを止めてください。',
  sendFailed: '送れませんでした。時間をおいて、もう一度［送る］を押してください。',
  refused: (reason: string) => `送れませんでした（${reason}）。`,
  notMainWindow: 'この画面からは操作できません。',
}
const W = BROWSER_RECORDING_MAIN_WORDS

/** The server's answer to a send. */
export type BrowserRecordingSendAnswer =
  | { kind: 'ok'; draft: { made: boolean; note: string | null; draftId: string | null } | null }
  | { kind: 'refused'; message: string | null }
  | { kind: 'no-answer' }

export interface BrowserRecordingsHttpDeps {
  baseUrl: () => string
  cookies: () => string[]
  /** This PC's key header value (device.ts), or null when this PC has none. */
  deviceKey: () => string | null
  fetch?: typeof fetch
  timeoutMs?: number
}

/** `POST /browser-recordings { domain, content }` with the member's session and this PC's key header. */
export function createBrowserRecordingsHttp(deps: BrowserRecordingsHttpDeps) {
  const doFetch = deps.fetch ?? fetch
  return {
    async send(companyId: string, body: { domain: string; content: BrowserRecordingContent }): Promise<BrowserRecordingSendAnswer> {
      const base = deps.baseUrl().replace(/\/+$/, '')
      const cookies = deps.cookies()
      if (!base || cookies.length === 0 || !BROWSER_COMPANY_ID_RE.test(companyId)) return { kind: 'no-answer' }
      const headers: Record<string, string> = { 'Content-Type': 'application/json', Cookie: cookies.join('; ') }
      const key = deps.deviceKey()
      if (key) headers[BROWSER_DEVICE_HEADER] = key
      try {
        const res = await doFetch(`${base}/api/companies/${companyId}/browser-recordings`, {
          method: 'POST', redirect: 'error', cache: 'no-store', headers, body: JSON.stringify(body),
          signal: AbortSignal.timeout(deps.timeoutMs ?? 30_000),
        })
        const json = await res.json().catch(() => null) as Record<string, unknown> | null
        if (res.status >= 200 && res.status < 300) {
          // The draft made from it (additive: an older server answers neither key, and the sentence stays as before).
          const data = json?.data as Record<string, unknown> | undefined
          if (!data || !('draftId' in data)) return { kind: 'ok', draft: null }
          const note = typeof data.draftNote === 'string' && data.draftNote.length <= 200 ? data.draftNote : null
          const draftId = typeof data.draftId === 'string' && /^bd_[0-9a-f]{32}$/.test(data.draftId) ? data.draftId : null
          return { kind: 'ok', draft: { made: draftId !== null, note, draftId } }
        }
        // The server's sentence is plain Japanese for the member; anything else is not shown.
        if (res.status >= 400 && res.status < 500) return { kind: 'refused', message: typeof json?.error === 'string' && json.error.length <= 200 ? json.error : null }
        return { kind: 'no-answer' }
      } catch {
        return { kind: 'no-answer' }
      }
    },
  }
}
export type BrowserRecordingsHttp = ReturnType<typeof createBrowserRecordingsHttp>

export interface BrowserRecordingsDeps {
  /** The member's windows (the controller): open a site of the current policy, and its window as a recording observes it. */
  windows: {
    open(companyId: string, host: string): BrowserActionResult
    recordWindow(companyId: string, host: string): BrowserRecordSurface | null
    /** A window that holds every send (electron/browser-send-hold.ts); `onClosed`: it is gone. */
    openHeld?(companyId: string, host: string, onClosed: () => void): { ok: true; surface: BrowserRecordSurface } | { ok: false; message: string }
  }
  userId: () => string | null
  /** This PC may use 「ブラウザ操作」 in that company (its enabled registration there; one in another company says nothing). */
  mayRecord: (companyId: string) => boolean
  api: Pick<BrowserRecordingsHttp, 'send'>
  /** A keyed hash with a fresh random key (one per recording). */
  newDigest?: () => (value: string) => string
  now?: () => number
  /** The member's recording in this company changed by itself (the window closed): the screen asks again. */
  changed: (companyId: string) => void
  /**
   * A recording ended, once: sent (with the member's own draft the server made from it, or null), or dropped without
   * sending (discarded, the window closed, signed out). The consultation's 「やって見せてください」 waits on it
   * (features/browser/show/example.ts). `startedBy`: the card that started it (none: Settings).
   */
  settled?: (companyId: string, outcome: BrowserRecordingSettled, startedBy: string | null) => void
}

export type BrowserRecordingSettled =
  | { kind: 'sent'; draftId: string | null }
  /** `writes`: how many times the member sent something to the site while recording (the recorder's `writes`). */
  | { kind: 'dropped'; writes: number }

interface Session {
  userId: string
  companyId: string
  host: string
  /** The consultation card that started it; null: Settings. */
  startedBy: string | null
  /** `opening` / `opened`: a held window before the person starts showing (nothing is observed or stopped yet). */
  phase: 'opening' | 'opened' | 'starting' | 'recording' | 'stopping' | 'review'
  /** Its window holds every send. */
  held: boolean
  /** Its page was refused a connection kept open. */
  socketRefused?: true
  recorder: BrowserRecorder
  surface: BrowserRecordSurface | null
  content: BrowserRecordingContent | null
  message: string | null
  sending: boolean
  /** Ended while its send was in flight: settled with what the server answered, once the send returns. */
  settleAfterSend?: boolean
}

/** HMAC-SHA256 under 32 random bytes made now: only this recording's symbols come from it. */
export function newRecordingDigest(): (value: string) => string {
  const key = randomBytes(32)
  return value => createHmac('sha256', key).update(value, 'utf8').digest('base64url')
}

export function createBrowserRecordings(deps: BrowserRecordingsDeps) {
  const now = deps.now ?? Date.now
  const newDigest = deps.newDigest ?? newRecordingDigest
  const sessions = new Map<string, Session>()
  /** For the member's next look: how the last recording ended (a message, and what a dropped one left on the site). */
  const notes = new Map<string, { message: string | null; dropped?: { writes: number } }>()
  const keyOf = (userId: string, companyId: string) => `${userId}\0${companyId}`
  const current = (companyId: string): Session | null => {
    const user = deps.userId()
    return user ? sessions.get(keyOf(user, companyId)) ?? null : null
  }
  const droppedOf = (s: Session) => ({ kind: 'dropped' as const, writes: s.recorder.writes() })
  const discard = (s: Session, note: string | null, outcome: BrowserRecordingSettled = droppedOf(s)) => {
    if (sessions.get(keyOf(s.userId, s.companyId)) === s) {
      sessions.delete(keyOf(s.userId, s.companyId))
      // Mid-send the server may already have taken it: the send's return says which (never 「捨てた」 for a sent one).
      if (s.sending) s.settleAfterSend = true
      else deps.settled?.(s.companyId, outcome, s.startedBy)
    }
    const dropped = outcome.kind === 'dropped' ? outcome : null
    notes.set(keyOf(s.userId, s.companyId), {
      message: note && dropped ? `${note}${browserRecordingLeftWords(dropped.writes)}` : note,
      // Not while its send is on the way: whether it was handed over is not known yet.
      ...(dropped && !s.sending ? { dropped: { writes: dropped.writes } } : {}),
    })
    void s.surface?.stop().catch(() => {})
    // However it ended: a card that says it holds stops saying so at once.
    if (s.held) deps.changed(s.companyId)
  }

  function view(companyId: string): BrowserRecordingView {
    const user = deps.userId()
    const s = current(companyId)
    if (!s || !user) {
      const last = user ? notes.get(keyOf(user, companyId)) : undefined
      return { state: 'none', message: last?.message ?? null, notes: [W.recordNote], ...(last?.dropped ? { dropped: last.dropped } : {}) }
    }
    if (s.phase === 'opening' || s.phase === 'opened') return { state: 'opened', host: s.host, notes: [s.phase === 'opened' ? W.opened : W.opening] }
    const full = s.recorder.full() ? [W.full] : []
    if (s.phase !== 'review' || !s.content) return { state: 'recording', host: s.host, lines: s.recorder.lines(), notes: [W.recording(s.host, s.recorder.lines()), ...full, ...(s.socketRefused ? [W.socketRefused] : [])], ...(s.held && s.phase !== 'starting' ? { held: true as const } : {}) }
    return {
      state: 'review', host: s.host, message: s.message, notes: [W.namesWarning, W.reviewNote, ...full],
      titles: { lines: W.reviewTitle(s.host), words: W.wordsTitle, hosts: W.hostsTitle },
      lines: s.content.steps.map(step => {
        const line = browserRecordingLine(step)
        return { id: step.id, ...line, estimated: line.estimated && W.estimated(line.estimated) }
      }),
      words: browserRecordingHideable(s.content),
      hosts: s.content.hosts,
    }
  }
  const answer = (companyId: string): BrowserRecordingResult => ({ ok: true, view: view(companyId) })
  /** Why there is no recording any more (the person closed its window…). */
  const gone = (companyId: string): string => { const v = view(companyId); return (v.state === 'none' && v.message) || W.closed }

  /** Observes the session's window; anything that fails discards the recording. */
  async function observe(s: Session): Promise<BrowserRecordingResult> {
    const { companyId, surface } = s
    const key = keyOf(s.userId, companyId)
    const failed = () => (!s.held ? W.cannotStart : surface!.notOpened?.() ? W.notOpened : W.cannotHold)
    s.phase = 'starting'
    let ok = false
    try {
      ok = await surface!.start({
        observe: o => { if (s.phase === 'recording' || s.phase === 'starting' || (s.phase === 'stopping' && o.kind === 'held')) s.recorder.observe(o) },
        socketRefused: () => { s.socketRefused = true; deps.changed(companyId) },
        ended: reason => {
          // The window closed or the connection was lost while recording: nothing is kept.
          if (s.phase === 'review' || s.phase === 'stopping') return
          discard(s, reason === 'closed' ? W.closed : reason === 'sign-in' ? W.signIn : reason === 'not-held' ? W.notHeld : W.lost)
          if (!s.held) deps.changed(companyId)
        },
      })
    } catch { ok = false }
    if (sessions.get(key) !== s) {
      // Discarded (or signed out) while it was starting: let the window go, or it stays held with nobody listening.
      await surface!.stop().catch(() => {})
      return { ok: false, message: notes.get(key)?.message ?? failed() }
    }
    if (!ok || deps.userId() !== s.userId) {
      discard(s, null)
      return { ok: false, message: failed() }
    }
    s.phase = 'recording'
    return answer(companyId)
  }

  return {
    view,

    /** 「記録する」: open (or bring up) the site's window and observe it; anything that fails discards the recording. */
    async start(companyId: string, host: string, startedBy: string | null = null): Promise<BrowserRecordingResult> {
      const user = deps.userId()
      if (!user) return { ok: false, message: W.notAllowed }
      if (current(companyId)) return { ok: false, message: W.busy }
      if (!deps.mayRecord(companyId)) return { ok: false, message: W.noPc }
      const opened = deps.windows.open(companyId, host)
      if (!opened.ok) return { ok: false, message: opened.message }
      const surface = deps.windows.recordWindow(companyId, host)
      if (!surface) return { ok: false, message: W.notAllowed }
      if (surface.signingIn?.()) return { ok: false, message: W.signingIn }
      notes.delete(keyOf(user, companyId))
      const s: Session = {
        userId: user, companyId, host, startedBy, phase: 'starting', held: false, surface, content: null, message: null, sending: false,
        recorder: createBrowserRecorder({ domain: host, digest: newDigest(), now }),
      }
      sessions.set(keyOf(user, companyId), s)
      return observe(s)
    },

    /**
     * 「押しても送られません」: a window of its own that will hold every send. A page asking for a login waits for the person
     * (`begin`); one already logged in is started at once.
     */
    async startHeld(companyId: string, host: string, startedBy: string | null): Promise<BrowserRecordingResult> {
      const user = deps.userId()
      if (!user) return { ok: false, message: W.notAllowed }
      if (current(companyId)) return { ok: false, message: W.busy }
      if (!deps.mayRecord(companyId)) return { ok: false, message: W.noPc }
      const s: Session = {
        userId: user, companyId, host, startedBy, phase: 'opening', held: true, surface: null, content: null, message: null, sending: false,
        recorder: createBrowserRecorder({ domain: host, digest: newDigest(), now, holds: true }),
      }
      const opened = deps.windows.openHeld?.(companyId, host, () => {
        // Once it is observed, its end is told by the recording itself.
        if (s.phase !== 'opening' && s.phase !== 'opened') return
        discard(s, W.closed)
      }) ?? { ok: false as const, message: W.cannotHold }
      if (!opened.ok) return opened
      s.surface = opened.surface
      notes.delete(keyOf(user, companyId))
      sessions.set(keyOf(user, companyId), s)
      const login = await opened.surface.needsLogin?.().catch(() => true) ?? true
      if (sessions.get(keyOf(user, companyId)) !== s) return answer(companyId)
      if (!login) return observe(s)
      s.phase = 'opened'
      return answer(companyId)
    },

    /** ［見せ始める］: from here on every send is stopped, until the window is gone. */
    async begin(companyId: string): Promise<BrowserRecordingResult> {
      const s = current(companyId)
      return s?.phase === 'opened' ? observe(s) : s ? answer(companyId) : { ok: false, message: gone(companyId) }
    },

    /** The held window to the front. */
    front(companyId: string): BrowserRecordingResult {
      const s = current(companyId)
      s?.surface?.front?.()
      return s ? answer(companyId) : { ok: false, message: gone(companyId) }
    },

    /** Who started the recording under way: a card's id, null for Settings; undefined when there is none. */
    startedBy: (companyId: string): string | null | undefined => current(companyId)?.startedBy,

    /** 「記録を止める」: nothing more is observed; the lines wait for the person to check them. */
    async stop(companyId: string): Promise<BrowserRecordingResult> {
      const s = current(companyId)
      // Stopped before it began observing: nothing was recorded — discarded (the start lets the window go).
      if (s && (s.phase === 'starting' || s.phase === 'opening' || s.phase === 'opened')) { discard(s, W.empty); return answer(companyId) }
      if (!s || s.phase !== 'recording') return answer(companyId)
      // A held window says, as it stops, what it did with the sends still waiting.
      s.phase = 'stopping'
      await s.surface?.stop().catch(() => {})
      s.surface = null
      if (current(companyId) !== s) return answer(companyId)
      s.phase = 'review'
      if (s.held) deps.changed(companyId)
      const content = s.recorder.content()
      if (content.steps.length === 0) {
        discard(s, W.empty)
        return answer(companyId)
      }
      s.content = content
      return answer(companyId)
    },

    /** Before sending: ［消す］ a line, ［伏せる］ a word everywhere, or remove another host (what points at a line is cleared). */
    edit(companyId: string, change: BrowserRecordingEdit): BrowserRecordingResult {
      const s = current(companyId)
      if (!s || s.phase !== 'review' || !s.content || s.sending || !change || typeof change !== 'object') return answer(companyId)
      if (change.kind === 'line' && Number.isSafeInteger(change.id)) s.content = browserRecordingWithout(s.content, [change.id])
      else if (change.kind === 'word' && typeof change.word === 'string') s.content = browserRecordingHide(s.content, change.word)
      else if (change.kind === 'host' && typeof change.host === 'string') s.content = browserRecordingWithoutHost(s.content, change.host)
      if (s.content.steps.length === 0) discard(s, W.discarded)
      return answer(companyId)
    },

    /** ［送る］: the server checks everything again; kept for another try when it did not answer. */
    async send(companyId: string): Promise<BrowserRecordingResult> {
      const s = current(companyId)
      if (!s || s.phase !== 'review' || !s.content || s.sending) return answer(companyId)
      s.sending = true
      s.message = null
      let result: BrowserRecordingSendAnswer
      try { result = await deps.api.send(companyId, { domain: s.host, content: s.content }) } catch { result = { kind: 'no-answer' } } finally { s.sending = false }
      if (current(companyId) !== s) {
        if (s.settleAfterSend) {
          s.settleAfterSend = false
          deps.settled?.(s.companyId, result.kind === 'ok' ? { kind: 'sent', draftId: result.draft?.draftId ?? null } : droppedOf(s), s.startedBy)
        }
        return answer(companyId)
      }
      if (result.kind === 'ok') {
        discard(s, !result.draft ? W.sent : result.draft.made ? W.sentWithDraft : result.draft.note ? W.sentWithoutDraft(result.draft.note) : W.sent,
          { kind: 'sent', draftId: result.draft?.draftId ?? null })
        return answer(companyId)
      }
      s.message = result.kind === 'refused' && result.message ? W.refused(result.message) : W.sendFailed
      return answer(companyId)
    },

    /** ［捨てる］: at any point; nothing is sent. */
    async discard(companyId: string): Promise<BrowserRecordingResult> {
      const s = current(companyId)
      if (s) discard(s, W.discarded)
      return answer(companyId)
    },

    /** Sign-out: every recording is discarded (in memory only). */
    clear() {
      for (const s of [...sessions.values()]) discard(s, null)
      notes.clear()
    },
  }
}
export type BrowserRecordings = ReturnType<typeof createBrowserRecordings>
