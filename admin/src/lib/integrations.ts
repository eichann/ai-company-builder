// 「つなぎ先」 (connectors and the businesses using them, milestone 3 P8): the words the page shows and
// the table view of the mapping (読み替え表). The mapping's YAML is the stored
// form; the table edits it by parsing it (shared/core/yaml-lite, the same
// strict subset the server reads), changing one field and writing it back.
// The server decides: everything here is for the screen (`plugins.md`).

import { isYamlMap, parseYamlLite, type YamlValue } from '../../../shared/core/yaml-lite'
import { CLOSING_FIELDS, MAPPING_SECTIONS } from '../../../shared/core/plugins'
import { STOP_LOOK, type StopMeaning, type StopVariant } from '../../../shared/design-tokens/stop-meaning'
import type { FieldPolicy, ImportReport, PluginFieldPolicyView, PluginProblem } from './api'

/** Why it does not run, for people (no jargon). */
export const PROBLEM_TEXT: Record<PluginProblem, string> = {
  off: 'オフになっています',
  stopped: '運用担当者が全社で止めています',
  'not-on-shelf': '選んだ版が使えなくなりました。版を選び直してください',
  'package-changed': '中身が変わったため止めています。版を選び直してください',
  'no-key': '使う鍵が選ばれていないか、鍵が削除されました',
  'key-stopped': '選んだ鍵が止められています（「API キー」で再開できます）',
  'key-destination': '選んだ鍵は、この送り先に使えない設定です（「API キー」で送り先を確かめてください）',
  'mapping-invalid': '読み替え表に直すところがあります',
  'auto-not-acknowledged': '自動で書き戻す欄の確認がまだです（読み替え表を保存するときに確認します）',
  'connector-missing': 'つなぎ先がまだ入っていないか、使える版ではありません（つなぎ先を使い始めてください）',
  'connector-stopped': 'つなぎ先がオフか、止まっています',
  'connector-mismatch': 'つなぎ先の版が古いか、この業務が使う操作がありません（つなぎ先の版を選び直してください）',
  'no-connector': '外のサービスにはつながないため、取り込みや書き戻しはありません',
  'not-a-business': 'つなぎ先だけでは記録を扱いません（記録はつなぎ先を使う業務のほうで扱います）',
  'unique-overlap': 'オンにできませんでした。この版の「同じ物は1つだけ」の決まりに、いまの記録が重なっています（運用担当者が重なっている記録を確かめられます）',
}

/**
 * A business's problems that mean "its connector is not there for it"
 * (owner decision 2026-11-01): the business still works, only the
 * exchange with the outside service stops.
 */
export const CONNECTOR_PROBLEMS: readonly PluginProblem[] = ['connector-missing', 'connector-stopped', 'connector-mismatch', 'no-key', 'key-stopped', 'key-destination']

/**
 * What each problem means for the admin looking at the list (design-system.md 「止まっている」の色; the
 * look of each meaning is `STOP_LOOK`): the operator or a stopped key → stopped on purpose; a version,
 * a key or the mapping to fix → failed; the connector to turn on or the write-back fields to confirm →
 * the admin has something to do. A Record, so a new problem cannot be added without its meaning.
 */
export const PROBLEM_STOP: Record<PluginProblem, StopMeaning | 'off'> = {
  off: 'off',
  stopped: 'stoppedOnPurpose',
  'key-stopped': 'stoppedOnPurpose',
  'not-on-shelf': 'failed',
  'package-changed': 'failed',
  'no-key': 'failed',
  'key-destination': 'failed',
  'mapping-invalid': 'failed',
  'connector-missing': 'failed',
  'connector-mismatch': 'failed',
  'connector-stopped': 'needsAction',
  'auto-not-acknowledged': 'needsAction',
  'no-connector': 'needsAction',
  'not-a-business': 'needsAction',
  'unique-overlap': 'failed',
}

export type ProblemBadge = { label: string; variant: 'outline' | StopVariant }
export function problemBadge(problem: PluginProblem): ProblemBadge {
  const meaning = PROBLEM_STOP[problem]
  if (meaning === 'off') return { label: 'オフ', variant: 'outline' }
  return { label: STOP_LOOK[meaning].word, variant: STOP_LOOK[meaning].variant }
}

