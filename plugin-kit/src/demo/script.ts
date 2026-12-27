/**
 * The demo's script (台本): what the FDE writes in the plugin repository (`demo/script.yaml`) to walk a client
 * through the plugin's screens. The same file is played with ［次へ］ in the exported HTML and run as a screen
 * test by `acb-kit test-ui`, so a demo that no longer matches its screens fails the plugin's CI.
 *
 *   title: 見本の法人営業 — 打ち合わせから次の一手まで
 *   plugin: sample-corporate-sales
 *   steps:
 *     - title: 会議が終わる
 *       say: 担当の田村さんが、打ち合わせのあとで［打ち合わせをした］を押します。
 *       as: u-tamura                                         # whose eyes (default: the step before, else the sample's viewer)
 *       screen: タブ「案件」                                  # a screen, as `kit.open` finds it (default: the step before)
 *       ai: ai/reflect-meeting.json                          # a recorded AI output, applied when the step opens
 *       ai_shows: [confidence, amount]                       # its fields shown while its band is folded (default: names only)
 *       shows: [進めている]                                   # seen when the step opens
 *       press: { button: 打ち合わせをした, in: みほん商事 新規導入 }   # the button the step is about
 *       then: [{ text: 打ち合わせのあと, in: みほん商事 新規導入 }]     # seen after it is pressed
 *     - title: 朝 8 時
 *       clock: "08:00"                                       # a step started by a time (`when:`) at that time, its run replayed
 *       run: morning_check                                   # which one, only when several start at that time
 *       ai: ai/morning-check.json                            # what that run did (one action it may take: its tools and actions)
 *
 * A plugin that writes to an outside service may add `outside:` at the top and `outside: <記録>` on a step: the record as
 * the service would list it, beside the screen, the fields the demo wrote there marked (outside-look.ts).
 *
 * A step may show 「確かめて送る」, the app's own card for what an AI run prepared, and its one press (`prepared:`, with
 * `press: { app: 確かめて送る }`): prepared-script.ts.
 *
 * The one who gives their OK has their own step: `approval: { record: deal-000001, reason: 見積もりどおりです }` opens
 * the app's own card of what waits on that record, for the step's `as:`, with `press: { app: 承認する }` (approvals.ts).
 *
 * `after:` is what the guide says once the step was pressed, in the place of `say` (which speaks of what is to be pressed).
 *
 * A step in which the AI works in a site (`sites:` at the top, `browser:` on the step) plays the site's sample page beside
 * ACB: site/play.ts.
 *
 * A `clock` step is narration plus a recorded output: the demo's own clock does not move and nothing is scheduled; it only
 * says the output is an example of the step that starts at that time, and refuses an output that step may not write.
 *
 * A plugin whose AI works in runs adds `runs:` (each step's events) and `consult:` (the side consult's questions and
 * answers); see run-script.ts. A step may then press a button of the core's sheet (`press: { sheet: 送る }`) or ask
 * the side consult one of its questions (`consult: この3案で、いちばん弱いところは？`).
 *
 * A step may have `at: 2026-12-21T15:20` (the story's time), `go: [案件の一覧, みなと商事]` (buttons that lead to the
 * step's place, pressed by the guide unless it is there), `press: { first: 180万円, fill: { 金額: 150 }, button: 直す }`
 * (typed as the viewer would; `enter: true` in the place of the button where Enter saves it), `press: { app: やること }` (a button of ACB itself) and `app: tasks | inbox` (ACB's own
 * place on view). A demo plays only what ACB has (design 「FDE の流れ全体」 2-2): there is no `world:` of operations
 * ACB does not have. `script: 1` at the top is the form of this file (DEMO_SCRIPT_FORM).
 *
 * A step that plays what today's app does not do yet carries the mark 「これから使えるようになります」 in the guide
 * (not-yet.ts); `already: 理由` takes it off, with the reason the FDE has.
 *
 * `in` narrows to the card (li, tr, article, section, [data-record], .acb-card) holding that text; a text is
 * also found in a field's value. A recorded AI output (`ai:`, relative to the script) is a JSON file the FDE copies
 * from the test company (`preview --real`) or writes by hand; the demo marks it 「AI の出力（記録）」:
 *
 *   { "kind": "acb-kit/ai-output", "recorded": { "from": "preview --real", "on": "2026-12-20" },
 *     "record": "deal-000001", "action": "finish_after_meeting", "args": { "next_step": "…" }, "says": "…" }
 */
