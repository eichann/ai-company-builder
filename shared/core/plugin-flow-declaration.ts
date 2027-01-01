/**
 * A contract-2 business plugin's flow part of `plugin.yaml` (plan C1, design
 * 節目5 §2-5 / §4): `roles`, `settings` (`plugin-settings.ts`), `steps`, `ui`
 * and `upgrade`. The syntax of stages
 * 4a and 4b is fixed here once; later items add behaviour, not keys.
 *
 * ```yaml
 * contract: 2
 * types: [program_plan]
 * roles:
 *   plan_approver: { label: 企画の承認者 }
 * settings:
 *   plans_per_day: { label: 1日の企画案の数, kind: number, default: 4, min: 1, max: 10 }
 * steps:
 *   make_plans:
 *     label: 今日の企画案を作る
 *     for: { type: program_plan, state: drafting }
 *     start: ai_turn                  # or person: opens a consultation with the procedure
 *     procedure: { default: steps/make-plans.md, overridable: true }
 *     tools: [records, web_research]
 *     connector_roles: [calendar.read]
 * ui:
 *   bridge: 1
 *   tab: { label: 番組, icon: FilmSlate, entry: ui/index.html }
 *   peek: { implements: work, state_group: mine }
 *   record_sections:
 *     - { type: program_plan, label: 構成, entry: ui/plan.html }
 *   file_actions:                     # the file list's right-click menu (stage 4b A6)
 *     - { label: 企画の資料にする, entry: ui/attach.html, kinds: [markdown, pdf] }
 * upgrade:
 *   from: 0.1.0
 *   at: [{ type: program_plan, state: drafting }]
 * ```
 *
 * Steps always run on the member's PC: there is no key that places one on the
 * server, and the keys someone might reach for (`runs_on`, `server`, `cron`…)
 * are refused with that reason. A step starts by a record's state (`for`) or,
 * `start: ai_turn` only, by a time of day (`when`, with `missed`; design memo
 * 「きっかけで動く手順」 — the events are added there as kinds of `when`). No scripts in 4a (§5-11), no conditions or
 * expressions (owner rule §8-1). What depends on the types (a step's type and
 * state, a section's type, the files named) is checked with the package
 * (`plugin-package.ts`).
 */
import { STEP_FILE_RE } from './plugin-package-paths'
import { isWhoSubjectType, type WhoSubject, type WhoSubjectType } from './who-subjects'
import { BROWSER_RESULTS, BROWSER_RESULT_LABELS } from './browser-result'
import { isValidSkillName } from './names'
import {
  PLUGIN_STEP_STARTS, PLUGIN_VERSION_RE, ROLE_WHO_PREFIX, STEP_MOVING_RESULTS,
  type FlowPart, type PluginRoleDeclaration, type PluginStatePoint, type PluginStep, type PluginStepOnResult, type PluginStepOpening, type PluginStepSend, type PluginStepStart, type PluginUi, type PluginUpgrade,
} from './plugin-declaration'
import { isStr, strList, unknownKeys } from './plugin-declaration-rules'
import { PLUGIN_FILE_KINDS } from './plugin-file-kinds'
import { parseCompute } from './plugin-compute-declaration'
import { parsePrograms } from './plugin-program-declaration'
import { parseSheets } from './plugin-sheets-declaration'
import { parseDocuments } from './plugin-documents-declaration'
import { parseHands } from './plugin-hands-declaration'
import { parseSettings } from './plugin-settings'
import { interfaceNameProblem, isInterfaceName, ONTOLOGY_NAME_RE } from './record-types'
import { MAX_STEP_SITE_READS, readStepSiteReads, type StepSiteRead } from './step-site-reads'
import { parseTimeTrigger, STEP_EVENT_MISSED_DEFAULT, STEP_TIME_MISSED_DEFAULT, type JobMissed, type PluginStepWhen } from './triggers'
import { isYamlMap, type YamlValue } from './yaml-lite'

/** Top-level keys only a contract-2 business plugin may write. */
export const FLOW_KEYS: readonly string[] = ['roles', 'settings', 'steps', 'ui', 'upgrade', 'hands', 'compute', 'programs', 'sheets', 'documents']

/**
 * What a step may be given (design 節目5 §4-2, 統合版 §5-4: the step's ACB
 * tools only; the web and file writes only when declared). A fixed list; a
 * name not on it makes the package unusable.
 * - `records`: the typed record tools (query, get, act) — through the server's checks
 * - `plugin_operations`: this business plugin's declared connector operations
 * - `approvals`: ask for an approval (never approve)
 * - `outbound_draft`: put a draft to send outside (never send)
 * - `web_research`: search and read the web
 * - `files_read` / `files_write`: the company folder, within the member's rights
 */
export const PLUGIN_STEP_TOOLS: readonly string[] = [
  'records', 'plugin_operations', 'approvals', 'outbound_draft', 'web_research', 'files_read', 'files_write',
]

/** Bridge versions this build knows (design 節目5 §2-4; 2–4: shared/types/plugin-bridge.ts `PLUGIN_BRIDGE_V2_OPS` … `_V4_OPS`). */
export const PLUGIN_BRIDGE_VERSIONS: readonly number[] = [1, 2, 3, 4]

/** What the core's peek can list (design 節目5 §2-1 ②): the member's turn, what they wait on, the AI's turn. */
export const PLUGIN_PEEK_STATE_GROUPS: readonly string[] = ['mine', 'waiting', 'ai_turn']

/** At most this many right-click items per plugin (the menu is the core's and stays short). */
export const MAX_PLUGIN_FILE_ACTIONS = 3

