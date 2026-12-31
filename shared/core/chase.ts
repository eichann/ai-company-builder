/**
 * One application filed on a site, whose approval the app watches for the member who filed it: the core's やること keeps it
 * (task version 19, `chase_*`). Always true of such a row:
 * - it is its owner's alone, and stays so (the database holds it: server db/schema/records.ts);
 * - which application it is (number, page, reading, the value told apart by) is written once;
 * - only the person's own press writes it, never an AI.
 *
 * No site word and no business word. Pure.
 */
import { isReminderSubject } from './entrusted-reminders'
import { isValidSkillName } from './names'
import { TEXT_MAX } from './record-values'
import { secretIn } from './secret-patterns'

export interface ChaseInput {
  /** The やること's title, used only when the row is made. */
  title: string
  /** The application's number as the site writes it. */
  number: string
  /** The address of the page its state is read on. */
  page: string
  /** The name of the Skill whose `watch.yaml` reads it (watch-reading.ts). */
  reading: string
  /** A second value of the same row, telling apart two applications with one number (another account's). Null: none read. */
  same: string | null
}

export const CHASE_SAME_MAX = 100
/** The row's fields, every one of which the operation alone writes. */
export const CHASE_FIELDS = ['chase_number', 'chase_page', 'chase_reading', 'chase_same', 'chase_state', 'chase_seen_at'] as const
/** The task type's action of this name (`who: [system]`), and the ledger entry it writes: how every app, older ones too, names it in 経緯. Never taken back. */
export const CHASE_ACTION = 'chase'

/** Whether the row already keeps an application: then it is never shown to anyone else. */
export const isChased = (fields: Readonly<Record<string, unknown>>): boolean => typeof fields.chase_number === 'string' && fields.chase_number !== ''

export const CHASED_NOT_MADE = { error: '申請の追いかけは、アプリの画面で任せた時だけ残せます。', code: 'CHASE_NOT_BY_CREATE' } as const
export const CHASED_NOT_SHARED = { error: '承認を追いかけているやることは、ほかの人には見せられません。', code: 'CHASED' } as const

const CREDENTIAL_NAME = /token|session|passw|secret|auth|signature|ticket|apikey|api_key|^(sid|sig|key|pwd|jwt|code|otp)$/i
/** Long, and mixing both cases and digits: what a generated credential looks like. An id of one case (a UUID) passes. */
const randomLooking = (v: string) => v.length >= 32 && /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v)

/** Whether an address may be kept: `https`, nobody's login in it, nothing after `#`, and nothing that looks like a credential. */
export function isKeepableAddress(page: string): boolean {
  if (page.length > TEXT_MAX || page !== page.trim() || !URL.canParse(page) || secretIn(page) !== null) return false
  const u = new URL(page)
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '' || page.includes('#')) return false
  if (/;[^/]*(session|sid|token)/i.test(u.pathname)) return false
  return ![...u.searchParams].some(([name, value]) => CREDENTIAL_NAME.test(name) || randomLooking(value))
}

/** Why this cannot be kept, in the member's words; null when it can. */
export function chaseProblem(c: ChaseInput): string | null {
  if (!isReminderSubject(c.number) || c.number !== c.number.trim()) return '申請の番号を確かめられなかったため、追いかけられません。'
  if (!isKeepableAddress(c.page)) return 'このページのアドレスは残せないため、追いかけられません。'
  if (!isValidSkillName(c.reading)) return '画面の読み方を確かめられませんでした。'
  if (c.same !== null && (c.same.trim() === '' || c.same.length > CHASE_SAME_MAX || /[\u0000-\u001f\u007f]/.test(c.same))) return '申請を見分ける値を確かめられませんでした。'
  return null
}