import { readSitePlay, readSites, type DemoSites, type SitePlay } from './site/play'
import { readPrepared, withMapping } from './prepared-script'
import type { PreparedScript } from './prepared'
import { APPROVE_BUTTON, type ApprovalScript } from './approvals'
import { readOutsideLooks, type OutsideLookSpec } from './outside-look'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isTriggeredStep, parseYamlLite, stepRunMayWrite, type TypeDefinition } from '../contract'
import type { Loaded } from '../load'
import type { Slot } from '../slots'
import type { RunScript } from '../run-player'
import { readRunScripts, type ConsultItem } from './run-script'
import type { DemoClock } from './clock-band'

export interface DemoCheck { text: string; in?: string }
/** `first`: a button that must be pressed for `button` to appear; `fill`: what is typed (by the field's name) before it; `enter`: saved with Enter instead of a button. */
export interface DemoPress { button?: string; in?: string; first?: string; fill?: Record<string, string>; enter?: true }
/** A button of the core's (fake) sheet, outside the plugin's screen. */
export interface DemoSheetPress { sheet: string }
/** A button of ACB itself around the screen, by the words on it (a row of お知らせ, a place on the left). */
export interface DemoAppPress { app: string }
/** The sheet's buttons, as the demo's sheet draws them. */
export const SHEET_BUTTONS = ['送る', 'やめる', 'この下書きを捨てる'] as const

export interface AiOutput {
  recorded: { from: string; on: string }
  record: string
  action: string
  actionLabel: string
  args: Record<string, string | number | boolean>
  /** The arguments in the type's own words (field label → value), as the demo shows them. */
  shown: Array<[string, string | number | boolean]>
  /** The fields the script chose for the folded band (`ai_shows:`), in its order; empty: the band names the fields only. */
  brief: Array<[string, string | number | boolean]>
  note?: string
  says?: string
  /** The file, relative to the script (shown with the output). */
  file: string
}

/** The demo script's form (`script:` at its top; left out = 1). A change of meaning takes the next number. */
export const DEMO_SCRIPT_FORM = 1

export interface DemoStep {
  title: string
  say: string
  /** What the guide says in the place of `say` once the step was pressed (or its question answered). */
  after?: string
  as: string
  asName: string
  screen: Pick<Slot, 'id' | 'label' | 'entry' | 'hello'>
  ai?: AiOutput
  shows: DemoCheck[]
  press?: DemoPress | DemoSheetPress | DemoAppPress
  /** A place of ACB's own on view instead of the plugin's screen. */
  app?: 'tasks' | 'inbox'
  /** With `app`: a record the person has open there. */
  open?: string
  /** The story's time in Japan (`2026-12-21T15:20`). */
  at?: string
  go?: string[]
  /** One of the script's consult questions, asked beside the screen. */
  consult?: string
  then: DemoCheck[]
  /** A step started by a time (`clock:`): the time, the plugin step and its label (the output is an example of its run). */
  clock?: DemoClock
  /** A sample record whose 「外のサービスでの見え方」 is shown beside the step (its type has a look in `outside:`). */
  outside?: string
  /** Why this step carries no 「これから使えるようになります」 though it plays what the app does not do yet (not-yet.ts). */
  already?: string
  /** What the AI prepared for the record on view, sent by one press on the app's own card (prepared.ts). */
  prepared?: PreparedScript
  /** What waits for the OK of the one looking, on the app's own card (approvals.ts). */
  approval?: ApprovalScript
  /** The AI's work in a site, played on the site's sample page (site/play.ts; never in the app host's data). */
  browser?: SitePlay
}

export interface DemoScript {
  title: string; plugin: string; steps: DemoStep[]; sources: Array<{ where: string; text: string }>
  /** Each step's AI run (empty: the plugin has none in its demo). */
  runs: RunScript[]
  consult: ConsultItem[]
  /** The 「外のサービスでの見え方」 looks (`outside:` at the top; outside-look.ts). */
  outside: OutsideLookSpec[]
  /** The site samples it plays (`sites:`). */
  sites: DemoSites
}

const RECORDED_FROM = ['preview --real', '手書き']
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

