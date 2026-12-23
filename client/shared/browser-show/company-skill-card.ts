/**
 * 「手順ができました」 → ［会社で使えるようにする］ (owner decision 2026-12-23, ブラウザの「初回の見本から2周目の自動まで」 step 1).
 * The consultation AI shows this card once the member's own Skill draft (made from what they showed it) has its steps; the
 * press is the person's own, through the app (`browserShow:makeCompanySkill` → the server's
 * `POST /browser-skill-drafts/:draftId/company` with their session). The server decides: an owner / admin's press writes
 * and approves the company Skill at once; anyone else's sends one request to the owners and admins. The AI never presses
 * (no route of its reaches the server's endpoint), and the press sends exactly the draft version the card names.
 *
 * Pure: main, the renderer and tests use it. The card's words are the app's, never the AI's text.
 */
import { appCardKind } from '../app-card'
import type { BrowserSkillRequestView } from '../../../shared/types/browser-skill-requests'
import { BROWSER_TRIAL_OUTCOMES, type BrowserDraftTrialResult } from '../../../shared/core/browser-trial'

export const COMPANY_SKILL_PART_TYPE = 'data-browser-company-skill'

export interface CompanySkillCardRef {
  /** The card's own id (one per offer). */
  id: string
  companyId: string
  conversationId: string | null
  draftId: string
  /** The draft's version the card was made for: the press sends exactly this one (a draft changed since is refused). */
  version: string
  /** The Skill's name and its site, as the server answered when the card was made. */
  name: string
  /** What the person calls it: SKILL.md's first heading as the server answered (null: none; the name is shown). */
  title?: string | null
  domain: string
  /** What it writes, one plain line each (the server's words of `browser.yaml`), at most 20. */
  writes: string[]
  at: string
}

export const DRAFT_ID_RE = /^bd_[0-9a-f]{32}$/
const VERSION_RE = /^sha256:[0-9a-f]{64}$/
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const HOST_RE = /^[a-z0-9.-]{1,253}$/
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** SKILL.md's first `# ` heading, one plain line (null: none usable). */
export function companySkillTitleOf(steps: string): string | null {
  const line = steps.split('\n').find(l => /^#\s+\S/.test(l))
  const title = line?.replace(/^#\s+/, '').trim() ?? ''
  return title.length > 0 && title.length <= 80 ? title : null
}

/** A stored / streamed card, validated (undefined when malformed). */
export function readCompanySkillCard(data: unknown): CompanySkillCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || typeof d.draftId !== 'string' || !DRAFT_ID_RE.test(d.draftId)) return undefined
  if (typeof d.version !== 'string' || !VERSION_RE.test(d.version) || typeof d.name !== 'string' || !SKILL_NAME_RE.test(d.name)) return undefined
  if (typeof d.domain !== 'string' || !HOST_RE.test(d.domain) || !str(d.at, 40)) return undefined
  if (!Array.isArray(d.writes) || d.writes.length > 20 || !d.writes.every(w => str(w, 300))) return undefined
  return {
    id: d.id, companyId: d.companyId, conversationId: typeof d.conversationId === 'string' && d.conversationId.length <= 200 ? d.conversationId : null,
    draftId: d.draftId, version: d.version, name: d.name,
    title: typeof d.title === 'string' && d.title.length > 0 && d.title.length <= 80 && !/[\r\n]/.test(d.title) ? d.title : null, domain: d.domain, writes: [...d.writes as string[]], at: d.at,
  }
}

/** 「手順ができました」. The app's card kind (app-card.ts). */
export const COMPANY_SKILL_CARD = appCardKind({ partType: COMPANY_SKILL_PART_TYPE, idPrefix: 'browser-company-skill', field: 'browserCompanySkills', read: readCompanySkillCard })

/** What the press answered (main → renderer). */
export type CompanySkillPressResult =
  | { kind: 'approved'; name: string }
  | { kind: 'asked'; name: string }
  | { kind: 'refused'; text: string }

/**
 * The latest 送らない試し of the card's draft as the card needs it (client/shared/browser-show/draft-trial.ts): which version
 * it tried and how it came out — never who, which PC or a value.
 */
export type CompanySkillTrial = Pick<BrowserDraftTrialResult, 'draftId' | 'draftVersion' | 'outcome' | 'code' | 'card'>

/**
 * The request's state when the card is drawn again (main → renderer); `none`: not asked yet. `trial`: the latest 送らない試し
 * of this draft (null: read, and there is none; absent: it could not be read or believed, or a main before 12-23).
 */
export type CompanySkillState = ({ kind: 'none' } | { kind: 'state'; state: BrowserSkillRequestView['state']; mine: boolean }) & { trial?: CompanySkillTrial | null }

const CODE_RE = /^[A-Za-z0-9_-]{1,64}$/
/** One result as the server answered it, read strictly to what the card shows (null: anything else). */
export function readCompanySkillTrial(v: unknown): CompanySkillTrial | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const r = v as Record<string, unknown>
  if (typeof r.draftId !== 'string' || !DRAFT_ID_RE.test(r.draftId) || typeof r.draftVersion !== 'string' || !VERSION_RE.test(r.draftVersion)) return null
  if (!(BROWSER_TRIAL_OUTCOMES as readonly unknown[]).includes(r.outcome)) return null
  if (r.code !== null && (typeof r.code !== 'string' || !CODE_RE.test(r.code))) return null
  if (r.card !== null && (!Array.isArray(r.card) || r.card.length > 20 || !r.card.every(h => str(h, 80) && !/[\r\n]/.test(h)))) return null
  return { draftId: r.draftId, draftVersion: r.draftVersion, outcome: r.outcome as CompanySkillTrial['outcome'], code: r.code as string | null, card: r.card === null ? null : [...r.card as string[]] }
}

export const COMPANY_SKILL_WORDS = Object.freeze({
  heading: '手順ができました',
  site: (domain: string) => `サイト：${domain}`,
  skillName: (name: string) => `Skill の名前：${name}`,
  writesTitle: '書き込むこと',
  firstRun: '会社で使えるようになったあと、最初の1回は動かす前に確かめのカードが出ます。送る前にあなたが確かめる決まりの書き込みは、いつもあなたが押します。',
  press: '会社で使えるようにする',
  later: 'あとで',
  pressing: '進めています…',
  approved: (name: string) => `「${name}」を会社で使えるようにしました。次からは AI がこの手順で進めます。`,
  asked: (name: string) => `「${name}」を会社で使えるようにしてほしいと、管理者に頼みました（あなたが伝える必要はありません）。管理者が確かめると使えるようになります。`,
  waiting: '管理者が確かめるのを待っています。',
  declined: '管理者が見送りました。手順を直してから、もう一度頼めます。',
  replaced: 'この手順は、あとから頼み直しました。',
  laterSaid: 'あとにしました（下書きは30日残ります）。',
  failed: '進められませんでした。少し待ってから、もう一度押してください。',
})
