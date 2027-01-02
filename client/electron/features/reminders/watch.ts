// 見守り on this PC (shared/core/site-watches.ts): made from one request in a consultation, then looked at once a day while
// the app runs. Nothing is sent to anybody from here or from the server: the member alone is told.
//
// What always holds:
// - the server decides what a look ends; this only says `done`, `not_yet` or `unsure`, as read off the page by
//   shared/browser-watch-search.ts. What was not read is `unsure`, never 「済み」;
// - only the signed-in member's own; another person signing in, nothing of the one before is looked at or told;
// - never in a site's window the member has open (search-thing.ts): tried again at the next tick;
// - the AI gets one line back, made here. It stops nothing: ［見守りをやめる］ is the member's press.
// To throw it away: this file, watch-api.ts, shared/browser-watch-search.ts, WatchPanel.tsx, the `watch_start` tool and
// their lines in main.ts.
import { randomUUID } from 'node:crypto'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../../shared/core/calendar'
import { companyToday } from '../../../../shared/core/company-day'
import { LOOK_FRESH_MS } from '../../../../shared/core/entrusted-reminders'
import { watchProblem, watchThingKey, WATCH_LIMITS, WATCH_REFUSALS, type SiteWatchPlan, type WatchSeen } from '../../../../shared/core/site-watches'
import { readWatch, watchMaterial, watchSearchTask, type WatchedThing, type WatchRead } from '../../../shared/browser-watch-search'
import { WATCH_WORDS, reminderDay, type WatchOnRecord } from '../../../shared/reminder-views'
import type { ThingSearch } from '../browser/search-thing'
import type { RemindersHttp } from './api'
import type { WatchHttp, WatchView } from './watch-api'

export const WATCH_DESK_WORDS = {
  oldServer: 'この会社のサーバーは、まだ見守りに対応していません。何も始めていません。',
  notAllowed: 'このパソコンでブラウザ操作が使えるようになっていないか、このサイトが許可されていません。設定の「ブラウザ操作」で確かめてから、もう一度頼んでください。何も始めていません。',
  needLogin: 'このサイトにまだログインしていません。設定の「ブラウザ操作」で［開いてログインする］を押してログインしてから、もう一度頼んでください。何も始めていません。',
  busy: 'このサイトで、AI の別の作業が動いています。終わってから、もう一度頼んでください。何も始めていません。',
  notRead: 'サイトを見に行けませんでした。少し待ってから、もう一度頼んでください。何も始めていません。',
  failed: 'うまくいきませんでした。少し待ってから、もう一度頼んでください。',
  already: '画面を見たところ、もうそうなっています。見守りは始めていません。',
  started: (until: string, due: string | null) =>
    `見守りを始めました。「${until}」になったら知らせます。${due === null ? '' : `期限は${reminderDay(due)}で、過ぎた時も知らせます。`}1日1回、このパソコンで ACB が開いている間に見に行きます。誰にも何も送りません。`,
  unsureNow: (keys: readonly string[]) => `いまは画面で${keys.map(k => `「${k}」`).join('')}の件を確かめられませんでした。画面の書き方と違う言葉があれば、教えてください。`,
  /** Told by this PC when it cannot look. */
  tellLogin: 'サイトのログインが切れているので、見守りのための確かめができません。ACB でサイトを開いてログインし、窓を閉じてください。',
  tellNotAllowed: 'このサイトを見に行く許可がないため、見守りのための確かめができません。設定の「ブラウザ操作」で確かめてください。',
} as const
const W = WATCH_DESK_WORDS

export const WATCH_LOOKS = Object.freeze({ tickMs: 60_000, listMs: 5 * 60_000, noneMs: 30 * 60_000, /** A look is a window and an AI's task: after one, or one that could not be made, not again for this long. */ againMs: 60 * 60_000 })

export interface WatchAsk { what: string; until: string; site: string; find: string[]; due: string | null }
export interface WatchDeskDeps {
  http: WatchHttp
  records: Pick<RemindersHttp, 'createTask'>
  search: Pick<ThingSearch, 'find' | 'able'>
  userId(): string | null
  /** Nobody is there: the company's switches were confirmed a moment ago, and AI may run. */
  mayRun(companyId: string): Promise<boolean>
  changed(companyId: string): void
  tell(companyId: string, watch: { title: string; recordId: string }, words: string): void
  now?: () => number
}

