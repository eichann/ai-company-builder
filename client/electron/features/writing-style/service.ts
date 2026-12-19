// 「返事の下書きを、わたしの書き方に合わせる」 on this PC (owner decision 2026-11-28; rules shared/core/writing-style.ts,
// words and shapes client/shared/writing-style.ts). The server hands the member's own newest sent messages (read now with
// their own permission, kept nowhere); this module has their own AI summarize them — one tool-less one-shot per audience —
// and keeps **only the summaries**, here, per account and company:
//   <dir>/<userId>/<companyId>.json   { version: 1, enabled, styles: { <connectorId>: { inside?, outside? } }, note, dismissed }
// (owner-only, written atomically). Never sent anywhere, never logged (only counts and fixed words), never handed to anyone
// but this member's own AI, and only for a reply it drafts (`forThread`). Another account or company reads another file.
// It knows no tool: connectors are the ids the server answered.
//
// A connector whose `history` is `on` hands the member's own messages of the last 3 months instead, one page at a time
// (writing-style.md "The history read"): read here page by page within 20 pages and 5 minutes, kept **in this build's
// memory only** (never in the file, a temp file or a log), the AI's input chosen from them (`pickWritingSamples`, with
// `writingFacts` over all of them), and dropped when the build ends. The sign-in and 「消す」 / the check off are looked at
// before and after every page and right before each AI call; off, 「消す」 and a sign-out stop it, and a page refused
// because the permission went makes no summary from what was read before.
import fs from 'fs'
import path from 'path'
import { atomicWrite } from '../../chat-history-store'
import {
  audiencesToSummarize, chooseWritingStyle, isWritingAudience, isWritingConnectorId, parseWritingStyle, parseWritingStyleSet, pickWritingSamples,
  writingFacts, writingStyleStale, WRITING_AUDIENCES, WRITING_STYLE_METHOD, type WritingAudience, type WritingFacts, type WritingSample, type WritingStyle,
  type WritingStyleSet,
} from '../../../../shared/core/writing-style'
import type { WritingHistoryPage, WritingSamplesView, WritingSourcesView, WritingStyleKey } from '../../../../shared/types/writing-style'
import { writingStyleForAi, type WritingStyleStatus } from '../../../shared/writing-style'
import { safeLog, type SafeLog } from '../../app-log'

/** Ids that go into a file name or the server URL: no separators, dots or encoded characters. */
const ID = /^[A-Za-z0-9_-]{1,100}$/

export interface KeptFile {
  version: 1
  enabled: boolean
  styles: WritingStyleSet
  note: string | null
  /** `<connectorId>:<audience>` the member removed with 「消す」: a thread read never makes them again (only 「作り直す」). */
  dismissed: string[]
}

/** The server's answers, read with the member's session (null = not reached). */
export interface WritingSourcesPort {
  sources(companyId: string): Promise<WritingSourcesView | null>
  /** `ok: false` with the server's status (409: not readable now). */
  samples(companyId: string, connectorId: string): Promise<{ ok: true; value: WritingSamplesView } | { ok: false; status: number } | null>
  /** One page of the member's own messages of the last months (`ok: false`: the status, its code, a 429's wait). */
  history?(companyId: string, connectorId: string, afterDay: string, page: number):
  Promise<{ ok: true; value: WritingHistoryPage } | { ok: false; status: number; code: string | null; retryAfterSeconds: number | null } | null>
  /** The member's history permission on / off for their account (every connector; owner decision D7). */
  setHistory?(companyId: string, on: boolean): Promise<WritingSourcesView | null>
}

/** How far back a history read looks, and its caps per making (writing-style.md "The history read"). */
export const HISTORY_DAYS = 92
export const HISTORY_PAGES_MAX = 20
export const HISTORY_TIME_MS = 5 * 60 * 1000