function checksOf(v: unknown, where: string, out: string[]): DemoCheck[] {
  if (v === undefined) return []
  const list = Array.isArray(v) ? v : [v]
  const checks: DemoCheck[] = []
  for (const c of list) {
    if (typeof c === 'string' && c.trim()) checks.push({ text: c.trim() })
    else if (isObj(c) && str(c.text) && (c.in === undefined || str(c.in))) checks.push({ text: str(c.text)!, ...(c.in !== undefined ? { in: str(c.in)! } : {}) })
    else out.push(`${where}: 見える文字は「文字」か { text: 文字, in: カードの文字 } で書いてください`)
  }
  return checks
}

/** A slot as `kit.open(label)` finds it, but only when exactly one matches (a demo must not show a different screen by chance). */
function slotFor(slots: Slot[], name: string): Slot | string {
  const exact = slots.filter(s => s.label === name || s.id === name)
  const found = exact.length > 0 ? exact : slots.filter(s => s.label.includes(name))
  if (found.length === 1) return found[0]
  return found.length === 0
    ? `画面「${name}」がありません（${slots.map(s => s.label).join(' / ')}）`
    : `画面「${name}」に当たる画面が ${found.length} つあります。どれか1つに絞れる名前にしてください（${found.map(s => s.label).join(' / ')}）`
}

/** A press on the screen: one button, or something typed (and then a button). */
function pressOf(v: unknown): DemoPress | null {
  if (!isObj(v) || Object.keys(v).some(k => !['button', 'in', 'first', 'fill', 'enter'].includes(k))) return null
  if (['button', 'in', 'first'].some(k => v[k] !== undefined && !str(v[k]))) return null
  const fill = v.fill === undefined ? undefined : isObj(v.fill) && Object.keys(v.fill).length > 0 ? Object.fromEntries(Object.entries(v.fill).map(([k, x]) => [k, String(x)])) : null
  if (fill === null || (!v.button && !fill)) return null
  // Enter saves what was typed: with a button, the button does.
  if (v.enter !== undefined && (v.enter !== true || !fill || v.button)) return null
  return { ...(str(v.button) ? { button: str(v.button)! } : {}), ...(str(v.in) ? { in: str(v.in)! } : {}), ...(str(v.first) ? { first: str(v.first)! } : {}), ...(fill ? { fill } : {}), ...(v.enter ? { enter: true as const } : {}) }
}


function aiOutputOf(path: string, file: string, loaded: Loaded, where: string, out: string[], sources: DemoScript['sources']): AiOutput | undefined {
  let text: string
  try { text = readFileSync(path, 'utf8') } catch { out.push(`${where}: AI の出力の記録「${file}」が読めません`); return undefined }
  sources.push({ where: file, text })
  let v: unknown
  try { v = JSON.parse(text) } catch { out.push(`${file}: JSON として読めません`); return undefined }
  if (!isObj(v) || v.kind !== 'acb-kit/ai-output') { out.push(`${file}: "kind": "acb-kit/ai-output" の記録ではありません`); return undefined }
  const rec = isObj(v.recorded) ? v.recorded : null
  if (!rec || !RECORDED_FROM.includes(rec.from as string) || typeof rec.on !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rec.on)) {
    out.push(`${file}: recorded に { from: ${RECORDED_FROM.map(x => `"${x}"`).join(' か ')}, on: "YYYY-MM-DD" } を書いてください（どこで記録したかをデモに出します）`)
    return undefined
  }
  const record = loaded.data.records.find(r => r.id === v.record)
  if (!record) { out.push(`${file}: 記録「${String(v.record)}」は見本データにありません`); return undefined }
  const type: TypeDefinition | undefined = loaded.world.types.get(record.type)
  const action = typeof v.action === 'string' && type && Object.prototype.hasOwnProperty.call(type.actions, v.action) ? type.actions[v.action] : undefined
  if (!action) { out.push(`${file}: 操作「${String(v.action)}」は型「${record.type}」にありません`); return undefined }
  if (!action.who.includes('ai')) { out.push(`${file}: 操作「${String(v.action)}」は AI ができる操作ではありません（who に ai がありません）`); return undefined }
  const args = v.args === undefined ? {} : v.args
  if (!isObj(args) || Object.values(args).some(x => !['string', 'number', 'boolean'].includes(typeof x))) { out.push(`${file}: args は { 名前: 値 } で書いてください`); return undefined }
  for (const k of Object.keys(args)) if (!(k in action.args)) out.push(`${file}: 操作「${String(v.action)}」に args「${k}」はありません`)
  if (v.note !== undefined && typeof v.note !== 'string') out.push(`${file}: note は文字で書いてください`)
  if (v.says !== undefined && typeof v.says !== 'string') out.push(`${file}: says は文字で書いてください`)
  return {
    recorded: { from: rec.from as string, on: rec.on },
    record: record.id, action: v.action as string, actionLabel: action.label ?? (v.action as string),
    args: args as AiOutput['args'],
    shown: Object.entries(args as AiOutput['args']).map(([k, val]) => [type!.fields[k]?.label ?? k, shownValue(type!, k, val, loaded)]),
    brief: [],
    ...(typeof v.note === 'string' ? { note: v.note } : {}),
    ...(typeof v.says === 'string' ? { says: v.says } : {}),
    file,
  }
}

