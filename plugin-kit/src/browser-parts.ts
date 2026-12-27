/**
 * The browser Skills a business plugin may use (`acb-kit connectors`): what each answers or changes, read from the Skill's
 * own files each time — `operation.yaml` for what goes in and out, `browser.yaml` for what it may write. A Skill whose
 * `browser.yaml` has no `operation.yaml` yet is told as such, so nobody makes the same one again.
 *
 * What the kit cannot know from files is said as not known: whether the company approved it, and who may use it.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseBrowserSkillDeclaration, BROWSER_SKILL_PROBLEM_WORDS, type BrowserSkillDeclaration } from '../../shared/core/browser-skill'
import { BROWSER_SKILL_OPERATION_FILE, browserSkillOperationChanges, parseBrowserSkillOperation, type BrowserSkillOperation } from '../../shared/core/browser-skill-operation'
import { PLUGIN_PACKAGE_DIR_RE, comparePluginVersions, parsePluginManifest } from './contract'

/** A step of a business plugin that names the Skill (`browser_skills`). */
export interface PartUse { plugin: string; version: string; step: string }
export interface FoundPart {
  name: string
  dir: string
  operation: BrowserSkillOperation | null
  declaration: BrowserSkillDeclaration | null
  /** The very text of `operation.yaml`, as a short mark. */
  mark: string | null
  usedBy: PartUse[]
}
export interface PartSearch {
  found: FoundPart[]
  /** Where Skills were looked for, and where the plugins that use them were. */
  looked: Array<{ dir: string; there: boolean }>
  usesLooked: string
  /** Plugins that cannot be read: what they use is not known, so a list of users is never said to be whole beside them. */
  usesUnread: string[]
  unreadable: Array<{ dir: string; why: string }>
}

const textOf = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null)

/** What a write operation says must be what its `browser.yaml` lets it send and read back: two files, one Skill. */
export function operationProblems(op: BrowserSkillOperation, declaration: BrowserSkillDeclaration | null): string[] {
  if (op.effect === 'read') return declaration ? ['effect: read なのに、書き込み先のある browser.yaml があります。調べる手順と送る手順は、別の Skill に分けてください'] : []
  if (!declaration) return ['effect: write には、同じフォルダに browser.yaml（書き込み先）が要ります']
  const labels = (of: (w: BrowserSkillDeclaration['writes'][number]) => readonly string[]) => new Set(declaration.writes.flatMap(of))
  const bound = labels(w => Object.values(w.bind ?? {}))
  const shown = labels(w => Object.values(w.show ?? {}))
  const receipts = labels(w => (w.receipt ? [w.receipt.label] : []))
  const takes = new Set(Object.values(op.takes).map(t => t.label))
  return [
    ...[...takes].filter(l => !bound.has(l) && !shown.has(l)).map(l => `takes の「${l}」が、browser.yaml の bind・show のどの見出しにもありません`),
    ...[...bound].filter(l => !takes.has(l)).map(l => `browser.yaml の bind の「${l}」が、takes にありません`),
    ...Object.values(op.gives).filter(g => !receipts.has(g.label)).map(g => `gives の「${g.label}」が、browser.yaml の receipt の見出しにありません`),
  ]
}

/** One Skill's folder; null: not a browser Skill; a string: why it cannot be read. */
export function readPart(dir: string): Omit<FoundPart, 'usedBy'> | null | string {
  const [op, writes] = [textOf(join(dir, BROWSER_SKILL_OPERATION_FILE)), textOf(join(dir, 'browser.yaml'))]
  if (op === null && writes === null) return null
  const d = writes === null ? null : parseBrowserSkillDeclaration(writes)
  if (d && !d.ok) return `browser.yaml: ${BROWSER_SKILL_PROBLEM_WORDS[d.problem]}`
  const parsed = op === null ? null : parseBrowserSkillOperation(op)
  if (parsed && !parsed.ok) return `${BROWSER_SKILL_OPERATION_FILE}: ${parsed.errors.join(' / ')}`
  const declaration = d?.declaration ?? null
  const problems = parsed ? operationProblems(parsed.value, declaration) : []
  if (problems.length > 0) return `${BROWSER_SKILL_OPERATION_FILE}: ${problems.join(' / ')}`
  return { name: basename(resolve(dir)), dir, operation: parsed?.value ?? null, declaration, mark: op === null ? null : createHash('sha256').update(op).digest('hex').slice(0, 12) }
}

