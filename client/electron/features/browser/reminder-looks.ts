// 催促 the member entrusted (server: entrusted reminders): while this PC is on and the app is running, the thing's page is looked
// at in each of the times that were entrusted, and the answer goes to the server. Whether anything leaves, to whom and with what
// words is the server's alone; nothing is sent from here.
//
// What always holds:
// - only the signed-in member's own reminders, whose thing has its number, and only inside a round's time;
// - the look is the record card's own (`seen.look`, person: false): what a person has not confirmed the place of, or what is not
//   certain, is answered `unsure`, never 「まだ待っている」; the number answered is the one read off the page, never the reminder's;
// - never while the site's own window is open in ACB (the look's own rule): it is tried again each minute until the round is
//   over, and then the member is told. No answer = the server sends nothing in that round;
// - nothing kept on disk: started again within a round, it looks again, and the server sends nobody anything twice in one round.
// To throw it away: this file and its lines in main.ts; ［状況を見る］ stays.
import { LOOK_FRESH_MS, reminderSaid } from '../../../../shared/core/entrusted-reminders'
import { GONE_IN_A_WHILE } from '../../../shared/reminder-views'
import type { SeenOutcome } from '../../../shared/seen-on-site'

/** The parts of the server's ReminderView this door needs; anything else of it is not read. */
export interface EntrustedReminder { id: string; recordId: string; subject: string | null; subjectIn: string | null; reading: string | null; site: string | null; title: string; ended: boolean; lastLookAt: number | null; rounds: Array<{ round: number; from: number; until: number; over: boolean }> }
export type Standing =
  | { is: 'waiting'; turn: { is: 'read'; now: Array<{ number: number | null; step: string | null; people: string[] | null }>; route: Array<{ number: number; step: string }> | null } | { is: 'unread' } }
  | { is: 'done'; said?: string } | { is: 'cannot_go_on'; said?: string }
  /** Every place it is looked for came whole, and it is on none: never 「済み」. */
  | { is: 'not_found' } | { is: 'unsure' }

/** What a search read of a reminder's thing (search-thing.ts): with who the page says asked for it. */
export type SearchedLook = SeenOutcome | { kind: 'searched'; standing: Standing; askedBy: string | null }

export interface ReminderLooksDeps {
  api: {
    /** Null: not known now. `[]` also from a server that has none. */
    list(companyId: string): Promise<EntrustedReminder[] | null>
    begin(companyId: string, id: string, reading?: string): Promise<string | null>
    /** `again`: nobody got one, for a reason that may be gone in a while. Null: no answer came back; it is not asked again with the same look. */
    answer(companyId: string, id: string, lookId: string, body: { subject: string; standing: Standing; askedBy?: string | null; reading?: string }): Promise<'taken' | 'again' | 'ended' | null>
  }
  look(ask: { companyId: string; recordId: string; waitsBy: string; person: false; signal: AbortSignal }): Promise<SeenOutcome>
  /** For one the app reads its own way (features/reminders/chase.ts): its look, and what the server holds it to. Null: a way this app has no more. */
  own?(companyId: string, of: { subject: string; reading: string; site: string | null }): Promise<{ reading: string; look(signal: AbortSignal): Promise<SearchedLook> } | null>
  /** Nobody is there: the company's switches were confirmed a moment ago, and AI may run. */
  mayRun(companyId: string): Promise<boolean>
  userId(): string | null
  /** The server took what was seen: whose turn it is, or that it ended, may read otherwise now. */
  seen?(companyId: string): void
  tell(companyId: string, reminder: Pick<EntrustedReminder, 'title' | 'recordId'>, words: string): void
  now?: () => number
}

