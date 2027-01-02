/**
 * 任せた催促 as the screens draw it: the offer on a card (entrusted with the card's own one press) and one already
 * entrusted. It follows a request through every step of its approval, to whoever's turn it is. Main fills all of it from
 * the server; whether one may leave, and every limit, is the server's. `via` is the display name of the service it goes
 * through, always handed in: no service is named here. Pure.
 */
import type { ReminderHold, ReminderTime } from '../../shared/core/entrusted-reminders'

/** A person who may be reminded: `seenAs` is the name the site writes (without a title), `name` the colleague in ACB it is taken for; null: nobody, so no 催促 goes to them. */
export interface ReminderPersonShown { name: string | null; seenAs: string }
/** One step of the approval, in its order; `name` as the site calls it (「1次承認」). `unnamed`: only where several
 * people are in it: who gets the reminder where one of them settles it (the place in `people`; null: all of them must approve,
 * so it goes to whoever has not yet), or `ask` until the member says it. */
export interface ReminderStepShown { name: string; people: ReminderPersonShown[]; unnamed?: 'ask' | { to: number | null } }

/** All that is entrusted, as the server fixed it: `hash` names it, and a press names the hash of what stood on the screen. */
export interface ReminderOffer {
  hash: string
  via: string
  steps: ReminderStepShown[]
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
  /** The site names the steps alone, not who is in them: a change of approver cannot be noticed. */
  stepNamesOnly: boolean
  /** Steps nobody is reminded in (none of them in `steps`), by the site's name for them: no one is in it, or they only look. */
  skipped: Array<{ name: string; why: 'nobody' | 'only_look' | 'later' }>
  /** The colleagues a name on the site may be taken for, to put a wrong or a missing one right. */
  members: Array<{ id: string; name: string }>
  /** What to know before the press, in words (too few times to reach the 2nd step, perhaps): never folded. */
  warnings: string[]
  /** Whom it goes to could not be checked on the site, in words: the box comes off, and this stands in sight whether it is on or off. */
  notSeen?: string
}

export type ReminderSendState = 'sending' | 'sent' | 'not_sent' | 'unknown'

/** One entrusted reminder, seen by the member who entrusted it alone. */
export interface ReminderOnRecord {
  id: string
  /** What they are about. */
  about: string
  via: string
  steps: ReminderStepShown[]
  /** Whose turn it was when last looked at; null: not seen yet, or it could not be read. */
  turn: { step: number; people: string[] } | null
  /** `over` with no sends: `why` says why nobody got one. The words are main's, from the server's one list. */
  rounds: Array<ReminderTime & { over: boolean; why: string | null; sends: Array<{ to: string; state: ReminderSendState; why: string | null }> }>
  /** When the next one may go; null: none more, as far as is known. */
  next: ReminderTime | null
  /** The texts still to come; null once they were cleared. */
  letters: ReminderOffer['letters'] | null
  /** Who answered: nothing more goes to them, the others go on. */
  answered: string[]
  /** When it was last looked at (local, as the times); null: not yet. */
  looked: string | null
  /** What the member must know of it as it stands, in words: why the next cannot go, someone got none, the texts are used up. */
  notes: string[]
  /** The end in words; null while it goes on. */
  ended: string | null
  /** What is left, to entrust again with one press; null: nothing left, or its texts are gone. */
  again: ReminderOffer | null
}

/**
 * Why nobody got one this time that may be gone by the next look; every other reason stands for the whole round. A wait that is
 * not over (`just_began`, `too_soon`) is none of these: half a day of it would be a look every ten minutes.
 */
export const GONE_IN_A_WHILE: ReadonlySet<unknown> = new Set<ReminderHold>(['stale', 'cannot_check', 'unavailable', 'not_now'])
/** Whether a round held for `why` may still go within its time: what could not be read is looked at again too. One this build does not know: not named as the next. */
export const mayStillGo = (why: string | null): boolean => why === null || GONE_IN_A_WHILE.has(why) || (['unsure', 'who_unknown'] satisfies ReminderHold[] as string[]).includes(why)