/** `steps/<file>.md`: one level, plain names. */
export { STEP_FILE_RE }
/** `ui/…/<file>.html` as a frame's entry: plain segments, at most three folders deep. */
export const UI_ENTRY_RE = /^ui\/(?:[A-Za-z0-9][A-Za-z0-9_-]{0,63}\/){0,3}[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.html$/
/** Connector role names (`mail.send`, `calendar.read`); the list itself is the core's. */
export const CONNECTOR_ROLE_NAME_RE = /^[a-z][a-z0-9_]{0,39}(?:\.[a-z][a-z0-9_]{0,39})?$/
/** An icon name of the app's icon set (`FilmSlate`): letters and digits only, drawn by the core. */
const ICON_RE = /^[A-Z][A-Za-z0-9]{0,39}$/

const ON_PC = '手順は必ずメンバーの PC で動きます。サーバーで動かす指定はありません'
const BY_WHEN = '時刻のきっかけは when に書きます（例：when: { every: day, at: "08:00" }）。条件は書けません'
/** Keys refused inside a step, with why (the general list in `plugin-declaration-rules.ts` applies too). */
const NOT_IN_STEP: Record<string, string> = {
  scripts: 'スクリプトはまだ使えません（隔離して動かす道具ができてから足します）',
  script: 'スクリプトはまだ使えません（隔離して動かす道具ができてから足します）',
  runs_on: ON_PC, run_on: ON_PC, runtime: ON_PC, server: ON_PC, where: ON_PC, location: ON_PC, on_server: ON_PC,
  schedule: BY_WHEN, cron: BY_WHEN, trigger: BY_WHEN, every: BY_WHEN, at: BY_WHEN,
  model: 'AI の種類は会社とメンバーの設定で決まります',
  instructions: '手順書は procedure の default に書きます',
  skill: '手順書を会社の Skill に置き換えるかどうかは会社の設定です。宣言には procedure の overridable だけを書きます（使うブラウザの手順は browser_skills に書きます）',
}

/** An action as a step names it: `<type>.<action>`. */
const STEP_ACTION_RE = /^[a-z][a-z0-9_]{0,39}\.[a-z][a-z0-9_]{0,39}$/

function parseStatePoint(where: string, v: YamlValue | undefined, err: (m: string) => void): PluginStatePoint | null {
  if (!isYamlMap(v)) { err(`${where}は { type: 型, state: 状態 } の形で書いてください`); return null }
  unknownKeys(`${where}: `, v, ['type', 'state'], err)
  if (typeof v.type !== 'string' || !ONTOLOGY_NAME_RE.test(v.type)) { err(`${where}の type は型の名前です`); return null }
  if (typeof v.state !== 'string' || !ONTOLOGY_NAME_RE.test(v.state)) { err(`${where}の state は状態の名前です`); return null }
  return { type: v.type, state: v.state }
}

/** Never opened under this name (it sounds like any mail of theirs): what there is, is the answer to one's own mail. */
const WHEN_NAMES_REFUSED: Record<string, string> = { mail_from_counterpart: 'mail_reply（担当者が ACB から送ったメールへの返信）' }
/** What each time code of `parseTimeTrigger` means to the FDE writing `when`. */
const WHEN_TIME_PROBLEMS: Record<string, string> = {
  'trigger.at.BAD': 'at は 5 分きざみの "時:分" です（例："08:00"）',
  'trigger.businessDaysOnly.BAD': 'business_days_only は true か false です',
  'trigger.weekday.BAD': 'weekday は mon / tue / wed / thu / fri / sat / sun です',
  'trigger.businessDaysBefore.BAD': 'business_days_before は 0〜5 の整数です',
  'trigger.day.BAD': 'day は 1〜28 の整数か last です',
  'trigger.ifHoliday.BAD': 'if_holiday は as_is / before / after です',
}

/**
 * `when:` of a step (design memo 「きっかけで動く手順」 §1): a time of day in the company's time, in the words of a scheduled
 * job (`JobTimeTrigger`, read by its own parser): `{ every: day, at: "08:00", business_days_only: true }`,
 * `{ every: week, weekday: mon, at, business_days_before: 1 }`, `{ every: month, day: 1 | last, at, if_holiday: before }`.
 * The optional words default to false / 0 / as_is. Since 2c also `{ minutes_read: { about: deal } }`: a meeting's minutes
 * first read, about the one open record of `about` (one of the plugin's own `types`) the meeting is linked to. And
 * `{ outside: { event, about, match } }`: an event of the plugin's connector, about the one open record of `about` whose
 * field `match` holds the event's value of the same name. And `{ all_settled: { of, by, about, state } }`: every record of
 * `of` that points at one of `about` by its field `by` is over, while that one is in `state`. And
 * `{ mail_reply: { about, personal_info: not_used } }`: an answer to a mail the assignee of one of `about` sent from ACB about it.
 */
function parseWhen(where: string, v: YamlValue | undefined, types: readonly string[], err: (m: string) => void): PluginStepWhen | null {
  if (!isYamlMap(v)) { err(`${where}の when は { every: day, at: "08:00" } の形で書いてください`); return null }
  for (const [k, instead] of Object.entries(WHEN_NAMES_REFUSED)) {
    if (Object.prototype.hasOwnProperty.call(v, k)) { err(`${where}の when「${k}」: このきっかけは使えません。使えるのは ${instead} です`); return null }
  }
  if (Object.prototype.hasOwnProperty.call(v, 'mail_reply')) {
    let unknown = false
    unknownKeys(`${where}の when: `, v, ['mail_reply'], m => { unknown = true; err(m) })
    const e = v.mail_reply
    if (unknown || !isYamlMap(e)) { if (!unknown) err(`${where}の when は { mail_reply: { about: 型, personal_info: not_used } } の形で書いてください`); return null }
    unknownKeys(`${where}の when の mail_reply: `, e, ['about', 'personal_info'], err)
    if (typeof e.about !== 'string' || !types.includes(e.about)) err(`${where}の when の mail_reply の about は、このプラグインの型（types）の1つです。その記録から送ったメールへの返信で始まります`)
    if (e.personal_info !== 'not_used') err(`${where}の when の mail_reply には personal_info: not_used（この業務では、返信の中の個人情報を使わない）を書いてください。個人情報を扱う業務では、このきっかけは使えません`)
    return typeof e.about === 'string' && e.personal_info === 'not_used' ? { kind: 'mail_reply', about: e.about, personalInfo: 'not_used' } : null
  }
  if (Object.prototype.hasOwnProperty.call(v, 'minutes_read')) {
    let unknown = false
    unknownKeys(`${where}の when: `, v, ['minutes_read'], m => { unknown = true; err(m) })
    const e = v.minutes_read
    if (unknown || !isYamlMap(e)) { if (!unknown) err(`${where}の when は { minutes_read: { about: 型 } } の形で書いてください`); return null }
    unknownKeys(`${where}の when の minutes_read: `, e, ['about'], err)
    if (typeof e.about !== 'string' || !types.includes(e.about)) {
      err(`${where}の when の minutes_read の about は、このプラグインの型（types）の1つです。議事録がどの記録のことかを、その型で探します`)
      return null
    }
    return { kind: 'event', event: 'minutes_read', about: e.about }
  }
  if (Object.prototype.hasOwnProperty.call(v, 'outside')) {
    let unknown = false
    unknownKeys(`${where}の when: `, v, ['outside'], m => { unknown = true; err(m) })
    const e = v.outside
    if (unknown || !isYamlMap(e)) { if (!unknown) err(`${where}の when は { outside: { event: つなぎ先の知らせ, about: 型, match: 番号の欄 } } の形で書いてください`); return null }
    unknownKeys(`${where}の when の outside: `, e, ['event', 'about', 'match'], err)
    const { event, about, match } = e
    if (typeof event !== 'string' || !ONTOLOGY_NAME_RE.test(event)) err(`${where}の when の outside の event は、つなぎ先の知らせの名前です`)
    if (typeof about !== 'string' || !types.includes(about)) err(`${where}の when の outside の about は、このプラグインの型（types）の1つです。合図がどの記録のことかを、その型で探します`)
    if (typeof match !== 'string' || !ONTOLOGY_NAME_RE.test(match)) err(`${where}の when の outside の match は、相手の番号を入れておく欄の名前です。合図にある同じ名前の番号と突き合わせます`)
    return typeof event === 'string' && typeof about === 'string' && typeof match === 'string' ? { kind: 'outside', event, about, match } : null
  }
  if (Object.prototype.hasOwnProperty.call(v, 'all_settled')) {
    let unknown = false
    unknownKeys(`${where}の when: `, v, ['all_settled'], m => { unknown = true; err(m) })
    const e = v.all_settled
    if (unknown || !isYamlMap(e)) { if (!unknown) err(`${where}の when は { all_settled: { of: 数える記録の型, by: 親を指す欄, about: 親の型, state: 待っている状態 } } の形で書いてください`); return null }
    unknownKeys(`${where}の when の all_settled: `, e, ['of', 'by', 'about', 'state'], err)
    const { of, by, about, state } = e
    if (typeof of !== 'string' || !types.includes(of)) err(`${where}の when の all_settled の of（数える記録の型）は、このプラグインの型（types）の1つです`)
    if (typeof by !== 'string' || !ONTOLOGY_NAME_RE.test(by)) err(`${where}の when の all_settled の by は、数える記録が親を指す欄の名前です`)
    if (typeof about !== 'string' || !types.includes(about)) err(`${where}の when の all_settled の about（親の型）は、このプラグインの型（types）の1つです`)
    if (typeof state !== 'string' || !ONTOLOGY_NAME_RE.test(state)) err(`${where}の when の all_settled の state は、親がそろうのを待っている状態の名前です`)
    return typeof of === 'string' && typeof by === 'string' && typeof about === 'string' && typeof state === 'string' ? { kind: 'all_settled', of, by, about, state } : null
  }
  const keys: Record<string, readonly string[]> = {
    day: ['every', 'at', 'business_days_only'], week: ['every', 'weekday', 'at', 'business_days_before'], month: ['every', 'day', 'at', 'if_holiday'],
  }
  const every = v.every
  if (typeof every !== 'string' || !Object.prototype.hasOwnProperty.call(keys, every)) {
    err(`${where}の when の every は day / week / month です（毎日／毎週／毎月）`)
    return null
  }
  let unknown = false
  unknownKeys(`${where}の when: `, v, keys[every], m => { unknown = true; err(m) })
  if (unknown) return null
  const shape: Record<string, unknown> = every === 'day'
    ? { every, at: v.at, businessDaysOnly: v.business_days_only ?? false }
    : every === 'week'
      ? { every, weekday: v.weekday, at: v.at, businessDaysBefore: v.business_days_before ?? 0 }
      : { every, day: v.day, at: v.at, ifHoliday: v.if_holiday ?? 'as_is' }
  const problems: string[] = []
  const time = parseTimeTrigger(shape, problems)
  for (const p of problems) err(`${where}の when の${WHEN_TIME_PROBLEMS[p] ?? '書き方が違います'}`)
  return time ? { kind: 'time', time } : null
}

const DURATION_RE = /^([1-9][0-9]{0,4})(m|h|d)$/
const MISSED_MIN_MINUTES = 5
const MISSED_MAX_MINUTES = 7 * 24 * 60

/**
 * `missed:` of a `when` step (design §4): absent — the latest missed occurrence runs within two hours
 * (`STEP_TIME_MISSED_DEFAULT`); `skip` — a missed one never runs; `{ expires_after: 6h }` — the latest runs within that
 * (5 分〜7 日, written `90m`, `6h`, `2d`).
 */
function parseMissedWords(where: string, v: YamlValue | undefined, err: (m: string) => void, event = false): JobMissed | null {
  if (v === undefined) return { ...(event ? STEP_EVENT_MISSED_DEFAULT : STEP_TIME_MISSED_DEFAULT) }
  if (v === 'skip') return { policy: 'skip', expiresAfterMinutes: STEP_TIME_MISSED_DEFAULT.expiresAfterMinutes }
  const bad = () => { err(`${where}の missed は skip か { expires_after: 6h } の形です（5m〜7d）`); return null }
  if (!isYamlMap(v)) return bad()
  unknownKeys(`${where}の missed: `, v, ['expires_after'], err)
  const m = typeof v.expires_after === 'string' ? DURATION_RE.exec(v.expires_after) : null
  if (!m) return bad()
  const minutes = Number(m[1]) * (m[2] === 'd' ? 24 * 60 : m[2] === 'h' ? 60 : 1)
  if (minutes < MISSED_MIN_MINUTES || minutes > MISSED_MAX_MINUTES) return bad()
  return { policy: 'latest_only', expiresAfterMinutes: minutes }
}

/** What a step started by `when` may not be given: no person is there and its run takes no key (design §6, D3). */
const WHEN_STEP_TOOLS_REFUSED: Record<string, string> = {
  web_research: '人がいない回は外へ調べに出ません',
  plugin_operations: '人がいない回はつなぎ先の操作をしません（鍵を使いません）',
  // The PC's run of a timed step is given no file tool (a schema-7 job's grant has no tools: client/shared/ai-turn-steps/job.ts `jobToolAccess`): declared, it would pass
  // the check and then silently do nothing.
  files_read: '人がいない回は会社のフォルダを読みません。記録から読みます',
  files_write: '人がいない回はファイルを保存しません。記録に残します',
}

/** Most browser procedures one step may name (a step is one piece of work; more is a sign it is several). */
export const MAX_STEP_BROWSER_SKILLS = 5

/**
 * A step's `browser_skills` (design memo 「自動化の使い心地を作り直す」 §4-2, step 13): the company Skills with a browser
 * declaration (`browser.yaml`) the step uses, by name. The Skill's own declaration says the site and what may be written:
 * this names it only, so the site is never said twice. A name, never a path: the plugin is the company's, and a department's
 * folder name has no place in it (two Skills of one name are refused where they are resolved, and the company renames one).
 * Only on a step a person starts: a run with no person there does not drive the browser yet, so naming one there would
 * pass the check and then do nothing.
 *
 * What it is, so far: the step's list of what it depends on, read where readiness is said (`acb-kit go-live` now; the
 * server's readiness later). It grants nothing: it neither loads the Skill into the step's consultation nor widens any
 * tool, and a person's step run by itself (`autoStart`) keeps its automatic ceiling.
 */
function parseBrowserSkills(where: string, v: YamlValue | undefined, byPerson: boolean, err: (m: string) => void): string[] | undefined {
  if (v === undefined) return undefined
  const list = strList(v)
  if (!list || list.length === 0 || !list.every(isValidSkillName)) { err(`${where}の browser_skills は、ブラウザの手順（会社の Skill）の名前の並びです（例：[ringi-apply]）。使わないときは書きません`); return undefined }
  if (new Set(list).size !== list.length) err(`${where}の browser_skills に同じ Skill が2回書かれています`)
  if (list.length > MAX_STEP_BROWSER_SKILLS) err(`${where}の browser_skills は ${MAX_STEP_BROWSER_SKILLS} つまでです`)
  if (!byPerson) err(`${where}の browser_skills は、start: person の手順だけに書けます（人がいない回はブラウザを動かしません。申請の中身を作る手順と、人が始めて申請する手順に分けてください）`)
  return list
}

/** A step's `many_sends` (`PluginStepCommon.manySends`): only where the step sends at all. */
function parseManySends(where: string, v: YamlValue | undefined, browserSkills: readonly string[] | undefined, err: (m: string) => void): true | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'boolean') { err(`${where}の many_sends は true か false です`); return undefined }
  if (!browserSkills) err(`${where}の many_sends は、browser_skills がある手順に書けます`)
  return v || undefined
}