const foldersIn = (dir: string) => readdirSync(dir).sort().map(n => join(dir, n)).filter(p => statSync(p).isDirectory())

/** Which steps of the plugins in `dir` (the newest version of each) name which Skill. */
function usesIn(dir: string, unread: string[]): Map<string, PartUse[]> {
  const newest = new Map<string, { version: string; uses: Array<[string, PartUse]> }>()
  for (const p of existsSync(dir) ? foldersIn(dir).filter(d => PLUGIN_PACKAGE_DIR_RE.test(basename(d))) : []) {
    const m = parsePluginManifest(textOf(join(p, 'plugin.yaml')) ?? '')
    // A plugin that cannot be read may be a user too: said, never counted as none.
    if (!m.ok) { unread.push(p); continue }
    const { id, version, label, steps } = m.value
    const had = newest.get(id)
    if (had && comparePluginVersions(had.version, version) >= 0) continue
    newest.set(id, { version, uses: Object.entries(steps ?? {}).flatMap(([name, s]) => (s.browserSkills ?? []).map((skill): [string, PartUse] => [skill, { plugin: label, version, step: s.label || name }])) })
  }
  const by = new Map<string, PartUse[]>()
  for (const { uses } of newest.values()) for (const [skill, use] of uses) by.set(skill, [...(by.get(skill) ?? []), use])
  return by
}

/**
 * `skills`: `--skills <dir>`, a folder of Skills or a company folder that has them; otherwise `.claude/skills` where the
 * command runs. `plugins`: `--plugins <dir>`, where the business plugins' version folders are; otherwise there too.
 */
export function findParts(cwd: string, skills: string | null, plugins: string | null): PartSearch {
  const given = resolve(cwd, skills ?? '.')
  const inside = join(given, '.claude', 'skills')
  const place = skills === null || existsSync(inside) ? inside : given
  const usesLooked = resolve(cwd, plugins ?? '.')
  const unreadable: PartSearch['unreadable'] = []
  const usesUnread: string[] = []
  const uses = usesIn(usesLooked, usesUnread)
  const found: FoundPart[] = []
  for (const dir of existsSync(place) ? foldersIn(place) : []) {
    const part = readPart(dir)
    if (typeof part === 'string') unreadable.push({ dir, why: part })
    else if (part) found.push({ ...part, usedBy: uses.get(part.name) ?? [] })
  }
  return { found, looked: [{ dir: place, there: existsSync(place) }], usesLooked, usesUnread, unreadable }
}

const NOT_KNOWN = 'このコマンドでは分かりません'
export interface PartItem { name: string; label: string; kind: string; required: boolean; key?: true; options?: string[] }
export interface PartSpec {
  name: string; label: string | null; about: string | null; contract: number | null; mark: string | null
  effect: 'read' | 'write'; deletes: boolean; site: string
  takes: PartItem[]; gives: PartItem[]; files: string[]
  runs: string; started: string
  /** How a write is approved, and what is known once it went. */
  approval: string; proof: string
  usedBy: PartUse[]; usesLooked: string; usesUnread: string[]
  /** Other Skills of the same site: looked at before one more is made. */
  sameSite: string[]
  /** Never read out of files, so never said as yes. */
  approvedInCompany: string; mayUse: string
}

export const siteOfPart = (p: Pick<FoundPart, 'operation' | 'declaration'>): string => p.declaration?.domain ?? p.operation?.site ?? ''

