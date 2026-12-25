/**
 * 任せた催促 as the screens draw it: the offer on a card (entrusted with the card's own one press) and one already
 * entrusted. It follows a request through every step of its approval, to whoever's turn it is. Main fills all of it from
 * the server; whether one may leave, and every limit, is the server's. `via` is the display name of the service it goes
 * through, always handed in: no service is named here. Pure.
 */

/** A person who may be reminded: `seenAs` is the name the site writes, `name` the colleague in ACB it is taken for. */
export interface ReminderPerson { name: string; seenAs: string }
/** One step of the approval, in its order; `name` as the site calls it (「1次承認」). */
export interface ReminderStep { name: string; people: ReminderPerson[] }
/** One of the times: the company's local `YYYY-MM-DDTHH:MM`, the same day. */
export interface ReminderTime { from: string; until: string }

/** All that is entrusted, as the server fixed it: `hash` names it, and a press names the hash of what stood on the screen. */
export interface ReminderOffer {
  hash: string
  via: string
  steps: ReminderStep[]
  times: ReminderTime[]
  /** The 1st, 2nd… text to one person in one step, as written ({相手} and {段} stand for whom it goes to and their step). */
  texts: string[]
  /** What each person would get, filled in, whole; `step` is the place in `steps`. In the steps' order. */
  letters: Array<{ step: number; name: string; texts: string[] }>
  /** Nothing goes to someone before their turn has lasted this long. */
  waitHours: number
  /** The box when the card comes: on, unless the member turned it off the last time. */
  on: boolean
  /** The texts name something of the record (a due date): changed, it stops by itself. False: a change is not noticed. */
  watchesSource: boolean
  /** What to know before the press, in words (too few times to reach the 2nd step, perhaps): never folded. */
  warnings: string[]
}

export type ReminderSendState = 'sending' | 'sent' | 'not_sent' | 'unknown'

/** One entrusted reminder, seen by the member who entrusted it alone. */
export interface ReminderOnRecord {
  id: string
  via: string
  steps: ReminderStep[]
  /** Whose turn it was when last looked at; null: not seen yet, or it could not be read. */
  turn: { step: number; people: string[] } | null
  /** `over` with no sends: `why` says why nobody got one. The words are main's, from the server's one list. */
  rounds: Array<ReminderTime & { over: boolean; why: string | null; sends: Array<{ to: string; state: ReminderSendState; why: string | null }> }>
  /** The texts still to come; null once they were cleared. */
  letters: ReminderOffer['letters'] | null
  /** Who answered: nothing more goes to them, the others go on. */
  answered: string[]
  /** What the member must know of it as it stands, in words: someone got none, the texts are used up. */
  notes: string[]
  /** The end in words; null while it goes on. */
  ended: string | null
  /** What is left, to entrust again with one press; null: nothing left, or its texts are gone. */
  again: ReminderOffer | null
}

/** What the member has not allowed yet: ACB hears that a colleague answered (`hear`), or writes in their name (`send`). */
export type ReminderNeed = 'hear' | 'send'

/**
 * What a card has to say about it. `permit`: something the member has not allowed yet, so nothing can be entrusted. Absent (an older server, a company that stopped it): no row at all.
 */
export type ReminderCard =
  | { is: 'offer'; offer: ReminderOffer }
  | { is: 'permit'; via: string; needs: ReminderNeed }
  | { is: 'on'; reminder: ReminderOnRecord }

/** What the card's press takes with it: the content it entrusts, by its hash; null: they turned it off. */
export type ReminderChoice = { hash: string } | null

/** The calls behind the rows. Each answers null when done (the screen is then drawn from what main hands over), else why not, in words. */
export interface ReminderPorts {
  /** The same offer with these texts, fixed anew by the server. */
  revise: (hash: string, texts: string[]) => Promise<string | null>
  /** Opens the service's page where the member allows it. */
  permit: (needs: ReminderNeed) => Promise<string | null>
  /** Entrusts what stands on the screen, where there is no other press to do it with. */
  entrust: (hash: string) => Promise<string | null>
  stop: (id: string) => Promise<string | null>
}

/** `YYYY-MM-DDTHH:MM` as 「12/16（水）」. */
function dayOf(local: string): string {
  const [y, m, d] = local.slice(0, 10).split('-').map(Number)
  return `${m}/${d}（${'日月火水木金土'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}）`
}
const clock = (local: string) => local.slice(11).replace(/^0/, '')
const hours = (t: ReminderTime) => `${clock(t.from)}〜${clock(t.until)}`

/** 「12/16（水）9:00〜11:00」 */
export const reminderTime = (t: ReminderTime): string => `${dayOf(t.from)}${hours(t)}`

/** All the times in one line, a day named once: 「12/16（水）9:00〜11:00・16:00〜18:00、12/17（木）9:00〜11:00」. */
export function reminderTimes(times: readonly ReminderTime[]): string {
  return times.map((t, i) => {
    const same = i > 0 && times[i - 1].from.slice(0, 10) === t.from.slice(0, 10)
    return `${i === 0 ? '' : same ? '・' : '、'}${same ? hours(t) : reminderTime(t)}`
  }).join('')
}