/**
 * A step's `site_reads` (step-site-reads.ts): what a run started by a time or a meeting's minutes may read on a site. Only
 * there: a person's step names `browser_skills`, a record's own turn and one started from outside read no site yet.
 */
function parseSiteReads(where: string, v: YamlValue | undefined, timed: boolean, tools: readonly string[], types: readonly string[], err: (m: string) => void): StepSiteRead[] | undefined {
  if (v === undefined) return undefined
  if (!timed) { err(`${where}の site_reads は、時刻か議事録で始まる手順（when）だけに書けます。人が始める手順では browser_skills を使います`); return undefined }
  const reads = readStepSiteReads(v)
  if (!reads) { err(`${where}の site_reads は、サイトを読む会社の Skill と、読む相手の記録の並びです（例：- { skill: delivery-check, site: supplier.example.com, record: order, takes: { code: order_no } }）。takes には、サイトに渡す項目を全部（Skill の項目: 記録の欄）、gives には、返る項目のうち欄の名前が違う物だけを書きます。同じ Skill と型の組は1回、${MAX_STEP_SITE_READS} つまで`); return undefined }
  for (const r of reads) if (!types.includes(r.record)) err(`${where}の site_reads の record「${r.record}」という型は、この業務プラグインにありません`)
  if (!tools.includes('records')) err(`${where}の site_reads を書くときは、tools に records も書いてください（読んだ値は記録に残します）`)
  return reads
}