/** The same on the record's row of the task list. `enough`: nobody whose turn it is gets another one. */
export type ReminderRow =
  | { is: 'before_number' }
  | { is: 'going'; steps: ReminderStepShown[]; turn: ReminderOnRecord['turn']; next: ReminderTime | null; enough: boolean }
  /** In the panel's words. */
  | { is: 'ended'; why: string }

/** The member's own on one record, for a list of them. `title`: what they are about. */
export interface ReminderItem { recordId: string; title: string; row: ReminderRow }

/** What the member has not allowed yet: ACB hears that a colleague answered (`hear`), or writes in their name (`send`). */
export type ReminderNeed = 'hear' | 'send'

/**
 * What a card has to say about it. `permit`: something the member has not allowed yet, so nothing can be entrusted. `none`: they were
 * asked for and cannot be made ready now. Absent: none were asked for, or the member turned them off.
 */
export type ReminderCard =
  | { is: 'offer'; offer: ReminderOffer }
  | { is: 'permit'; via: string; needs: ReminderNeed }
  | { is: 'on'; reminder: ReminderOnRecord }
  | { is: 'none' }

/** What the card's press takes with it: the content it entrusts, by its hash; null: they turned it off. */
export type ReminderChoice = { hash: string } | null

/** What the member may change of an offer, one thing at a time. */
export type ReminderChange = { texts: string[] } | { times: ReminderTime[] } | { waitHours: number } | { step: number; to: number | null } | { step: number; person: number; member: string | null }

/** A press on a card's 催促, as it reaches main. */
export type ReminderCardAct = { do: 'revise'; hash: string; change: ReminderChange } | { do: 'permit'; needs: ReminderNeed } | { do: 'entrust'; hash: string } | { do: 'stop'; id: string }

/** The calls behind the rows. Each answers null when done (the screen is then drawn from what main hands over), else why not, in words. */
export interface ReminderPorts {
  /** The same offer with this changed, fixed anew by the server. */
  revise: (hash: string, change: ReminderChange) => Promise<string | null>
  /** Opens the service's page where the member allows it. */
  permit: (needs: ReminderNeed) => Promise<string | null>
  /** Entrusts what stands on the screen, where there is no other press to do it with. */
  entrust: (hash: string) => Promise<string | null>
  stop: (id: string) => Promise<string | null>
}

/** `YYYY-MM-DDTHH:MM` as 「12/16（水）」. */
export function reminderDay(local: string): string {
  const [y, m, d] = local.slice(0, 10).split('-').map(Number)
  return `${m}/${d}（${'日月火水木金土'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}）`
}
const clock = (local: string) => local.slice(11).replace(/^0/, '')
const hours = (t: ReminderTime) => `${clock(t.from)}〜${clock(t.until)}`

/** 「12/16（水）9:00〜11:00」 */
export const reminderTime = (t: ReminderTime): string => `${reminderDay(t.from)}${hours(t)}`

/** All the times in one line, a day named once: 「12/16（水）9:00〜11:00・16:00〜18:00、12/17（木）9:00〜11:00」. */
export function reminderTimes(times: readonly ReminderTime[]): string {
  return times.map((t, i) => {
    const same = i > 0 && times[i - 1].from.slice(0, 10) === t.from.slice(0, 10)
    return `${i === 0 ? '' : same ? '・' : '、'}${same ? hours(t) : reminderTime(t)}`
  }).join('')
}

const named = (people: readonly string[]) => people.map(p => `${p}さん`).join('・')