export const REMINDER_LOOKS = Object.freeze({ tickMs: 60_000, listMs: 5 * 60_000, noneMs: 30 * 60_000, againMs: 10 * 60_000, /** A search is a window and an AI's whole task: this many in one round, or between two. */ searches: 2, answerMs: LOOK_FRESH_MS, betweenMs: 24 * 60 * 60_000 })
export const REMINDER_LOOK_WORDS = {
  windowOpen: 'サイトの窓が開いていたので、見に行けませんでした。今回は催促を送っていません。',
  needLogin: 'サイトのログインが切れているので、見に行けません。ACB でサイトを開いてログインし、窓を閉じてください。それまで催促は送りません。',
  oldReading: 'この催促は、このパソコンの ACB では見に行けません。ACB が最新の版かを確かめてください。最新の版でもこの知らせが出るときは、相談で「任せた催促を見せて」と頼み、［催促を止める］を押してから、もう一度任せてください。',
  notConfirmed: 'AI が見る場所を、まだ確かめてもらっていません。この記録の［状況を見る］を1回押してください。それまで催促は送りません。',
}

/** A person has to press once: for the place of the state, or, that one confirmed, for the place of whose turn it is. */
const toBeConfirmed = (r: SearchedLook) => r.kind === 'unsure' && r.why === 'not-confirmed'

/** What the server is told: only a state that is in the record now says anything of who waits. */
export function standingOf(r: SeenOutcome): { number: string | null; standing: Standing } {
  if (r.kind === 'not-looked' && r.why === 'not-found') return { number: null, standing: { is: 'not_found' } }
  if (r.kind !== 'kept' || !r.means) return { number: null, standing: { is: 'unsure' } }
  // In the type's own word for it, where it is one the server takes: a longer one must not cost the end itself.
  const said = reminderSaid(r.valueLabel)
  if (r.means !== 'waiting') return { number: r.number, standing: { is: r.means, ...(said === null ? {} : { said }) } }
  return { number: r.number, standing: { is: 'waiting', turn: r.turn?.is === 'read' ? { is: 'read', now: r.turn.now, route: r.turn.route } : { is: 'unread' } } }
}