/** Most slots one step's `sends:` may have (a press sends a handful; more is a sign it is several pieces of work). */
export const MAX_STEP_SENDS = 10

/**
 * A step's `sends:` (design 「確かめて1回押す」 C): its slots in the order they are sent. A slot name once; at most one
 * slot per kind (and operation), so each thing the run made fills one slot without a guess; `rests_on` names earlier
 * slots only. The tools that make each kind must be the step's (`outbound_draft`, `approvals`). That an operation is
 * the plugin's and writes is checked with the operations (`stepSendsProblems`).
 */
function parseSends(where: string, v: YamlValue | undefined, tools: readonly string[], err: (m: string) => void): PluginStepSend[] | undefined {
  if (v === undefined) return undefined
  const shape = `${where}の sends は、送る順の並びです（例：- { slot: thanks, kind: mail } - { slot: amount, kind: operation, operation: update_deal }）`
  if (!Array.isArray(v) || v.length === 0) { err(shape); return undefined }
  if (v.length > MAX_STEP_SENDS) err(`${where}の sends は ${MAX_STEP_SENDS} 個までです`)
  const out: PluginStepSend[] = []
  const kinds = new Set<string>()
  for (const item of v) {
    if (!isYamlMap(item)) { err(shape); return undefined }
    unknownKeys(`${where}の sends: `, item, ['slot', 'kind', 'operation', 'rests_on', 'optional'], err)
    const slot = item.slot
    if (typeof slot !== 'string' || !ONTOLOGY_NAME_RE.test(slot)) { err(`${where}の sends の slot は英小文字・数字・_ の名前です`); return undefined }
    if (out.some(s => s.slot === slot)) err(`${where}の sends に slot「${slot}」が2回あります`)
    const optional = item.optional ?? false
    if (typeof optional !== 'boolean') err(`${where}の sends の「${slot}」の optional は true か false です`)
    let restsOn: string[] | undefined
    if (item.rests_on !== undefined) {
      const list = strList(item.rests_on)
      if (!list) { err(`${where}の sends の「${slot}」の rests_on は、前にある slot の並びです`); return undefined }
      for (const r of list) if (!out.some(s => s.slot === r)) err(`${where}の sends の「${slot}」の rests_on「${r}」は、この slot より前にありません`)
      restsOn = list
    }
    const base = { slot, optional: optional === true, ...(restsOn ? { restsOn } : {}) }
    if (item.kind === 'mail') {
      if (item.operation !== undefined) err(`${where}の sends の「${slot}」: mail に operation は書きません`)
      if (!tools.includes('outbound_draft')) err(`${where}の sends の「${slot}」: メールを準備するには tools に outbound_draft を書いてください`)
      if (kinds.has('mail')) err(`${where}の sends に mail は1つまでです`)
      kinds.add('mail')
      out.push({ ...base, kind: 'mail' })
    } else if (item.kind === 'operation') {
      const op = item.operation
      if (typeof op !== 'string' || !ONTOLOGY_NAME_RE.test(op)) { err(`${where}の sends の「${slot}」の operation は、このプラグインの操作の名前です`); return undefined }
      if (!tools.includes('approvals')) err(`${where}の sends の「${slot}」: 外の操作を準備するには tools に approvals を書いてください（人が押すまで承認のお願いとして待ちます）`)
      if (kinds.has(`operation:${op}`)) err(`${where}の sends に operation「${op}」は1つまでです`)
      kinds.add(`operation:${op}`)
      out.push({ ...base, kind: 'operation', operation: op })
    } else {
      err(`${where}の sends の「${slot}」の kind は mail か operation です`)
      return undefined
    }
  }
  return out
}

