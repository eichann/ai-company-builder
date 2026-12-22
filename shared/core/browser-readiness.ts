/**
 * 「ブラウザ操作」's 準備の1枚 (UX check 12-23, the browser part): can this member have the AI write on this site from this
 * PC now — with a company Skill, when one is named — and if not, the one next thing to do and who does it. The same
 * conditions the server's write gate asks (services/browser-frames.ts `gate`, and a Skill run's `approvedFrames`), told
 * apart instead of one refusal, so the person reads 「足りない1つ」 instead of 「設定・許可・PC のどれか」.
 *
 * Pure (shared-core.md): the server reads the facts and calls `browserWriteReadiness`; the words are here, one copy.
 * What only the app knows (the site's window and login, the Skill's steps synced on this PC, whether its agent can
 * operate a site) is not here: the app adds it after asking.
 */
import { readinessOf, type Readiness, type ReadinessWho } from './readiness'

/** In the order they are told: what the person can do themselves first (registering this PC), then an admin's part. */
export const BROWSER_READINESS_CONDITIONS = [
  'pc-not-registered', 'pc-stopped',
  'company-off', 'site-not-registered', 'site-read-only', 'ai-stopped', 'person-read-only',
  'skill-not-found', 'skill-ambiguous', 'skill-site-not-registered', 'skill-unreadable', 'skill-not-approved',
  'pc-waiting',
] as const
export type BrowserReadinessCondition = typeof BROWSER_READINESS_CONDITIONS[number]

/**
 * What the server read (each the same fact its gate reads):
 * - `pc`: this PC's registration for the member (`enabled` also for the owner's transition exception, no key at all);
 * - `companyOn`: the company's mode with the member's own override; `site`: the host's registration and its level;
 * - `aiStopped`: the AI stop covers the browser; `personWrites`: the person's own level lets them write there (変えてよい);
 * - `skill`: null when no Skill is named, else how its approved declaration reads now.
 */
export interface BrowserReadinessFacts {
  pc: 'none' | 'pending' | 'revoked' | 'enabled'
  companyOn: boolean
  site: 'none' | 'read' | 'write'
  aiStopped: boolean
  personWrites: boolean
  skill: null | 'ok' | 'not-found' | 'ambiguous' | 'site-not-registered' | 'unreadable' | 'not-approved'
}

/** Plain words for the member (Writing for members): what is missing and who does what; no code, no setting's id. */
export const BROWSER_READINESS_WORDS: Readonly<Record<BrowserReadinessCondition, { who: ReadinessWho; words: string }>> = Object.freeze({
  'pc-not-registered': { who: 'you', words: 'この PC を、ブラウザ操作に使う PC として登録してください（設定 › ブラウザ操作 ›「この PC」）。' },
  'pc-stopped': { who: 'you', words: 'この PC での利用は止まっています。使うには、設定 › ブラウザ操作 ›「この PC」で登録し直してください。' },
  'company-off': { who: 'admin', words: '会社のブラウザ操作が「使わない」になっています。管理者に「使う」にしてもらってください。' },
  'site-not-registered': { who: 'admin', words: 'このサイトは、会社のブラウザ操作の一覧にありません。管理者に足してもらってください。' },
  'site-read-only': { who: 'admin', words: 'このサイトは、会社の設定で「見るだけ」です。書き込むには、管理者に段階を上げてもらってください。' },
  'ai-stopped': { who: 'admin', words: 'AI の動きが止められています。止めた人か管理者に、戻してもらってください。' },
  'person-read-only': { who: 'admin', words: 'このサイトを AI に変えてもらう許可（変えてよい）が、まだありません。管理者に付けてもらってください。' },
  'skill-not-found': { who: 'you', words: 'その手順（Skill）が見つかりません。名前を確かめて、もう一度頼んでください。' },
  'skill-ambiguous': { who: 'you', words: '同じ名前の手順（Skill）が、全社と部署（または複数の部署）にあります。どちらを使うか伝えて、もう一度頼んでください。' },
  'skill-site-not-registered': { who: 'admin', words: 'この手順（Skill）が書き込むサイトが、会社のブラウザ操作の一覧にありません。管理者に足してもらってください。' },
  'skill-unreadable': { who: 'maker', words: 'この手順（Skill）の書き込み先の決まりが、正しく書けていません。手順を作った人に直してもらってください。' },
  'skill-not-approved': { who: 'admin', words: 'この手順（Skill）は、まだ管理者の承認を受けていません（直したあとの承認待ちも含みます）。管理者に確かめてもらってください。' },
  'pc-waiting': { who: 'admin', words: 'この PC は、管理者の確認を待っています。管理者に使えるようにしてもらってください。' },
})

/** Is this condition missing in these facts? (Each is one fact; the order above decides which one is told.) */
function missing(f: BrowserReadinessFacts, c: BrowserReadinessCondition): boolean {
  switch (c) {
    case 'pc-not-registered': return f.pc === 'none'
    case 'pc-stopped': return f.pc === 'revoked'
    case 'company-off': return !f.companyOn
    case 'site-not-registered': return f.site === 'none'
    case 'site-read-only': return f.site === 'read'
    case 'ai-stopped': return f.aiStopped
    case 'person-read-only': return !f.personWrites
    case 'skill-not-found': return f.skill === 'not-found'
    case 'skill-ambiguous': return f.skill === 'ambiguous'
    case 'skill-site-not-registered': return f.skill === 'site-not-registered'
    case 'skill-unreadable': return f.skill === 'unreadable'
    case 'skill-not-approved': return f.skill === 'not-approved'
    case 'pc-waiting': return f.pc === 'pending'
  }
}

/** The answer for these facts (`checkedAt`: when the server read them). */
export function browserWriteReadiness(facts: BrowserReadinessFacts, checkedAt: string): Readiness<BrowserReadinessCondition> {
  return readinessOf(BROWSER_READINESS_CONDITIONS, c => missing(facts, c), BROWSER_READINESS_WORDS, checkedAt)
}
