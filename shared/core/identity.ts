/**
 * Matching people and companies across services (名寄せ, `.claude/rules/identity.md`,
 * stage 3 B1): the one copy of the keys a 相手 (a record implementing the
 * `counterpart` interface) is matched by and of the automatic rule.
 *
 * - The same mail address is the same 相手 (person or company alike).
 * - The same domain is the same company — never a free-mail domain
 *   (gmail.com, yahoo.co.jp, …): two people writing from Gmail are not one company.
 * - Only records of the same kind (company / person / unstated) are matched.
 * - Anything else is an AI's proposal that a person approves (server).
 *
 * Pure: imports only shared/core.
 */
import { emailDomain, normalizeEmail } from './mail'
import { RECORD_ID_RE } from './records'

export const IDENTITY_KINDS = ['company', 'person'] as const
export type IdentityKind = typeof IDENTITY_KINDS[number]

/**
 * Free-mail and mobile-carrier domains: anyone can have an address there, so
 * the domain says nothing about the company. A subdomain of one counts too.
 */
export const FREE_MAIL_DOMAINS: readonly string[] = [
  // Global
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'rocketmail.com', 'outlook.com', 'hotmail.com',
  'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'protonmail.com', 'proton.me', 'pm.me',
  'gmx.com', 'gmx.net', 'mail.com', 'zoho.com', 'yandex.com', 'yandex.ru', 'qq.com', '163.com', '126.com',
  'naver.com', 'hanmail.net', 'fastmail.com', 'tutanota.com', 'hey.com',
  // Japan
  'yahoo.co.jp', 'ymail.ne.jp', 'outlook.jp', 'hotmail.co.jp', 'live.jp', 'docomo.ne.jp', 'ezweb.ne.jp', 'au.com',
  'softbank.ne.jp', 'i.softbank.jp', 'disney.ne.jp', 'willcom.com', 'ymobile.ne.jp', 'uqmobile.jp', 'rakuten.jp',
  'nifty.com', 'biglobe.ne.jp', 'ocn.ne.jp', 'so-net.ne.jp', 'excite.co.jp', 'livedoor.com', 'infoseek.jp',
  'goo.jp', 'mail.goo.ne.jp', 'dion.ne.jp', 'plala.or.jp', 'eonet.ne.jp', 'jcom.home.ne.jp', 'zoho.jp',
]

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const DOMAIN_RE = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})+$`)

/** A domain as matching compares it (trimmed, lower case, no leading `@` / `www.`), or null when it is not one. */
export function normalizeDomain(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let d = raw.trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '')
  if (d.startsWith('www.')) d = d.slice(4)
  return DOMAIN_RE.test(d) ? d : null
}

/** Is this (normalized) domain one anyone can have an address at? */
export function isFreeMailDomain(domain: string): boolean {
  const d = domain.toLowerCase()
  return FREE_MAIL_DOMAINS.some(f => d === f || d.endsWith(`.${f}`))
}

/** What a 相手 is matched by: its kind, its address, and the domain of a company (never a free-mail one). */
export interface IdentityKeys {
  kind: IdentityKind | null
  email: string | null
  domain: string | null
}

/**
 * The keys of a 相手 from its `counterpart` fields. A company's domain is its
 * `domain` field, else its address's domain; a person has no company domain
 * (the person's company is found through the domain of the address, `resolve`).
 */
export function identityKeysOf(fields: { counterpart_kind?: unknown; domain?: unknown; email?: unknown }): IdentityKeys {
  const kind = (IDENTITY_KINDS as readonly unknown[]).includes(fields.counterpart_kind) ? fields.counterpart_kind as IdentityKind : null
  const email = normalizeEmail(fields.email)
  let domain: string | null = null
  if (kind === 'company') {
    domain = normalizeDomain(fields.domain) ?? (email ? emailDomain(email) : null)
    if (domain !== null && isFreeMailDomain(domain)) domain = null
  }
  return { kind, email, domain }
}

/** The domain a mail address speaks for as a company, or null for a free-mail address. */
export function companyDomainOfAddress(email: string): string | null {
  const d = normalizeDomain(emailDomain(email))
  return d !== null && !isFreeMailDomain(d) ? d : null
}

/** A member of an identity as automatic matching sees it. */
export interface MatchCandidate {
  identityId: string
  kind: IdentityKind | null
  email: string | null
  domain: string | null
  /** Split off by a person: never a target of automatic matching. */
  held: boolean
  /** Its type carries the mark 「自動でまとめる」 now (`record-types.ts` `autoMatchesIdentity`). */
  marked: boolean
}

export type AutoMatch = { identityId: string; how: 'email' | 'domain' } | null

/**
 * **The one rule of who may be put together, or found, by keys alone** (design 2026-12-13 §9-5: 「両側」で見る): both
 * sides' types carry the mark. One side is not enough — a marked 顧客 would otherwise join an unmarked 受講生 through
 * the address a family shares. Every automatic merge (`autoMatch`) and every expansion of an address into the groups
 * it names (the server's `resolveAddress`) asks it; anything else is a candidate a person approves
 * (`server/tests/unit/identity-match-paths.test.ts` lists the paths).
 */
export function autoMatchAllowed(source: { marked: boolean }, target: { marked: boolean }): boolean {
  return source.marked && target.marked
}

/**
 * The identity a new 相手 joins automatically, or null (a new identity of its
 * own): the same address first, then the same company domain; same kind only;
 * a member a person split off is never a target, nor one `autoMatchAllowed` refuses
 * (an unmarked record on either side: it stays alone, a candidate). Candidates come
 * oldest first; the first match wins.
 */
export function autoMatch(keys: IdentityKeys & { marked: boolean }, candidates: readonly MatchCandidate[]): AutoMatch {
  const live = candidates.filter(c => !c.held && c.kind === keys.kind && autoMatchAllowed(keys, c))
  if (keys.email !== null) {
    const byEmail = live.find(c => c.email === keys.email)
    if (byEmail) return { identityId: byEmail.identityId, how: 'email' }
  }
  if (keys.kind === 'company' && keys.domain !== null && !isFreeMailDomain(keys.domain)) {
    const byDomain = live.find(c => c.domain === keys.domain)
    if (byDomain) return { identityId: byDomain.identityId, how: 'domain' }
  }
  return null
}

/** A member of one identity as the reader's view of it is drawn (`readableGroup`). */
export interface GroupMember {
  recordId: string
  kind: IdentityKind | null
  email: string | null
  domain: string | null
  held: boolean
  /** Automatic matching took it (stored: its type carried the mark when it joined, or since — server `catchUp`). */
  marked: boolean
}

/**
 * Whether two members are tied by their keys alone — what automatic matching would put together (`autoMatchAllowed`
 * on both members' marks, neither held, the same kind, and the same address or the same company domain, never a
 * free-mail one). Anyone reading both records can tell this for themselves.
 */
export function keysTie(a: GroupMember, b: GroupMember): boolean {
  if (a.held || b.held || a.kind !== b.kind || !autoMatchAllowed(a, b)) return false
  if (a.email !== null && a.email === b.email) return true
  return a.kind === 'company' && a.domain !== null && a.domain === b.domain && !isFreeMailDomain(a.domain)
}

/**
 * **What a reader is told is one 相手** (identity.md "What a reader is told"): of one identity's members **the reader
 * reads** (`members`), those tied to `start` through readable members only — by their keys (`keysTie`) or by a person's
 * approval of two of them (`approvals`: approved proposals, both sides read). A member the identity holds only through a
 * record the reader cannot read is not with them for this reader: its being the same 相手 is that record's to tell.
 * Returns the record ids reached, `start` included (empty when `start` is not among `members`).
 */
export function readableGroup(members: readonly GroupMember[], approvals: ReadonlyArray<readonly [string, string]>, start: string): Set<string> {
  const byId = new Map(members.map(m => [m.recordId, m]))
  if (!byId.has(start)) return new Set()
  const approved = new Map<string, string[]>()
  for (const [a, b] of approvals) {
    if (!byId.has(a) || !byId.has(b)) continue
    approved.set(a, [...(approved.get(a) ?? []), b])
    approved.set(b, [...(approved.get(b) ?? []), a])
  }
  // Members by address and by domain: only those sharing a key can be tied (`keysTie` decides), so each step looks at those.
  const byKey = new Map<string, GroupMember[]>()
  for (const m of members) for (const k of [m.email && `e:${m.email}`, m.domain && `d:${m.domain}`]) if (k) byKey.set(k, [...(byKey.get(k) ?? []), m])
  const reached = new Set([start])
  const queue = [start]
  for (let i = 0; i < queue.length; i++) {
    const at = byId.get(queue[i])!
    const sharing = [at.email && `e:${at.email}`, at.domain && `d:${at.domain}`].flatMap(k => (k ? byKey.get(k) ?? [] : []))
    const next = [...(approved.get(at.recordId) ?? []), ...sharing.filter(o => !reached.has(o.recordId) && keysTie(at, o)).map(o => o.recordId)]
    for (const id of next) if (!reached.has(id)) { reached.add(id); queue.push(id) }
  }
  return reached
}

/** How a member came to be in its identity. */
export const IDENTITY_HOWS = ['new', 'email', 'domain', 'approved', 'split'] as const
export type IdentityHow = typeof IDENTITY_HOWS[number]

/** A member as the re-judging of domain-only merges reads it (stored rows, nothing more). */
export interface RejudgeMember {
  recordId: string
  identityId: string
  kind: IdentityKind | null
  email: string | null
  domain: string | null
  held: boolean
  how: IdentityHow
  joinedAt: string
}

/** One identity that the planned rule (a domain alone → a candidate) would not have made as it is. */
export interface DomainOnlyRejudge {
  identityId: string
  /** Today: every member of the identity, in join order. */
  before: string[]
  /** Under the planned rule: the members that would still be this identity… */
  stays: string[]
  /** …and each group that would be its own identity, offered as a candidate by its domain. */
  candidates: Array<{ recordIds: string[]; domain: string | null }>
}

/**
 * The planned rule (ontology revision 2026-12-12 §3 A: a domain alone makes a candidate, not a
 * merge) applied to what is stored, side by side with today — a read for the owner, changes
 * nothing. Per identity, members stay together when linked by the same address (same kind) or
 * by a person's decision: every `new` member (the first, or one an approval brought in) and every
 * `approved` one count as one group — judged by how each joined, never by `joinedAt`. A member
 * that joined by domain alone, and whatever joined it by address since, falls out as a
 * candidate unless an address ties it to the group. Held members are alone already and skipped.
 * Only identities that would change are returned, oldest identity first.
 */
export function rejudgeDomainOnlyMerges(members: readonly RejudgeMember[]): DomainOnlyRejudge[] {
  const byIdentity = new Map<string, RejudgeMember[]>()
  for (const m of members) {
    if (m.held) continue
    const list = byIdentity.get(m.identityId) ?? []
    list.push(m)
    byIdentity.set(m.identityId, list)
  }
  const order = (a: RejudgeMember, b: RejudgeMember) => a.joinedAt < b.joinedAt ? -1 : a.joinedAt > b.joinedAt ? 1 : a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0
  const out: Array<DomainOnlyRejudge & { first: RejudgeMember }> = []
  for (const [identityId, list] of byIdentity) {
    if (!list.some(m => m.how === 'domain')) continue
    const sorted = [...list].sort(order)
    const parent = sorted.map((_, i) => i)
    const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]))
    const join = (i: number, j: number) => { parent[find(i)] = find(j) }
    // A person's decisions hold the identity together: every `new` (its first member, or one an
    // approval brought in) and every `approved` member. Never by time: an approval renews the two
    // named members' `joinedAt`, so the oldest may well be a domain-only member (Codex review).
    const decided = sorted.map((m, i) => (m.how === 'new' || m.how === 'approved') ? i : -1).filter(i => i >= 0)
    for (const i of decided.slice(1)) join(i, decided[0])
    sorted.forEach((m, i) => {
      for (let j = 0; j < i; j++) {
        const o = sorted[j]
        if (m.email !== null && m.email === o.email && m.kind === o.kind) join(i, j)
      }
    })
    const groups = new Map<number, RejudgeMember[]>()
    sorted.forEach((m, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), m]) })
    if (groups.size === 1) continue
    // No decided member left (its first one split off): the oldest group reached by address alone —
    // one holding no domain-only member, so its tie does not run through a domain (Codex review) —,
    // else the oldest group.
    const clean = sorted.findIndex((_, i) => !(groups.get(find(i)) ?? []).some(g => g.how === 'domain'))
    const anchor = find(decided.length > 0 ? decided[0] : clean >= 0 ? clean : 0)
    out.push({
      identityId,
      first: sorted[0],
      before: sorted.map(m => m.recordId),
      stays: (groups.get(anchor) ?? []).map(m => m.recordId),
      candidates: [...groups].filter(([r]) => r !== anchor).map(([, g]) => ({ recordIds: g.map(m => m.recordId), domain: g[0].domain })),
    })
  }
  return out.sort((a, b) => order(a.first, b.first)).map(({ first: _first, ...r }) => { void _first; return r })
}

export const IDENTITY_REASON_MAX = 300

/** An AI's (or a person's) proposal that two 相手 are the same. */
export interface IdentityProposalInput {
  a: string
  b: string
  reason: string
  confidence: number | null
}

/** The proposal in a request body, or what is wrong with it (Japanese, for the caller). */
export function readIdentityProposal(body: unknown): IdentityProposalInput | string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return '内容が読めません'
  const v = body as Record<string, unknown>
  if (typeof v.a !== 'string' || !RECORD_ID_RE.test(v.a) || typeof v.b !== 'string' || !RECORD_ID_RE.test(v.b)) return 'a と b には相手の記録の番号を書いてください'
  if (v.a === v.b) return '同じ記録どうしは提案できません'
  if (typeof v.reason !== 'string') return '理由（reason）を書いてください'
  // Control characters out; one line of plain text.
  // eslint-disable-next-line no-control-regex
  const reason = v.reason.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().normalize('NFC')
  if (reason.length === 0) return '理由（reason）を書いてください'
  if (reason.length > IDENTITY_REASON_MAX) return `理由は${IDENTITY_REASON_MAX}文字までです`
  let confidence: number | null = null
  if (v.confidence !== undefined && v.confidence !== null) {
    if (typeof v.confidence !== 'number' || !Number.isFinite(v.confidence) || v.confidence < 0 || v.confidence > 1) return '確からしさ（confidence）は 0 から 1 の数です'
    confidence = v.confidence
  }
  return { a: v.a, b: v.b, reason, confidence }
}

// ── Answers (the API's shapes; the screen comes in stage 5) ──

export interface IdentityMemberView {
  recordId: string
  type: string
  title: string
  how: IdentityHow
  /** Split off by a person: automatic matching leaves it alone. */
  held: boolean
  joinedAt: string
}

export type IdentityHistoryAction = 'joined' | 'proposed' | 'approved' | 'rejected' | 'split'

export interface IdentityHistoryView {
  at: string
  action: IdentityHistoryAction
  recordId: string
  how: IdentityHow | null
  proposalId: string | null
  actor: { kind: 'auto' | 'human' | 'ai'; userId: string | null }
}

export interface IdentityProposalView {
  id: string
  a: string
  b: string
  reason: string
  confidence: number | null
  proposedBy: { kind: 'human' | 'ai'; userId: string }
  status: 'pending' | 'approved' | 'rejected'
  createdAt: string
  decidedBy: string | null
  decidedAt: string | null
}

/** One 相手's identity as the caller may see it: only records the caller can read. */
export interface IdentityView {
  /**
   * The caller's group, named by its first record id (identity.md "What a reader is told"): never the stored identity
   * id, which two records tied only through one the caller cannot read would share.
   */
  identityId: string
  kind: IdentityKind | null
  members: IdentityMemberView[]
  proposals: IdentityProposalView[]
  history: IdentityHistoryView[]
}