/**
 * Each step's `sends:` names an operation the plugin uses (a business plugin's `operations` under its connector; their
 * kind is the connector's). One whose kind is known here and only reads is refused; a read the connector declares is
 * never asked for approval, so its slot could not be filled and the set would never be ready.
 */
export function stepSendsProblems(steps: Record<string, PluginStep>, operations: Record<string, object>): string[] {
  const out: string[] = []
  for (const [name, step] of Object.entries(steps)) {
    for (const s of step.sends ?? []) {
      if (s.kind !== 'operation') continue
      const op = Object.prototype.hasOwnProperty.call(operations, s.operation) ? operations[s.operation] : undefined
      if (!op) out.push(`手順「${name}」の sends の「${s.slot}」: 操作「${s.operation}」はこのプラグインにありません`)
      else if ((op as { kind?: unknown }).kind === 'read') out.push(`手順「${name}」の sends の「${s.slot}」: 操作「${s.operation}」は読むだけなので送れません`)
    }
  }
  return out
}

function parseRoles(v: YamlValue | undefined, err: (m: string) => void): Record<string, PluginRoleDeclaration> {
  const roles: Record<string, PluginRoleDeclaration> = {}
  if (v === undefined) return roles
  if (!isYamlMap(v)) { err('roles は「役割の名前: { label: … }」の形で書いてください'); return roles }
  for (const [name, r] of Object.entries(v)) {
    const where = `役割「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`役割の名前「${name}」は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(r)) { err(`${where}は { label: … } の形で書いてください`); continue }
    unknownKeys(`${where}: `, r, ['label', 'description'], err)
    if (!isStr(r.label)) err(`${where}の label（画面に出す名前）を書いてください`)
    if (r.description !== undefined && typeof r.description !== 'string') err(`${where}の description は文字で書いてください`)
    roles[name] = { label: typeof r.label === 'string' ? r.label : '', description: typeof r.description === 'string' ? r.description : null }
  }
  if (Object.keys(roles).length > 50) err('roles は50個までです')
  return roles
}

/** The "who" subjects `runs_as` may name in this version: a role of this plugin, or one person (a company's own plugin). */
const RUNS_AS_TYPES: readonly WhoSubjectType[] = ['role', 'user']
export const MAX_RUNS_AS = 10

/**
 * A step's `runs_as` (design memo 12-23 PR 11): who runs or uses the step, in the "who" vocabulary (shared/core/who-subjects.ts)
 * — `[{ type: role, id: <a role of roles> }]` or `{ type: user, id: <member id> }`. A hint the FDE / AI writes while building:
 * the admin's choice starts from the people it names, never a grant. Anything else is refused (never read as "nobody").
 */
function parseRunsAs(where: string, v: YamlValue | undefined, roles: Record<string, PluginRoleDeclaration>, err: (m: string) => void): WhoSubject[] | undefined {
  if (v === undefined) return undefined
  const shape = `${where}の runs_as は、この手順を動かす・使う人の並びです（例：[{ type: role, id: 役割の名前 }]。役割は roles に書いたもの、人は { type: user, id: … }）`
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_RUNS_AS) { err(shape); return undefined }
  const out: WhoSubject[] = []
  for (const item of v) {
    if (!isYamlMap(item) || Object.keys(item).some(k => k !== 'type' && k !== 'id') || typeof item.id !== 'string' || item.id.length === 0
      || !isWhoSubjectType(item.type) || !RUNS_AS_TYPES.includes(item.type)) { err(shape); return undefined }
    if (item.type === 'role' && !Object.prototype.hasOwnProperty.call(roles, item.id)) { err(`${where}の runs_as の役割「${item.id}」が roles にありません`); return undefined }
    if (out.some(s => s.type === item.type && s.id === item.id)) { err(`${where}の runs_as に同じものが2回書かれています`); return undefined }
    out.push({ type: item.type, id: item.id })
  }
  return out
}

/** `opens_on` of a step (`PluginStepOpening`); what it needs of the type is checked with the whole package (`plugin-package.ts`). */
function parseOpensOn(where: string, v: YamlValue | undefined, allowed: boolean, err: (m: string) => void): PluginStepOpening | undefined {
  if (v === undefined) return undefined
  if (!allowed) { err(`${where}の opens_on は、for と start: ai_turn の手順だけに書けます`); return undefined }
  const e = isYamlMap(v) && Object.keys(v).length === 1 ? v.minutes_read : undefined
  if (!isYamlMap(e) || Object.keys(e).length !== 1 || typeof e.field !== 'string' || !ONTOLOGY_NAME_RE.test(e.field)) {
    err(`${where}の opens_on は { minutes_read: { field: 会議を入れる欄 } } の形で書いてください（つながり先の無い会議の議事録が読まれた時に、この手順の記録を1件作ります）`)
    return undefined
  }
  return { event: 'minutes_read', field: e.field }
}

/** `on_sent` of a step (`PluginStepCommon.onSent`); what it needs of the action is checked with the whole package (`plugin-package.ts`). */
function parseOnSent(where: string, v: YamlValue | undefined, allowed: boolean, sends: readonly PluginStepSend[] | undefined, err: (m: string) => void): string | undefined {
  if (v === undefined) return undefined
  if (!allowed) { err(`${where}の on_sent は、for と start: ai_turn の手順だけに書けます`); return undefined }
  // One mail and nothing else: "it went" is then one plain fact, never half of a set.
  if (sends?.length !== 1 || sends[0].kind !== 'mail' || sends[0].optional) { err(`${where}の on_sent は、sends が省けないメール1つだけの手順に書けます`); return undefined }
  if (typeof v !== 'string' || !ONTOLOGY_NAME_RE.test(v)) { err(`${where}の on_sent は、メールが送れたら押す操作の名前です（for の型の操作。例：on_sent: thanked）`); return undefined }
  return v
}

