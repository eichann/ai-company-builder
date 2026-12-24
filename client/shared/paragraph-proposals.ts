/**
 * 「段落の書き換え案」 (法人営業 段10): the consultation's AI proposes new words for paragraphs of one file a plugin's step made
 * for a record (the member's own, in `.personal/`). The AI writes nothing: its tool (`records_propose_paragraph`) checks the
 * file and paragraphs and draws this card; main keeps what the card stands for (`features/plugins/paragraph-rewrites.ts`).
 * One card holds every paragraph of the file to change (a card stands for the file's version, so a second card of the same
 * file could not be used after the first press). The member's one press changes those paragraphs, all or none, after keeping
 * the file's version in the backup history; ［元に戻す］ puts it back while nothing else changed it.
 *
 * Invariants:
 * - The card carries only what it shows (the file's name, each paragraph before and after) and its id; the press sends the id
 *   alone, so what is written is what main bound to the card, never words the screen sends.
 * - Nothing of the paragraphs goes to the server or the log: the card is stored with the member's own conversation on this PC.
 * Pure: main, the renderer and tests use it.
 */
import { appCardKind } from './app-card'

export const PARAGRAPH_PROPOSAL_PART_TYPE = 'data-paragraph-proposal'
/** The new words of a paragraph: one paragraph, at most this long. */
export const PARAGRAPH_TEXT_MAX = 4000
/** The paragraph rewritten: at most this long (a longer one is not proposed). */
export const PARAGRAPH_BEFORE_MAX = 8000
/** Paragraphs one card changes at most, and their words together (before and after): more is a new document, not a correction. */
export const PARAGRAPH_CHANGES_MAX = 40
export const PARAGRAPH_CARD_MAX = 100_000

/** One paragraph of the card: as it is, and as it would be. */
export interface ParagraphChange { before: string; after: string }

export interface ParagraphProposalCardRef {
  id: string
  companyId: string
  conversationId: string | null
  /** The file's name (its last part only). */
  fileName: string
  /** In the file's order. */
  changes: ParagraphChange[]
  at: string
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** Every change, or none: a card never shows only some of what its press would write. */
function readChanges(v: unknown): ParagraphChange[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > PARAGRAPH_CHANGES_MAX) return null
  const out: ParagraphChange[] = []
  for (const c of v as Array<Partial<ParagraphChange> | null>) {
    if (!c || !str(c.before, PARAGRAPH_BEFORE_MAX) || !str(c.after, PARAGRAPH_TEXT_MAX)) return null
    out.push({ before: c.before, after: c.after })
  }
  return out
}

export function readParagraphProposalCard(data: unknown): ParagraphProposalCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || !str(d.at, 40) || !str(d.fileName, 255)) return undefined
  // A card stored before cards held several paragraphs has its one beside the name.
  const changes = readChanges(d.changes === undefined ? [{ before: d.before, after: d.after }] : d.changes)
  if (!changes) return undefined
  return {
    id: d.id, companyId: d.companyId, conversationId: typeof d.conversationId === 'string' && d.conversationId.length <= 200 ? d.conversationId : null,
    fileName: d.fileName, changes, at: d.at,
  }
}

/**
 * The new words as one paragraph: line ends as line feeds, no blank line inside, the line ends around it dropped. Null: not
 * one paragraph (empty, a blank line inside, too long).
 */
export function oneParagraph(text: string): string | null {
  const t = text.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '')
  if (t.trim() === '' || /\n[ \t]*\n/.test(t) || t.length > PARAGRAPH_TEXT_MAX) return null
  return t
}

const HTML_MARKS = /<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>/g
const ENTITIES: Record<string, string> = { '&nbsp;': ' ', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&amp;': '&' }

/**
 * The words a member reads of a change: in an HTML file its marks (`<td>`…) are left out, but only while they are the same
 * before and after, no word went from one side of a mark to the other (a struck-out price that is now the other one), and the
 * words left still differ. Anything else is shown as it is, so nothing that changes goes unseen.
 */
export function shownChange(fileName: string, c: ParagraphChange): ParagraphChange {
  if (!/\.html?$/i.test(fileName)) return c
  const marks = (t: string) => JSON.stringify(t.match(HTML_MARKS) ?? [])
  if (marks(c.before) !== marks(c.after)) return c
  // The same marks, so the pieces between them pair up: words in common across the whole that are not in common piece by piece moved.
  const [from, to] = [c.before.split(HTML_MARKS), c.after.split(HTML_MARKS)]
  const kept = (x: ParagraphChange) => markedChange(x).before.reduce((n, p) => n + (p.changed ? 0 : p.text.replace(/\s/g, '').length), 0)
  if (kept({ before: from.join('\n'), after: to.join('\n') }) !== from.reduce((n, before, i) => n + kept({ before, after: to[i] }), 0)) return c
  const words = (t: string) => t.replace(HTML_MARKS, ' ').replace(/&(?:nbsp|lt|gt|quot|amp);/g, e => ENTITIES[e])
    .split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).filter(l => l !== '').join('\n')
  const shown = { before: words(c.before), after: words(c.after) }
  return shown.before === shown.after || shown.before === '' || shown.after === '' ? c : shown
}