export interface WritingStylesDeps {
  /** The folder holding every account's files (<userData>/writing-style). */
  dir: () => string
  /** The signed-in member (services/session.ts); null = nobody: nothing read or written. */
  userId: () => string | null
  server: WritingSourcesPort
  /** The member's own AI, one tool-less call: the summary of one audience's messages, or null. */
  summarize: (samples: readonly WritingSample[], signal: AbortSignal, facts?: WritingFacts) => Promise<WritingStyle | null>
  /** Waits `ms` (a 429's Retry-After), sooner when aborted (tests: no real wait). */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
  /**
   * Which sign-in this is (services/session.ts' cookies: a new array at every sign-in): a build or a turn started under
   * one sign-in never reads or writes under another, also the same account signed in again (A → B → A).
   */
  session?: () => unknown
  /** False while an administrator has stopped the AI (agent-stop.md): nothing is summarized. */
  aiAllowed?: () => boolean
  now?: () => number
  log?: Pick<SafeLog, 'info' | 'warn'>
}

const NOTE = {
  made: '書き方のまとめを作りました。',
  fewMessages: '送ったメッセージが少ないため、まとめを作れなかったものがあります。',
  noSource: '送ったメッセージを読める許可がありません（仕事の道具の「受信を読む」の許可が要ります）。',
  aiStopped: '管理者が AI を止めているため、まとめを作れませんでした。',
  aiFailed: 'AI がまとめを作れませんでした。あとでもう一度試してください。',
  offline: 'サーバーにつながらないため、まとめを作れませんでした。',
} as const

const AUDIENCE_SHORT: Record<WritingAudience, string> = { inside: '社内', outside: '社外' }

/** 「まとめました（<道具>：社内 320 件・社外 45 件から選んで）」 / the partial one, from the label the server answered. */
export function historyNote(label: string, counts: Record<WritingAudience, number>, partial: 'busy' | 'time' | null): string {
  const read = counts.inside + counts.outside
  if (partial === 'busy') return `${label} が混み合っていたため、読めた分（${read} 件）でまとめました。`
  if (partial === 'time') return `時間内に読めた分（${label}：${read} 件）でまとめました。`
  return `まとめました（${label}：${WRITING_AUDIENCES.map(a => `${AUDIENCE_SHORT[a]} ${counts[a]} 件`).join('・')}から選んで）。`
}

const defaultWait = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
})

type HistoryRead =
  | { kind: 'read'; samples: WritingSample[]; partial: 'busy' | 'time' | null }
  | { kind: 'fallback' } | { kind: 'gone' } | { kind: 'failed' } | { kind: 'stopped' }

/** A stale summary is made again from a thread read at most this often. */
export const REFRESH_RETRY_MS = 6 * 60 * 60 * 1000

const empty = (): KeptFile => ({ version: 1, enabled: false, styles: {}, note: null, dismissed: [] })