/** `on_result` of a step (`PluginStepCommon.onResult`); what it needs of the actions is checked with the whole package (`plugin-package.ts`). */
function parseOnResult(where: string, v: YamlValue | undefined, allowed: boolean, browserSkills: readonly string[] | undefined, err: (m: string) => void): PluginStepOnResult | undefined {
  if (v === undefined) return undefined
  if (!allowed) { err(`${where}の on_result は、for と start: person の手順だけに書けます`); return undefined }
  // One work and nothing else: "it ended so" is then one plain fact, never half of two.
  if (browserSkills?.length !== 1) { err(`${where}の on_result は、browser_skills が1つだけの手順に書けます`); return undefined }
  if (!isYamlMap(v) || Object.keys(v).length === 0) { err(`${where}の on_result は「結果: 操作の名前」の形で書いてください（例：on_result: { done: registered }）`); return undefined }
  const out: PluginStepOnResult = {}
  for (const [word, action] of Object.entries(v)) {
    const result = STEP_MOVING_RESULTS.find(r => r === word)
    if (!result) {
      const known = BROWSER_RESULTS.find(r => r === word)
      err(known ? `${where}の on_result「${known}」（${BROWSER_RESULT_LABELS[known]}）は書けません。この結果の時は記録を動かさず、人が確かめます`
        : `${where}の on_result「${word}」という結果はありません（${STEP_MOVING_RESULTS.join(' / ')}）`)
    } else if (typeof action !== 'string' || !ONTOLOGY_NAME_RE.test(action)) err(`${where}の on_result「${word}」は、その結果の時に進める操作の名前です（for の型の操作）`)
    else out[result] = action
  }
  return out
}

function parseSteps(v: YamlValue | undefined, roles: Record<string, PluginRoleDeclaration>, types: readonly string[], err: (m: string) => void): Record<string, PluginStep> {
  const steps: Record<string, PluginStep> = {}
  if (v === undefined) return steps
  if (!isYamlMap(v)) { err('steps は「手順の名前: { label, for か when, start, procedure, tools }」の形で書いてください'); return steps }
  for (const [name, s] of Object.entries(v)) {
    const where = `手順「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`手順の名前「${name}」は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(s)) { err(`${where}は { label, for, start, procedure, tools } の形で書いてください`); continue }
    unknownKeys(`${where}: `, s, ['label', 'for', 'when', 'missed', 'start', 'procedure', 'tools', 'connector_roles', 'actions', 'creates', 'computes', 'programs', 'browser_skills', 'many_sends', 'site_reads', 'runs_as', 'sends', 'opens_on', 'on_sent', 'on_result'], err, NOT_IN_STEP)
    if (!isStr(s.label)) err(`${where}の label（画面に出す名前）を書いてください`)
    // `for` (a record's state) or `when` (a time), exactly one.
    const byWhen = s.when !== undefined
    if (byWhen && s.for !== undefined) err(`${where}は for と when のどちらか一方だけを書きます（記録の状態がきっかけか、時刻がきっかけか）`)
    const target = byWhen ? null : parseStatePoint(`${where}の for `, s.for, err)
    const when = byWhen ? parseWhen(where, s.when, types, err) : null
    if (!byWhen && s.missed !== undefined) err(`${where}の missed は when を書いた手順だけに書きます`)
    // How long it waits and whose it is (its record's assignee's) are not the plugin's to say.
    const arrival = when?.kind === 'outside' ? { words: '外の合図で始まる手順', waits: '24時間を過ぎたら始めません' }
      : when?.kind === 'all_settled' ? { words: '全部そろったら始まる手順', waits: '親がその状態にいる間は待ちます' }
        : when?.kind === 'mail_reply' ? { words: '返信で始まる手順', waits: '24時間を過ぎたら始めません' } : null
    if (arrival && s.missed !== undefined) err(`${where}の missed は、${arrival.words}には書けません（${arrival.waits}）`)
    if (arrival && s.runs_as !== undefined) err(`${where}の runs_as は、${arrival.words}には書けません（動くのは、その記録の担当（assignee）の人の AI です）`)
    const missed = byWhen && !arrival ? parseMissedWords(where, s.missed, err, when?.kind === 'event') : null
    if (byWhen && s.start !== 'ai_turn') err(`${where}の when は start: ai_turn の手順だけに書けます（人が始める手順のきっかけは、人が押すことです）`)
    if (typeof s.start !== 'string' || !(PLUGIN_STEP_STARTS as readonly string[]).includes(s.start)) err(`${where}の start は ${PLUGIN_STEP_STARTS.join(' / ')} です（AI の番で自動に始める／人が始める）`)
    let procedure: PluginStep['procedure'] | null = null
    if (!isYamlMap(s.procedure)) err(`${where}の procedure は { default: steps/<名前>.md, overridable: true か false } の形で書いてください`)
    else {
      unknownKeys(`${where}の procedure: `, s.procedure, ['default', 'overridable'], err, { skill: NOT_IN_STEP.skill })
      const def = s.procedure.default
      if (typeof def !== 'string' || !STEP_FILE_RE.test(def)) err(`${where}の procedure の default は包みの中の手順書（steps/<名前>.md）です`)
      const overridable = s.procedure.overridable ?? false
      if (typeof overridable !== 'boolean') err(`${where}の procedure の overridable は true か false です`)
      procedure = { default: typeof def === 'string' ? def : '', overridable: overridable === true }
    }
    const tools = strList(s.tools)
    if (!tools) err(`${where}の tools は道具の名前の並びです（${PLUGIN_STEP_TOOLS.join(' / ')}）`)
    else {
      for (const t of tools) if (!PLUGIN_STEP_TOOLS.includes(t)) err(`${where}の tools「${t}」という道具はありません（${PLUGIN_STEP_TOOLS.join(' / ')}）`)
      if (new Set(tools).size !== tools.length) err(`${where}の tools に同じ道具が2回書かれています`)
    }
    const connectorRoles = strList(s.connector_roles)
    if (!connectorRoles || !connectorRoles.every(r => CONNECTOR_ROLE_NAME_RE.test(r))) err(`${where}の connector_roles は、つなぎ先の役目の名前の並びです（例：mail.send）`)
    else if (new Set(connectorRoles).size !== connectorRoles.length) err(`${where}の connector_roles に同じ役目が2回書かれています`)
    // What a run with no person there may do to records (`PluginStep.actions` / `creates`); `[]` = nothing.
    const said = (key: 'actions' | 'creates' | 'computes' | 'programs', shape: RegExp, example: string): string[] | undefined => {
      if (s[key] === undefined) return undefined
      const list = strList(s[key])
      if (!list || !list.every(n => shape.test(n))) { err(`${where}の ${key} は${example}の並びです`); return undefined }
      if (new Set(list).size !== list.length) err(`${where}の ${key} に同じ物が2回書かれています`)
      if (list.length > 0 && tools && !tools.includes('records')) err(`${where}の ${key} を書くときは、tools に records も書いてください`)
      return list
    }
    const actions = said('actions', STEP_ACTION_RE, '「型の名前.操作の名前」')
    const creates = said('creates', ONTOLOGY_NAME_RE, '型の名前')
    const computes = said('computes', ONTOLOGY_NAME_RE, '業務の関数（compute）の名前')
    const programs = said('programs', ONTOLOGY_NAME_RE, 'プログラム（programs）の名前')
    // A job writes no file (plugin-step-jobs.ts).
    if (byWhen && programs?.length) err(`${where}の programs: when の手順には書けません（人がいない回はファイルを作りません）`)
    if (byWhen) {
      // No person is there and no key is handed over (design §6): nothing that goes outside, no connector.
      for (const t of tools ?? []) if (Object.prototype.hasOwnProperty.call(WHEN_STEP_TOOLS_REFUSED, t)) err(`${where}の tools「${t}」: when の手順には書けません（${WHEN_STEP_TOOLS_REFUSED[t]}）`)
      if ((connectorRoles ?? []).length > 0) err(`${where}の connector_roles: when の手順には書けません（人がいない回は鍵を使いません）`)
      // It has no record of its own type to fall back on: what it may change and make is said, `[]` for nothing.
      if (tools?.includes('records') && (s.actions === undefined || s.creates === undefined)) err(`${where}は when の手順なので、AI が押してよい操作（actions）と作ってよい型（creates）を書いてください（無ければ []）`)
    }
    const browserSkills = parseBrowserSkills(where, s.browser_skills, s.start === 'person', err)
    const manySends = parseManySends(where, s.many_sends, browserSkills, err)
    const siteReads = parseSiteReads(where, s.site_reads, byWhen && !arrival, tools ?? [], types, err)
    const runsAs = parseRunsAs(where, s.runs_as, roles, err)
    const sends = parseSends(where, s.sends, tools ?? [], err)
    const opensOn = parseOpensOn(where, s.opens_on, !byWhen && s.start === 'ai_turn', err)
    const onSent = parseOnSent(where, s.on_sent, !byWhen && s.start === 'ai_turn', sends, err)
    const onResult = parseOnResult(where, s.on_result, !byWhen && s.start === 'person', browserSkills, err)
    const common = {
      label: typeof s.label === 'string' ? s.label : '', start: s.start as PluginStepStart, procedure: procedure as PluginStep['procedure'],
      tools: tools ?? [], connectorRoles: connectorRoles ?? [],
      ...(actions ? { actions } : {}), ...(creates ? { creates } : {}), ...(computes ? { computes } : {}), ...(programs ? { programs } : {}), ...(browserSkills ? { browserSkills } : {}), ...(manySends ? { manySends } : {}), ...(siteReads ? { siteReads } : {}),
      ...(runsAs ? { runsAs } : {}), ...(sends ? { sends } : {}), ...(opensOn ? { opensOn } : {}), ...(onSent ? { onSent } : {}), ...(onResult ? { onResult } : {}),
    }
    if (!procedure) continue
    if (when?.kind === 'outside' || when?.kind === 'all_settled' || when?.kind === 'mail_reply') steps[name] = { ...common, when }
    else if (byWhen) { if (when && missed) steps[name] = { ...common, when, missed } }
    else if (target) steps[name] = { ...common, for: target }
  }
  if (Object.keys(steps).length > 100) err('steps は100個までです')
  return steps
}