/** The one person all of it can go to; null when it depends on whose turn it is. */
export function onlyPerson(steps: readonly ReminderStepShown[]): ReminderPersonShown | null {
  const all = steps.flatMap(s => s.people)
  return all.length === 1 ? all[0] : null
}
/** Whom it goes to, in the steps' order, in one line; one ACB does not know is said not to get any. */
export const reminderPeople = (steps: readonly ReminderStepShown[]): string => steps.map(s => {
  const people = typeof s.unnamed === 'object' && s.unnamed.to !== null ? [s.people[s.unnamed.to]] : s.people
  return people.map(p => (p.name === null ? REMINDER_WORDS.leftOut(p.seenAs) : `${p.name}さん`)).join('・')
}).join(' → ')

/** Everyone 催促 can go to, in the steps' order; of a step one of several settles, the chosen one alone. */
const remindable = (steps: readonly ReminderStepShown[]): Array<{ step: number; name: string }> =>
  steps.flatMap((s, step) => (typeof s.unnamed === 'object' && s.unnamed.to !== null ? [s.people[s.unnamed.to]] : s.people).flatMap(p => (p.name === null ? [] : [{ step, name: p.name }])))
/** Not said yet who gets it in a step the site does not name the people of: said before anything is entrusted. */
export const toBePicked = (steps: readonly ReminderStepShown[]): boolean => steps.some(s => s.unnamed === 'ask')
/** 「半日」「2日」, else in hours. */
export const waitName = (hours: number): string => (hours === 12 ? '半日' : hours % 24 === 0 ? `${hours / 24}日` : `${hours}時間`)
export const WAIT_CHOICES: readonly number[] = [12, 24, 48, 72]
const toWhom = (steps: readonly ReminderStepShown[]): string => { const one = onlyPerson(steps); return one ? `${one.name ?? one.seenAs}さん` : '番の人' }

/** All ACB takes in for it, and until when: no more than this is ever asked for 催促 (no mail, not the member's messages at large). */
const heard = (via: string) =>
  `催促している相手から ${via} の DM が来たことだけを、ACB が受け取ります。中身は読みません。催促が終われば受け取りません。メールは対象外です。`

