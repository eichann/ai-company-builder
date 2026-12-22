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
 *     - title: 朝 8 時
 *       clock: "08:00"                                       # a step started by a time (`when:`) at that time, its run replayed
 *       run: morning_check                                   # which one, only when several start at that time
 *       ai: ai/morning-check.json                            # what that run did (one action it may take: its tools and actions)
 *
 * A `clock` step is narration plus a recorded output: the demo's own clock does not move and nothing is scheduled; it only
 * says the output is an example of the step that starts at that time, and refuses an output that step may not write.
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
import { isTriggeredStep, parseYamlLite, stepRunMayWrite, type TypeDefinition } from '../contract'
import type { Loaded } from '../load'
import type { Slot } from '../preview-server'
import type { DemoClock } from './clock-band'

export interface DemoCheck { text: string; in?: string }
export interface DemoPress { button: string; in?: string }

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
  press?: DemoPress
  then: DemoCheck[]
  /** A step started by a time (`clock:`): the time, the plugin step and its label (the output is an example of its run). */
  clock?: DemoClock
}

export interface DemoScript { title: string; plugin: string; steps: DemoStep[]; sources: Array<{ where: string; text: string }> }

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
    if (!named) { out.push(`${where}: run「${String(s.run)}」は時刻で動く手順にありません（時刻で動く手順：${list}）`); return undefined }
    if (named.time.at !== at) { out.push(`${where}: 手順「${named.name}」が動くのは ${named.time.at} です（clock は ${at}）`); return undefined }
    return { at, step: named.name, label: named.step.label || named.name }
  }
  const due = timed.filter(t => t.time.at === at)
  if (due.length === 0) { out.push(`${where}: ${at} に動く手順がありません（時刻で動く手順：${list}）`); return undefined }
  if (due.length > 1) { out.push(`${where}: ${at} に動く手順が ${due.length} つあります。run でどれかを書いてください（${due.map(t => t.name).join('・')}）`); return undefined }
  return { at, step: due[0].name, label: due[0].step.label || due[0].name }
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
  const steps: DemoStep[] = []
  let as = loaded.data.viewer
  let screen: Slot | null = null
  y.steps.forEach((s, i) => {
    const where = `手順 ${i + 1}`
    if (!isObj(s)) { out.push(`${where}: title・say・screen などを持つ形で書いてください`); return }
    for (const k of Object.keys(s)) if (!['title', 'say', 'as', 'screen', 'ai', 'shows', 'press', 'then', 'clock', 'run'].includes(k)) out.push(`${where}: 「${k}」は台本の項目にありません（title・say・as・screen・ai・shows・press・then・clock・run）`)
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
    let press: DemoPress | undefined
    if (s.press !== undefined) {
      if (isObj(s.press) && str(s.press.button) && (s.press.in === undefined || str(s.press.in))) press = { button: str(s.press.button)!, ...(s.press.in !== undefined ? { in: str(s.press.in)! } : {}) }
      else out.push(`${where}: press は { button: ボタンの文字, in: カードの文字 } で書いてください`)
    }
    const then = checksOf(s.then, where, out)
    if (then.length > 0 && !press) out.push(`${where}: then は press のあとに見えるものです（press を書いてください）`)
    let ai: AiOutput | undefined
    if (s.ai !== undefined) {
      if (typeof s.ai !== 'string') out.push(`${where}: ai は AI の出力の記録のファイル（台本からの相対パス）で書いてください`)
      else ai = aiOutputOf(resolve(dirname(path), s.ai), s.ai, loaded, where, out, sources)
    }
    const clock = s.clock !== undefined || s.run !== undefined ? clockOf(s, loaded, where, out) : undefined
    if (clock) {
      if (press || then.length > 0) out.push(`${where}: 時刻で動く手順の場面（clock）には press・then は書けません（人が押す場面ではありません）`)
      if (s.ai === undefined) out.push(`${where}: clock の場面には、その手順の AI の出力の記録（ai）を書いてください`)
      else if (ai) {
        const record = loaded.data.records.find(r => r.id === ai!.record)!
        const step = loaded.world.manifest.steps[clock.step]
        if (!stepRunMayWrite(step, { kind: 'action', type: record.type, action: ai.action })) {
          out.push(`${where}: 手順「${clock.label}」では［${ai.actionLabel}］を実行できません。手順で使える道具（tools）と操作（actions）を確かめてください`)
        }
      }
    }
    const person = loaded.data.people.find(p => p.id === as)!
    steps.push({
      title: stepTitle ?? '', say: typeof s.say === 'string' ? s.say : '', as, asName: person.name,
      screen: { id: screen.id, label: screen.label, entry: screen.entry, hello: screen.hello },
      ...(ai ? { ai } : {}), shows: checksOf(s.shows, where, out), ...(press ? { press } : {}), then, ...(clock ? { clock } : {}),
    })
  })
  return out.length > 0 ? { ok: false, problems: out } : { ok: true, script: { title: title!, plugin: manifest.id, steps, sources } }
}