/** The text colour of a business's 「〇〇 との行き来は止まっています」 line: the warning text when the admin has to act. */
export const connectionLineTone = (problem: PluginProblem) => (PROBLEM_STOP[problem] === 'needsAction' ? 'text-warning-text' : 'text-muted-foreground')

/** What a business says while its exchange with the outside service is stopped (e.g. 「HubSpot との行き来は止まっています」). */
export const connectionStopped = (label: string) => `${label} との行き来は止まっています`

/** A connector whose service refuses its key (`PluginInstallView.keyRefused`): on its badge, and what to do. */
export const KEY_REFUSED_WORD = '鍵が断られています'
export const KEY_REFUSED_HELP = '鍵が取り消されたか、変わった可能性があります。「鍵と接続」で新しい鍵にしてください'

/** The server's own sentence, when it names what is needed in plain words (the connector a business needs). */
const serverSentence = (body: Record<string, unknown> | null) => (typeof body?.error === 'string' ? body.error : null)

/** The fixed words of 「HubSpot に聞いて確かめる」 and the import, for people. */
export const REASON_TEXT: Record<string, string> = {
  'key-rejected': '鍵が受け付けられませんでした（鍵が取り消されたか、間違っている可能性があります）',
  'not-permitted': '鍵の権限が足りませんでした（鍵を作るときの権限を確かめてください）',
  'rate-limited': '短い時間に呼び出しが多すぎました。少し待ってからもう一度お試しください',
  'server-error': '相手のサーバーでエラーが起きました。少し待ってからもう一度お試しください',
  'unreadable-answer': '相手の答えが読めませんでした',
  'account-changed': '鍵が別のアカウントのものになっています',
  'account-unreadable': '相手のアカウントを確かめられませんでした',
  'not-allowed': '権限が変わったため、途中で止めました',
  'connection-changed': 'つなぎ先が切り替わったため、途中で止めました',
  'records-off': '記録の仕組みがオフになったため、途中で止めました',
  'duplicate-not-copied': '相手の側には作られましたが、同じ物がもう ACB にあるため、ACB には写していません。2つを見比べてください',
  'unique-overlap': 'この版で増えた「同じ物は1つだけ」の決まりに、いまの記録が重なっているため、取り込んでいません',
  'practice-real-secret': '練習用の送り先には本物の鍵を送れないため、送りませんでした',
  timeout: '時間内に答えがありませんでした',
  dns: '相手のサーバーが見つかりませんでした',
  connect: '相手のサーバーにつながりませんでした',
}
export const describeReason = (reason: string | null) =>
  reason === null ? '' : REASON_TEXT[reason] ?? (reason in PROBLEM_TEXT ? PROBLEM_TEXT[reason as PluginProblem] : `うまくいきませんでした（${reason}）`)

export const IMPORT_STATUS_TEXT: Record<ImportReport['status'], string> = {
  complete: '取り込みました',
  truncated: '件数の上限で途中までになりました（読み替え表の max で増やせます）',
  stopped: '途中で止まりました',
  failed: '取り込めませんでした',
  'timed-out': '時間の上限（5分）で途中までになりました',
}

export const HISTORY_LABELS: Record<string, string> = {
  install: '使い始めた（版と鍵を選んだ）',
  change: '版または鍵を変えた',
  enable: 'オンにした',
  disable: 'オフにした（止めた）',
  mapping: '読み替え表を保存した',
  restore: '読み替え表を前の版に戻した',
  acknowledge: '自動で書き戻す欄を確認した',
  account: '相手のアカウントと結びついた',
  connection: '新しいつなぎ先として始めた',
  import: '取り込んだ',
  'read-scope': '読める人を変えた',
  audience: '見られる人を変えた',
  'enable-refused': 'オンにできなかった（「同じ物は1つだけ」の決まりに、いまの記録が重なっている）',
}

/**
 * A refusal of the 「つなぎ先」 routes in this page's words (the server's own
 * sentences name the mechanism; these do not), else null for describeError.
 */
