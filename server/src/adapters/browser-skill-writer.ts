/**
 * Writing a company Skill made from a member's draft into the company repository (ports/browser-skill-requests.ts
 * `BrowserSkillWriter`, the git half): one server commit on the shared branch adding `.claude/skills/<name>/SKILL.md` and
 * `browser.yaml`, pushed to itself through the push checker (lib/bare-commit.ts: every content rule applies — secrets,
 * protected names). Anything already at that folder is `taken` unless it is exactly these two files (`same`: a write done
 * before) or exactly the `earlier` two, which these replace; judged under the lock on every push attempt. Async only (server.md "Async only"); callers do not hold the company lock, this does.
 */
import { BROWSER_SKILL_FILE } from '../../shared/core/browser-skill'
import { commitRootEdit, readTree, writeBlob, applyPathEdits, type CommitIdentity, type TreeEntry } from '../lib/bare-commit'
import { withCompanyLock } from '../lib/company-lock'
import { companyRepoPath } from '../lib/config'
import { gitAsync } from '../lib/git-exec'
import { resolveSharedBranch } from '../lib/repo-folders'
import type { BrowserSkillWriter, BrowserSkillFiles, BrowserSkillWriteResult } from '../ports/browser-skill-requests'

const STEPS_FILE = 'SKILL.md'
const IDENTITY: CommitIdentity = { name: 'AI Company Builder', email: 'system@ai-company-builder' }
const TIMEOUTS = { local: 60_000, push: 300_000 }

/** The entries of the Skill folder `.claude/skills/<name>` under `root` (null: no such folder; `file`: a file stands there). */
async function skillFolder(repo: string, root: TreeEntry[], name: string): Promise<TreeEntry[] | null | 'file'> {
  let level = root
  for (const segment of ['.claude', 'skills', name]) {
    const found = level.find(e => e.name === segment)
    if (!found) return null
    if (found.type !== 'tree') return 'file'
    level = await readTree(repo, found.oid, TIMEOUTS.local)
  }
  return level
}

/** The blob id git would give `text` (no write). */
async function blobId(repo: string, text: string): Promise<string> {
  return (await gitAsync(['-C', repo, 'hash-object', '--no-filters', '--stdin'], { input: text, timeoutMs: TIMEOUTS.local })).trim()
}

/** The folder holds exactly the Skill's two files, byte for byte, and nothing more. */
async function holdsExactly(repo: string, there: TreeEntry[], files: BrowserSkillFiles): Promise<boolean> {
  const want = new Map([[STEPS_FILE, await blobId(repo, files.steps)], [BROWSER_SKILL_FILE, await blobId(repo, files.declaration)]])
  return there.length === want.size && there.every(e => e.type === 'blob' && e.mode === '100644' && want.get(e.name) === e.oid)
}

export function gitBrowserSkillWriter(): BrowserSkillWriter {
  return {
    async writeCompanySkill({ companyId }, files: BrowserSkillFiles, earlier: BrowserSkillFiles | null = null): Promise<BrowserSkillWriteResult> {
      const repo = companyRepoPath(companyId)
      return withCompanyLock(companyId, () => commitRootEdit<BrowserSkillWriteResult>(repo, {
        message: `Skill「${files.name}」を会社で使えるようにしました`, identity: IDENTITY, timeouts: TIMEOUTS,
      }, async (entries) => {
        const there = await skillFolder(repo, entries, files.name)
        if (there === 'file') return { result: 'taken' }
        if (there !== null) {
          if (await holdsExactly(repo, there, files)) return { result: 'same' }
          if (!earlier || !await holdsExactly(repo, there, earlier)) return { result: 'taken' }
        }
        const base = `.claude/skills/${files.name}`
        const edits = [
          { path: `${base}/${STEPS_FILE}`, blob: await writeBlob(repo, files.steps, TIMEOUTS.local), mode: '100644' },
          { path: `${base}/${BROWSER_SKILL_FILE}`, blob: await writeBlob(repo, files.declaration, TIMEOUTS.local), mode: '100644' },
        ]
        return { entries: await applyPathEdits(repo, entries, edits, TIMEOUTS.local), result: 'written' }
      }))
    },

    async companySkillTaken(companyId: string, name: string, earlier: BrowserSkillFiles | null = null): Promise<boolean | null> {
      const repo = companyRepoPath(companyId)
      try {
        const ref = await resolveSharedBranch(repo)
        if (!ref) return false
        const root = await readTree(repo, ref, TIMEOUTS.local)
        const there = await skillFolder(repo, root, name)
        return there !== null && (there === 'file' || !earlier || !await holdsExactly(repo, there, earlier))
      } catch {
        return null
      }
    },
  }
}