function parseEntry(where: string, v: YamlValue | undefined, err: (m: string) => void): string {
  if (typeof v !== 'string' || !UI_ENTRY_RE.test(v)) { err(`${where}の entry は包みの中の画面のファイル（ui/<名前>.html）です。外の場所は書けません`); return '' }
  return v
}

function parseUi(v: YamlValue | undefined, err: (m: string) => void): PluginUi | null {
  if (v === undefined) return null
  if (!isYamlMap(v)) { err('ui は { bridge, tab, peek, record_sections, file_actions } の形で書いてください'); return null }
  unknownKeys('ui: ', v, ['bridge', 'app', 'tab', 'peek', 'record_sections', 'file_actions'], err, {
    csp: '画面の枠の決まり（通信なし）は本体が決めます', connect: '画面の枠から外へは通信できません（本体への橋だけです）',
    permissions: '画面の枠には権限（カメラ・マイクなど）を渡しません', preload: '画面の枠には何も渡しません',
  })
  if (typeof v.bridge !== 'number' || !PLUGIN_BRIDGE_VERSIONS.includes(v.bridge)) err(`ui の bridge は橋の版（${PLUGIN_BRIDGE_VERSIONS.join(' / ')}）です`)
  if (v.app !== undefined && !(Number.isInteger(v.app) && Number(v.app) >= 1 && Number(v.app) <= 999)) err('ui の app は、画面が使うアプリの側の番号（1からの整数）です。書かなければ 1 です')
  let tab: PluginUi['tab'] = null
  if (v.tab !== undefined) {
    if (!isYamlMap(v.tab)) err('ui の tab は { label, icon, entry } の形で書いてください')
    else {
      unknownKeys('ui の tab: ', v.tab, ['label', 'icon', 'entry'], err)
      if (!isStr(v.tab.label)) err('ui の tab の label（タブの名前）を書いてください')
      if (typeof v.tab.icon !== 'string' || !ICON_RE.test(v.tab.icon)) err('ui の tab の icon はアイコンの名前です（例：FilmSlate）')
      tab = { label: typeof v.tab.label === 'string' ? v.tab.label : '', icon: typeof v.tab.icon === 'string' ? v.tab.icon : '', entry: parseEntry('ui の tab ', v.tab.entry, err) }
    }
  }
  let peek: PluginUi['peek'] = null
  if (v.peek !== undefined) {
    if (!isYamlMap(v.peek)) err('ui の peek は { implements, state_group } の形で書いてください')
    else {
      unknownKeys('ui の peek: ', v.peek, ['implements', 'state_group'], err, { entry: 'のぞき見は本体が描きます。出すものだけを書きます' })
      if (typeof v.peek.implements !== 'string' || !isInterfaceName(v.peek.implements)) err(`ui の peek の implements: ${interfaceNameProblem(v.peek.implements) ?? ''}`)
      if (typeof v.peek.state_group !== 'string' || !PLUGIN_PEEK_STATE_GROUPS.includes(v.peek.state_group)) err(`ui の peek の state_group は ${PLUGIN_PEEK_STATE_GROUPS.join(' / ')} です`)
      peek = { implements: String(v.peek.implements), stateGroup: String(v.peek.state_group) }
    }
  }
  const recordSections: PluginUi['recordSections'] = []
  const rawSections = v.record_sections ?? []
  if (!Array.isArray(rawSections)) err('ui の record_sections は { type, label, entry } の並びです')
  else rawSections.forEach((sec, i) => {
    const where = `ui の record_sections の ${i + 1} 番目`
    if (!isYamlMap(sec)) { err(`${where}は { type, label, entry } の形で書いてください`); return }
    unknownKeys(`${where}: `, sec, ['type', 'label', 'entry'], err)
    if (typeof sec.type !== 'string' || !ONTOLOGY_NAME_RE.test(sec.type)) err(`${where}の type は型の名前です`)
    if (!isStr(sec.label)) err(`${where}の label（欄の名前）を書いてください`)
    recordSections.push({ type: String(sec.type), label: typeof sec.label === 'string' ? sec.label : '', entry: parseEntry(where, sec.entry, err) })
  })
  const fileActions: PluginUi['fileActions'] = []
  const rawActions = v.file_actions ?? []
  if (!Array.isArray(rawActions)) err('ui の file_actions は { label, entry, kinds } の並びです')
  else {
    if (rawActions.length > MAX_PLUGIN_FILE_ACTIONS) err(`ui の file_actions は ${MAX_PLUGIN_FILE_ACTIONS} つまでです（右クリックのメニューは本体が描き、短く保ちます）`)
    rawActions.forEach((act, i) => {
      const where = `ui の file_actions の ${i + 1} 番目`
      if (!isYamlMap(act)) { err(`${where}は { label, entry, kinds } の形で書いてください`); return }
      unknownKeys(`${where}: `, act, ['label', 'entry', 'kinds'], err, {
        extensions: '拡張子ではなく、ファイルの種類（kinds）で書きます', paths: '出す場所は書けません。どのファイルに出すかは種類（kinds）で決まります',
        icon: '右クリックの項目の印は本体が決めます', shortcut: '右クリックの項目にキーは割り当てられません',
      })
      if (!isStr(act.label) || String(act.label).length > 30) err(`${where}の label（メニューに出す名前、30文字まで）を書いてください`)
      const kinds = strList(act.kinds)
      if (!kinds || kinds.length === 0) err(`${where}の kinds（出すファイルの種類：${PLUGIN_FILE_KINDS.join(' / ')}）を書いてください`)
      else for (const k of kinds) if (!(PLUGIN_FILE_KINDS as readonly string[]).includes(k)) err(`${where}の kinds の「${k}」は知らない種類です（${PLUGIN_FILE_KINDS.join(' / ')}）`)
      fileActions.push({ label: typeof act.label === 'string' ? act.label : '', entry: parseEntry(where, act.entry, err), kinds: kinds ?? [] })
    })
  }
  if (!tab && !peek && recordSections.length === 0 && fileActions.length === 0) err('ui を書いたら、tab・peek・record_sections・file_actions のどれかを書いてください')
  return { bridge: typeof v.bridge === 'number' ? v.bridge : 0, app: typeof v.app === 'number' ? v.app : null, tab, peek, recordSections, fileActions }
}