export function integrationRefusal(code: string | undefined, body: Record<string, unknown> | null): string | null {
  const problem = typeof body?.problem === 'string' ? (body.problem as PluginProblem) : null
  switch (code) {
    case 'PLUGIN_NOT_READY':
      return `まだオンにできません：${problem && PROBLEM_TEXT[problem] ? PROBLEM_TEXT[problem] : '設定が足りません'}`
    // The connector a business's mapping needs: the server names it (「HubSpot」（0.3.0 以上）).
    case 'CONNECTOR_REQUIRED': return serverSentence(body) ?? '先に、この業務が使うつなぎ先（HubSpot など）を使い始めてください'
    case 'TYPE_OWNED_ELSEWHERE': return '同じ種類の記録を扱う業務がすでに入っているため、使い始められません'
    // 「見られる人」 (the page reads the choice again by itself).
    case 'PLUGIN_AUDIENCE_CHANGED': return 'ほかの人が、先に見られる人を変えました。いまの設定を読み直すので、確かめてから選び直してください'
    case 'PLUGIN_AUDIENCE_CONFLICT':
    case 'PLUGIN_AUDIENCE_INVALID': return serverSentence(body)
    case 'NOT_A_CONNECTOR': return 'この設定はつなぎ先（HubSpot など）のほうにあります'
    case 'NOT_A_BUSINESS': return '読み替え表や取り込みは、つなぎ先を使う業務（法人営業など）のほうにあります'
    case 'NO_CONNECTOR': return '外のサービスにはつながないため、この設定はありません'
    case 'PLUGIN_NOT_ACTIVE': return `いまは動いていません：${problem && PROBLEM_TEXT[problem] ? PROBLEM_TEXT[problem] : '設定が足りません'}`
    case 'PLUGIN_WOULD_STOP':
      if (Array.isArray(body?.dependents)) return 'この版にすると、このつなぎ先を使っている業務との行き来が止まるため、変えていません（先にその業務をオフにしてください）'
      return 'この設定にすると止まってしまうため、変えていません（先にオフにするか、読み替え表を直してください）'
    case 'NOT_INSTALLED': return '先に版と鍵を選んで保存してください'
    // Someone changed the install while this change was checked (SERVERCORE-4): nothing was written.
    case 'PLUGIN_CHANGED': return 'ほかの人がこの設定を変えたため、変えていません。ページを読み直してから、もう一度ためしてください'
    case 'READ_SCOPE_REQUIRED': return '先に「読める人」（部署かメンバー）を選んで保存してください。誰も選ばないままではオンにできず、オンの間は空にできません'
    case 'READ_SCOPE_INVALID': return 'この会社にない部署か、メンバーではない人が含まれています'
    case 'KEY_NOT_USABLE': return 'この鍵は使えません（「API キー」で登録した、このサービスの会社の鍵を選んでください）'
    case 'VERSION_NOT_ON_SHELF': return 'この版はもう使えません。版を選び直してください'
    case 'SERVICE_CHANGED': return 'この版は別のサービスにつなぐため、選べません'
    case 'RECORDS_DISABLED': return '記録の仕組みがオフのため、取り込めません（「会社の設定」で確かめてください）'
    case 'IMPORT_RUNNING': return 'いま取り込み中です。終わってからもう一度お試しください'
    case 'ACCOUNT_CHANGED': return '鍵が、これまでとは別のアカウントのものになっています。取り込みを止めました'
    case 'MAPPING_VERSION_NOT_FOUND': return 'この版の読み替え表はありません'
    case 'PLUGIN_NOT_FOUND': return 'このつなぎ先は使えません'
    default: return null
  }
}

/** How a field is written back, as the table offers it. */
export type WriteChoice = 'read' | 'prior' | 'auto'
export const WRITE_CHOICE_LABELS: Record<WriteChoice, string> = {
  read: '書き戻さない（閲覧のみ）',
  prior: '承認してから書き戻す',
  auto: '自動で書き戻す',
}

