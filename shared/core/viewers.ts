/**
 * 見られる人 (who can see a record or a file), in the members' words — one copy
 * of the rule for the server (`POST …/viewers`) and anything that shows it
 * (plan「新しい画面のデモ」K サーバー乙 ②, words: 「言葉の決まり」5b).
 *
 * The phrase, first that fits (a 非公開 案件・プロジェクト's own phrase comes first: see below):
 * - 「あなただけ」 — an owner-only record (持ち主だけ), or nobody but the asker can see it;
 * - 「あなたと〇〇さん」 — the asker and one other person;
 * - 「会社のみんな」 — every member of the company, and nobody narrowed it (`narrowed`: those chosen may be everyone there is
 *   now, but the next to join is not among them);
 * - 「『<案件>』の参加者（N人）」 — a 非公開 案件・プロジェクト, placed in its own private folder (records.md
 *   "Private 案件・プロジェクト"): its participants are that folder's readers. Only for its readers;
 * - 「『<folder>』を見られる人（N人）」 — inside a private folder. The caller must only build it for
 *   someone who can read that folder (owner decision B: a private folder's name never reaches
 *   anyone else; the server answers nothing at all about an unreadable one);
 * - 「〇〇部のみんな」 — exactly the people who belong to the department that holds it (owners and
 *   admins, who see everything, left out of the comparison);
 * - 「担当の営業・法務が見られます」 — a record whose type says who reads it (its person fields, its roles: `named`), in
 *   their own words, with the people's names for a hover (`people`);
 * - 「N人が見られます」 — anything else.
 *
 * Never 「公開」「権限」「スコープ」. Pure: imports nothing outside shared/core.
 */

export type ViewersKind = 'only-you' | 'you-and-one' | 'company' | 'private-folder' | 'department' | 'people' | 'named'

export interface ViewersLabel {
  kind: ViewersKind
  /** The phrase to show (with the eye mark; 「あなただけ」 with the lock). */
  text: string
  /** How many people can see it (owners and admins included; 1 for 「あなただけ」). */
  count: number
  /** `named`: who they are now, by name (for a hover or a tap; only ever to someone who reads the record). */
  people?: string[]
}

export interface ViewersInput {
  /** The member asking (always one of `readers`). */
  viewerId: string
  /** Everyone of the company who can read it. */
  readers: readonly string[]
  /** An owner-only record (its owner alone reads it, owners and admins neither). */
  ownerOnly: boolean
  /** Only some people were let in (an audience, its own list, the people it concerns): never 「会社のみんな」. */
  narrowed?: boolean
  /** How many members the company has. */
  companyMembers: number
  /** The private folder it is in (its path), or null. Only for someone who reads that folder. */
  privateFolder: string | null
  /** A 非公開 案件・プロジェクト in its own private folder: its title (participants are the folder's readers). */
  privateProject?: string | null
  /** The department whose folder holds it, with who belongs to it; null outside a department. */
  department: { name: string; memberIds: readonly string[] } | null
  /** Owners and admins (they read everything, so they do not make a department's 「みんな」 different). */
  fullAccess: ReadonlySet<string>
  /** A member's display name (「阿部」). */
  nameOf(userId: string): string
  /** The type says who reads it: their words (「担当の営業」「法務」), in its order. */
  named?: readonly string[]
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every(x => b.has(x))

export function viewersLabel(input: ViewersInput): ViewersLabel {
  const readers = new Set(input.readers)
  readers.add(input.viewerId)
  // A 非公開 案件・プロジェクト says whose it is, however few take part.
  if (!input.ownerOnly && input.privateFolder !== null && input.privateProject) {
    return { kind: 'private-folder', text: `『${input.privateProject}』の参加者（${readers.size}人）`, count: readers.size }
  }
  if (input.ownerOnly || readers.size === 1) return { kind: 'only-you', text: 'あなただけ', count: 1 }
  if (input.named && input.named.length > 0) {
    return { kind: 'named', text: `${input.named.join('・')}が見られます`, count: readers.size, people: [...readers].map(input.nameOf) }
  }
  if (readers.size === 2) {
    const other = [...readers].find(id => id !== input.viewerId)!
    return { kind: 'you-and-one', text: `あなたと${input.nameOf(other)}さん`, count: 2 }
  }
  if (!input.narrowed && readers.size >= input.companyMembers) return { kind: 'company', text: '会社のみんな', count: readers.size }
  if (input.privateFolder !== null) {
    return { kind: 'private-folder', text: `『${input.privateFolder}』を見られる人（${readers.size}人）`, count: readers.size }
  }
  if (input.department) {
    const belong = new Set(input.department.memberIds.filter(id => !input.fullAccess.has(id)))
    const others = new Set([...readers].filter(id => !input.fullAccess.has(id)))
    if (belong.size > 0 && sameSet(belong, others)) {
      return { kind: 'department', text: `${input.department.name}のみんな`, count: readers.size }
    }
  }
  return { kind: 'people', text: `${readers.size}人が見られます`, count: readers.size }
}

/** At most this many records and this many files in one request. */
export const VIEWERS_LIMITS = Object.freeze({ records: 200, files: 200, people: 200 })
