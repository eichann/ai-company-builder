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
import type { SeenOutcome } from '../../../shared/seen-on-site'

/** The parts of the server's ReminderView this door needs; anything else of it is not read. */
export interface EntrustedReminder { id: string; recordId: string; subject: string | null; subjectIn: string | null; title: string; ended: boolean; rounds: Array<{ round: number; from: number; until: number; over: boolean }> }
export type Standing =
  | { is: 'waiting'; turn: { is: 'read'; now: Array<{ number: number | null; step: string | null; people: string[] | null }> } | { is: 'unread' } }
  | { is: 'done' } | { is: 'cannot_go_on' } | { is: 'unsure' }
/** `more`: somebody of this round is still held back, so it is looked at again within the round. */
export type LookAnswered = { is: 'sends' | 'held'; more: boolean } | { is: 'ended' }

export interface ReminderLooksDeps {
  api: {
    /** Null: not known now. `[]` also from a server that has none. */
    list(companyId: string): Promise<EntrustedReminder[] | null>
    begin(companyId: string, id: string): Promise<string | null>
    /** Null: no answer came back; it is not asked again with the same look. */
    answer(companyId: string, id: string, lookId: string, body: { subject: string; standing: Standing }): Promise<LookAnswered | null>
  }
  look(ask: { companyId: string; recordId: string; waitsBy: string; person: false; signal: AbortSignal }): Promise<SeenOutcome>
  /** Nobody is there: the company's switches were confirmed a moment ago, and AI may run. */
  mayRun(companyId: string): boolean
  userId(): string | null
  tell(companyId: string, reminder: Pick<EntrustedReminder, 'title' | 'recordId'>, words: string): void
  now?: () => number
}

export const REMINDER_LOOKS = Object.freeze({ tickMs: 60_000, listMs: 5 * 60_000, noneMs: 30 * 60_000, againMs: 10 * 60_000, answerMs: 10 * 60_000 })
export const REMINDER_LOOK_WORDS = {
  windowOpen: 'サイトの窓が開いていたので、見に行けませんでした。今回は催促を送っていません。',
  needLogin: 'サイトのログインが切れているので、見に行けません。ACB でサイトを開いてログインし、窓を閉じてください。それまで催促は送りません。',
}

/** What the server is told: only a state that is in the record now says anything. */
export function standingOf(r: SeenOutcome): { subject: string; standing: Standing } | null {
  if (r.kind !== 'kept') return null
  const standing: Standing = r.means === 'waiting' ? { is: 'waiting', turn: r.turn ?? { is: 'unread' } } : r.means ? { is: r.means } : { is: 'unsure' }
  return { subject: r.number, standing }
}

export function createReminderLooks(deps: ReminderLooksDeps) {
  const now = deps.now ?? Date.now
  const known = new Map<string, { reminders: EntrustedReminder[]; readAt: number }>()
  /** Per reminder and round: when it may be tried next (Infinity: done with), what was in the way, and whether it was told. */
  const rounds = new Map<string, { next: number; open: boolean; told: boolean; until: number; companyId: string; reminder: EntrustedReminder }>()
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
  }

  async function one(companyId: string, reminder: EntrustedReminder, round: EntrustedReminder['rounds'][number]): Promise<void> {
    const key = `${companyId}/${reminder.id}/${round.round}`
    const at = rounds.get(key) ?? { next: 0, open: false, told: false, until: round.until, companyId, reminder }
    rounds.set(key, at)
    if (at.next > now()) return
    const { signal } = cut
    const mine = () => !signal.aborted && deps.userId() === person
    at.next = now() + REMINDER_LOOKS.againMs
    // Asked for first: the server counts the look's age from here.
    const lookId = await deps.api.begin(companyId, reminder.id)
    const began = now()
    if (!lookId || !mine()) return
    const r = await deps.look({ companyId, recordId: reminder.recordId, waitsBy: reminder.subjectIn!, person: false, signal })
    if (!mine()) return
    at.open = r.kind === 'not-looked' && r.why === 'window-open'
    if (at.open || (r.kind === 'not-looked' && (r.why === 'busy' || r.why === 'interrupted'))) { at.next = 0; return }
    if (r.kind === 'not-looked' && r.why === 'need-login' && !at.told) { at.told = true; deps.tell(companyId, reminder, REMINDER_LOOK_WORDS.needLogin) }
    const said = standingOf(r)
    if (now() - began > REMINDER_LOOKS.answerMs) return
    const answered = await deps.api.answer(companyId, reminder.id, lookId, said ?? { subject: reminder.subject!, standing: { is: 'unsure' } })
    if (!mine()) return
    if (answered?.is === 'ended') { known.get(companyId)!.readAt = -Infinity; reminder.ended = true }
    else if (said && said.standing.is !== 'unsure' && answered && !answered.more) at.next = Infinity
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
        if (r.open) deps.tell(r.companyId, r.reminder, REMINDER_LOOK_WORDS.windowOpen)
      }
      for (const [companyId, k] of known) {
        const wait = k.reminders.some(r => !r.ended) ? REMINDER_LOOKS.listMs : REMINDER_LOOKS.noneMs
        if (now() - k.readAt >= wait) {
          const read = await deps.api.list(companyId)
          if (deps.userId() !== person) return
          known.set(companyId, { reminders: read ?? k.reminders, readAt: now() })
        }
        if (!deps.mayRun(companyId)) continue
        for (const reminder of known.get(companyId)!.reminders) {
          if (reminder.ended || !reminder.subject || !reminder.subjectIn) continue
          const round = reminder.rounds.find(x => !x.over && x.from <= now() && now() < x.until)
          // One at a time: a look is a window and an AI's turn.
          if (round) await one(companyId, reminder, round)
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
  const r = v as { id?: unknown; recordId?: unknown; subject?: unknown; endedAt?: unknown; content?: { title?: unknown; subjectIn?: unknown } | null; rounds?: unknown } | null
  if (typeof r?.id !== 'string' || typeof r.recordId !== 'string' || !Array.isArray(r.rounds) || !r.rounds.every(isRound)) return null
  const text = (x: unknown) => (typeof x === 'string' && x !== '' ? x : null)
  return {
    id: r.id, recordId: r.recordId, subject: text(r.subject), subjectIn: text(r.content?.subjectIn), title: text(r.content?.title) ?? '任せた催促', ended: r.endedAt !== null && r.endedAt !== undefined,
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
    async begin(companyId, id) {
      const a = await call(companyId, 'POST', `/${enc(id)}/looks`, {})
      const lookId = a && a.status < 300 ? (a.data as { lookId?: unknown } | null)?.lookId : null
      return typeof lookId === 'string' ? lookId : null
    },
    async answer(companyId, id, lookId, body) {
      const a = await call(companyId, 'POST', `/${enc(id)}/looks/${enc(lookId)}/answer`, body)
      const r = a && a.status < 300 ? a.data as { is?: unknown; held?: unknown } | null : null
      if (r?.is === 'ended') return { is: 'ended' }
      if (r?.is === 'held') return { is: 'held', more: true }
      return r?.is === 'sends' ? { is: 'sends', more: Array.isArray(r.held) && r.held.length > 0 } : null
    },
  }
}