export function createWritingStyles(deps: WritingStylesDeps) {
  const now = deps.now ?? (() => Date.now())
  const log = deps.log ?? safeLog
  /** Bumped by 「消す」: a build started before it saves nothing (its summaries would come back). */
  const generation = new Map<string, number>()
  /** When a stale summary's making was last started from a thread read, per account and company (memory only). */
  const refreshTried = new Map<string, number>()
  /** Builds running, per account and company: one at a time (`full`: every summary, else only the missing or stale). */
  const building = new Map<string, { job: Promise<void>; generation: number; full: boolean }>()
  /** The running build's stop (check off, 「消す」): aborts its paging, its waits and its AI call. */
  const stops = new Map<string, AbortController>()
  /** A history read in progress, per account and company (memory only; counts, never text). */
  const progress = new Map<string, { label: string; read: number; total: number | null }>()
  const wait = deps.wait ?? defaultWait

  /** Stops a running build of this account and company: it saves nothing (its generation is old) and reads no more. */
  function stopBuild(key: string): void {
    generation.set(key, (generation.get(key) ?? 0) + 1)
    stops.get(key)?.abort()
  }

  /**
   * The member's own messages of the last months through `source`, page by page (≤ 20 pages, ≤ 5 minutes), kept only
   * in this call's memory. `current` false or the stop pressed → `stopped` (nothing used). The history's permission
   * missing or turned off — also halfway — → `fallback` (what was read is dropped; the newest are read as before).
   */
  async function readHistory(key: string, companyId: string, source: { connectorId: string; label: string }, current: () => boolean, signal: AbortSignal): Promise<HistoryRead> {
    const started = now()
    const afterDay = new Date(started - HISTORY_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    let pool: WritingSample[] = []
    let page: number | null = 1
    let partial: 'busy' | 'time' | null = null
    progress.set(key, { label: source.label, read: 0, total: null })
    try {
      while (page !== null && page <= HISTORY_PAGES_MAX) {
        if (!current() || signal.aborted) return { kind: 'stopped' }
        if (now() - started >= HISTORY_TIME_MS) { partial = 'time'; break }
        const r = await deps.server.history!(companyId, source.connectorId, afterDay, page)
        if (!current() || signal.aborted) return { kind: 'stopped' }
        if (!r) { if (pool.length > 0) { partial = 'busy'; break } return { kind: 'failed' } }
        if (!r.ok) {
          // The permission went (or was turned off): nothing of what was read is used.
          if (r.status === 409 && r.code === 'WRITING_HISTORY_OFF') { pool = []; return { kind: 'fallback' } }
          if (r.status === 409 || r.status === 404) { pool = []; return { kind: 'gone' } }
          // The session ended or is refused (signed out elsewhere): nothing of what was read is used.
          if (r.status === 401 || r.status === 403) { pool = []; return { kind: 'stopped' } }
          if (r.status === 429) {
            const ms = Math.max(1, r.retryAfterSeconds ?? 60) * 1000
            // Honoured in full, never shortened: when it does not fit, the making uses what it has.
            if (now() - started + ms < HISTORY_TIME_MS) { await wait(ms, signal); continue }
            if (pool.length > 0) { partial = 'busy'; break }
            return { kind: 'failed' }
          }
          if (pool.length > 0) { partial = 'busy'; break }
          return { kind: 'failed' }
        }
        pool = pool.concat(r.value.samples)
        progress.set(key, { label: source.label, read: pool.length, total: r.value.total })
        page = r.value.next
      }
      return { kind: 'read', samples: pool, partial }
    } finally {
      progress.delete(key)
    }
  }
  /** Still the sign-in a piece of work started under. */
  const sameSignIn = (userId: string, session: unknown) => deps.userId() === userId && (deps.session?.() ?? null) === session

  const fileOf = (userId: string, companyId: string): string | null =>
    ID.test(userId) && ID.test(companyId) ? path.join(deps.dir(), userId, `${companyId}.json`) : null

  function read(userId: string, companyId: string): KeptFile {
    const file = fileOf(userId, companyId)
    if (!file) return empty()
    let raw: unknown
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return empty() }
    if (!raw || typeof raw !== 'object') return empty()
    const r = raw as Record<string, unknown>
    const dismissed = Array.isArray(r.dismissed) ? r.dismissed.filter((d): d is string => typeof d === 'string' && /^[a-z][a-z0-9_-]{0,39}:(?:inside|outside)$/.test(d)).slice(0, 20) : []
    return { version: 1, enabled: r.enabled === true, styles: parseWritingStyleSet(r.styles), note: typeof r.note === 'string' ? r.note.slice(0, 200) : null, dismissed }
  }

  function write(userId: string, companyId: string, kept: KeptFile): void {
    const file = fileOf(userId, companyId)
    if (!file) return
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    atomicWrite(file, JSON.stringify(kept))
  }

  /**
   * Make every summary again from the member's newest sent messages (`full`), or only the ones missing or older than a
   * month (a thread read: a fresh summary is never made twice). Only connectors readable now keep a summary; an
   * audience with too few messages has none. Written only when the same account is still signed in.
   */
  async function build(userId: string, companyId: string, full = true): Promise<void> {
    const key = `${userId}\u0000${companyId}`
    const running = building.get(key)
    const startedAt = generation.get(key) ?? 0
    if (running) {
      // One started before a 「消す」 saves nothing, and one making only the missing ones is not 「作り直す」: this one runs after it.
      return running.generation === startedAt && (running.full || !full) ? running.job : running.job.then(() => build(userId, companyId, full))
    }
    const session = deps.session?.() ?? null
    const current = () => (generation.get(key) ?? 0) === startedAt && sameSignIn(userId, session)
    const controller = new AbortController()
    stops.set(key, controller)
    const job = (async () => {
      if (deps.aiAllowed?.() === false) { save(userId, companyId, k => ({ ...k, note: NOTE.aiStopped })); return }
      const sources = await deps.server.sources(companyId)
      if (!sources) { if (current()) save(userId, companyId, k => ({ ...k, note: NOTE.offline })); return }
      // A summary the member corrected by hand is theirs: never made again over it.
      const before = read(userId, companyId)
      const styles: WritingStyleSet = {}
      let few = false
      let failed = false
      let made = 0
      // Pairs whose making failed for a passing reason (offline, the server or the AI not answering): the kept one stays.
      const keepOld = new Set<string>()
      const notes: string[] = []
      /** Kept and made within the month: a thread read's making leaves it as it is. */
      const fresh = (connectorId: string, a: WritingAudience) => {
        const k = before.styles[connectorId]?.[a]
        // What the member removed counts as kept for a thread read's making: only 「作り直す」 makes it again.
        if (!full && k === undefined && before.dismissed.includes(`${connectorId}:${a}`)) return true
        return !full && k !== undefined && !writingStyleStale(k, now())
      }
      for (const source of sources.sources) {
        if (!source.readable || !isWritingConnectorId(source.connectorId)) continue
        if (WRITING_AUDIENCES.every(a => fresh(source.connectorId, a))) {
          for (const a of WRITING_AUDIENCES) keepOld.add(`${source.connectorId}:${a}`)
          continue
        }
        let samples: WritingSample[] | null = null
        let historyRead: Extract<HistoryRead, { kind: 'read' }> | null = null
        if (source.history === 'on' && deps.server.history) {
          const h = await readHistory(key, companyId, source, current, controller.signal)
          if (h.kind === 'stopped') return
          if (h.kind === 'gone') continue
          if (h.kind === 'failed') {
            failed = true
            for (const a of WRITING_AUDIENCES) keepOld.add(`${source.connectorId}:${a}`)
            continue
          }
          if (h.kind === 'read') { samples = h.samples; historyRead = h }
        }
        if (samples === null) {
          const r = await deps.server.samples(companyId, source.connectorId)
          if (!current() || controller.signal.aborted) return
          // 409 / 404: no longer readable or served — its summaries go. Anything else passes: they stay.
          if (!r || (!r.ok && r.status !== 409 && r.status !== 404)) {
            failed = true
            for (const a of WRITING_AUDIENCES) keepOld.add(`${source.connectorId}:${a}`)
            continue
          }
          if (!r.ok) continue
          samples = r.value.samples
        }
        const audiences = audiencesToSummarize(samples)
        if (audiences.length < WRITING_AUDIENCES.length) few = true
        for (const a of WRITING_AUDIENCES) if (fresh(source.connectorId, a)) keepOld.add(`${source.connectorId}:${a}`)
        for (const audience of audiences) {
          if (before.styles[source.connectorId]?.[audience]?.edited || fresh(source.connectorId, audience)) continue
          if (deps.aiAllowed?.() === false) { failed = true; keepOld.add(`${source.connectorId}:${audience}`); continue }
          const mine = samples.filter(s => s.audience === audience)
          // Right before the AI: still this sign-in, not removed or turned off meanwhile.
          if (!current() || controller.signal.aborted) return
          let style: WritingStyle | null = null
          try { style = await deps.summarize(pickWritingSamples(mine), controller.signal, writingFacts(mine)) } catch { style = null }
          if (!current() || controller.signal.aborted) return
          if (!style) { failed = true; keepOld.add(`${source.connectorId}:${audience}`); continue }
          ;(styles[source.connectorId] ??= {})[audience] = { style, madeAt: new Date(now()).toISOString(), sampleCount: mine.length, edited: false, method: WRITING_STYLE_METHOD }
          made++
        }
        if (historyRead) {
          const counts = { inside: samples.filter(s => s.audience === 'inside').length, outside: samples.filter(s => s.audience === 'outside').length }
          notes.push(historyNote(source.label, counts, historyRead.partial))
        }
        // The texts of this connector are not needed any more.
        samples = null
      }
      // Never under another account: a sign-in meanwhile drops what this build made.
      if (!current()) return
      const readable = sources.sources.some(s => s.readable)
      const note = !readable ? NOTE.noSource : failed && made === 0 ? NOTE.aiFailed : notes.length > 0 ? notes.join(' ') : few ? NOTE.fewMessages : NOTE.made
      save(userId, companyId, k => {
        // A summary the member edited by hand stays while its connector is still readable.
        const next: WritingStyleSet = {}
        for (const s of sources.sources) {
          if (!s.readable || !isWritingConnectorId(s.connectorId)) continue
          for (const a of WRITING_AUDIENCES) {
            const old = k.styles[s.connectorId]?.[a]
            const fresh = styles[s.connectorId]?.[a]
            const pick = old?.edited ? old : fresh ?? (keepOld.has(`${s.connectorId}:${a}`) ? old : undefined)
            if (pick) (next[s.connectorId] ??= {})[a] = pick
          }
        }
        return { ...k, styles: next, note, dismissed: full ? [] : k.dismissed }
      })
      log.info('[writing-style] made summaries', { summaries: made })
    })().catch(() => { log.warn('[writing-style] making the summaries failed') })
      .finally(() => {
        building.delete(key)
        if (stops.get(key) === controller) stops.delete(key)
      })
    building.set(key, { job, generation: startedAt, full })
    return job
  }

  function save(userId: string, companyId: string, change: (k: KeptFile) => KeptFile): void {
    if (deps.userId() !== userId) return
    try { write(userId, companyId, change(read(userId, companyId))) } catch { log.warn('[writing-style] the summaries could not be saved') }
  }

  async function status(companyId: string): Promise<WritingStyleStatus | null> {
    const userId = deps.userId()
    if (!userId || !ID.test(companyId)) return null
    const session = deps.session?.() ?? null
    const sources = await deps.server.sources(companyId)
    // Another sign-in meanwhile: never this one's summaries.
    if (!sources || !sameSignIn(userId, session)) return null
    const kept = read(userId, companyId)
    const labelOf = (id: string) => sources.sources.find(s => s.connectorId === id)?.label ?? id
    return {
      available: sources.sources.some(s => s.readable),
      enabled: kept.enabled,
      building: building.has(`${userId}\u0000${companyId}`),
      progress: progress.get(`${userId}\u0000${companyId}`) ?? null,
      sources: sources.sources,
      styles: Object.entries(kept.styles).flatMap(([connectorId, by]) =>
        WRITING_AUDIENCES.filter(a => by[a]).map(audience => ({ connectorId, label: labelOf(connectorId), audience, kept: by[audience]! }))),
      note: kept.note,
    }
  }

  return {
    status,

    /** The check: on makes the summaries (in the background), off keeps them but hands them to nobody. */
    async setEnabled(companyId: string, on: boolean): Promise<WritingStyleStatus | null> {
      const userId = deps.userId()
      if (!userId || !ID.test(companyId)) return null
      save(userId, companyId, k => ({ ...k, enabled: on }))
      // Off: a making still running stops at once (no further page, no AI call) and saves nothing.
      if (!on) stopBuild(`${userId}\u0000${companyId}`)
      // The history permission follows the check, for the account (owner decision D7); failing to reach the server
      // changes nothing here (the next making reads what the server says).
      await deps.server.setHistory?.(companyId, on).catch(() => null)
      if (on) void build(userId, companyId)
      return status(companyId)
    },

    /** 「作り直す」. */
    async rebuild(companyId: string): Promise<WritingStyleStatus | null> {
      const userId = deps.userId()
      if (!userId || !ID.test(companyId)) return null
      void build(userId, companyId)
      return status(companyId)
    },

    /** The member's own correction of one summary (checked like the AI's: nothing personal is kept). */
    async update(companyId: string, connectorId: unknown, audience: unknown, raw: unknown): Promise<WritingStyleStatus | null | 'bad'> {
      const userId = deps.userId()
      if (!userId || !ID.test(companyId) || !isWritingConnectorId(connectorId) || !isWritingAudience(audience)) return 'bad'
      const style = parseWritingStyle(raw)
      if (!style) return 'bad'
      const kept = read(userId, companyId)
      const old = kept.styles[connectorId]?.[audience]
      if (!old) return 'bad'
      save(userId, companyId, k => ({ ...k, styles: { ...k.styles, [connectorId]: { ...k.styles[connectorId], [audience]: { ...old, style, edited: true } } } }))
      return status(companyId)
    },

    /** 「消す」: one summary, or every one (and the check off) when none is named. */
    async remove(companyId: string, connectorId?: unknown, audience?: unknown): Promise<WritingStyleStatus | null | 'bad'> {
      const userId = deps.userId()
      if (!userId || !ID.test(companyId)) return 'bad'
      // A build still running would bring back what is removed now: it stops and saves nothing.
      const key = `${userId}\u0000${companyId}`
      stopBuild(key)
      if (connectorId === undefined) {
        const file = fileOf(userId, companyId)
        try { if (file) fs.rmSync(file, { force: true }) } catch { log.warn('[writing-style] the summaries could not be removed') }
        await deps.server.setHistory?.(companyId, false).catch(() => null)
        return status(companyId)
      }
      if (!isWritingConnectorId(connectorId) || !isWritingAudience(audience)) return 'bad'
      save(userId, companyId, k => {
        const by = { ...k.styles[connectorId] }
        delete by[audience as WritingAudience]
        const dismissed = [...new Set([...k.dismissed, `${connectorId}:${audience as WritingAudience}`])]
        const styles = { ...k.styles, [connectorId]: by }
        if (Object.keys(by).length === 0) delete styles[connectorId]
        return { ...k, styles, dismissed }
      })
      return status(companyId)
    },

    /**
     * What the drafting AI of one turn is handed beside a thread it reads for a reply, bound to the sign-in the turn
     * started under (another sign-in since: nothing): the member's own summary for the thread's connector and audience
     * (or the other audience standing in), only while the check is on. A month-old one, or none yet for the thread's
     * connector (a tool connected or allowed after the check was turned on), is made in the background (only those; at
     * most every `REFRESH_RETRY_MS`); this answer uses what is kept.
     */
    forTurn(companyId: string): ((key: WritingStyleKey | null | undefined) => string | null) | null {
      const userId = deps.userId()
      if (!userId || !ID.test(companyId)) return null
      const session = deps.session?.() ?? null
      return key => {
        if (!sameSignIn(userId, session) || !key || !isWritingConnectorId(key.connectorId) || !isWritingAudience(key.audience)) return null
        const kept = read(userId, companyId)
        if (!kept.enabled) return null
        const tryKey = `${userId}\u0000${companyId}`
        const stale = Object.values(kept.styles).some(by => WRITING_AUDIENCES.some(a => by[a] && writingStyleStale(by[a]!, now())))
        const missing = !Object.prototype.hasOwnProperty.call(kept.styles, key.connectorId)
          && !kept.dismissed.some(d => d.startsWith(`${key.connectorId}:`))
        if ((stale || missing) && now() - (refreshTried.get(tryKey) ?? -Infinity) >= REFRESH_RETRY_MS) {
          // Tried at most every few hours: a making that keeps failing (or too few messages) never costs a read per thread.
          refreshTried.set(tryKey, now())
          void build(userId, companyId, false)
        }
        const choice = chooseWritingStyle(kept.styles, key.connectorId, key.audience)
        return choice ? writingStyleForAi(choice) : null
      }
    },

    /**
     * A sign-out or another sign-in (main's auth wiring): every making still running stops at once — its wait, its page
     * and an AI call already handed the texts are aborted — and saves nothing.
     */
    signedOut(): void {
      for (const key of [...stops.keys()]) stopBuild(key)
    },

    /** Tests: wait for a build started by `setEnabled` / `rebuild` / `forThread`. */
    whenIdle: async () => { while (building.size > 0) await Promise.all([...building.values()].map(b => b.job)) },
  }
}