export const REMINDER_WORDS = {
  /** The one line of it: when, how and in whose name; the people stand right under it. */
  entrust: (o: Pick<ReminderOffer, 'via'>) => `承認が止まったら、あなたの名前で ${o.via} から催促する`,
  order: '承認する順',
  orderLead: 'サイトの名前と、催促を送る人です。違うときは選び直してください。',
  pickOf: (step: string) => `${step}は何人かいます。催促は`,
  pick: '選んでください',
  pickOne: (name: string) => `1人の承認でよい：${name}さんへ`,
  pickAll: '全員の承認が要る：まだの人みんなへ',
  picked: (name: string | null) => (name === null ? '' : `（催促は${name}さんへ）`),
  pickMissing: '催促をだれへ送るかを選んでから、もう一度押してください。まだ送っていません。',
  nth: (n: number) => `${n}通目の文`,
  open: 'ほかの文・時間・止まるときを見る',
  /** On the record: how it stands and what went. */
  openRecord: '承認する順・送った分・これからの文を見る',
  times: '送る時間',
  editText: (n: number) => `${n}通目の文を直す`,
  /** Said while a text is being corrected. */
  marks: '{相手} は受け取る人の名前に、{段} は承認の段の名前に変わります。',
  everyone: 'ほかの人へ届く文も見る',
  letterTo: (step: string | null, name: string) => `${step ? `${step}・` : ''}${name}さんへ`,
  /** That it repeats, and up to how many. */
  often: (o: Pick<ReminderOffer, 'steps' | 'texts'>) => `${onlyPerson(o.steps) ? '' : '1人に'}1日1通、${o.texts.length}通まで`,
  /** All of when, in one line; each time is one press away. */
  pace: (o: Pick<ReminderOffer, 'steps' | 'waitHours' | 'texts' | 'times'>) => {
    const [first, last] = [reminderDay(o.times[0].from), reminderDay(o.times[o.times.length - 1].from)]
    return `番になって${waitName(o.waitHours)}後から、${REMINDER_WORDS.often(o)}（${first === last ? first : `${first}〜${last}`}）`
  },
  wait: '番になってから最初の1通まで',
  waitChoice: (hours: number) => `${waitName(hours)}後`,
  day: '日', from: '始まり', until: '終わり',
  removeTime: (t: string) => `${t}を外す`,
  remove: '外す',
  stops: '送らないとき・止まるとき',
  onlyWhenSeen: 'この PC で様子を確かめられた時だけ送ります。PC を閉じている間は送りません。',
  /** One quiet line for all of them. */
  skipped: (steps: ReminderOffer['skipped']) => `催促しません：${([['nobody', '人がいません'], ['only_look', '確認だけ'], ['later', 'いまの番ではありません']] as const).flatMap(([why, said]) => {
    const of = steps.filter(s => s.why === why).map(s => s.name)
    return of.length > 0 ? [`${of.join('・')}（${said}）`] : []
  }).join('、')}`,
  leftOut: (seenAs: string) => `${seenAs}さん（催促しません）`,
  who: (step: string, seenAs: string) => `${step}・${seenAs}さん`,
  notFound: '催促する相手が決まっていません。催促は',
  nobody: '送らない',
  stepNamesOnly: 'サイトに人の名前が出ないので、承認者が替わっても、ACB には分かりません。',
  onAnswer: (via: string) => `相手から ${via} で連絡が来たら、別の話でも、その人への催促は止めます。`,
  hears: (via: string) => heard(via),
  notWatched: '期限などが変わっても、文はこのままです。変わったときは、催促を止めてください。',
  stillEditing: '催促の文か時間を直している途中です。直し終わってから、もう一度押してください。まだ送っていません。',
  tooEarly: '内容を確かめてから、もう一度押してください。',
  emptyText: '文を書いてください。',
  permit: (via: string, needs: ReminderNeed) => (needs === 'hear'
    ? `催促も任せられます。相手から連絡が来たら止めるため、${heard(via)}`
    : `催促も任せられます。${via} であなたの名前で送る許可が要ります。相手から連絡が来たら止めるため、${heard(via)}`),
  /** Asked for, and not to be had now: what the press does without them. */
  none: '催促は準備できませんでした。申請だけを送ります。',
  permitButton: (via: string) => `${via} で許可する`,
  permitOpened: (via: string) => `ブラウザで ${via} の画面を開きました。許可したら、この画面に戻ってください。`,
  later: '申請は済みました。催促はまだ任せられていません。',
  laterButton: '催促も任せる',
  heading: '任せた催促',
  noneHere: '催促の様子は、いまは見られません。',
  turn: (t: NonNullable<ReminderOnRecord['turn']>, steps: readonly ReminderStepShown[]) =>
    `${onlyPerson(steps) || !steps[t.step] ? '' : `${steps[t.step].name}・`}${named(t.people)}の承認を待っています`,
  turnUnseen: '承認を待っています',
  next: (t: ReminderTime, steps: readonly ReminderStepShown[]) => `次の催促は ${reminderTime(t)}、${onlyPerson(steps) ? toWhom(steps) : 'そのとき番の人'}へ`,
  looked: (at: string) => `最後に確かめたのは ${reminderDay(at)}${clock(at)}`,
  notLooked: 'まだ様子を確かめていません',
  noNext: 'これより後の催促はありません',
  answered: (people: readonly string[]) => `${named(people)}から連絡が来たので、その後の催促は送りません。`,
  past: 'これまでの催促',
  stop: '催促を止める',
  /** Its state in one line once it ended; why stands under it. */
  endedTitle: '催促は止まっています',
  again: '続ける',
  againLead: '残りの催促です。［続ける］を押すと、この文と時間で、もう一度任せます。',
  askAgain: '続けるときは、AIへの相談で、催促をもう一度用意してもらってください。',
  failed: 'うまくいきませんでした。少し待ってから、もう一度押してください。',
} as const