/** A piece of a paragraph, and whether it is one of the parts that differ. */
export interface WordPiece { text: string; changed: boolean }

/** A number with its unit (132万円, 25日, 1,200,000) is one word, so a changed amount or date is marked whole. */
const WORDS = /[0-9０-９][0-9０-９,，.．:：]*[万億千]?[\p{Script=Han}%％]?|[A-Za-z]+|\p{Script=Katakana}[\p{Script=Katakana}ー]*|\p{Script=Han}+|\s+|[\s\S]/gu
/** Beyond this many comparisons the whole middle is marked as changed (never left unmarked). */
const COMPARE_MAX = 4_000_000

/** Both texts whole, cut where they differ: what is taken away is marked in `before`, what is put in is marked in `after`. */
export function markedChange({ before, after }: ParagraphChange): { before: WordPiece[]; after: WordPiece[] } {
  const a: string[] = before.match(WORDS) ?? []
  const b: string[] = after.match(WORDS) ?? []
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const n = a.length - head - tail
  const m = b.length - head - tail
  const keptA = new Set<number>()
  const keptB = new Set<number>()
  if (n * m <= COMPARE_MAX) {
    // The longest words in common, in order (lengths from each pair of places to the end).
    const w = m + 1
    const len = new Uint32Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      len[i * w + j] = a[head + i] === b[head + j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1])
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[head + i] === b[head + j]) { keptA.add(head + i++); keptB.add(head + j++) }
      else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++
      else j++
    }
  }
  const pieces = (words: string[], kept: Set<number>): WordPiece[] => {
    const out: WordPiece[] = []
    words.forEach((text, i) => {
      const changed = i >= head && i < words.length - tail && !kept.has(i)
      const last = out[out.length - 1]
      if (last?.changed === changed) last.text += text
      else out.push({ text, changed })
    })
    return out
  }
  return { before: pieces(a, keptA), after: pieces(b, keptB) }
}

/** What a press answered (main → the card). */
export type ParagraphRewriteOutcome =
  | { kind: 'done' } | { kind: 'undone' } | { kind: 'already' } | { kind: 'changed' } | { kind: 'gone' } | { kind: 'not-kept' } | { kind: 'cannot' } | { kind: 'failed' }

export const PARAGRAPH_PROPOSAL_WORDS = {
  heading: '段落の書き換え案',
  lead: (n: number) => (n === 1 ? 'まだ書き換えていません。［この段落を書き換える］を押すと、この段落だけを書き換えます（今の内容はバックアップ履歴に残します）。'
    : `まだ書き換えていません。［${n}か所をまとめて書き換える］を押すと、下の${n}か所だけを書き換えます（今の内容はバックアップ履歴に残します）。`),
  file: 'ファイル',
  place: (i: number, n: number) => `${n}か所のうち ${i}`,
  before: '今の段落',
  after: '書き換えた段落',
  press: (n: number) => (n === 1 ? 'この段落を書き換える' : `${n}か所をまとめて書き換える`),
  pressing: '書き換えています…',
  decline: 'やめる',
  declined: '書き換えませんでした。',
  undo: '元に戻す',
  undoing: '戻しています…',
  done: (n: number) => `${n === 1 ? 'この段落' : `${n}か所`}を書き換えました。前の内容はバックアップ履歴に残しています。`,
  undone: '元に戻しました。',
  already: 'この案は、もう使いました。前の内容はバックアップ履歴から戻せます。',
  changed: 'ファイルがこの案の後で変わっているので、書き換えませんでした。もう一度 AI に頼んでください。',
  changedSinceDone: '書き換えたあとでファイルが変わっているので、戻しませんでした。前の内容はバックアップ履歴から戻せます。',
  gone: 'この案はもう使えません（アプリを開き直したか、ファイルが見つかりません）。もう一度 AI に頼んでください。',
  goneUndo: 'ここからは戻せなくなりました。前の内容はバックアップ履歴から戻せます。',
  notKept: '今の内容をバックアップ履歴に残せなかったので、書き換えませんでした。PC の空きを確かめて、もう一度押してください。',
  cannot: 'このファイルは、ここからは書き換えられません。',
  error: 'うまくいきませんでした。もう一度押してください。',
} as const

/** 「段落の書き換え案」. The app's card kind (app-card.ts): it waits for the member's press or ［やめる］. */
export const PARAGRAPH_PROPOSAL_CARD = appCardKind({ partType: PARAGRAPH_PROPOSAL_PART_TYPE, idPrefix: 'paragraph-proposal', field: 'paragraphProposals', read: readParagraphProposalCard, awaitsAnswer: true, askedName: '段落の書き換え案' })