export type WritingStyles = ReturnType<typeof createWritingStyles>

/** The server's two routes, with the member's session (the session stays in main). */
export function createWritingSourcesApi(deps: { baseUrl: () => string; cookies: () => string[]; fetch?: typeof fetch; timeoutMs?: number; log?: Pick<SafeLog, 'warn'> }): WritingSourcesPort {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  async function get(companyId: string, rest: string, init: { method?: 'GET' | 'PUT'; body?: unknown; base?: string } = {}):
  Promise<{ status: number; data: unknown; code: string | null; retryAfterSeconds: number | null } | null> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0 || !ID.test(companyId)) return null
    try {
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/me/${init.base ?? 'writing-sources'}${rest}`, {
        method: init.method ?? 'GET', redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 60_000),
        headers: { Cookie: cookies.join('; '), ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
      const json = await res.json().catch(() => null) as { data?: unknown; code?: unknown; retryAfterSeconds?: unknown } | null
      const after = typeof json?.retryAfterSeconds === 'number' && Number.isFinite(json.retryAfterSeconds) && json.retryAfterSeconds > 0 ? Math.min(json.retryAfterSeconds, 3600) : null
      return { status: res.status, data: json?.data, code: typeof json?.code === 'string' ? json.code.slice(0, 60) : null, retryAfterSeconds: after }
    } catch {
      log.warn('[writing-style] the server could not be reached')
      return null
    }
  }
  const HISTORY_STATES = ['on', 'off', 'not-granted'] as const
  const sourcesOf = (data: unknown): WritingSourcesView | null => {
    const list = (data as { sources?: unknown } | undefined)?.sources
    if (!Array.isArray(list)) return null
    return {
      sources: list.flatMap(s => {
        const x = s as Record<string, unknown>
        const history = (HISTORY_STATES as readonly unknown[]).includes(x?.history) ? x.history as typeof HISTORY_STATES[number] : null
        return isWritingConnectorId(x?.connectorId) && typeof x.label === 'string'
          ? [{ connectorId: x.connectorId, label: x.label.slice(0, 100), readable: x.readable === true, ...(history ? { history } : {}) }] : []
      }),
    }
  }
  const samplesOf = (list: unknown, withPlace: boolean): WritingSample[] => (Array.isArray(list) ? list : []).flatMap(s => {
    const x = s as Record<string, unknown>
    return typeof x?.text === 'string' && isWritingAudience(x.audience)
      ? [{
          text: x.text.slice(0, 4000), at: typeof x.at === 'string' ? x.at : null, audience: x.audience,
          ...(withPlace && typeof x.place === 'string' && /^[0-9a-f]{1,64}$/.test(x.place) ? { place: x.place } : {}),
        }] : []
  })
  return {
    async sources(companyId) {
      const r = await get(companyId, '')
      if (!r || r.status !== 200) return r && r.status === 404 ? { sources: [] } : null
      return sourcesOf(r.data)
    },
    async history(companyId, connectorId, afterDay, page) {
      if (!isWritingConnectorId(connectorId) || !/^\d{4}-\d{2}-\d{2}$/.test(afterDay) || !Number.isInteger(page) || page < 1 || page > HISTORY_PAGES_MAX) return { ok: false, status: 400, code: null, retryAfterSeconds: null }
      const r = await get(companyId, `/${encodeURIComponent(connectorId)}/history?after=${afterDay}&page=${page}`)
      if (!r) return null
      if (r.status !== 200) return { ok: false, status: r.status, code: r.code, retryAfterSeconds: r.retryAfterSeconds }
      const d = (r.data ?? {}) as Record<string, unknown>
      const next = typeof d.next === 'number' && Number.isInteger(d.next) && d.next > page && d.next <= HISTORY_PAGES_MAX ? d.next : null
      const total = typeof d.total === 'number' && Number.isInteger(d.total) && d.total >= 0 ? d.total : null
      return { ok: true, value: { connectorId, samples: samplesOf(d.samples, true), next, total } }
    },
    async setHistory(companyId, on) {
      const r = await get(companyId, '', { method: 'PUT', body: { on }, base: 'writing-history' })
      return r && r.status === 200 ? sourcesOf(r.data) : null
    },
    async samples(companyId, connectorId) {
      if (!isWritingConnectorId(connectorId)) return { ok: false, status: 400 }
      const r = await get(companyId, `/${encodeURIComponent(connectorId)}/samples`)
      if (!r) return null
      if (r.status !== 200) return { ok: false, status: r.status }
      const samples = samplesOf((r.data as { samples?: unknown } | undefined)?.samples, false)
      return { ok: true, value: { connectorId, samples } }
    },
  }
}
