// Pure parts of skills: the SKILL.md a new skill starts with, renaming a
// copied one, and the slash commands the chat offers.
import type { DepartmentConfig } from '../../types'
import { setFrontmatterField, yamlQuoted } from '../../../shared/skill-frontmatter'
import type { KeptAside, SkillShelfMark, SkillShelfRequestInfo } from '../../../shared/skill-shelf'
import { chosenSkillPathOf } from '../../../shared/chosen-skill'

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

/** The chat's slash commands: the shown department's skills, then the company-wide ones, one per folder name. */
export function skillCommands(skills: Skill[], companySkills: Skill[], departments: DepartmentConfig[], isCompanyWide: boolean): SkillCommand[] {
  const allSkills = isCompanyWide
    ? skills // Already showing company-wide
    : [...skills, ...companySkills]
  // Deduplicate by command (folder name)
  const seen = new Set<string>()
  return allSkills
    .filter(s => s.skillPath)
    .map(s => {
      const command = s.skillPath!.split('/').pop() || ''
      const dept = departments.find(d => d.id === s.departmentId)
      return {
        command,
        name: s.name,
        description: s.description,
        color: dept?.color || '#6366f1',
      }
    })
    .filter(item => {
      if (!item.command || seen.has(item.command)) return false
      seen.add(item.command)
      return true
    })
}