export function partSpec(p: FoundPart, all: PartSearch): PartSpec {
  const writes = p.declaration?.writes ?? []
  const op = p.operation
  const pressed = writes.filter(w => w.confirm === 'person').length
  return {
    name: p.name, label: op?.label ?? null, about: op?.about ?? null, contract: op?.contract ?? null, mark: p.mark,
    effect: writes.length > 0 ? 'write' : 'read', deletes: writes.some(w => w.method === 'DELETE' || w.fields._method?.toUpperCase() === 'DELETE'), site: siteOfPart(p),
    takes: Object.entries(op?.takes ?? {}).map(([name, t]) => ({ name, label: t.label, kind: t.kind, required: t.required, ...(t.key ? { key: true as const } : {}) })),
    gives: Object.entries(op?.gives ?? {}).map(([name, g]) => ({ name, label: g.label, kind: g.kind, required: g.required, ...(g.options ? { options: Object.keys(g.options) } : {}) })),
    files: [...new Set(writes.flatMap(w => Object.values(w.files ?? {})))],
    runs: '使う人の PC の ACB のブラウザ（サイトへのログインが要る）', started: '人が始める手順だけ（start: person）',
    approval: writes.length === 0 ? '書き込みが無いので、書き込み先の承認は要りません'
      : `オーナーか管理者が書き込み先を承認。${pressed === writes.length ? '送る前に、毎回人が中身を見て押す' : pressed > 0 ? `${writes.length} つのうち ${pressed} つは、送る前に毎回人が中身を見て押す` : '人が押すかどうかは、承認の形で決まる'}`,
    proof: writes.length === 0 ? '読んだ内容はカードに出て、人が確かめます'
      : p.declaration!.afterRead.length > 0 ? '書いた後に読み直して比べます。一致しない時と読めない時は「確かめられなかった」です' : '書いた後の読み直しがありません（after_read なし）。サイトが受け付けた事までしか分かりません',
    usedBy: p.usedBy, usesLooked: all.usesLooked, usesUnread: all.usesUnread,
    sameSite: all.found.filter(o => o !== p && siteOfPart(o) === siteOfPart(p)).map(o => o.name),
    approvedInCompany: NOT_KNOWN, mayUse: NOT_KNOWN,
  }
}

const KIND: Readonly<Record<string, string>> = { code: '番号', text: '文字', number: '数', date: '日付', choice: '選ぶ' }
const itemLine = (i: PartItem) => `${i.name}「${i.label}」: ${KIND[i.kind]}${i.options ? `（${i.options.join(' / ')}）` : ''}${i.key ? '・どの1件かを決める' : ''}${i.required ? '' : '・無いこともある'}`
/** Said wherever users are listed, before "none" is believed. */
const unreadLines = (dirs: readonly string[]) => dirs.map(d => `plugin.yaml が読めないので、この業務が使っているかは分かりません: ${d}`)
const useLine = (u: PartUse) => `${u.plugin} ${u.version} の「${u.step}」`

export function partSpecLines(s: PartSpec): string[] {
  return [
    `${s.label ?? s.name}（browser_skills: [${s.name}]）`, ...(s.about ? [s.about] : []), '',
    `${s.effect === 'read' ? '読むだけ' : s.deletes ? 'サイトを変える（消す物を含む）' : 'サイトを変える'}・サイト: ${s.site}`,
    ...(s.label === null ? [`${BROWSER_SKILL_OPERATION_FILE} がまだありません。渡す物と返る物が分からないので、SKILL.md を読んで書き足します（同じ手順を新しく作りません）`] : [
      `渡す物: ${s.takes.map(itemLine).join('、') || 'なし'}`, `返る物: ${s.gives.map(itemLine).join('、') || 'なし'}`,
    ]),
    ...(s.files.length > 0 ? [`付けるファイル: ${s.files.join('、')}`] : []),
    `動く所: ${s.runs}`, `始め方: ${s.started}`, `承認: ${s.approval}`, `済んだ事の確かめ: ${s.proof}`,
    `使っている業務: ${s.usedBy.map(useLine).join('、') || (s.usesUnread.length > 0 ? '読めた業務の中にはありません' : 'ありません')}（見た場所: ${s.usesLooked}）`, ...unreadLines(s.usesUnread),
    ...(s.sameSite.length > 0 ? [`同じサイトのほかの手順: ${s.sameSite.join('、')}`] : []),
    `会社で承認されているか: ${s.approvedInCompany}`, `使う人に許可があるか: ${s.mayUse}`, '',
    '今の ACB のアプリは、渡す物・返る物の説明をまだ読みません。記録のどの欄を渡し、どの欄に残すかは、手順書（steps/）に書きます。',
  ]
}