/** That row in one line; the rest stands on the record. `day`: a day as the list says it (「明日」). */
export function reminderRowText(r: ReminderRow, day: (date: string) => string): string {
  if (r.is === 'before_number') return '番号が入ると、催促が始まります'
  // Why it stopped alone: what to do about it is said where it can be done. A site's own word stands whole.
  if (r.is === 'ended') return /^(?:「[^」]*」)?[^。]*/.exec(r.why)![0]
  const { turn, turnUnseen, noNext } = REMINDER_WORDS
  return `${r.turn ? turn(r.turn, r.steps) : turnUnseen}・${r.enough ? 'いまの番の人には、もう催促しません' : r.next ? `次の催促は ${day(r.next.from.slice(0, 10))} ${hours(r.next)}` : noNext}`
}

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

// --- As the screens hand it to main: read whole, out of shape is refused. ---
const isHash = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 200
/** Undefined: no choice came with the press (or none that can be read). */
export function readReminderChoice(v: unknown): ReminderChoice | undefined {
  if (v === null) return null
  const hash = raw(v).hash
  return isHash(hash) ? { hash } : undefined
}
const place = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
export function readReminderChange(v: unknown): ReminderChange | null {
  const x = raw(v)
  if (Array.isArray(x.texts)) { const texts = some(textsOf(x.texts)); return texts && { texts } }
  if (Array.isArray(x.times)) { const times = some(each(x.times, timeOf)); return times && { times } }
  if (typeof x.waitHours === 'number' && Number.isFinite(x.waitHours)) return { waitHours: x.waitHours }
  if (!place(x.step)) return null
  if (place(x.person)) return x.member === null || isHash(x.member) ? { step: x.step, person: x.person, member: x.member } : null
  return x.to === null || place(x.to) ? { step: x.step, to: x.to } : null
}
export function readReminderCardAct(v: unknown): ReminderCardAct | null {
  const x = raw(v)
  if (x.do === 'permit') return x.needs === 'hear' || x.needs === 'send' ? { do: 'permit', needs: x.needs } : null
  if (x.do === 'stop') return isHash(x.id) ? { do: 'stop', id: x.id } : null
  if (!isHash(x.hash)) return null
  if (x.do === 'entrust') return { do: 'entrust', hash: x.hash }
  const change = x.do === 'revise' ? readReminderChange(x.change) : null
  return change && { do: 'revise', hash: x.hash, change }
}

/** One 見守り (shared/core/site-watches.ts) on its やること, as the card draws it: nothing is ever sent by it. */
export interface WatchOnRecord {
  watch: true
  id: string
  about: string
  until: string
  site: string
  /** `YYYY-MM-DD`, or none. */
  due: string | null
  /** Why it is over, in the card's words; null while it goes on. */
  ended: string | null
  /** The last look could not tell. */
  unsure: boolean
  /** The state's short word off the screen, when one was kept. */
  said: string | null
  /** When it was last looked at (ISO), or not yet. */
  looked: string | null
}
export type OnRecord = ReminderOnRecord | WatchOnRecord
/** A press on a record's card: a reminder's, or ［見守りをやめる］. */
export type RecordReminderAct = ReminderCardAct | { do: 'unwatch'; id: string }
export function readRecordReminderAct(v: unknown): RecordReminderAct | null {
  const x = raw(v)
  if (x.do === 'unwatch') return isHash(x.id) ? { do: 'unwatch', id: x.id } : null
  return readReminderCardAct(v)
}