export function createReminderLooks(deps: ReminderLooksDeps) {
  const now = deps.now ?? Date.now
  const known = new Map<string, { reminders: EntrustedReminder[]; readAt: number }>()
  /** Per reminder and round: when it may be tried next (Infinity: done with) and whether the site's window was in the way. */
  const rounds = new Map<string, { next: number; searched: number; open: boolean; until: number; companyId: string; reminder: EntrustedReminder }>()
  /** What was told of a reminder, once each until it was read for certain. */
  const told = new Set<string>()
  let person: string | null = null
  let running = false
  let cut = new AbortController()
  let timer: ReturnType<typeof setInterval> | null = null

  /** Another person's (or nobody's) from now on: nothing of the one before is looked at, answered or told. */
  function forget(): void {
    cut.abort()
    cut = new AbortController()
    for (const id of known.keys()) known.set(id, { reminders: [], readAt: -Infinity })
    rounds.clear()
    told.clear()
  }

  const toldKey = (companyId: string, reminder: EntrustedReminder, words: string) => `${companyId}/${reminder.id}/${words}`
  function tellOnce(companyId: string, reminder: EntrustedReminder, words: string): void {
    const key = toldKey(companyId, reminder, words)
    if (!told.has(key)) { told.add(key); deps.tell(companyId, reminder, words) }
  }

  /** `round` null: between two of them, once a day, so that a turn that went on is known in time (nothing is sent then). */
  async function one(companyId: string, reminder: EntrustedReminder, round: EntrustedReminder['rounds'][number] | null): Promise<void> {
    const key = `${companyId}/${reminder.id}/${round?.round ?? 'between'}`
    const at = rounds.get(key) ?? { next: 0, searched: 0, open: false, until: round?.until ?? Infinity, companyId, reminder }
    rounds.set(key, at)
    if (at.next > now()) return
    const { signal } = cut
    const mine = () => !signal.aborted && deps.userId() === person
    at.next = now() + REMINDER_LOOKS.againMs * (round ? 1 : 6)
    // Asked for first: the server counts the look's age from here.
    const own = reminder.reading ? await deps.own?.(companyId, { subject: reminder.subject!, reading: reminder.reading, site: reminder.site }) ?? null : null
    // Never looked at another way than the one it was entrusted with.
    if (reminder.reading && !own) { if (mine()) tellOnce(companyId, reminder, REMINDER_LOOK_WORDS.oldReading); return }
    const lookId = await deps.api.begin(companyId, reminder.id, own?.reading)
    const began = now()
    if (!lookId || !mine()) return
    const r = own ? await own.look(signal) : await deps.look({ companyId, recordId: reminder.recordId, waitsBy: reminder.subjectIn!, person: false, signal })
    if (!mine()) return
    at.open = r.kind === 'not-looked' && r.why === 'window-open'
    // Only what stood in the way before anything opened is tried at the next tick: a site too slow for a look is not opened every minute.
    if (at.open || (r.kind === 'not-looked' && r.why === 'busy')) { if (round) at.next = 0; return }
    if (r.kind === 'not-looked' && r.why === 'interrupted') return
    if (r.kind === 'not-looked' && r.why === 'need-login') tellOnce(companyId, reminder, REMINDER_LOOK_WORDS.needLogin)
    if (toBeConfirmed(r)) tellOnce(companyId, reminder, REMINDER_LOOK_WORDS.notConfirmed)
    // A search that got to a page counts, answered or not. One kept from it (a login, no window) is tried again.
    if (own && r.kind === 'searched') at.searched += 1
    const spent = r.kind === 'searched' && at.searched >= REMINDER_LOOKS.searches
    if (spent) {
      at.next = round ? Infinity : now() + REMINDER_LOOKS.betweenMs
      if (!round) at.searched = 0
    }
    if (now() - began > REMINDER_LOOKS.answerMs) return
    const { number, standing, askedBy } = r.kind === 'searched' ? { number: null, standing: r.standing, askedBy: r.askedBy } : { ...standingOf(r), askedBy: own ? null : undefined }
    const answered = await deps.api.answer(companyId, reminder.id, lookId, { subject: number ?? reminder.subject!, standing, ...(askedBy === undefined ? {} : { askedBy }), ...(own ? { reading: own.reading } : {}) })
    if (!mine() || !answered) return
    reminder.lastLookAt = now()
    deps.seen?.(companyId)
    if (answered === 'ended') reminder.ended = true
    // Read for certain, whose turn it is too: once a round. What could not be read, or not be sent just now, is tried again within it.
    else if (standing.is !== 'unsure' && !(round && standing.is === 'waiting' && standing.turn.is === 'unread')) {
      if (!round) at.next = now() + REMINDER_LOOKS.betweenMs
      else if (answered !== 'again') at.next = Infinity
      if (!round) at.searched = 0
      // Another time it is in the way, it is said again.
      told.delete(toldKey(companyId, reminder, REMINDER_LOOK_WORDS.notConfirmed))
      told.delete(toldKey(companyId, reminder, REMINDER_LOOK_WORDS.needLogin))
    }
  }

  async function tick(): Promise<void> {
    if (running) return
    running = true
    try {
      if (deps.userId() !== person) { person = deps.userId(); forget() }
      if (!person) return
      for (const [key, r] of rounds) {
        if (r.until > now()) continue
        rounds.delete(key)
        if (r.open && !r.reminder.ended) deps.tell(r.companyId, r.reminder, REMINDER_LOOK_WORDS.windowOpen)
      }
      for (const [companyId, k] of known) {
        const wait = k.reminders.some(r => !r.ended) ? REMINDER_LOOKS.listMs : REMINDER_LOOKS.noneMs
        if (now() - k.readAt >= wait) {
          const read = await deps.api.list(companyId)
          if (deps.userId() !== person) return
          known.set(companyId, { reminders: read ?? k.reminders, readAt: now() })
        }
        const may = await deps.mayRun(companyId)
        if (deps.userId() !== person) return
        if (!may) continue
        for (const reminder of known.get(companyId)!.reminders) {
          if (reminder.ended || !reminder.subject || !(reminder.subjectIn || reminder.reading)) continue
          const round = reminder.rounds.find(x => !x.over && x.from <= now() && now() < x.until)
          // One at a time: a look is a window and an AI's turn.
          if (round || now() - (reminder.lastLookAt ?? -Infinity) >= REMINDER_LOOKS.betweenMs) await one(companyId, reminder, round ?? null)
          if (deps.userId() !== person) return
        }
      }
    } finally {
      running = false
    }
  }

  return {
    /** A company of the signed-in member, once this app run knows it. */
    know(companyId: string): void {
      if (!known.has(companyId)) known.set(companyId, { reminders: [], readAt: -Infinity })
      timer ??= setInterval(() => { void tick().catch(() => {}) }, REMINDER_LOOKS.tickMs)
    },
    /** One was entrusted, bound to its number or stopped here: read again at the next tick. */
    changed(companyId: string): void {
      const k = known.get(companyId)
      if (k) k.readAt = -Infinity
    },
    tick,
    stop(): void { if (timer) clearInterval(timer); timer = null; cut.abort() },
  }
}

