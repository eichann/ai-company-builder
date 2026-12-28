/**
 * `acb-kit cases approve`: the step where a person approves the acceptance cases (design 「受け入れのケースを人が認める段」
 * 12/23, Codex's corrections taken). The AI writes cases; only a person adds who approved them (`approved:` in each file,
 * cases.ts). This module is the part that writes: what an approval line is, and adding one to a case file only when the
 * file still says exactly what the person was shown.
 *
 * - An approval is only added (never one removed or rewritten): the file's earlier approvals must be there unchanged after.
 * - The fingerprint the person saw is the one written: the file is read again just before, and a case whose steps changed
 *   since the page was made is not approved (「見せた後で変わった」), nor one already approved.
 * - What the person said is wrong is kept beside the cases (`.notes/<日付>.md`, not a case file) for the AI to read.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseCase, type AcceptanceCase, type Approval } from './cases'
import { startsBeside } from './fixture'

/** A name a person writes for themselves: one line, a few words. */
export const APPROVER_NAME_MAX = 40
export const NOTES_DIR = '.notes'

export function approverNameProblem(by: string): string | null {
  const t = by.trim()
  if (!t) return '承認した人の名前を書いてください'
  if (t.length > APPROVER_NAME_MAX || /[\r\n{}[\]"#:,]/.test(t)) return `名前は ${APPROVER_NAME_MAX} 文字までで、記号（{ } [ ] " # : ,）を使わずに書いてください`
  return null
}

const approvalLine = (a: Approval) => `  - { by: ${a.by.trim()}, on: ${a.on}, fingerprint: "${a.fingerprint}" }`

/**
 * The file's text with one more approval at the end of its `approved:` list (or a new list at the end). A list written on
 * one line (`approved: []`, `approved: [{ … }]`) becomes a block list of `earlier` (the file's approvals, as read) and
 * the new one; the caller checks the result reads back with every earlier approval kept.
 */
export function withApproval(text: string, a: Approval, earlier: readonly Approval[] = []): string {
  const line = approvalLine(a)
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
  const inline = lines.findIndex(l => /^approved:\s*\[.*\]\s*(?:#.*)?$/.test(l))
  if (inline >= 0) return [...lines.slice(0, inline), 'approved:', ...earlier.map(approvalLine), line, ...lines.slice(inline + 1)].join('\n') + '\n'
  const at = lines.findIndex(l => /^approved:\s*(?:#.*)?$/.test(l))
  if (at < 0) return `${lines.join('\n')}\napproved:\n${line}\n`
  // The list goes on while lines are indented (its items, a comment, a blank line between).
  let end = at + 1
  while (end < lines.length && (/^\s+\S/.test(lines[end]) || lines[end].trim() === '')) end++
  while (end > at + 1 && lines[end - 1].trim() === '') end--
  return [...lines.slice(0, end), line, ...lines.slice(end)].join('\n') + '\n'
}

export type ApproveResult = { file: string; ok: true } | { file: string; ok: false; why: string }

/**
 * Add the approval of `by` on `on` to each picked case, each only when its file still has the steps (and the example, its start) shown (`fingerprint`)
 * and is not approved already. The file is written only when the new text reads back as approved with every earlier
 * approval kept.
 */
export function approveCases(dir: string, picks: ReadonlyArray<{ file: string; fingerprint: string }>, by: string, on: string): ApproveResult[] {
  const problem = approverNameProblem(by)
  if (problem) return picks.map(p => ({ file: p.file, ok: false, why: problem }))
  const startOf = startsBeside(dir)
  return picks.map(({ file, fingerprint }) => {
    if (!/^[^/\\]+\.yaml$/.test(file) || file.startsWith('.')) return { file, ok: false, why: 'ケースのファイルではありません' }
    const path = join(dir, file)
    let text: string
    try { text = readFileSync(path, 'utf8') } catch { return { file, ok: false, why: 'ファイルが読めません' } }
    const now = parseCase(file, text, startOf)
    if (!now.ok) return { file, ok: false, why: `ケースの書き方に直すところがあります: ${now.problems.join(' / ')}` }
    if (now.value.fingerprint !== fingerprint) return { file, ok: false, why: '見せた後で中身が変わりました。もう一度見てから認めてください' }
    if (now.value.approval === 'approved') return { file, ok: false, why: 'もう認められています' }
    const next = withApproval(text, { by, on, fingerprint }, now.value.approved)
    const after = parseCase(file, next, startOf)
    const kept = after.ok && after.value.approval === 'approved' && after.value.approved.length === now.value.approved.length + 1
      && now.value.approved.every((a, i) => sameApproval(a, after.value.approved[i]))
    if (!kept) return { file, ok: false, why: '承認を書き足せませんでした（approved の書き方を確かめてください）' }
    writeFileSync(path, next)
    return { file, ok: true }
  })
}

const sameApproval = (a: Approval, b: Approval | undefined) => !!b && a.by === b.by && a.on === b.on && a.fingerprint === b.fingerprint

/** What the person said is wrong, kept for the AI that writes the cases (`<dir>/.notes/<on>.md`, added to). */
export function keepNotes(dir: string, on: string, by: string, notes: ReadonlyArray<{ c: Pick<AcceptanceCase, 'file' | 'name'>; note: string }>): string | null {
  if (notes.length === 0) return null
  const folder = join(dir, NOTES_DIR)
  if (!existsSync(folder)) mkdirSync(folder, { recursive: true })
  const path = join(folder, `${on}.md`)
  const body = notes.map(({ c, note }) => `## ${c.file}: ${c.name}\n\n違う（${by.trim()}）: ${note.trim() || '（理由は書かれていません）'}\n`).join('\n')
  appendFileSync(path, `${existsSync(path) && readFileSync(path, 'utf8').length > 0 ? '\n' : ''}${body}`)
  return path
}
