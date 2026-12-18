// これを外すと起きる事故：送ったメールへの返事の中身が、届いていない人にまで見える（#1270）
/**
 * Who reads a mail that was sent (owner decision 2026-12-13; outbound-mail.md "Who reads a sent mail"): a per-company
 * setting, the one copy of its rule. The server applies it at read time on every road (approval-access.ts
 * `concernedReadingOf`), so a change applies to every mail already sent at once; the admin screen shows the choices
 * and asks before widening.
 *
 * - `place` (A 「案件のメンバー全員」): read at its place, as before the setting existed.
 * - `parties_notice` (B 「当事者だけ（チームには送ったことだけ）」, the default — also for companies that existed before):
 *   the whole mail for its parties; everyone else at its place reads only that it was sent (`stub`): who, when, for which
 *   まとまり / 相手 — never the subject, the body, the addresses or the files.
 * - `parties` (C 「当事者だけ」): its parties alone; for everyone else it does not exist.
 *
 * Its parties: the sender and every member of the company whose ACB email is in To / CC of a version that was sent
 * (or whose send started). A draft is its author's alone whatever the setting (review 2026-12-13 #7); a received mail
 * is not a sent mail and is never widened by this rule: it is its recipients' alone (owner decision 2026-12-17) — once
 * their reply is on a sent mail's 「やりとり」 (its title and the AI's reasons now come from their words) it is read in
 * full only by the members the reply reached, and by everyone else at most as a stub (`receiptReading`). What is made
 * from a sent mail and carries its subject (a 返事のお願い from its 「やりとり」) is read exactly as its 「やりとり」.
 */

export const MAIL_VISIBILITY_LEVELS = ['place', 'parties_notice', 'parties'] as const
export type MailVisibility = (typeof MAIL_VISIBILITY_LEVELS)[number]

/** The starting value of every company, the existing ones included (narrowing is safe). */
export const MAIL_VISIBILITY_DEFAULT: MailVisibility = 'parties_notice'

export function isMailVisibility(v: unknown): v is MailVisibility {
  return typeof v === 'string' && (MAIL_VISIBILITY_LEVELS as readonly string[]).includes(v)
}

/** How a reader of the mail's place reads it: all of it, only that it was sent, or not at all. */
export type MailReading = 'full' | 'stub' | null

/** The rule, for a member who already reads the mail's place: its parties read all of it; the others by the setting. */
export function mailReading(level: MailVisibility, party: boolean): MailReading {
  if (party) return 'full'
  if (level === 'place') return 'full'
  if (level === 'parties_notice') return 'stub'
  return null
}

/**
 * How a member reads a sent mail's 「やりとり」: as its mail (`asMail`, `mailReading`) until a received message is on it;
 * then in full only when that reply reached them, else at most that it was sent (a stub — or nothing where the mail
 * itself shows nothing). The setting never makes their reply wider than the people it reached.
 */
export function receiptReading(asMail: MailReading, reached: boolean, received: boolean): MailReading {
  if (reached) return 'full'
  if (!received) return asMail
  return asMail === null ? null : 'stub'
}

/** How many people read a sent mail fully under each level: a higher one shows more (to more people). */
const WIDTH: Record<MailVisibility, number> = { parties: 0, parties_notice: 1, place: 2 }

/** Whether going from `from` to `to` shows mail already sent to more people (C→B, B→A, C→A): the screen asks first. */
export function mailVisibilityWidens(from: MailVisibility, to: MailVisibility): boolean {
  return WIDTH[to] > WIDTH[from]
}

export const MAIL_VISIBILITY_LABELS: Record<MailVisibility, string> = {
  place: '案件のメンバー全員',
  parties_notice: '当事者だけ（チームには送ったことだけ）',
  parties: '当事者だけ',
}

export const MAIL_VISIBILITY_HELP: Record<MailVisibility, string> = {
  place: '案件や会議を見られる人は、送ったメールの件名・本文・宛先・添付まで見られます。',
  parties_notice: '件名・本文・宛先・添付は、送った人と、宛先（To・CC）に入っている社内のメンバーだけが見られます。ほかの人には「だれが・いつ送ったか」だけが見えます（案件や相手につながっているメールは、そのつながりも。初めはこれ）。',
  parties: '送った人と、宛先（To・CC）に入っている社内のメンバーだけが見られます。ほかの人には、送ったことも見えません。',
}

/** The screen's question before widening (C→B, B→A, C→A). */
export const MAIL_VISIBILITY_WIDEN_CONFIRM = 'これまでに送ったメールも、案件のメンバーに見えるようになります'

/** What a stub shows instead of the subject (its title) and beside it (its notice). */
export const MAIL_STUB_TITLE = 'メールを送りました'
/** A 返事のお願い made from a sent mail (its 返事待ち, or one made when their answer came) carries its subject: in its stub this. */
export const MAIL_STUB_REPLY_TITLE = '送ったメールの返事のお願い'
/** The stub's title of a record of this type. */
export const mailStubTitle = (type: string): string => (type === 'reply_request' ? MAIL_STUB_REPLY_TITLE : MAIL_STUB_TITLE)
export const MAIL_STUB_NOTICE = '件名・本文・宛先は、送った人と宛先のメンバーだけが見られます'

/** The fields a stub keeps — who sent it, when, by which channel; none carries content or an address. */
export const MAIL_STUB_FIELDS: readonly string[] = ['requested_by', 'assignee', 'sent_at', 'channel', 'occurred_at']

export function mailStubFields<V>(fields: Readonly<Record<string, V>>): Record<string, V> {
  const out: Record<string, V> = {}
  for (const k of MAIL_STUB_FIELDS) if (Object.prototype.hasOwnProperty.call(fields, k)) out[k] = fields[k]
  return out
}
