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
 *       shows: [進めている]                                   # seen when the step opens
 *       press: { button: 打ち合わせをした, in: みほん商事 新規導入 }   # the button the step is about
 *       then: [{ text: 打ち合わせのあと, in: みほん商事 新規導入 }]     # seen after it is pressed
 *
 * A plugin whose AI works in runs adds `runs:` (each step's events) and `consult:` (the side consult's questions and
 * answers); see run-script.ts. A step may then press a button of the core's sheet (`press: { sheet: 送る }`) or ask
 * the side consult one of its questions (`consult: この3案で、いちばん弱いところは？`).
 *
 * A demo that plays operations ACB does not have yet adds `world:` (a JSON file: demo/assumed-ops.ts), and its steps may
 * have `at: 2026-12-21T15:20` (the story's time), `go: [案件の一覧, みなと商事]` (buttons that lead to the step's place,
 * pressed by the guide unless it is there), `press: { first: 180万円, fill: { 金額: 150 }, button: 直す }` (typed as the viewer
 * would) and `press: { approval: 承認する }` (the approver's own press on their phone).
 *
 * `in` narrows to the card (li, tr, article, section, [data-record], .acb-card) holding that text; a text is
 * also found in a field's value. A recorded AI output (`ai:`, relative to the script) is a JSON file the FDE copies
 * from the test company (`preview --real`) or writes by hand; the demo marks it 「AI の出力（記録）」:
 *
 *   { "kind": "acb-kit/ai-output", "recorded": { "from": "preview --real", "on": "2026-12-20" },
 *     "record": "deal-000001", "action": "finish_after_meeting", "args": { "next_step": "…" }, "says": "…" }
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseYamlLite, type TypeDefinition } from '../contract'
import type { Loaded } from '../load'
import type { Slot } from '../preview-server'
import type { RunScript } from '../run-player'
import type { AssumedSeed } from './assumed-ops'
import { readRunScripts, type ConsultItem } from './run-script'

export interface DemoCheck { text: string; in?: string }
/** `first`: a button that must be pressed for `button` to appear; `fill`: what is typed (by the field's name) before it. */
export interface DemoPress { button?: string; in?: string; first?: string; fill?: Record<string, string> }
/** A button of the core's (fake) sheet, outside the plugin's screen. */
export interface DemoSheetPress { sheet: string }
/** The approver's answer, pressed on their phone (the demo's page plays it). */
export interface DemoApprovalPress { approval: string }
/** A button of ACB itself around the screen, by the words on it (a row of お知らせ, a place on the left). */
export interface DemoAppPress { app: string }
export const APPROVAL_BUTTONS = ['承認する', '差し戻す'] as const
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
  note?: string
  says?: string
  /** The file, relative to the script (shown with the output). */
  file: string
}

export interface DemoStep {
  title: string
  say: string
  as: string
  asName: string
  screen: Pick<Slot, 'id' | 'label' | 'entry' | 'hello'>
  ai?: AiOutput
  shows: DemoCheck[]
  press?: DemoPress | DemoSheetPress | DemoApprovalPress | DemoAppPress
  /** A place of ACB's own on view instead of the plugin's screen. */
  app?: 'tasks' | 'inbox'
  /** With `app`: a record the person has open there. */
  open?: string
  /** The world file's `notice` moves on to this point (from 1) a moment after the step opens. */
  notice?: number
  /** The story's time in Japan (`2026-12-21T15:20`). */
  at?: string
  go?: string[]
  /** One of the script's consult questions, asked beside the screen. */
  consult?: string
  then: DemoCheck[]
}

export interface DemoScript {
  title: string; plugin: string; steps: DemoStep[]; sources: Array<{ where: string; text: string }>
  /** Each step's AI run (empty: the plugin has none in its demo). */
  runs: RunScript[]
  consult: ConsultItem[]
  world: AssumedSeed | null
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
  if (!isObj(v) || Object.keys(v).some(k => !['button', 'in', 'first', 'fill'].includes(k))) return null
  if (['button', 'in', 'first'].some(k => v[k] !== undefined && !str(v[k]))) return null
  const fill = v.fill === undefined ? undefined : isObj(v.fill) && Object.keys(v.fill).length > 0 ? Object.fromEntries(Object.entries(v.fill).map(([k, x]) => [k, String(x)])) : null
  if (fill === null || (!v.button && !fill)) return null
  return { ...(str(v.button) ? { button: str(v.button)! } : {}), ...(str(v.in) ? { in: str(v.in)! } : {}), ...(str(v.first) ? { first: str(v.first)! } : {}), ...(fill ? { fill } : {}) }
}