const named = (people: readonly string[]) => people.map(p => `${p}さん`).join('・')

/** The one person all of it can go to; null when it depends on whose turn it is. */
export function onlyPerson(steps: readonly ReminderStep[]): ReminderPerson | null {
  const all = steps.flatMap(s => s.people)
  return all.length === 1 ? all[0] : null
}
/** 「森下 葵 → 森下さん」 where the site's name and ACB's differ: the same press confirms who is meant. */
export const personLine = (p: ReminderPerson): string => (p.seenAs === p.name ? `${p.name}さん` : `${p.seenAs} → ${p.name}さん`)
const toWhom = (steps: readonly ReminderStep[]): string => { const one = onlyPerson(steps); return one ? `${one.name}さん` : '番の人' }

/** All ACB takes in for it, and until when: no more than this is ever asked for 催促 (no mail, not the member's messages at large). */
const heard = (via: string) =>
  `催促を任せている間だけ、催促する相手から ${via} の DM が来たことを ACB が受け取ります。分かるのは、だれから来たかだけで、中身は読みません。催促が終わったら受け取りません。メールは対象外です。`

export const REMINDER_WORDS = {
  entrust: (o: Pick<ReminderOffer, 'via' | 'steps'>) => `承認されるまで、${toWhom(o.steps)}へ ${o.via} で催促する`,
  order: '承認する順',
  /** Over the list: what the arrow in it means. */
  orderLead: 'サイトに書いてある名前と、ACB の人です。合っているか見てください。',
  nth: (n: number) => `${n}通目の文`,
  open: '文と時間を見る',
  openOrder: '承認する人と、文と時間を見る',
  times: '送る時間',
  editText: (n: number) => `${n}通目の文を直す`,
  /** Said while a text is being corrected. */
  marks: '{相手} は受け取る人の名前に、{段} は承認の段の名前に変わります。',
  everyone: 'ほかの人へ届く文も見る',
  letterTo: (step: string | null, name: string) => `${step ? `${step}・` : ''}${name}さんへ`,
  how: (o: Pick<ReminderOffer, 'steps' | 'waitHours' | 'via'>) => (onlyPerson(o.steps)
    ? `送る前に、まだ承認されていないことをサイトで確かめます。相手から ${o.via} で連絡が来たら、別の話でも止まります。`
    : `送る前に、だれの番かをサイトで確かめ、番の人にだけ送ります。番になってから${o.waitHours}時間は送りません。${o.via} で連絡が来た人へは、別の話でも、それより後は送りません。`),
  /** Beside it, always: what ACB looks at while it goes on (allowed once, long ago perhaps). */
  hears: (via: string) => `そのため、${heard(via)}`,
  notWatched: '期限などが変わっても、文はこのままです。変わったときは、催促を止めてください。',
  stillEditing: '催促の文を直している途中です。直し終わってから、もう一度押してください。まだ送っていません。',
  tooEarly: '内容を確かめてから、もう一度押してください。',
  emptyText: '文を書いてください。',
  permit: (via: string, needs: ReminderNeed) => (needs === 'hear'
    ? `催促も任せられます。相手から連絡が来たら止めるため、${heard(via)}`
    : `催促も任せられます。${via} であなたの名前で送るための許可が要ります。`),
  permitButton: (via: string) => `${via} で許可する`,
  permitOpened: (via: string) => `ブラウザで ${via} の画面を開きました。許可したら、この画面に戻ってください。`,
  later: '申請は済みました。催促はまだ任せられていません。',
  laterButton: '催促も任せる',
  heading: '任せた催促',
  turn: (t: NonNullable<ReminderOnRecord['turn']>, steps: readonly ReminderStep[]) =>
    `${onlyPerson(steps) || !steps[t.step] ? '' : `${steps[t.step].name}・`}${named(t.people)}の承認を待っています`,
  turnUnseen: '承認を待っています',
  next: (t: ReminderTime, steps: readonly ReminderStep[]) => `次の催促は ${reminderTime(t)}、${onlyPerson(steps) ? toWhom(steps) : 'そのとき番の人'}へ`,
  noNext: 'これより後の催促はありません',
  answered: (people: readonly string[]) => `${named(people)}から連絡が来たので、その後の催促は送りません。`,
  past: 'これまでの催促',
  stop: '催促を止める',
  again: '続ける',
  againLead: '残りの催促です。［続ける］を押すと、この文と時間で、もう一度任せます。',
  askAgain: '続けるときは、AIへの相談で、催促をもう一度用意してもらってください。',
  failed: 'うまくいきませんでした。少し待ってから、もう一度押してください。',
} as const