function parseUpgrade(v: YamlValue | undefined, version: unknown, err: (m: string) => void): PluginUpgrade | null {
  if (v === undefined) return null
  if (!isYamlMap(v)) { err('upgrade は { from: 版, at: [{ type, state }] } の形で書いてください'); return null }
  unknownKeys('upgrade: ', v, ['from', 'at'], err)
  if (typeof v.from !== 'string' || !PLUGIN_VERSION_RE.test(v.from)) { err('upgrade の from は "0.1.0" のような版です'); return null }
  if (typeof version === 'string' && PLUGIN_VERSION_RE.test(version)) {
    const [a, b] = [v.from.split('.').map(Number), version.split('.').map(Number)]
    const cmp = a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
    if (cmp >= 0) err('upgrade の from は、この版より古い版です')
  }
  if (!Array.isArray(v.at) || v.at.length === 0) { err('upgrade の at は、途中の仕事がこの版に移ってよい { type, state } の並びです'); return null }
  const at: PluginStatePoint[] = []
  v.at.forEach((p, i) => { const point = parseStatePoint(`upgrade の at の ${i + 1} 番目`, p, err); if (point) at.push(point) })
  return { from: v.from, at }
}

/** A contract-2 business plugin's flow part. `who` entries `role:<name>` are checked against `roles` here. */
export function parseFlow(raw: { [k: string]: YamlValue }, err: (m: string) => void): FlowPart {
  const roles = parseRoles(raw.roles, err)
  const ops = raw.operations
  if (isYamlMap(ops)) for (const [opname, op] of Object.entries(ops)) {
    if (!isYamlMap(op)) continue
    for (const w of strList(op.who) ?? []) {
      if (w.startsWith(ROLE_WHO_PREFIX) && !Object.prototype.hasOwnProperty.call(roles, w.slice(ROLE_WHO_PREFIX.length))) {
        err(`操作「${opname}」の who「${w}」: 役割「${w.slice(ROLE_WHO_PREFIX.length)}」が roles にありません`)
      }
    }
  }
  const hands = parseHands(raw.hands, strList(raw.types) ?? [], err)
  const compute = parseCompute(raw.compute, err)
  const programs = parsePrograms(raw.programs, err)
  const sheets = parseSheets(raw.sheets, err)
  const documents = parseDocuments(raw.documents, err)
  return {
    roles, settings: parseSettings(raw.settings, roles, err), steps: parseSteps(raw.steps, roles, strList(raw.types) ?? [], err), ui: parseUi(raw.ui, err), upgrade: parseUpgrade(raw.upgrade, raw.version, err),
    ...(hands !== undefined ? { hands } : {}),
    ...(compute !== undefined ? { compute } : {}),
    ...(programs !== undefined ? { programs } : {}),
    ...(sheets !== undefined ? { sheets } : {}),
    ...(documents !== undefined ? { documents } : {}),
  }
}

/**
 * Whether a company may run its Skill `skill` as step `stepName`'s procedure
 * (the company setting of a later item checks with this): the step must say
 * `overridable: true` and the name must be a Skill name. null = allowed.
 */
export function companySkillOverrideProblem(manifest: Pick<FlowPart, 'steps'>, stepName: string, skill: string): string | null {
  const step = Object.prototype.hasOwnProperty.call(manifest.steps, stepName) ? manifest.steps[stepName] : undefined
  if (!step) return `手順「${stepName}」はありません`
  if (!step.procedure.overridable) return `手順「${stepName}」は会社のスキルに置き換えられません`
  if (!isValidSkillName(skill)) return `スキルの名前「${skill}」は英小文字・数字・- _ で書いてください`
  return null
}

/**
 * The tools a step's run gets: the step's declared tools, whichever procedure
 * runs — a company Skill used as the procedure never adds any (what the Skill
 * asks for is cut to this list).
 */
export function stepToolsFor(step: Pick<PluginStep, 'tools'>, requested?: readonly string[]): string[] {
  return requested === undefined ? [...step.tools] : step.tools.filter(t => requested.includes(t))
}
