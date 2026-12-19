/**
 * A folder of acceptance cases checked as a whole (`acb-kit cases`, and before `acb-kit test`): each file's form,
 * an approved case whose steps changed since its newest approval, and — against `base`, a git commit of the same
 * repository (the PR's base) — approvals rewritten or an approved case removed. A base that cannot be read is a
 * problem, never a silent pass.
 */
import { execFileSync } from 'node:child_process'
import { baseProblems, parseCase, type AcceptanceCase } from './cases'
import { readCases } from './run-cases'

export interface FolderCheck {
  /** Cases that may run (approved or proposed). */
  cases: AcceptanceCase[]
  /** Per file, what stops it. */
  problems: Array<{ file: string; name: string | null; problems: string[] }>
}

const git = (dir: string, args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

export function checkCaseFolder(dir: string, base: string | null): FolderCheck {
  const out: FolderCheck = { cases: [], problems: [] }
  if (base) {
    try { git(dir, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]) } catch {
      out.problems.push({ file: '(base)', name: null, problems: [`比べる元（${base}）を読めません。取ってきてからもう一度（fetch-depth: 0）`] })
      return out
    }
  }
  // At the base: the folder's files there (a folder that did not exist there has none).
  const atBase = (file: string): AcceptanceCase | null => {
    if (!base) return null
    let text: string
    try { text = git(dir, ['show', `${base}:./${file}`]) } catch { return null }
    const p = parseCase(file, text)
    return p.ok ? p.value : null
  }
  const read = readCases(dir)
  for (const { file, parsed } of read) {
    if (!parsed.ok) { out.problems.push({ file, name: null, problems: parsed.problems }); continue }
    const c = parsed.value
    const problems = baseProblems(atBase(file), c)
    if (c.approval === 'changed') problems.push(`承認のあとで手順か期待する結果が変わっています。承認し直した人を approved に足してください（fingerprint: "${c.fingerprint}"）`)
    if (problems.length) out.problems.push({ file, name: c.name, problems })
    else out.cases.push(c)
  }
  if (base) {
    let listed: string[] = []
    try { listed = git(dir, ['ls-tree', '--name-only', base, './']).split('\n').map(n => n.split('/').pop() ?? n).filter(n => n.endsWith('.yaml')) } catch { listed = [] }
    for (const f of listed) {
      if (read.some(r => r.file === f)) continue
      const problems = baseProblems(atBase(f), null)
      if (problems.length) out.problems.push({ file: f, name: null, problems })
    }
  }
  return out
}