/** What came of one of the times: 「柏木さんへ送りました」. */
export function reminderOutcome(r: ReminderOnRecord['rounds'][number]): string {
  const why = (w: string | null) => (w ? `（${w}）` : '')
  if (r.sends.length === 0) return `送っていません${why(r.why)}`
  return r.sends.map(s => ({
    sent: `${s.to}さんへ送りました`,
    sending: `${s.to}さんへ送っています`,
    unknown: `${s.to}さんへ届いたか分かりません。相手とのやりとりを確かめてください`,
    not_sent: `${s.to}さんへは送っていません${why(s.why)}`,
  })[s.state]).join('、')
}

// --- As main hands it over: every field checked and copied alone; out of shape is null whole, never a part shown as all. ---
type Raw = Record<string, unknown>
const raw = (v: unknown): Raw => (v && typeof v === 'object' ? v as Raw : {})
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

/** Each of them read, or null when one is not. */
function each<T>(v: unknown, read: (x: Raw) => T | null): T[] | null {
  if (!Array.isArray(v)) return null
  const out = v.map(x => read(raw(x)))
  return out.some(x => x === null) ? null : out as T[]
}
const some = <T>(list: T[] | null): T[] | null => (list && list.length > 0 ? list : null)
const textsOf = (v: unknown): string[] | null => (Array.isArray(v) && v.every(isText) ? [...v] : null)
const timeOf = (x: Raw): ReminderTime | null =>
  (isText(x.from) && isText(x.until) && LOCAL.test(x.from) && LOCAL.test(x.until) ? { from: x.from, until: x.until } : null)
const stepsOf = (v: unknown): ReminderStep[] | null => some(each(v, s => {
  const people = some(each(s.people, p => (isText(p.name) && isText(p.seenAs) ? { name: p.name, seenAs: p.seenAs } : null)))
  return isText(s.name) && people ? { name: s.name, people } : null
}))
const lettersOf = (v: unknown, steps: ReminderStep[]): ReminderOffer['letters'] | null => each(v, l => {
  const texts = some(textsOf(l.texts))
  return Number.isInteger(l.step) && steps[l.step as number] && isText(l.name) && texts ? { step: l.step as number, name: l.name, texts } : null
})

export function readReminderOffer(v: unknown): ReminderOffer | null {
  const o = raw(v)
  const steps = stepsOf(o.steps)
  const times = some(each(o.times, timeOf))
  const texts = some(textsOf(o.texts))
  const letters = steps && lettersOf(o.letters, steps)
  const warnings = textsOf(o.warnings)
  if (!isText(o.hash) || !isText(o.via) || !steps || !times || !texts || !letters || typeof o.waitHours !== 'number' || typeof o.on !== 'boolean' || typeof o.watchesSource !== 'boolean' || !warnings) return null
  // Everyone it can go to is drawn with every text, in the steps' order: nobody gets one the member was not shown.
  const everyone = steps.flatMap((s, step) => s.people.map(p => `${step} ${p.name}`))
  if (letters.length !== everyone.length || letters.some((l, i) => `${l.step} ${l.name}` !== everyone[i] || l.texts.length !== texts.length)) return null
  return { hash: o.hash, via: o.via, steps, times, texts, letters, waitHours: o.waitHours, on: o.on, watchesSource: o.watchesSource, warnings }
}

const SEND_STATES: readonly unknown[] = ['sending', 'sent', 'not_sent', 'unknown'] satisfies ReminderSendState[]
const wordsOrNull = (v: unknown): string | null => (isText(v) ? v : null)

export function readReminderOnRecord(v: unknown): ReminderOnRecord | null {
  const r = raw(v)
  const steps = stepsOf(r.steps)
  const rounds = some(each(r.rounds, x => {
    const time = timeOf(x)
    const sends = each(x.sends, s => (isText(s.to) && SEND_STATES.includes(s.state) ? { to: s.to, state: s.state as ReminderSendState, why: wordsOrNull(s.why) } : null))
    return time && sends && typeof x.over === 'boolean' ? { ...time, over: x.over, why: wordsOrNull(x.why), sends } : null
  }))
  const answered = textsOf(r.answered)
  const notes = textsOf(r.notes)
  if (!isText(r.id) || !isText(r.via) || !steps || !rounds || !answered || !notes) return null
  const t = raw(r.turn)
  const people = some(textsOf(t.people))
  return {
    id: r.id, via: r.via, steps, rounds, answered, notes,
    turn: people && Number.isInteger(t.step) && steps[t.step as number] ? { step: t.step as number, people } : null,
    letters: lettersOf(r.letters, steps), ended: wordsOrNull(r.ended), again: readReminderOffer(r.again),
  }
}

export function readReminderCard(v: unknown): ReminderCard | null {
  const x = raw(v)
  if (x.is === 'permit') return isText(x.via) && (x.needs === 'hear' || x.needs === 'send') ? { is: 'permit', via: x.via, needs: x.needs } : null
  if (x.is === 'offer') { const offer = readReminderOffer(x.offer); return offer && { is: 'offer', offer } }
  if (x.is === 'on') { const reminder = readReminderOnRecord(x.reminder); return reminder && { is: 'on', reminder } }
  return null
}
