/**
 * Waivers: the plugin repository's written decisions to accept a warning (「! 確かめる」).
 *
 * The plugin-repo CI fails on warnings too (`check --strict`). A warning the FDE has looked at and accepts may be
 * silenced only by an entry in `acb-kit.waivers.json` at the repository root (beside the version folders):
 *
 *   {
 *     "sample-corporate-sales@0.1.0": [
 *       { "rule": "setting-unread", "where": "plugin.yaml: settings.region", "reason": "次の版で画面に出す。それまで既定値のまま" }
 *     ]
 *   }
 *
 * - An entry names the rule id and the location exactly as the check prints them (`[rule] where`), and a reason.
 * - Only warnings can be waived. An entry without a reason, with unknown keys, repeated, pointing at an error, or
 *   matching no warning any more (stale) is itself an error — the check fails until the file is fixed.
 * - The waived warnings and their reasons are printed with the check's output, so a reviewer sees them on every run.
 * - Keys are version folders: only the checked folder's entries are applied; a key naming no folder beside it fails.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Finding } from './checker'

export const WAIVERS_FILE = 'acb-kit.waivers.json'

export interface Waiver { rule: string; where: string; reason: string }

export interface Waived { finding: Finding; reason: string }

export interface WaiverResult {
  /** The findings left after waiving, plus the waiver file's own problems (rule `waiver`, severity error). */
  findings: Finding[]
  waived: Waived[]
}

const KEYS = new Set(['rule', 'where', 'reason'])
const MIN_REASON = 4

/** The waiver file beside a version folder (its repository root), or null when there is none. */
export function waiversPathFor(versionDir: string): string | null {
  const p = join(dirname(resolve(versionDir)), WAIVERS_FILE)
  return existsSync(p) ? p : null
}

/** Read the file and apply the entries for `folderName` to the check's findings. */
export function applyWaiverFile(path: string, folderName: string, findings: Finding[]): WaiverResult {
  const problems: Finding[] = []
  const problem = (where: string, message: string) =>
    problems.push({ rule: 'waiver', severity: 'error', where, message })
  let raw: unknown
  try { raw = JSON.parse(readFileSync(path, 'utf8')) } catch (e) {
    problem(WAIVERS_FILE, `${WAIVERS_FILE} を読めません: ${(e as Error).message}`)
    return { findings: [...findings, ...problems], waived: [] }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    problem(WAIVERS_FILE, `${WAIVERS_FILE} は { "<id>@<version>": [ { rule, where, reason } ] } の形にしてください`)
    return { findings: [...findings, ...problems], waived: [] }
  }
  const root = dirname(path)
  for (const key of Object.keys(raw)) {
    if (!existsSync(join(root, key))) problem(`${WAIVERS_FILE}: ${key}`, `版のフォルダ「${key}」がありません。消した版・名前を変えた版の項目は消してください`)
  }
  const list = (raw as Record<string, unknown>)[folderName]
  if (list === undefined) return { findings: [...findings, ...problems], waived: [] }
  if (!Array.isArray(list)) {
    problem(`${WAIVERS_FILE}: ${folderName}`, '版ごとの項目は配列（[ { rule, where, reason } ]）にしてください')
    return { findings: [...findings, ...problems], waived: [] }
  }
  const entries: Waiver[] = []
  list.forEach((e, i) => {
    const at = `${WAIVERS_FILE}: ${folderName}[${i}]`
    if (typeof e !== 'object' || e === null || Array.isArray(e)) { problem(at, '項目は { rule, where, reason } にしてください'); return }
    const o = e as Record<string, unknown>
    const extra = Object.keys(o).filter(k => !KEYS.has(k))
    if (extra.length) { problem(at, `知らない項目があります: ${extra.join(', ')}（rule・where・reason だけ書けます）`); return }
    if (typeof o.rule !== 'string' || o.rule.trim() === '') { problem(at, 'rule（確かめるの [ ] の中の名前）がありません'); return }
    if (typeof o.where !== 'string' || o.where.trim() === '') { problem(at, 'where（場所。check が出すとおりに）がありません'); return }
    if (typeof o.reason !== 'string' || o.reason.trim().length < MIN_REASON) {
      problem(at, `[${o.rule}] ${o.where}: reason（なぜ確かめずに通してよいか）を書いてください。理由のない項目では止めたままにします`)
      return
    }
    if (entries.some(x => x.rule === o.rule && x.where === o.where)) { problem(at, `[${o.rule}] ${o.where} は同じ版にもう書いてあります`); return }
    entries.push({ rule: o.rule, where: o.where, reason: o.reason.trim() })
  })

  const waived: Waived[] = []
  const kept: Finding[] = []
  const used = new Set<Waiver>()
  for (const f of findings) {
    const w = entries.find(x => x.rule === f.rule && x.where === f.where)
    if (w && f.severity === 'warning') { waived.push({ finding: f, reason: w.reason }); used.add(w); continue }
    kept.push(f)
  }
  for (const w of entries) {
    if (used.has(w)) continue
    const isError = findings.some(f => f.rule === w.rule && f.where === w.where && f.severity === 'error')
    problem(`${WAIVERS_FILE}: ${folderName}`, isError
      ? `[${w.rule}] ${w.where} は「直す」です。直すところは通せません（項目を消して直してください）`
      : `[${w.rule}] ${w.where} に当たる「確かめる」がもうありません。古い項目は消してください`)
  }
  return { findings: [...kept, ...problems], waived }
}