/** A value as people read it: a person by name, a choice by its label (never the stored id). */
function shownValue(type: TypeDefinition, field: string, v: string | number | boolean, loaded: Loaded): string | number | boolean {
  const def = type.fields[field]
  if (def?.kind === 'person' && typeof v === 'string') return loaded.data.people.find(p => p.id === v)?.name ?? '—'
  if (def?.kind === 'choice' && typeof v === 'string') return def.optionLabels?.[v] ?? v
  // Numbers as people read them: money in yen with separators (12/23 trial: the band said 「1800000」).
  if (typeof v === 'number') return def?.money ? `${v.toLocaleString('ja-JP')}円` : v.toLocaleString('ja-JP')
  return v
}

const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/** A `clock` step's plugin step: the one started by a time at that time (or the one `run` names), else a problem said. */
function clockOf(s: Record<string, unknown>, loaded: Loaded, where: string, out: string[]): DemoStep['clock'] | undefined {
  if (typeof s.clock !== 'string' || !CLOCK_RE.test(s.clock)) {
    out.push(s.clock === undefined ? `${where}: run は clock といっしょに書きます（clock: "08:00"）` : `${where}: clock は "08:00" のように 時:分 で書いてください`)
    return undefined
  }
  const at = s.clock
  const timed = Object.entries(loaded.world.manifest.steps ?? {}).flatMap(([name, step]) => (isTriggeredStep(step) && step.when.kind === 'time' ? [{ name, step, time: step.when.time }] : []))
  const list = timed.map(t => `${t.name}（${t.time.at}）`).join('・') || 'ありません'
  if (s.run !== undefined) {
    const named = timed.find(t => t.name === s.run)
    if (!named) { out.push(`${where}: run「${String(s.run)}」は自動の仕事にありません（自動の仕事：${list}）`); return undefined }
    if (named.time.at !== at) { out.push(`${where}: 手順「${named.name}」が動くのは ${named.time.at} です（clock は ${at}）`); return undefined }
    return { at, step: named.name, label: named.step.label || named.name }
  }
  const due = timed.filter(t => t.time.at === at)
  if (due.length === 0) { out.push(`${where}: ${at} に動く手順がありません（自動の仕事：${list}）`); return undefined }
  if (due.length > 1) { out.push(`${where}: ${at} に動く手順が ${due.length} つあります。run でどれかを書いてください（${due.map(t => t.name).join('・')}）`); return undefined }
  return { at, step: due[0].name, label: due[0].step.label || due[0].name }
}

/** A step's `approval:`; what waits there, and for whom, is known only once the steps before it have played (the export plays them). */
function approvalOf(v: unknown, pressed: boolean, where: string, loaded: Loaded, out: string[]): ApprovalScript | undefined {
  const before = out.length
  if (!isObj(v) || Object.keys(v).some(k => !['record', 'reason'].includes(k)) || !str(v.record) || (v.reason !== undefined && !str(v.reason))) {
    out.push(`${where}: approval は { record: 見本の記録, reason: 承認する人が書く理由 } で書いてください`)
    return undefined
  }
  if (!loaded.data.records.some(r => r.id === v.record)) out.push(`${where}: approval の記録「${str(v.record)}」は見本データにありません`)
  if (pressed && !str(v.reason)) out.push(`${where}: approval に reason（承認する人が書く理由）を書いてください。ACB では、理由を書かないと承認できません`)
  const plugin = withMapping(loaded)
  if (typeof plugin === 'string') out.push(`${where}: だれが承認するかは読み替え表で決まります。${plugin}`)
  return out.length > before ? undefined : { record: str(v.record)!, reason: str(v.reason) ?? '' }
}