/** The script's `world:` file and the documents it names (`documents: { name: file }`, each its own JSON beside it). */
export function worldOf(scriptPath: string, rel: unknown, loaded: Loaded, out: string[], sources: DemoScript['sources']): AssumedSeed | null {
  const read = (file: string): unknown => {
    let text: string
    try { text = readFileSync(resolve(dirname(scriptPath), file), 'utf8') } catch { out.push(`world: 「${file}」が読めません`); return null }
    sources.push({ where: file, text })
    try { return JSON.parse(text) } catch { out.push(`${file}: JSON として読めません`); return null }
  }
  const v = typeof rel === 'string' ? read(rel) : (out.push('world はファイル（台本からの相対パス）です'), null)
  if (!isObj(v)) return null
  const has = (id: unknown, field?: unknown) => { const r = loaded.data.records.find(x => x.id === id); return !!r && (field === undefined || Object.prototype.hasOwnProperty.call(loaded.world.types.get(r.type)?.fields ?? {}, field as string)) }
  const documents: AssumedSeed['documents'] = {}
  for (const [name, file] of Object.entries(isObj(v.documents) ? v.documents : {})) {
    const d = typeof file === 'string' ? read(file) : null
    if (isObj(d) && str(d.id) && str(d.kind) && str(d.title) && Array.isArray(d.blocks) && d.blocks.every(b => isObj(b) && str(b.id) && str(b.kind))) documents[name] = d as unknown as AssumedSeed['documents'][string]
    else out.push(`world の文書「${name}」は { id, kind, title, blocks: [{ id, kind, … }] } の形です`)
  }
  const changes = Array.isArray(v.changes) ? v.changes as AssumedSeed['changes'] : []
  for (const c of changes) if (!has(c.recordId, c.field) || Number.isNaN(Date.parse(c.at))) out.push(`world の changes の「${c.recordId} ${c.field}」は、見本にある記録・欄・日時ではありません`)
  const made = Array.isArray(v.made) ? v.made as AssumedSeed['made'] : []
  for (const m of made) if (!has(m.recordId) || !documents[m.document]) out.push(`world の made の「${m.document}」は、documents と見本の記録にありません`)
  const outside = Array.isArray(v.outside) ? v.outside as AssumedSeed['outside'] : []
  for (const o of outside) if (!isObj(o) || !str(o.label) || !Array.isArray(o.fields)) out.push('world の outside は { label, fields: [欄] } の並びです')
  const notice = Array.isArray(v.notice) ? v.notice as AssumedSeed['notice'] : []
  for (const n of notice) if (!has(n.recordId) || !str(n.text) || !str(n.title) || !str(n.kind)) out.push('world の notice は { recordId, title, kind, text } の並びです')
  if (v.look !== undefined && !(typeof v.look === 'string' && /^[\w/-]+\.html$/.test(v.look))) out.push('world の look は、台本からの相対パスの .html です')
  return { outside, notice, ...(typeof v.look === 'string' ? { look: v.look } : {}), changes, documents, made }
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
    shown: Object.entries(args as AiOutput['args']).map(([k, val]) => [type!.fields[k]?.label ?? k, val]),
    ...(typeof v.note === 'string' ? { note: v.note } : {}),
    ...(typeof v.says === 'string' ? { says: v.says } : {}),
    file,
  }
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
  if (y.plugin !== manifest.id) out.push(`台本の plugin「${String(y.plugin)}」は、このプラグイン（${manifest.id}）ではありません`)
  const title = str(y.title)
  if (!title) out.push('台本に title（デモの名前）を書いてください')
  if (!Array.isArray(y.steps) || y.steps.length === 0) return { ok: false, problems: [...out, '台本に steps（手順の並び）を書いてください'] }
  const world = y.world === undefined ? null : worldOf(path, y.world, loaded, out, sources)
  const runParts = readRunScripts(y, path, loaded, sources, world)
  out.push(...runParts.problems)
  const hasRuns = runParts.runs.length > 0
  const steps: DemoStep[] = []
  let as = loaded.data.viewer
  let screen: Slot | null = null
  y.steps.forEach((s, i) => {
    const where = `手順 ${i + 1}`
    if (!isObj(s)) { out.push(`${where}: title・say・screen などを持つ形で書いてください`); return }
    for (const k of Object.keys(s)) if (!['title', 'say', 'as', 'screen', 'ai', 'shows', 'press', 'then', 'consult', 'at', 'go', 'app', 'notice', 'open'].includes(k)) out.push(`${where}: 「${k}」は台本の項目にありません（title・say・as・at・app・notice・screen・go・ai・shows・press・then・consult）`)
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
    let press: DemoPress | DemoSheetPress | DemoApprovalPress | DemoAppPress | undefined
    if (s.press !== undefined) {
      if (isObj(s.press) && s.press.sheet !== undefined) {
        if (typeof s.press.sheet === 'string' && (SHEET_BUTTONS as readonly string[]).includes(s.press.sheet) && Object.keys(s.press).length === 1) press = { sheet: s.press.sheet }
        else out.push(`${where}: press の sheet は本体の確かめの窓のボタン（${SHEET_BUTTONS.join(' / ')}）です`)
        if (!hasRuns) out.push(`${where}: 確かめの窓は、AI の実行（runs）が送る前に開きます。台本に runs を書いてください`)
      } else if (isObj(s.press) && s.press.approval !== undefined) {
        if ((APPROVAL_BUTTONS as readonly unknown[]).includes(s.press.approval) && Object.keys(s.press).length === 1 && world) press = { approval: String(s.press.approval) }
        else out.push(`${where}: press の approval は ${APPROVAL_BUTTONS.join(' / ')} です（world のある台本だけ）`)
      } else if (isObj(s.press) && str(s.press.app) && Object.keys(s.press).length === 1 && world) press = { app: str(s.press.app)! }
      else press = pressOf(s.press) ?? undefined
      if (!press && !(isObj(s.press) && (s.press.sheet !== undefined || s.press.approval !== undefined))) out.push(`${where}: press は { button: ボタンの文字, in: カードの文字 } で書いてください（前に押す物は first、書く物は fill: { 欄: 値 }）`)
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
    if (s.notice !== undefined && !(typeof s.notice === 'number' && world?.notice[s.notice - 1])) out.push(`${where}: notice は world の notice の何番目か（1から）です`)
    let ai: AiOutput | undefined
    if (s.ai !== undefined) {
      if (typeof s.ai !== 'string') out.push(`${where}: ai は AI の出力の記録のファイル（台本からの相対パス）で書いてください`)
      else ai = aiOutputOf(resolve(dirname(path), s.ai), s.ai, loaded, where, out, sources)
    }
    const person = loaded.data.people.find(p => p.id === as)!
    steps.push({
      title: stepTitle ?? '', say: typeof s.say === 'string' ? s.say : '', as, asName: person.name,
      screen: { id: screen.id, label: screen.label, entry: screen.entry, hello: screen.hello },
      ...(s.app === 'tasks' || s.app === 'inbox' ? { app: s.app } : {}), ...(typeof s.open === 'string' ? { open: s.open } : {}), ...(typeof s.notice === 'number' ? { notice: s.notice } : {}),
      ...(typeof s.at === 'string' ? { at: s.at } : {}), ...(Array.isArray(s.go) ? { go: s.go as string[] } : {}),
      ...(ai ? { ai } : {}), shows: checksOf(s.shows, where, out), ...(press ? { press } : {}), then,
      ...(consulted ? { consult: consulted } : {}),
    })
  })
  return out.length > 0 ? { ok: false, problems: out } : { ok: true, script: { title: title!, plugin: manifest.id, steps, sources, runs: runParts.runs, consult: runParts.consult, world } }
}
