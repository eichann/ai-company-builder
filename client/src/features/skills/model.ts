// Pure parts of skills: the SKILL.md a new skill starts with, renaming a
// copied one, and the slash commands the chat offers.
import type { DepartmentConfig } from '../../types'
import { setFrontmatterField, yamlQuoted } from '../../../shared/skill-frontmatter'
import type { KeptAside, SkillShelfMark, SkillShelfRequestInfo } from '../../../shared/skill-shelf'
import { chosenSkillPathOf } from '../../../shared/chosen-skill'
import { COMPANY_TAB_ID } from '../../shared/lib/departments'

/** A web app inside a skill's folder (`tools/<name>/`). */
export interface SkillTool {
  name: string           // Folder name (e.g., "movie-studio")
  displayName: string    // From package.json name or folder name
  path: string           // Absolute path to tool directory
  hasPackageJson: boolean
  startCommand?: string  // "dev" or "start"
  port?: number          // If running, the port number
}

export interface Skill {
  id: string
  name: string
  description: string
  icon?: string
  departmentId: string
  group?: string          // Hierarchy group label (e.g., "全社", "営業部", "営業部 / 顧客A案件")
  isPrivate?: boolean     // true = .gitignore に含まれ同期されない（不可逆: 公開したら戻せない）
  isNurturing?: boolean   // true = 育て中（SKILL.md frontmatter status: nurturing）
  shelf?: SkillShelfMark  // 全社フォルダを使わない会社: 会社から届いた Skill か、同じ名前の自分の Skill か
  shelfPublish?: boolean  // 全社フォルダを使わない会社: 「会社に公開」を出すか（サーバーが公開を認める場所か）
  shelfRequest?: SkillShelfRequestInfo  // 全社フォルダを使わない会社: 「会社に出してほしいと頼む」を出すか、自分のお願いの状態
  shelfBackup?: boolean   // 全社フォルダを使わない会社: 「会社の版に戻す」で残した控えがあるか（「控えを開く」）
  skillPath?: string      // Absolute path to skill directory
  // File paths relative to department folder
  files: {
    skillMd?: string      // SKILL.md
    rules?: string[]      // Rule files
    references?: string[] // Reference files
    scripts?: string[]    // Script files
    tools?: SkillTool[]   // Web app tools
  }
}

export interface NewSkillInput { name: string; description: string; prompt: string; folderName: string }

/** What creating or copying a skill answers: the new skill's id, or why nothing was made (shown in the dialog). */
export type SkillActionResult = { id: string } | { error: string }

export function skillNameTakenMessage(folderName: string): string {
  return `フォルダ名「${folderName}」の Skill はすでにあります。別のフォルダ名にしてください（今ある Skill はそのままです）。`
}
export const SKILL_ALREADY_SHARED_MESSAGE = 'このフォルダ名の Skill はすでに会社で共有されています。別のフォルダ名にしてください。'
export const SKILL_CREATE_FAILED = 'Skill を作成できませんでした。もう一度試してください。'
export const SKILL_COPY_FAILED = 'Skill をコピーできませんでした。もう一度試してください。'
export const SKILL_PUBLISH_FAILED = 'できませんでした。もう一度試してください。'

/**
 * What 「会社に公開」 / 「会社に出してほしいと頼む」 answer: null when it went, the sentence when it did
 * not, the files that look like outputs (nothing sent; the panel asks 「成果物が入っていませんか？」), or —
 * sent after 外して出す — whether the files left out moved to the kept copies.
 */
export type ShelfSendAnswer = string | null | { outputs: string[] } | { keptAside: KeptAside }

/** The app's answer turned into what the panel shows. */
export function shelfSendAnswer(result: { success: boolean; error?: string; outputs?: string[]; keptAside?: KeptAside }): ShelfSendAnswer {
  if (result.success) return result.keptAside ? { keptAside: result.keptAside } : null
  if (result.outputs && result.outputs.length > 0) return { outputs: result.outputs }
  return result.error ?? SKILL_PUBLISH_FAILED
}

/** The SKILL.md of a new skill (frontmatter + the sections the wizard fills in). */
export function newSkillMarkdown(data: NewSkillInput): string {
  const promptContent = data.prompt || `この Skill を実行すると、AIアシスタントが「${data.name}」を進めます。`
  return `---
name: ${yamlQuoted(data.name)}
description: ${yamlQuoted(data.description)}
---

# ${data.name}

${data.description}

## AIへの指示

${promptContent}

## ルール

<!-- rules/ フォルダにルールファイルを追加してください -->

## 参考資料

<!-- references/ フォルダに参考資料を追加してください -->
`
}

/** A copied skill's SKILL.md with the new name in its frontmatter. */
export function renameSkillMarkdown(content: string, name: string): string {
  return setFrontmatterField(content, 'name', name)
}

/**
 * The Skill run from the Skill tab, named by its place (plugins.md "The chosen Skill"): its folder relative to the company
 * folder, `<place>/.claude/skills/<name>` (NFC, `/`). Undefined when the folder is not a Skill inside the company folder:
 * the run then sends `/<name>` alone, as before.
 */
