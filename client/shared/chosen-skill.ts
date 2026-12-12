// The Skill a member chose to run (plugins.md "The chosen Skill", design memo 2026-12-11 §3-4): the request names it by
// its place, not by `/<name>` alone, so a same-named Skill elsewhere (the company's, another department's) never runs in
// its stead, and a Skill deeper than a department is found at all. Measured 2026-12-12: Claude runs the root's Skill when
// a department has one of the same name, the first added folder's between two departments, and finds no deeper Skill;
// Codex gets no department Skill. The request's path is checked here (its spelling) and on disk by main.
import { isValidFolderName } from '../../shared/core/names'

/** At most this many folders above `.claude/skills` (the company root's Skill has none). */
export const CHOSEN_SKILL_MAX_DEPTH = 8
const PATH_MAX = 1024

export interface ChosenSkillPath {
  /** The company-relative path of the Skill's folder (`<place>/.claude/skills/<name>`, or `.claude/skills/<name>`). */
  path: string
  /** The folder the Skill belongs to (company-relative; '' = the company root). */
  place: string
  /** The Skill's folder name (what `/<name>` says). */
  name: string
}

/** A chosen Skill main found on disk: also the absolute folder it belongs to (null = the company root's). */
export interface ChosenSkill extends ChosenSkillPath {
  placeFolder: string | null
}

/**
 * The request's `skill.path` as a Skill's folder, or null: NFC, `/`-separated and company-relative, ending
 * `.claude/skills/<name>`, every folder above it a plain folder name (never `.`-led, never `..`), at most
 * `CHOSEN_SKILL_MAX_DEPTH` of them. Anything else is no choice (the turn goes on as before, `/<name>` alone).
 */
export function chosenSkillPathOf(requested: unknown): ChosenSkillPath | null {
  const raw = requested && typeof requested === 'object' && !Array.isArray(requested) ? (requested as { path?: unknown }).path : undefined
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > PATH_MAX || raw.normalize('NFC') !== raw) return null
  const segs = raw.split('/')
  if (segs.length < 3) return null
  const name = segs[segs.length - 1]
  if (segs[segs.length - 3] !== '.claude' || segs[segs.length - 2] !== 'skills' || !isValidFolderName(name)) return null
  const above = segs.slice(0, -3)
  if (above.length > CHOSEN_SKILL_MAX_DEPTH || !above.every(isValidFolderName)) return null
  return { path: raw, place: above.join('/'), name }
}

/**
 * What the turn tells the agent (every agent alike): which Skill `/<name>` means, where its SKILL.md is, and that a
 * same-named Skill elsewhere is not it. The Skill tool would resolve the name by its own order, so the agent reads the
 * file instead.
 */
export function chosenSkillInstruction(chosen: ChosenSkillPath): string {
  const where = chosen.place === '' ? '全社' : `フォルダ「${chosen.place}」`
  return `\n\n【この相談で使う Skill】ユーザーが選んだ Skill は${where}の「${chosen.name}」です（${chosen.path}/SKILL.md）。`
    + `メッセージの「/${chosen.name}」はこの Skill のことです。同じ名前の Skill がほかの場所（全社・ほかの部署・個人の設定）にあっても、それは使わないでください。`
    + `Skill の道具で「${chosen.name}」を呼ぶと別の場所のものが動くことがあるため、まず ${chosen.path}/SKILL.md をファイルとして読み、その手順に従ってください。`
    + `手順が指すファイル（scripts/ など）は、この Skill のフォルダ ${chosen.path}/ の中のものです。`
}
