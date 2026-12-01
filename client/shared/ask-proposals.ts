/**
 * 「頼む案」: a new やること for another person as the AI's proposal, the member's press (とまり design 2026-11-30 場面4, N8,
 * D7, piece T8; records.md "Asking someone else from a card"). Giving a やること to someone reaches them at once and cannot
 * be taken back unseen, so in a turn whose tools leave others out (`TurnTools.othersInRecords: false`: とまり, and the
 * consultations とまり handed work to) the AI never creates it: its tool (`records_propose_ask`) draws this card (data part
 * `data-ask-proposal`, stored with the reply as `askProposals`) and writes nothing.
 *
 * Invariants:
 * - The card is the app's: its words are fixed here, the AI's only in the やること's title (shown as its title, editable on
 *   the card before the press). The person is held by member id; the name is read with the member's session when shown.
 * - Nothing is created before ［頼む］. The press is the member's own create through the app's `tasks:create` with their
 *   session (the server decides it as for the task list's 「頼む」: who may be asked, where it is placed, acceptance).
 * - The press reads again first, with the member's session: the record it was proposed from (`basis`) must still be at
 *   the version the AI read, else nothing is created; and an open やること of the same title the member already asked of
 *   someone else means it was asked already (a second press, a card shown again after a restart): nothing again.
 * - 「人に見てもらう」 (とまり design N19, piece U5): the member's own card after a review, carrying the document
 *   (`material`, a company path). Offered only for people the server says could open it (`viewers:canOpen`), and the
 *   press asks again first — someone who cannot open it now, or a document a やること may not link, creates nothing;
 *   the やること links the document (`links.files`).
 * Pure: main, the renderer and tests use it.
 */
import { appCardKind } from './app-card'
import { fileLinkPath, isPersonalPath, RECORD_ID_RE } from '../../shared/core/records'
import { isDateValue, normalizeRecordTitle } from '../../shared/core/record-types'
import { shareFolderOf } from './share-proposals'

export const ASK_PROPOSAL_PART_TYPE = 'data-ask-proposal'

/** Where the new やること is seen: a department folder, the whole company (said on purpose), or its 案件・プロジェクト's. */
export type AskPlace = { folder: string } | { wholeCompany: true } | { bundleId: string }

export interface AskProposalCardRef {
  /** The card's own id (one per tool call). */
  id: string
  companyId: string
  conversationId: string | null
  /** The やること's title as the AI proposed it (one line, ≤ 200). */
  title: string
  /** The member asked (a member id; the name is read when shown). */
  assignee: string
  /** `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, or null. */
  due: string | null
  place: AskPlace
  /** The record the proposal was made from and the version the AI read (null: none). The press checks it again. */
  basis: { recordId: string; version: number } | null
  /**
   * The document to look at (U5, a company path the やること links), or absent / null: none. Only the member's own
   * 「人に見てもらう」 makes one; a card the AI drew has none.
   */
  material?: string | null
  at: string
}

/** A document a 「人に見てもらう」 card may carry: a company path, never `.personal/` (on one Mac only). */
export function askMaterialOf(v: unknown): string | null {
  const p = typeof v === 'string' ? fileLinkPath(v) : null
  return p !== null && !isPersonalPath(p) ? p : null
}

export const MEMBER_ID_RE = /^[A-Za-z0-9_-]{1,100}$/

/** The title rule of every create (one line, 1–200), or null. */
export function askTitleOf(v: unknown): string | null {
  const t = normalizeRecordTitle(v)
  return 'title' in t ? t.title : null
}