export function chosenSkillOf(skillPath: string | undefined, rootPath: string | undefined): { path: string } | undefined {
  if (!skillPath || !rootPath) return undefined
  const root = rootPath.replace(/[\\/]+$/, '').replace(/\\/g, '/').normalize('NFC')
  const full = skillPath.replace(/\\/g, '/').replace(/\/+$/, '').normalize('NFC')
  if (!full.startsWith(`${root}/`)) return undefined
  const chosen = chosenSkillPathOf({ path: full.slice(root.length + 1) })
  return chosen ? { path: chosen.path } : undefined
}

export interface SkillCommand { command: string; name: string; description?: string; color?: string }

/** A place whose Skills the Skill tab lists: 全社 (folder '', id `COMPANY_TAB_ID`) or a department. */
export interface SkillPlace { id: string; folder: string; name: string; color?: string }

/** The id the Skill list gives a Skill at the top of a department's own folder (main's `skills:list`: place, group, folder). */
export function skillIdIn(place: SkillPlace, folderName: string): string {
  return `${place.id}-${place.name.replace(/\s*\/\s*/g, '-').replace(/\s+/g, '-').toLowerCase()}-${folderName}`
}

/** A Skill's slash command: its folder's name. */
const commandOf = (s: Skill): string => s.skillPath?.split(/[\\/]/).pop() ?? ''

/**
 * The names to show when the Skill tab lists several places at once (design memo 2026-12-11 §3-4): a Skill whose name or
 * command another listed Skill also has gets its place (「見積書（営業部）」); any other keeps its name. By id.
 */
export function skillLabels(skills: readonly Skill[]): Map<string, string> {
  const count = (key: string) => (key ? 1 : 0)
  const names = new Map<string, number>()
  const commands = new Map<string, number>()
  for (const s of skills) {
    names.set(s.name, (names.get(s.name) ?? 0) + count(s.name))
    const c = commandOf(s)
    commands.set(c, (commands.get(c) ?? 0) + count(c))
  }
  return new Map(skills.map(s => {
    const shared = (names.get(s.name) ?? 0) > 1 || (commands.get(commandOf(s)) ?? 0) > 1
    return [s.id, shared && s.group ? `${s.name}（${s.group}）` : s.name]
  }))
}

/**
 * The chat's slash commands: the listed Skills (全社 first, then the member's departments), one per folder name — the first,
 * which is the one Claude's own lookup runs when typed —, named with its place when another place has the same name.
 */
export function skillCommands(skills: readonly Skill[], departments: readonly DepartmentConfig[]): SkillCommand[] {
  const labels = skillLabels(skills)
  const seen = new Set<string>()
  const out: SkillCommand[] = []
  for (const s of skills) {
    const command = commandOf(s)
    if (!command || seen.has(command)) continue
    seen.add(command)
    out.push({ command, name: labels.get(s.id) ?? s.name, description: s.description, color: departments.find(d => d.id === s.departmentId)?.color || '#6366f1' })
  }
  return out
}

/**
 * The department a dialog puts the Skill in: the member's pick while it is still offered, else the default, else the one
 * choice there is. Worked out on every draw, so 所属 arriving after the dialog opened chooses (Codex review: it kept none).
 */
export function chosenSkillPlace(places: { choices: readonly SkillPlace[]; defaultFolder?: string }, picked: string | null): SkillPlace | undefined {
  const of = (folder: string | null | undefined) => (folder ? places.choices.find(p => p.folder === folder) : undefined)
  return of(picked) ?? of(places.defaultFolder) ?? (places.choices.length === 1 ? places.choices[0] : undefined)
}

/** Where a Skill may be made on this PC, as 所属 answers it (`affiliationPlaces().onThisPc`, handed in by the screen). */
export type SkillPlacesAnswer =
  | { state: 'loading' }
  | { state: 'known'; choices: SkillPlace[]; home?: SkillPlace }
  | { state: 'company' }

/** 全社's place in the list (the company folder's own `.claude/skills`). */
export const COMPANY_SKILL_PLACE: SkillPlace = { id: COMPANY_TAB_ID, folder: '', name: '全社' }

export interface SkillPlaces {
  /** What the Skill tab lists: 全社, then every place a Skill may be made in — so a Skill made shows and runs. */
  list: SkillPlace[]
  /** Where a new or copied Skill may go, and the one chosen first; none chosen → the member picks. Never 全社 by default. */
  create: { choices: SkillPlace[]; defaultFolder?: string; waiting?: true }
}

/** The list and the dialogs' choices from one answer (Codex review: they once came apart). */
export function skillPlacesOf(where: SkillPlacesAnswer): SkillPlaces {
  if (where.state === 'loading') return { list: [COMPANY_SKILL_PLACE], create: { choices: [], waiting: true } }
  if (where.state === 'company') return { list: [COMPANY_SKILL_PLACE], create: { choices: [] } }
  return {
    list: [COMPANY_SKILL_PLACE, ...where.choices],
    create: { choices: [...where.choices], ...(where.home ? { defaultFolder: where.home.folder } : {}) },
  }
}