export function partListLines(s: PartSearch): string[] {
  return [
    'ブラウザの手順（会社の Skill。手順の browser_skills に名前を書いて使う）:',
    ...(s.found.length > 0 ? s.found.map(p => `- ${p.name}「${p.operation?.label ?? '説明書がまだありません'}」 ${p.declaration ? 'サイトを変える' : '読むだけ'}・${siteOfPart(p)}・使っている業務 ${new Set(p.usedBy.map(u => u.plugin)).size}`) : ['見つかりませんでした。']),
    `見た場所: ${s.looked.map(l => `${l.dir}${l.there ? '' : '（ありません）'}`).join('、')}`,
    ...unreadLines(s.usesUnread),
    ...s.unreadable.map(u => `読めませんでした: ${u.dir}（${u.why}）`),
    s.found.length > 0 ? 'くわしくは: acb-kit connectors <手順の名前>。新しく作る前に、近い物をここで開き、どこが違って使えないのかを人に言います。' : '会社のフォルダにあるなら: acb-kit connectors --skills <会社のフォルダ>',
  ]
}

/** `connectors <name> --before <the Skill's folder as it was>`: may the businesses that use it go on as they are? */
export function partChangeLines(p: FoundPart, beforeDir: string, all: Pick<PartSearch, 'usesUnread'>): { ok: boolean; lines: string[] } {
  const was = readPart(beforeDir)
  if (was === null || typeof was === 'string') return { ok: false, lines: [`前の手順を読めません: ${beforeDir}${was ? `（${was}）` : ''}`] }
  if (!was.operation || !p.operation) return { ok: false, lines: [`比べられません。${was.operation ? '今' : '前'}の手順に ${BROWSER_SKILL_OPERATION_FILE} がありません。`] }
  const { breaks, asks } = browserSkillOperationChanges(was.operation, p.operation)
  // A write's site is its `browser.yaml`'s.
  if (was.declaration && p.declaration && was.declaration.domain !== p.declaration.domain) asks.unshift(`サイトが ${was.declaration.domain} から ${p.declaration.domain} に変わりました`)
  const users = p.usedBy.length > 0 ? p.usedBy.map(u => `- ${useLine(u)}`) : ['- 見つかりませんでした（ほかの場所の業務は --plugins で見ます）']
  return {
    ok: breaks.length === 0,
    lines: [
      ...(breaks.length > 0 ? ['使っている業務が動かなくなる変更です。前の形を残すか、別の名前の Skill にしてください:', ...breaks.map(b => `✗ ${b}`)] : []),
      ...(asks.length > 0 ? ['意味が変わっていないか、使っている業務の人に確かめてください:', ...asks.map(a => `- ${a}`)] : []),
      ...(breaks.length + asks.length === 0 ? ['渡す物と返る物は、前のまま使えます。画面のたどり方と書き込み先の変更は、ここでは比べていません。'] : []),
      '使っている業務:', ...users, ...unreadLines(all.usesUnread),
    ],
  }
}

/** The Skill's folder a given file or folder is of; a path that is not there stays itself, never the folder around it. */
export const skillDirOf = (path: string): string => (!existsSync(path) || statSync(path).isDirectory() ? path : dirname(path))