function placeOf(v: unknown): AskPlace | null {
  if (!v || typeof v !== 'object') return null
  const p = v as Record<string, unknown>
  const keys = Object.keys(p)
  if (keys.length !== 1) return null
  if (keys[0] === 'folder') { const folder = shareFolderOf(p.folder); return folder ? { folder } : null }
  if (keys[0] === 'wholeCompany') return p.wholeCompany === true ? { wholeCompany: true } : null
  if (keys[0] === 'bundleId') return typeof p.bundleId === 'string' && RECORD_ID_RE.test(p.bundleId) ? { bundleId: p.bundleId } : null
  return null
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** A stored / streamed card, validated (undefined when malformed: it is then neither drawn nor kept). */
export function readAskProposalCard(data: unknown): AskProposalCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  const title = askTitleOf(d.title)
  const place = placeOf(d.place)
  if (!str(d.id, 200) || !str(d.companyId, 200) || !title || title !== d.title || typeof d.assignee !== 'string' || !MEMBER_ID_RE.test(d.assignee)) return undefined
  if (!place || !str(d.at, 40) || (d.due !== null && !isDateValue(d.due))) return undefined
  let basis: AskProposalCardRef['basis'] = null
  if (d.basis !== null) {
    const b = d.basis as Record<string, unknown> | undefined
    if (!b || typeof b !== 'object' || typeof b.recordId !== 'string' || !RECORD_ID_RE.test(b.recordId) || !Number.isInteger(b.version) || (b.version as number) < 0) return undefined
    basis = { recordId: b.recordId, version: b.version as number }
  }
  const material = d.material === undefined || d.material === null ? null : askMaterialOf(d.material)
  if (material === null && d.material !== undefined && d.material !== null) return undefined
  return {
    id: d.id, companyId: d.companyId, conversationId: typeof d.conversationId === 'string' && d.conversationId.length <= 200 ? d.conversationId : null,
    title, assignee: d.assignee, due: d.due as string | null, place, basis, ...(material ? { material } : {}), at: d.at,
  }
}

/**
 * Whether the やること was asked already: among the member's open やること asked of someone else (the task list's
 * `askedOfOthers`, read again at the press), one of exactly this title (NFC, trimmed; never a close one). A finished one
 * does not count.
 */
export function askedAlready(title: string, items: ReadonlyArray<{ id: string; title: string; askedOfOthers?: true }>): string | null {
  const want = title.normalize('NFC').trim()
  return items.find(r => r.askedOfOthers === true && r.title.normalize('NFC').trim() === want)?.id ?? null
}

/** The card's words (the app's, never the AI's). */
export const ASK_PROPOSAL_WORDS = {
  heading: '頼む案（AI から）',
  lead: '押すまで、だれにも届きません。［頼む］で、あなたの操作として作られ、相手には「引き受け待ち」で届きます。',
  title: 'やること',
  editTitle: '件名を直す',
  person: '頼む相手',
  personReading: '（読み込み中）',
  personGone: '（この人はいま会社のメンバーにいません）',
  due: '期限',
  noDue: 'なし',
  place: '見られる人',
  placeFolder: (folder: string) => `「${folder}」を見られる人`,
  placeCompany: '会社のみんな',
  placeBundle: 'つながる案件・プロジェクトと同じ人たち',
  open: '元の記録を開く',
  press: '頼む',
  pressing: '頼んでいます…',
  decline: 'やめる',
  done: (name: string) => `${name}さんに頼みました。引き受けを待っています。`,
  declined: '頼まないことにしました（何も作っていません）。',
  changed: 'この案のあと、元の記録が変わりました。何も作っていません。記録を開いて確かめてから、もう一度頼んでください。',
  gone: '元の記録が見つかりません（消えたか、見られなくなっています）。何も作っていません。',
  already: '同じ件名の、まだ終わっていないやることがもうあります。重ねて頼まないよう、何も作っていません。',
  openMade: 'やることを開く',
  unknownPerson: 'この人に頼めるか確かめられませんでした。何も作っていません。',
  self: '頼む相手があなた自身になっています。何も作っていません。自分のやることは、とまりに「やることにして」と頼んでください。',
} as const

/** 「頼む案」. The app's card kind (app-card.ts): it waits for the member's ［頼む］ or ［やめる］. */
export const ASK_PROPOSAL_CARD = appCardKind({ partType: ASK_PROPOSAL_PART_TYPE, idPrefix: 'ask-proposal', field: 'askProposals', read: readAskProposalCard, awaitsAnswer: true })
