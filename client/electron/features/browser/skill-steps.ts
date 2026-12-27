// A company Skill's steps for the operator of a write task (agent-browser.md "The operator works from the approved steps"):
// its `SKILL.md` and `site-notes.md`, read from the member's own company folder and joined by the core's one rule
// (shared/core/browser-skill-steps.ts), so `work.ts` can check them against the seal the server answered for the folder
// version its frames come from — steps that differ, are missing or would be cut are never handed to the operator.
// The frames themselves never come from here: the server builds them from the approved `browser.yaml` it reads itself.
// Which Skill is the server's word (the frames run's `skill`: the company's `.claude/skills/<name>` or a department's
// `<department>/.claude/skills/<name>`, "Department Skills"; an older server's bare name is the company's). Every path goes
// through the allowed roots (a link out of the company folder is refused); nothing but a Skill path is read.
import fs from 'node:fs/promises'
import path from 'node:path'
import { browserSkillPathOf, parseBrowserSkillPath } from '../../../../shared/core/browser-skill'
import { BROWSER_SKILL_STEP_FILES, BROWSER_SKILL_STEPS_LIMITS, browserSkillStepsText, type BrowserSkillStepFile, type BrowserSkillStepsText } from '../../../../shared/core/browser-skill-steps'
import { BROWSER_SKILL_OPERATION_FILE, parseBrowserSkillOperation, type BrowserSkillOperation } from '../../../../shared/core/browser-skill-operation'
import { isValidSkillName } from '../../../../shared/core/names'
import type { CompanyFileContent } from '../../../../shared/types/company-files'
import type { CompanyFilesApi } from '../../company-files/api'

const placeOf = (skill: string) => parseBrowserSkillPath(isValidSkillName(skill) ? browserSkillPathOf(null, skill) : skill)

/** The Skill's steps on this PC (none when no step file is there), or null when `skill` names no Skill place. */
export async function readBrowserSkillSteps(companyRoot: string, skill: string, validate: (p: string) => string): Promise<BrowserSkillStepsText | null> {
  const place = placeOf(skill)
  if (!place) return null
  const files: BrowserSkillStepFile[] = []
  for (const name of BROWSER_SKILL_STEP_FILES) {
    let file: string
    let size: number
    try {
      file = validate(path.join(companyRoot, ...place.path.split('/'), name))
      const stat = await fs.stat(file)
      if (!stat.isFile()) continue
      size = stat.size
    } catch {
      // Not there (a department not downloaded) or outside the folder: left out — the seal then says what is missing.
      continue
    }
    if (size > BROWSER_SKILL_STEPS_LIMITS.fileBytes) { files.push({ name, tooLarge: true }); continue }
    try {
      files.push({ name, text: await fs.readFile(file, 'utf8') })
    } catch {
      continue
    }
  }
  return browserSkillStepsText(files)
}

/** A file's own text from the read's lines, which leave out the last line break and any `\r`; null when that is not every byte of it. */
function wholeText(got: Partial<CompanyFileContent> | null): string | null {
  if (!got || typeof got.content !== 'string' || got.hasMore !== false || got.truncated !== false) return null
  return [got.content, `${got.content}\n`].find(text => Buffer.byteLength(text, 'utf8') === got.size) ?? null
}

/**
 * The Skill's steps from this PC; when none of them is here (a Skill the company got after the last sync, a department not
 * downloaded), as the company's shared folder has them on the server, read with the member's own session and right to read.
 * Nothing is written to the PC and no sync runs. Which text may be used is the seal's to say, as for the PC's own: steps
 * here that differ are never replaced. A file that cannot be read whole gives no steps, never a part of them.
 */
export async function skillStepsHereOrShared(deps: { validate: (p: string) => string; files: Pick<CompanyFilesApi, 'get'> }, companyId: string, companyRoot: string, skill: string): Promise<BrowserSkillStepsText | null> {
  const here = await readBrowserSkillSteps(companyRoot, skill, deps.validate)
  const place = placeOf(skill)
  if (here?.kind !== 'none' || !place) return here
  return await sharedSteps(deps.files, companyId, place.path) ?? here
}

/** A Skill's file as the company's shared folder has it; `absent`, or null when it cannot be read whole. */
async function sharedFile(files: Pick<CompanyFilesApi, 'get'>, companyId: string, folder: string, name: string): Promise<{ text: string } | 'absent' | null> {
  try {
    const text = wholeText(await files.get(companyId, 'content', { path: `${folder}/${name}`, limit: BROWSER_SKILL_STEPS_LIMITS.chars }) as Partial<CompanyFileContent> | null)
    return text === null ? null : { text }
  } catch (e) {
    return (e as { code?: unknown } | null)?.code === 'NOT_FOUND' ? 'absent' : null
  }
}
async function sharedSteps(files: Pick<CompanyFilesApi, 'get'>, companyId: string, folder: string): Promise<BrowserSkillStepsText | null> {
  const found: BrowserSkillStepFile[] = []
  for (const name of BROWSER_SKILL_STEP_FILES) {
    const file = await sharedFile(files, companyId, folder, name)
    if (file === null) return null
    if (file !== 'absent') found.push({ name, text: file.text })
  }
  return browserSkillStepsText(found)
}

/** What a Skill answers (`operation.yaml`) and how its site is gone through, read once for one run. */
export interface SkillPart { operation: BrowserSkillOperation; steps: string | null }
/**
 * The same from the shared folder alone: what it reads goes into the company's records, so everyone's runs read by one text,
 * never by a copy somebody changed on their PC. `absent`: no such Skill, or it says no operation; `unread`: it cannot be
 * read whole (offline, too long); `broken`: its operation does not parse.
 */
export async function sharedSkillPart(files: Pick<CompanyFilesApi, 'get'>, companyId: string, skill: string): Promise<SkillPart | 'absent' | 'unread' | 'broken'> {
  const place = placeOf(skill)
  if (!place) return 'absent'
  const file = await sharedFile(files, companyId, place.path, BROWSER_SKILL_OPERATION_FILE)
  if (file === null || file === 'absent') return file ?? 'unread'
  const operation = parseBrowserSkillOperation(file.text)
  if (!operation.ok) return 'broken'
  const steps = await sharedSteps(files, companyId, place.path)
  return steps === null || steps.kind === 'too-large' ? 'unread' : { operation: operation.value, steps: steps.kind === 'text' ? steps.text : null }
}