export interface MappingRow {
  object: string
  field: string
  /** The outside property. */
  from: string
  choice: WriteChoice
  /**
   * A field some of whose values close the work (the stage: won / lost). null for any other field.
   * `stagesNamed`: the mapping lists them (`closing_stages`), so the field may be automatic while a
   * move to or from one of them still asks first; without them it is never automatic.
   */
  closing: { stagesNamed: boolean } | null
  /** The package keeps an AI's write of this field for its person to press, also where it is automatic (`aiAsks`). */
  aiAsks: boolean
}

type YamlMap = { [key: string]: YamlValue }

/** The mapping's sections that are objects (everything but `people`, `policy`, `approval_by`, `closing_stages`, `unattended`). */
const objectNames = (doc: YamlMap) => Object.keys(doc).filter(k => !MAPPING_SECTIONS.includes(k) && isYamlMap(doc[k]))

function choiceOf(field: string, write: boolean, policy: YamlMap, policies: PluginFieldPolicyView[]): WriteChoice {
  if (!write) return 'read'
  const explicit = policy[field]
  const p = (typeof explicit === 'string' ? explicit : policies.find(v => v.field === field)?.policy ?? 'prior') as FieldPolicy
  return p === 'auto' ? 'auto' : p === 'off' ? 'read' : 'prior'
}

/**
 * The table view of a mapping text, or the YAML error (line and sentence).
 * `policies`: the server's effective policies of the mapping in force (for
 * fields whose policy the text leaves to the package's defaults).
 */
export function mappingRows(text: string, policies: PluginFieldPolicyView[]): { ok: true; rows: MappingRow[] } | { ok: false; error: string } {
  const parsed = parseYamlLite(text)
  if (!parsed.ok) return { ok: false, error: `${parsed.line} 行目: ${parsed.error}` }
  if (!isYamlMap(parsed.value)) return { ok: false, error: '読み替え表の形ではありません' }
  const doc = parsed.value
  const policy = isYamlMap(doc.policy) ? doc.policy : {}
  const stagesNamed = Array.isArray(doc.closing_stages) && doc.closing_stages.length > 0
  const rows: MappingRow[] = []
  for (const object of objectNames(doc)) {
    const fields = (doc[object] as YamlMap).fields
    if (!isYamlMap(fields)) continue
    for (const [field, rule] of Object.entries(fields)) {
      if (!isYamlMap(rule)) continue
      rows.push({
        object, field, from: typeof rule.from === 'string' ? rule.from : '',
        choice: choiceOf(field, rule.write === true, policy, policies),
        closing: CLOSING_FIELDS.includes(field) ? { stagesNamed } : null,
        aiAsks: policies.some(v => v.object === object && v.field === field && v.aiAsks === true),
      })
    }
  }
  return { ok: true, rows }
}

/**
 * The mapping text with one field changed (outside property and/or how it is
 * written back). Writing back always states the policy explicitly, so what
 * the table shows is what is saved. Comments in the text are not kept.
 */
export function changeMappingField(text: string, object: string, field: string, change: { from?: string; choice?: WriteChoice }): string {
  const parsed = parseYamlLite(text)
  if (!parsed.ok || !isYamlMap(parsed.value)) return text
  const doc = structuredClone(parsed.value) as YamlMap
  const section = doc[object]
  const fields = isYamlMap(section) ? section.fields : undefined
  const rule = isYamlMap(fields) ? fields[field] : undefined
  if (!isYamlMap(rule)) return text
  if (change.from !== undefined) rule.from = change.from
  if (change.choice !== undefined) {
    rule.write = change.choice !== 'read'
    const policy: YamlMap = isYamlMap(doc.policy) ? doc.policy : {}
    if (change.choice === 'read') delete policy[field]
    else policy[field] = change.choice
    if (Object.keys(policy).length > 0) doc.policy = policy
    else delete doc.policy
  }
  return mappingToYaml(doc)
}

// ── Writing YAML the server's strict reader takes back as the same value ──

const PLAIN_RE = /^[\p{L}_][\p{L}\p{N}_.\-/]*$/u
const RESERVED = new Set(['true', 'false', 'null', '~', 'yes', 'no', 'on', 'off'])