const isRound = (x: unknown): x is { round: number; from: string; until: string; state?: unknown } => {
  const r = x as { round?: unknown; from?: unknown; until?: unknown } | null
  return Number.isSafeInteger(r?.round) && [r?.from, r?.until].every(t => typeof t === 'string' && Number.isFinite(Date.parse(t)))
}
/** The server's ReminderView, as far as this door reads it; one it cannot read is left out (it is then not looked at). */
export function entrustedReminderOf(v: unknown): EntrustedReminder | null {
  const r = v as { id?: unknown; recordId?: unknown; subject?: unknown; endedAt?: unknown; lastLookAt?: unknown; content?: { title?: unknown; subjectIn?: unknown; reading?: unknown; site?: unknown } | null; rounds?: unknown } | null
  if (typeof r?.id !== 'string' || typeof r.recordId !== 'string' || !Array.isArray(r.rounds) || !r.rounds.every(isRound)) return null
  const text = (x: unknown) => (typeof x === 'string' && x !== '' ? x : null)
  return {
    id: r.id, recordId: r.recordId, subject: text(r.subject), subjectIn: text(r.content?.subjectIn), reading: text(r.content?.reading), site: text(r.content?.site), title: text(r.content?.title) ?? '任せた催促', ended: r.endedAt !== null && r.endedAt !== undefined,
    lastLookAt: typeof r.lastLookAt === 'string' && Number.isFinite(Date.parse(r.lastLookAt)) ? Date.parse(r.lastLookAt) : null,
    rounds: r.rounds.map(x => ({ round: x.round, from: Date.parse(x.from), until: Date.parse(x.until), over: x.state === 'over' })),
  }
}

/** The routes, with the member's session (the AI's tokens open none of them). */
export function reminderLooksHttp(deps: { baseUrl: () => string; cookies: () => string[]; fetch?: typeof fetch }): ReminderLooksDeps['api'] {
  const enc = encodeURIComponent
  async function call(companyId: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; data: unknown } | null> {
    const base = deps.baseUrl().replace(/\/+$/, ''), cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await (deps.fetch ?? fetch)(`${base}/api/companies/${enc(companyId)}/entrusted-reminders${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, data: (await res.json().catch(() => null) as { data?: unknown } | null)?.data }
    } catch { return null }
  }
  return {
    async list(companyId) {
      const a = await call(companyId, 'GET', '')
      // An older server has no such route.
      if (a?.status === 404) return []
      const found = a?.status === 200 ? (a.data as { reminders?: unknown } | null)?.reminders : null
      return Array.isArray(found) ? found.flatMap(r => entrustedReminderOf(r) ?? []) : null
    },
    async begin(companyId, id, reading) {
      const a = await call(companyId, 'POST', `/${enc(id)}/looks`, reading ? { reading } : {})
      const lookId = a && a.status < 300 ? (a.data as { lookId?: unknown } | null)?.lookId : null
      return typeof lookId === 'string' ? lookId : null
    },
    async answer(companyId, id, lookId, body) {
      const a = await call(companyId, 'POST', `/${enc(id)}/looks/${enc(lookId)}/answer`, body)
      const { is, why } = (a && a.status < 300 ? a.data as { is?: unknown; why?: unknown } | null : null) ?? {}
      // Once any was sent, or may have been, the round is not looked at again.
      return is === 'ended' ? 'ended' : is === 'held' && GONE_IN_A_WHILE.has(why) ? 'again' : is === 'sends' || is === 'held' ? 'taken' : null
    },
  }
}
