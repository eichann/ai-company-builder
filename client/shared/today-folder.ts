/**
 * 今日のフォルダ (owner decision 2026-11-03, the Obsidian daily-note idea): one folder per day inside
 * a department's `.personal/` — on the member's Mac only, never synced (push check
 * `[PERSONAL_PATH]`). The date is the company's day (the same "today" as the task list: Japan time
 * until a company setting exists). Which department holds it is the member's choice on this PC
 * (設定 → AI に任せること), else the first department they belong to (所属) that is downloaded here.
 * How the days are split into folders (「フォルダの分け方」, owner decision 2026-12-07) is a shape: a
 * template under `.personal/` with {年} {月} {日}, the standard `inbox/日付別/{年}/{年}-{月}/{年}-{月}-{日}`.
 * Old days are never moved. Pure: the renderer, main and tests use it.
 */
import { dayWindow, DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'
import { MAX_SCOPE_SEGMENT_BYTES, utf8ByteLength } from '../../shared/core/names'

/** The member's own area of a department: never synced. */
export const PERSONAL_FOLDER = '.personal'

/** The standard shape (unset = this): every level reads as a date on its own, months hold ≤ 31 days. */
export const DEFAULT_TODAY_FOLDER_SHAPE = 'inbox/日付別/{年}/{年}-{月}/{年}-{月}-{日}'

/** The shapes offered in the setting, the standard first; the setting shows each as today's example plus its note. */
export const TODAY_FOLDER_PRESETS: ReadonlyArray<{ shape: string; note: string }> = [
  { shape: DEFAULT_TODAY_FOLDER_SHAPE, note: '標準' },
  { shape: 'inbox/日付別/{年}/{年}{月}{日}', note: 'これまでの形' },
  { shape: 'inbox/日付別/{年}-{月}/{年}-{月}-{日}', note: '' },
  { shape: 'inbox/日付別/{年}-{月}-{日}', note: '' },
]

/** Longest shape a member may write (the store keeps the same). */
export const MAX_TODAY_FOLDER_SHAPE_CHARS = 200
/** Most folders below `.personal/` (shape and the app's own, e.g. a reply page's ページ/). */
const MAX_SEGMENTS = 6
/** Longest today folder main accepts (department, `.personal/` and the shape: each folder is also ≤ 255 bytes). */
const MAX_TODAY_FOLDER_PATH_CHARS = 1024
const TOKEN_RE = /\{([^{}]*)\}/g
const TOKENS = ['年', '月', '日'] as const
// Characters a folder name cannot hold on a Mac or Windows, and control characters.
// eslint-disable-next-line no-control-regex
const BAD_CHAR_RE = /[\\:*?"<>|\u0000-\u001f\u007f]/

/** One folder name of a today folder: not empty or hidden (so no `.`, `..`, `.personal`), nothing a name cannot hold, ≤ 255 bytes. */
function segmentProblem(segment: string): string | null {
  if (!segment) return '空のフォルダ名があります（「/」が続いているか、端にあります）'
  if (segment !== segment.trim()) return 'フォルダ名の前後に空白があります'
  if (segment.startsWith('.')) return '「.」で始まるフォルダ名は使えません'
  if (BAD_CHAR_RE.test(segment)) return 'フォルダ名に使えない文字（\\ : * ? " < > |）があります'
  if (utf8ByteLength(segment) > MAX_SCOPE_SEGMENT_BYTES) return 'フォルダ名が長すぎます'
  return null
}

function fill(shape: string, y: string, m: string, d: string): string {
  return shape.replace(TOKEN_RE, (_, t: string) => (t === '年' ? y : t === '月' ? m : d))
}

/** Whether a shape can be used, and if not, why (Japanese, for the setting). */
export function checkTodayFolderShape(shape: unknown): { ok: true } | { ok: false; reason: string } {
  if (typeof shape !== 'string' || !shape.trim()) return { ok: false, reason: '分け方を入れてください' }
  if (shape.length > MAX_TODAY_FOLDER_SHAPE_CHARS) return { ok: false, reason: '長すぎます' }
  const s = shape.normalize('NFC')
  for (const [, token] of s.matchAll(TOKEN_RE)) {
    if (!(TOKENS as readonly string[]).includes(token)) return { ok: false, reason: `{${token}} は使えません。使えるのは {年} {月} {日} です` }
  }
  const missing = TOKENS.filter(t => !s.includes(`{${t}}`))
  if (missing.length) return { ok: false, reason: `毎日別のフォルダになるよう、${missing.map(t => `{${t}}`).join(' ')} も入れてください` }
  if (/[{}]/.test(s.replace(TOKEN_RE, ''))) return { ok: false, reason: '「{」「}」は {年} {月} {日} の形でだけ使えます' }
  // The longest a day can make: the same for every date (4 + 2 + 2 digits).
  const segments = fill(s, '2026', '12', '31').split('/')
  if (segments.length > MAX_SEGMENTS - 1) return { ok: false, reason: `フォルダは ${MAX_SEGMENTS - 1} 段までです` }
  for (const segment of segments) {
    const problem = segmentProblem(segment)
    if (problem) return { ok: false, reason: problem }
  }
  return { ok: true }
}

/** The shape to use: the member's when it can be used, else the standard. */
export function usableTodayFolderShape(shape: unknown): string {
  return typeof shape === 'string' && checkTodayFolderShape(shape).ok ? shape.normalize('NFC') : DEFAULT_TODAY_FOLDER_SHAPE
}

/**
 * `<department>/.personal/inbox/日付別/2026/2026-11/2026-11-03` for the company's day at `nowMs`, in the
 * member's shape (the standard when unset or not usable).
 */
export function todayFolderPath(
  departmentFolder: string,
  nowMs: number,
  options: { shape?: string | null; timeZone?: string } = {},
): string {
  const [y, m, d] = dayWindow(nowMs, options.timeZone ?? DEFAULT_COMPANY_TIME_ZONE).date.split('-')
  return `${departmentFolder}/${PERSONAL_FOLDER}/${fill(usableTodayFolderShape(options.shape), y, m, d)}`
}

/** The company's day (`YYYY-MM-DD`) a today folder is for. */
export function todayFolderDay(nowMs: number, timeZone: string = DEFAULT_COMPANY_TIME_ZONE): string {
  return dayWindow(nowMs, timeZone).date
}

/**
 * The shapes the member replaced on one company day (audit 12-17 H14): any of them may already hold today's folder, so
 * changing the shape twice in a day (A → B → C) still finds A's folder. Kept on this PC (`todayFolderSetting`) as JSON;
 * a day other than today's means none. '' stands for the standard. The newest 20 are kept (no member changes it more
 * often in a day).
 */
export interface TodayShapesReplaced { day: string; shapes: string[] }
/** More than a member changes in one day; the oldest go first. */
const MAX_SHAPES_REPLACED = 20

/** What to keep after the member replaced `replaced` (null = the standard) on `day`. */
export function shapesReplacedAfter(kept: string | null, replaced: string | null, day: string): TodayShapesReplaced {
  const today = shapesReplacedOn(kept, day)
  const shape = replaced ?? ''
  return { day, shapes: [...today.filter(s => s !== shape), shape].slice(-MAX_SHAPES_REPLACED) }
}

/** The shapes replaced on `day`, newest last; anything unreadable or of another day → none. */
export function shapesReplacedOn(kept: string | null, day: string): string[] {
  if (!kept) return []
  try {
    const value = JSON.parse(kept) as Partial<TodayShapesReplaced>
    if (value?.day !== day || !Array.isArray(value.shapes)) return []
    return value.shapes.filter((s): s is string => typeof s === 'string' && s.length <= MAX_TODAY_FOLDER_SHAPE_CHARS).slice(-MAX_SHAPES_REPLACED)
  } catch {
    return []
  }
}

/**
 * Today's folder for each shape the member may already have used today: theirs first, then every one
 * they replaced today (newest first), then the presets (one entry per distinct path). The app keeps using one that is already there, so changing
 * the shape (or the standard changing with an update) never splits a day: the new shape starts with
 * the next day.
 */
export function todayFolderCandidates(
  departmentFolder: string,
  nowMs: number,
  options: { shape?: string | null; replacedToday?: readonly string[]; timeZone?: string } = {},
): string[] {
  const replaced = [...(options.replacedToday ?? [])].reverse().map(usableTodayFolderShape)
  const shapes = [usableTodayFolderShape(options.shape), ...replaced, ...TODAY_FOLDER_PRESETS.map(p => p.shape)]
  return [...new Set(shapes.map(shape => todayFolderPath(departmentFolder, nowMs, { shape, timeZone: options.timeZone })))]
}

/** A company path inside a `.personal/` folder at any depth (one copy, in the core). */
export { isPersonalPath } from '../../shared/core/records'

/**
 * A today folder the app could build: `<department>/.personal/<1–5 folders>` — what main accepts from
 * the screen for the AI's instructions and a reply page's place. The shape lives on the screen, so
 * this cannot check the date's form; what it keeps is that a request body cannot point the AI outside
 * a department's `.personal/` (the member's own, never synced), into a hidden folder or up with `..`.
 * Links on the way are main's check on disk (`linkOnTheWay`, file-guards.ts).
 */
export function isTodayFolderPath(companyPath: unknown): companyPath is string {
  if (typeof companyPath !== 'string' || companyPath.length > MAX_TODAY_FOLDER_PATH_CHARS || companyPath !== companyPath.normalize('NFC')) return false
  const [department, personal, ...rest] = companyPath.split('/')
  if (!department || segmentProblem(department) || personal !== PERSONAL_FOLDER) return false
  return rest.length >= 1 && rest.length <= MAX_SEGMENTS - 1 && rest.every(s => !segmentProblem(s))
}

export interface TodayDepartment { id: string; folder: string; name: string }

export interface TodayFolderChoice<D extends TodayDepartment> {
  /** The department that holds it; null = none downloaded here. */
  department: D | null
  /** The member chose it (else the default). */
  chosen: boolean
  /** The member chose one that is not on this computer now: the default is used meanwhile. */
  chosenMissing: D | null
}

/**
 * Which department holds today's folder: the member's choice when it is downloaded here, else the
 * first department they belong to (所属, in the tabs' order) that is, else the first downloaded one.
 * `myDepartmentIds` null = not known (offline): the first downloaded department.
 */
export function todayFolderDepartment<D extends TodayDepartment>(input: {
  departments: readonly D[]
  chosenId: string | null
  myDepartmentIds: readonly string[] | null
  isDownloaded: (folder: string) => boolean
}): TodayFolderChoice<D> {
  const here = input.departments.filter(d => d.folder && input.isDownloaded(d.folder))
  const chosenDept = input.chosenId ? input.departments.find(d => d.id === input.chosenId) ?? null : null
  if (chosenDept && here.includes(chosenDept)) return { department: chosenDept, chosen: true, chosenMissing: null }
  const mine = new Set(input.myDepartmentIds ?? [])
  const department = here.find(d => mine.has(d.id)) ?? here[0] ?? null
  return { department, chosen: false, chosenMissing: chosenDept }
}

/**
 * Today's folder on disk, created when missing (`mkdir -p`; main refuses a folder that is not
 * downloaded). Answers its absolute path, or null when it could not be made.
 */
export async function ensureTodayFolder(
  rootPath: string,
  folder: string,
  fs: { exists: (absPath: string) => Promise<boolean>; createDirectory: (absPath: string) => Promise<boolean> },
): Promise<string | null> {
  const abs = `${rootPath}/${folder}`
  try {
    if (await fs.exists(abs)) return abs
    return await fs.createDirectory(abs) ? abs : null
  } catch {
    return null
  }
}

/** A file name suggested from a task's title (the member edits it): characters a name cannot hold dropped, `.md` added. */
export function fileNameFromTitle(title: string): string {
  const printable = [...title.normalize('NFC')].map(c => (c.charCodeAt(0) < 32 ? ' ' : c)).join('')
  const base = printable.replace(/[/\\<>:"|?*]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80).trim()
  return `${base || 'メモ'}.md`
}

/**
 * A linked file inside a `.personal/` folder, on a link row (owner decision 2026-11-03). Only the
 * member who linked it ever gets the row (the server leaves it out for everyone else), so
 * `elsewhere` is that member on another Mac of theirs.
 */
export const PERSONAL_FILE_WORDS = {
  here: 'あなたの Mac だけにあるファイル',
  elsewhere: 'ほかの Mac で作ったファイルです（この Mac にはありません）',
} as const