export const WATCH_WORDS = {
  heading: '見守り',
  going: '見守っています',
  over: '見守りは終わりました',
  until: (until: string, due: string | null) => `「${until}」になったら知らせます${due === null ? '' : `（期限 ${reminderDay(due)}）`}`,
  unsure: 'いまは画面で確かめられていません。サイトの画面でも確かめてください。',
  stop: '見守りをやめる',
  more: 'くわしく',
  site: (site: string) => `見に行くサイト：${site}`,
  every: '1日1回、このパソコンで ACB が開いている間に見に行きます。誰にも何も送りません。',
  looked: (at: string) => `最後に確かめたのは ${reminderDay(at)}`,
  notLooked: 'まだ様子を確かめていません',
  said: (said: string) => `画面の状態：${said}`,
  ended: {
    person: 'あなたがやめました。', met: '動きがあったので、終わりました。サイトの画面でも確かめてください。', overdue: '期限を過ぎたので、終わりました。',
    expired: '長くたったので、終わりました。', record_gone: '元の仕事が見られなくなったので、終わりました。', owner_gone: '終わりました。',
  } as Record<string, string>,
} as const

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
const stepsOf = (v: unknown): ReminderStepShown[] | null => some(each(v, s => {
  const people = some(each(s.people, p => ((p.name === null || isText(p.name)) && isText(p.seenAs) ? { name: p.name as string | null, seenAs: p.seenAs } : null)))
  if (!isText(s.name) || !people) return null
  if (s.unnamed === undefined) return { name: s.name, people }
  if (s.unnamed === 'ask') return { name: s.name, people, unnamed: 'ask' }
  const to = raw(s.unnamed).to
  return to === null || (Number.isInteger(to) && people[to as number]) ? { name: s.name, people, unnamed: { to: to as number | null } } : null
}))
const lettersOf = (v: unknown, steps: ReminderStepShown[]): ReminderOffer['letters'] | null => each(v, l => {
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
  const skipped = each(o.skipped, x => (isText(x.name) && (x.why === 'nobody' || x.why === 'only_look' || x.why === 'later') ? { name: x.name, why: x.why as ReminderOffer['skipped'][number]['why'] } : null))
  const members = each(o.members, m => (isText(m.id) && isText(m.name) ? { id: m.id, name: m.name } : null))
  if (!isText(o.hash) || !isText(o.via) || !steps || !times || !texts || !letters || typeof o.waitHours !== 'number' || typeof o.on !== 'boolean' || typeof o.watchesSource !== 'boolean' || typeof o.stepNamesOnly !== 'boolean' || !warnings || !skipped || !members) return null
  // Everyone it can go to is drawn with every text, in the steps' order: nobody gets one the member was not shown.
  const everyone = remindable(steps)
  if (everyone.length === 0 || letters.length !== everyone.length || letters.some((l, i) => l.step !== everyone[i].step || l.name !== everyone[i].name || l.texts.length !== texts.length)) return null
  return { hash: o.hash, via: o.via, steps, times, texts, letters, waitHours: o.waitHours, on: o.on, watchesSource: o.watchesSource, stepNamesOnly: o.stepNamesOnly, skipped, members, warnings, ...(isText(o.notSeen) ? { notSeen: o.notSeen } : {}) }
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
  if (!isText(r.id) || !isText(r.about) || !isText(r.via) || !steps || !rounds || !answered || !notes) return null
  const next = r.next === null ? null : timeOf(raw(r.next))
  if (r.next !== null && !next) return null
  const t = raw(r.turn)
  const people = some(textsOf(t.people))
  return {
    id: r.id, about: r.about, via: r.via, steps, rounds, next, answered, notes, looked: isText(r.looked) && LOCAL.test(r.looked) ? r.looked : null,
    turn: people && Number.isInteger(t.step) && steps[t.step as number] ? { step: t.step as number, people } : null,
    letters: lettersOf(r.letters, steps), ended: wordsOrNull(r.ended), again: readReminderOffer(r.again),
  }
}

export function readReminderCard(v: unknown): ReminderCard | null {
  const x = raw(v)
  if (x.is === 'none') return { is: 'none' }
  if (x.is === 'permit') return isText(x.via) && (x.needs === 'hear' || x.needs === 'send') ? { is: 'permit', via: x.via, needs: x.needs } : null
  if (x.is === 'offer') { const offer = readReminderOffer(x.offer); return offer && { is: 'offer', offer } }
  if (x.is === 'on') { const reminder = readReminderOnRecord(x.reminder); return reminder && { is: 'on', reminder } }
  return null
}