/** The script at `path` against the loaded plugin and its sample: the steps, or every problem found (sentences for the FDE). */
export function readDemoScript(path: string, loaded: Loaded, slots: Slot[]): { ok: true; script: DemoScript } | { ok: false; problems: string[] } {
  const out: string[] = []
  let text: string
  try { text = readFileSync(path, 'utf8') } catch { return { ok: false, problems: [`台本「${path}」が読めません`] } }
  const sources: DemoScript['sources'] = [{ where: '台本', text }]
  const parsed = parseYamlLite(text)
  if (!parsed.ok) return { ok: false, problems: [`台本の ${parsed.line} 行目: ${parsed.error}`] }
  const y = parsed.value
  if (!isObj(y)) return { ok: false, problems: ['台本は title・plugin・steps を持つ形で書いてください'] }
  const { manifest } = loaded.world
  // The script's form is what an FDE's repository keeps (design 7): a later form is told, never read as this one.
  if (y.script !== undefined && y.script !== DEMO_SCRIPT_FORM) return { ok: false, problems: [`台本の形（script: ${String(y.script)}）は、このキットでは読めません。キットを新しくしてください（このキットが読めるのは script: ${DEMO_SCRIPT_FORM}）`] }
  if (y.plugin !== manifest.id) out.push(`台本の plugin「${String(y.plugin)}」は、このプラグイン（${manifest.id}）ではありません`)
  const title = str(y.title)
  if (!title) out.push('台本に title（デモの名前）を書いてください')
  if (!Array.isArray(y.steps) || y.steps.length === 0) return { ok: false, problems: [...out, '台本に steps（手順の並び）を書いてください'] }
  if (y.world !== undefined) out.push('台本の world（ACB にまだ無い操作を演じる物）は使えません。デモは ACB にある操作だけで作ります。要る操作は、本体への提案（proposals/）に書きます')
  const looks = readOutsideLooks(y.outside, loaded, out)
  const sites = readSites(y.sites, path, new Date().toISOString().slice(0, 10), out, sources)
  const runParts = readRunScripts(y, path, loaded, sources)
  out.push(...runParts.problems)
  const hasRuns = runParts.runs.length > 0
  const steps: DemoStep[] = []
  let as = loaded.data.viewer
  let screen: Slot | null = null
  y.steps.forEach((s, i) => {
    const where = `手順 ${i + 1}`
    if (!isObj(s)) { out.push(`${where}: title・say・screen などを持つ形で書いてください`); return }
    for (const k of Object.keys(s)) if (!['title', 'say', 'as', 'screen', 'ai', 'ai_shows', 'shows', 'press', 'then', 'consult', 'at', 'go', 'app', 'open', 'clock', 'run', 'outside', 'already', 'browser', 'prepared', 'approval', 'after'].includes(k)) out.push(`${where}: 「${k}」は台本の項目にありません（title・say・as・at・app・screen・go・ai・ai_shows・shows・press・then・consult・clock・run・outside・already・browser・prepared・approval・after）`)
    const stepTitle = str(s.title)
    if (!stepTitle) out.push(`${where}: title（「会議が終わる」のような一言）を書いてください`)
    if (s.as !== undefined) {
      if (typeof s.as === 'string' && loaded.data.people.some(p => p.id === s.as)) as = s.as
      else out.push(`${where}: as「${String(s.as)}」は見本データの people にいません`)
    }
    if (s.screen !== undefined) {
      const slot = typeof s.screen === 'string' ? slotFor(slots, s.screen) : '画面は名前（文字）で書いてください'
      if (typeof slot === 'string') out.push(`${where}: ${slot}`)
      else screen = slot
    }
    if (!screen) { if (s.screen === undefined) out.push(`${where}: screen（見せる画面）を書いてください`); return }
    let press: DemoPress | DemoSheetPress | DemoAppPress | undefined
    if (s.press !== undefined) {
      if (isObj(s.press) && s.press.sheet !== undefined) {
        if (typeof s.press.sheet === 'string' && (SHEET_BUTTONS as readonly string[]).includes(s.press.sheet) && Object.keys(s.press).length === 1) press = { sheet: s.press.sheet }
        else out.push(`${where}: press の sheet は本体の確かめの窓のボタン（${SHEET_BUTTONS.join(' / ')}）です`)
        if (!hasRuns) out.push(`${where}: 確かめの窓は、AI の実行（runs）が送る前に開きます。台本に runs を書いてください`)
      } else if (isObj(s.press) && str(s.press.app) && Object.keys(s.press).length === 1) press = { app: str(s.press.app)! }
      else press = pressOf(s.press) ?? undefined
      if (!press && !(isObj(s.press) && s.press.sheet !== undefined)) out.push(`${where}: press は { button: ボタンの文字, in: カードの文字 } で書いてください（前に押す物は first、書く物は fill: { 欄: 値 }、ボタンでなく Enter で決める欄は enter: true）`)
    }
    const then = checksOf(s.then, where, out)
    let consulted: string | undefined
    if (s.consult !== undefined) {
      if (typeof s.consult === 'string' && runParts.consult.some(c => c.q === s.consult)) consulted = s.consult
      else out.push(`${where}: consult は台本の consult に書いた問いのどれかです`)
      if (press) out.push(`${where}: consult の手順には press を書きません（横の相談に聞くだけの手順です）`)
    }
    if (then.length > 0 && !press && s.consult === undefined) out.push(`${where}: then は press（または consult）のあとに見えるものです（press を書いてください）`)
    if (s.at !== undefined && !(typeof s.at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s.at))) out.push(`${where}: at は 2026-12-21T15:20 の形で書いてください`)
    if (s.go !== undefined && !(Array.isArray(s.go) && s.go.length > 0 && s.go.every(g => str(g)))) out.push(`${where}: go は押すボタンの文字の並びです`)
    if (s.app !== undefined && s.app !== 'tasks' && s.app !== 'inbox') out.push(`${where}: app は tasks か inbox です`)
    if (s.open !== undefined && !(s.app && loaded.data.records.some(r => r.id === s.open))) out.push(`${where}: open は、app の手順で開いておく見本の記録の id です`)
    let ai: AiOutput | undefined
    if (s.ai !== undefined) {
      if (typeof s.ai !== 'string') out.push(`${where}: ai は AI の出力の記録のファイル（台本からの相対パス）で書いてください`)
      else ai = aiOutputOf(resolve(dirname(path), s.ai), s.ai, loaded, where, out, sources)
    }
    if (s.ai_shows !== undefined) {
      const names = Array.isArray(s.ai_shows) && s.ai_shows.length > 0 && s.ai_shows.every(x => typeof x === 'string') ? s.ai_shows as string[] : null
      if (!names) out.push(`${where}: ai_shows は、たたんだ帯に出す欄の名前の並びです（例: [confidence, amount]）`)
      else if (s.ai === undefined) out.push(`${where}: ai_shows は ai（AI の出力の記録）といっしょに書きます`)
      else if (ai) {
        const type = loaded.world.types.get(loaded.data.records.find(r => r.id === ai!.record)!.type)
        const missing = names.filter(n => !Object.prototype.hasOwnProperty.call(ai!.args, n))
        if (missing.length) out.push(`${where}: ai_shows の「${missing.join('」「')}」は、この AI の出力に無い欄です（${Object.keys(ai.args).join('・') || 'ありません'}）`)
        else ai = { ...ai, brief: names.map(n => [type?.fields[n]?.label ?? n, type ? shownValue(type, n, ai!.args[n], loaded) : ai!.args[n]]) }
      }
    }
    const clock = s.clock !== undefined || s.run !== undefined ? clockOf(s, loaded, where, out) : undefined
    if (clock) {
      if (press || then.length > 0) out.push(`${where}: 自動の仕事の場面（clock）には press・then は書けません（人が押す場面ではありません）`)
      if (s.ai === undefined) out.push(`${where}: clock の場面には、その手順の AI の出力の記録（ai）を書いてください`)
      else if (ai) {
        const record = loaded.data.records.find(r => r.id === ai!.record)!
        const step = loaded.world.manifest.steps[clock.step]
        if (!stepRunMayWrite(step, { kind: 'action', type: record.type, action: ai.action })) {
          out.push(`${where}: 手順「${clock.label}」では［${ai.actionLabel}］を実行できません。手順で使える道具（tools）と操作（actions）を確かめてください`)
        }
      }
    }
    let outside: string | undefined
    if (s.outside !== undefined) {
      const rec = typeof s.outside === 'string' ? loaded.data.records.find(r => r.id === s.outside) : undefined
      if (!rec) out.push(`${where}: outside は、見本の記録の番号です（例: deal-000001）`)
      else if (!looks.some(l => l.type === rec.type)) out.push(`${where}: 記録「${rec.id}」の種類には、台本の outside（外のサービスでの見え方）がありません`)
      else outside = rec.id
    }
    const browser = s.browser === undefined ? undefined : readSitePlay(s.browser, where, sites, out)
    if (s.browser !== undefined) {
      if (s.clock !== undefined) out.push(`${where}: サイトを使う段は、人が始める仕事だけです。browser と clock は同じ手順に書けません`)
      const beside = ['press', 'then', 'consult', 'outside'].filter(k => s[k] !== undefined)
      if (beside.length > 0) out.push(`${where}: browser の手順には ${beside.join('・')} を書けません（前か後の手順に分けてください）`)
    }
    const prepared = s.prepared === undefined ? undefined : readPrepared(s.prepared, where, loaded, out)
    if (s.prepared !== undefined) {
      const beside = ['ai', 'clock', 'consult', 'browser', 'app', 'open', 'go'].filter(k => s[k] !== undefined)
      if (beside.length > 0) out.push(`${where}: prepared の手順には ${beside.join('・')} を書けません（前か後の手順に分けてください）`)
      if (press && !('app' in press)) out.push(`${where}: prepared の手順で押すのは、本体のカードのボタンです（press: { app: 確かめて送る }）`)
    }
    const approval = s.approval === undefined ? undefined : approvalOf(s.approval, !!press, where, loaded, out)
    if (s.approval !== undefined) {
      const beside = ['ai', 'clock', 'consult', 'browser', 'app', 'open', 'go', 'prepared'].filter(k => s[k] !== undefined)
      if (beside.length > 0) out.push(`${where}: approval の手順には ${beside.join('・')} を書けません（前か後の手順に分けてください）`)
      if (press && !('app' in press && press.app === APPROVE_BUTTON)) out.push(`${where}: approval の手順で押せるのは、本体のカードの［${APPROVE_BUTTON}］です（press: { app: ${APPROVE_BUTTON} }）`)
    }
    if (s.after !== undefined && !str(s.after)) out.push(`${where}: after には、押したあとに案内に出す文を書きます`)
    else if (s.after !== undefined && !press && s.consult === undefined) out.push(`${where}: after は、押したあとの文です（press か consult のある手順に書きます）`)
    if (s.already !== undefined && !str(s.already)) out.push(`${where}: already には、「これから使えるようになります」の印を外す理由を文で書きます`)
    const person = loaded.data.people.find(p => p.id === as)!
    steps.push({
      title: stepTitle ?? '', say: typeof s.say === 'string' ? s.say : '', as, asName: person.name,
      screen: { id: screen.id, label: screen.label, entry: screen.entry, hello: screen.hello },
      ...(s.app === 'tasks' || s.app === 'inbox' ? { app: s.app } : {}), ...(typeof s.open === 'string' ? { open: s.open } : {}),
      ...(typeof s.at === 'string' ? { at: s.at } : {}), ...(Array.isArray(s.go) ? { go: s.go as string[] } : {}),
      ...(ai ? { ai } : {}), shows: checksOf(s.shows, where, out), ...(press ? { press } : {}), then,
      ...(consulted ? { consult: consulted } : {}), ...(clock ? { clock } : {}), ...(outside ? { outside } : {}), ...(str(s.already) ? { already: str(s.already)! } : {}), ...(browser ? { browser } : {}), ...(prepared ? { prepared } : {}), ...(approval ? { approval } : {}), ...(str(s.after) ? { after: str(s.after)! } : {}),
    })
  })
  return out.length > 0 ? { ok: false, problems: out } : { ok: true, script: { title: title!, plugin: manifest.id, steps, sources, runs: runParts.runs, consult: runParts.consult, outside: looks, sites } }
}