export function createWatchDesk(deps: WatchDeskDeps) {
  const now = deps.now ?? Date.now
  const known = new Map<string, { watches: WatchView[]; readAt: number }>()
  /** Per company and watch: when this PC may try it next. */
  const tried = new Map<string, number>()
  const told = new Set<string>()
  let person: string | null = null
  let running = false
  let cut = new AbortController()
  let timer: ReturnType<typeof setInterval> | null = null

  function forget(): void {
    cut.abort()
    cut = new AbortController()
    for (const id of known.keys()) known.set(id, { watches: [], readAt: -Infinity })
    tried.clear()
    told.clear()
  }
  const changed = (companyId: string) => {
    const k = known.get(companyId)
    if (k) k.readAt = -Infinity
    deps.changed(companyId)
  }

  const find = (companyId: string, host: string, thing: WatchedThing, asked: boolean, signal: AbortSignal) =>
    deps.search.find<WatchRead>({
      companyId, host, asked, signal, key: `watch\0${thing.keys.join('\0')}`, prompt: 'watch',
      task: hint => watchSearchTask(thing, hint), material: page => watchMaterial(thing, page), read: (answer, page) => readWatch(answer, page, thing),
    })
  const seenOf = (r: WatchRead): WatchSeen => (r.kind === 'read' ? r.seen : { is: 'unsure' })

  async function one(companyId: string, w: WatchView): Promise<void> {
    const key = `${companyId}/${w.id}`
    if (!w.site || !w.title || !w.until || !w.keys || (tried.get(key) ?? 0) > now()) return
    const { signal } = cut
    const mine = () => !signal.aborted && deps.userId() === person
    tried.set(key, now() + WATCH_LOOKS.againMs)
    const from = now()
    const r = await find(companyId, w.site, { title: w.title, until: w.until, keys: w.keys }, false, signal)
    if (!mine()) return
    if (r.kind === 'not-looked') {
      // Nothing opened: tried again at the next tick. Anything else (a run the server or the AI turned down) waits.
      if (r.unopened && (r.why === 'window-open' || r.why === 'busy')) { tried.delete(key); return }
      const words = r.why === 'need-login' ? W.tellLogin : r.why === 'not-allowed' ? W.tellNotAllowed : null
      if (words && !told.has(`${key}/${words}`)) { told.add(`${key}/${words}`); deps.tell(companyId, { title: w.title, recordId: w.recordId }, words) }
      return
    }
    told.delete(`${key}/${W.tellLogin}`)
    told.delete(`${key}/${W.tellNotAllowed}`)
    // Begun only now: the server keeps the newest look alone, so a PC that could not read takes nothing from one that can.
    // What was read long ago (the PC slept) is not answered.
    if (now() - from > LOOK_FRESH_MS) return
    const lookId = await deps.http.begin(companyId, w.id)
    if (lookId && mine() && await deps.http.answer(companyId, w.id, lookId, seenOf(r)) && mine()) changed(companyId)
  }

  async function tick(): Promise<void> {
    if (running) return
    running = true
    try {
      if (deps.userId() !== person) { person = deps.userId(); forget() }
      if (!person) return
      for (const [companyId, k] of known) {
        const wait = k.watches.some(w => w.endedAt === null) ? WATCH_LOOKS.listMs : WATCH_LOOKS.noneMs
        if (now() - k.readAt >= wait) {
          const read = await deps.http.list(companyId)
          if (deps.userId() !== person) return
          known.set(companyId, { watches: read.ok ? read.value : k.watches, readAt: now() })
        }
        const due = known.get(companyId)!.watches.filter(w => w.endedAt === null && w.nextAt !== null && Date.parse(w.nextAt) <= now())
        if (due.length === 0 || !await deps.mayRun(companyId)) continue
        // One at a time: a look is a window and an AI's turn.
        for (const w of due) {
          if (deps.userId() !== person) return
          await one(companyId, w)
        }
      }
    } finally {
      running = false
    }
  }

  const onRecordOf = (w: WatchView): WatchOnRecord | null => (w.title === null || w.until === null || w.site === null ? null : {
    watch: true, id: w.id, about: w.title, until: w.until, site: w.site, due: w.due,
    ended: w.endedAt === null ? null : WATCH_WORDS.ended[w.endReason ?? ''] ?? WATCH_WORDS.over,
    unsure: w.endedAt === null && w.state === 'unsure', looked: w.checkedAt,
  })

  return {
    ready: (): boolean => deps.search.able(),

    /** For the AI's tool. `recordId`: it is watched, and hangs on this record. */
    async start(companyId: string, ask: WatchAsk, signal: AbortSignal): Promise<{ recordId: string; say: string } | { say: string }> {
      const me = deps.userId()
      if (!me) return { say: W.failed }
      const mine = () => deps.userId() === me && !signal.aborted
      const plan: SiteWatchPlan = { kind: 'watch', v: 1, recordId: '', title: ask.what, until: ask.until, site: ask.site, keys: ask.find, due: ask.due }
      const problem = watchProblem(plan, companyToday(now(), DEFAULT_COMPANY_TIME_ZONE))
      if (problem) return { say: problem }
      // Asked before the site is gone to, and before a やること is made: what would be refused anyway costs neither.
      const own = await deps.http.list(companyId)
      if (!own.ok) return { say: own.code === 'NOT_THERE' ? W.oldServer : W.failed }
      const live = own.value.filter(w => w.endedAt === null)
      if (live.some(w => w.site === ask.site && w.keys && watchThingKey(w.keys) === watchThingKey(ask.find))) return { say: WATCH_REFUSALS.same_thing }
      if (live.length >= WATCH_LIMITS.live) return { say: WATCH_REFUSALS.too_many }

      const read = await find(companyId, ask.site, { title: ask.what, until: ask.until, keys: ask.find }, true, signal)
      if (!mine()) return { say: W.failed }
      if (read.kind === 'not-looked') return { say: read.why === 'not-allowed' ? W.notAllowed : read.why === 'need-login' ? W.needLogin : read.why === 'busy' && read.unopened ? W.busy : W.notRead }
      const seen = seenOf(read)
      if (seen.is === 'done') return { say: W.already }

      const row = await deps.records.createTask(companyId, { type: 'task', title: ask.what, personal: true, fields: { assignee: me } })
      const recordId = row.ok ? (row.value as { record: { id: string } }).record.id : null
      if (!recordId || !mine()) return { say: (!row.ok && row.say) || W.failed }
      const press = { pressId: randomUUID(), plan: { ...plan, recordId } }
      const first = await deps.http.register(companyId, press)
      // No answer: asked once more under the same id, which can only be the same watch.
      const got = !first.ok && first.code === null ? await deps.http.register(companyId, press) : first
      if (!got.ok) return { say: got.say ?? W.failed }
      // What was just read is the first look's answer.
      const lookId = await deps.http.begin(companyId, got.value.id)
      if (lookId && mine()) await deps.http.answer(companyId, got.value.id, lookId, seen)
      changed(companyId)
      return { recordId, say: `${W.started(ask.until, ask.due)}${seen.is === 'unsure' ? W.unsureNow(ask.find) : ''}` }
    },

    /** The member's own on a record: what goes on, else the last that ended. */
    async onRecord(companyId: string, recordId: string): Promise<WatchOnRecord[]> {
      const a = await deps.http.list(companyId)
      const all = a.ok ? a.value.filter(w => w.recordId === recordId) : []
      const going = all.filter(w => w.endedAt === null)
      return (going.length > 0 ? going : all.slice(0, 1)).flatMap(w => onRecordOf(w) ?? [])
    },
    /** All of the member's, for the AI's list; null: not known now. A server without 見守り has none. */
    async items(companyId: string): Promise<{ member: string; items: WatchOnRecord[]; records: Map<string, string> } | null> {
      const member = deps.userId()
      const a = await deps.http.list(companyId)
      if (!member || (!a.ok && a.code !== 'NOT_THERE') || deps.userId() !== member) return null
      const records = new Map<string, string>()
      const items = (a.ok ? a.value : []).flatMap(w => { const v = onRecordOf(w); if (v) records.set(v.id, w.recordId); return v ?? [] })
      return { member, items, records }
    },
    async stop(companyId: string, id: string): Promise<string | null> {
      const a = await deps.http.stop(companyId, id)
      if (a.ok) { changed(companyId); return null }
      return a.say ?? W.failed
    },

    /** A company of the signed-in member, once this app run knows it. */
    know(companyId: string): void {
      if (!known.has(companyId)) known.set(companyId, { watches: [], readAt: -Infinity })
      timer ??= setInterval(() => { void tick().catch(() => {}) }, WATCH_LOOKS.tickMs)
    },
    tick,
    /** Another person signs in: what runs is cut, and nothing of the one before is kept. */
    forget,
    halt(): void { if (timer) clearInterval(timer); timer = null; cut.abort() },
  }
}
export type WatchDesk = ReturnType<typeof createWatchDesk>