function scalar(v: YamlValue): string {
  if (v === null) return 'null'
  if (typeof v === 'boolean' || typeof v === 'number') return String(v)
  if (typeof v === 'string') return PLAIN_RE.test(v) && !RESERVED.has(v.toLowerCase()) ? v : JSON.stringify(v)
  return JSON.stringify(v)
}
const key = (k: string) => scalar(k)

function flow(v: YamlValue): string {
  if (Array.isArray(v)) return `[${v.map(flow).join(', ')}]`
  if (isYamlMap(v)) {
    const entries = Object.entries(v)
    return entries.length === 0 ? '{}' : `{ ${entries.map(([k, x]) => `${key(k)}: ${flow(x)}`).join(', ')} }`
  }
  return scalar(v)
}

/** Two levels in block form (object → fields / import / links, people → table), the rest on one line. */
function block(v: YamlMap, indent: number, depth: number): string[] {
  const pad = ' '.repeat(indent)
  const lines: string[] = []
  for (const [k, x] of Object.entries(v)) {
    if (isYamlMap(x) && Object.keys(x).length > 0 && depth < 2) {
      lines.push(`${pad}${key(k)}:`)
      lines.push(...block(x, indent + 2, depth + 1))
    } else {
      lines.push(`${pad}${key(k)}: ${flow(x)}`)
    }
  }
  return lines
}

/** A mapping value as YAML: sections in block form, each field's rule on one line. */
export function mappingToYaml(doc: YamlMap): string {
  return `${block(doc, 0, 0).join('\n')}\n`
}

/**
 * What an AI run with nobody there may write outside (the mapping's `unattended`, design 「確かめて1回押す」 §6):
 * `prepare` (the default: it prepares, a person's one press writes) or `auto-fields` (the automatic fields are written
 * by it too), or `listed` (only the fields the mapping lists; written as text). Read as written; the server decides with the same section (shared/core/plugin-mapping.ts).
 */
export type UnattendedChoice = 'prepare' | 'auto-fields'
export const UNATTENDED_LABELS: Record<UnattendedChoice, string> = {
  prepare: '準備までにする（人が確かめて1回押すと書き戻します）',
  'auto-fields': '「自動で書き戻す」の欄は、人がいなくても書き戻す',
}

export function unattendedOf(text: string): UnattendedChoice | { listed: string[] } {
  const parsed = parseYamlLite(text)
  const said = parsed.ok && isYamlMap(parsed.value) ? parsed.value.unattended : undefined
  if (Array.isArray(said)) return { listed: said.map(String) }
  return said === 'auto_fields' ? 'auto-fields' : 'prepare'
}

/** The mapping text with the unattended choice set (the default, `prepare`, is left unwritten). Comments are not kept. */
export function changeUnattended(text: string, choice: UnattendedChoice): string {
  const parsed = parseYamlLite(text)
  if (!parsed.ok || !isYamlMap(parsed.value)) return text
  const doc = structuredClone(parsed.value) as YamlMap
  if (choice === 'auto-fields') doc.unattended = 'auto_fields'
  else delete doc.unattended
  return mappingToYaml(doc)
}

/** A row whose 「自動で書き戻す」 is not offered: a closing field (stage) while the mapping names no closing stages. */
export const autoUnavailable = (r: Pick<MappingRow, 'closing'>) => r.closing !== null && !r.closing.stagesNamed

/** The line under a closing field's choice (the stage), or null. */
export function closingNote(r: Pick<MappingRow, 'closing'>): string | null {
  if (!r.closing) return null
  return r.closing.stagesNamed
    ? '自動にしても、受注・失注にする（そこから戻す）ときは承認が要ります'
    : '受注・失注になる段階（closing_stages）を書くまで、自動にはできません'
}

/** 「5m」→「5分」 (a declared `every` in plain words; anything else as written). */
export function everyWords(every: string): string {
  const m = /^(\d+)\s*([smhd])$/.exec(every.trim())
  return m ? `${m[1]}${{ s: '秒', m: '分', h: '時間', d: '日' }[m[2] as 's' | 'm' | 'h' | 'd']}` : every
}
