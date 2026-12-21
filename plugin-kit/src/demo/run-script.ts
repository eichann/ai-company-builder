/**
 * The demo's AI runs (`runs:` in demo/script.yaml): for each step of the plugin, the events its run sends, as the FDE
 * writes them — by hand, or copied from a run on the test company later (see the README; stream B's TODO). Read into
 * the run player's script (run-player.ts) and checked against the run-event contract (shared/core/run-events.ts):
 * every event and every path through the answers must be what the real engine could send.
 *
 *   # demo/script.yaml
 *   runs:
 *     topic: runs/topic.yaml            # the step's name in plugin.yaml → its run file (relative to the script)
 *   consult:                            # the side consult's questions and answers (optional)
 *     - { q: この企画の弱いところは？, a: … }
 *
 *   # demo/runs/topic.yaml
 *   label: ネタを決める                  # optional (default: the step's label)
 *   events:
 *     - activity: 今週のニュースを集めています
 *       icon: search
 *     - show: { shape: topic_cards, title: ネタの候補, data: topic-cards.json }   # data: a JSON file, or inline
 *     - ask: どの案で進めますか？
 *       choices: { t1: 案1で進める, t2: 案2で進める }
 *       freeText: true
 *       then:                           # what follows each answer (by choice id; `text` for words), then the rest
 *         t2: [{ said_ai: 案2で組み立てます }]
 *     - act: { action: choose_topic, args: { topic: … } }   # the AI's change to the record (who: ai), as recorded
 *     - deliverable: { form: document, title: 企画メモ, lines: [ … ] }
 *     - confirm: { action: send, title: 依頼メールを送る }
 *       sheet: { to: guest@example.com, subject: …, body: … }    # what the core's sheet shows (demo only)
 *       then: { discarded: [{ said_ai: 送らずに止めました }] }
 *     - run_done: ネタが決まりました
 *
 * With the script's `world:` file (demo/assumed-ops.ts) a run may also `make: <document>` (one of the file's documents,
 * made for the run's record), and a `sheet:` may be a mail document's name: the sheet shows that very text.
 *
 * Every item may have `pause:` (ms before it; each kind has a default). The kinds a script may write are the runner's
 * and the facts that stand for the ledger (`deliverable`, `run_done`, `run_failed`); the server's answers (`answered`,
 * `confirmed`, `cancelled`) come from the viewer's taps, never from the script.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { callOf, reaches, parseRunEvent, parseYamlLite, runEventKindSpec, runEventsProblems, type RunEvent, type TypeDefinition } from '../contract'
import type { Loaded } from '../load'
import type { AssumedSeed } from './assumed-ops'
import type { RunScript, ScriptItem, ScriptedAct, ScriptedEvent, SheetContent } from '../run-player'

/** The kinds a script writes (the rest are the viewer's taps and the engine's own). */
export const SCRIPT_KINDS = ['activity', 'said_ai', 'show', 'ask', 'confirm', 'milestone', 'deliverable', 'run_done', 'run_failed'] as const
const PAUSE: Record<string, number> = { activity: 900, said_ai: 700, show: 600, ask: 500, confirm: 600, milestone: 400, deliverable: 600, run_done: 400, run_failed: 400, act: 300, make: 300 }
/** The field a kind's short form (`activity: 文`) fills. */
const TEXT_FIELD: Record<string, string> = { activity: 'text', said_ai: 'text', milestone: 'text', run_done: 'text', run_failed: 'text', ask: 'question' }
const MAX_PATHS = 200

/**
 * One scripted question to ACB's consultation (とまり / the consultation panel — never a panel of the plugin) and its
 * answer. `does`: the consult AI's tool calls while it answers, shown as tool lines in ACB's panel, each changing the
 * screen: `show` hands the screen data to draw (consult_show), `act` changes a record by an AI action (consult_changed).
 */
export interface ConsultItem {
  q: string; a: string; does: ConsultDoes[]
  /** Another question holding one of these words gets this answer too. */
  also?: string[]
  /** The record the answer is about: with another record open, the consult says so instead. */
  about?: string
}
/** `shorten` (with the script's `world:` file): the pointed part of a document, or this one, gets its shorter wording. */
export interface ConsultDoes { tool: string; show?: { shape: string; title?: string; data: unknown }; act?: ScriptedAct; shorten?: { recordId: string; documentId: string; blockId: string } }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

interface Ctx { loaded: Loaded; dir: string; file: string; out: string[]; sources: Array<{ where: string; text: string }>; deliverables: number; drafts: number; recordType: string | null; seed: AssumedSeed | null }

function readJson(ctx: Ctx, rel: string, where: string): unknown {
  const path = resolve(ctx.dir, rel)
  let text: string
  try { text = readFileSync(path, 'utf8') } catch { ctx.out.push(`${where}: 「${rel}」が読めません`); return null }
  ctx.sources.push({ where: rel, text })
  try { return JSON.parse(text) } catch { ctx.out.push(`${rel}: JSON として読めません`); return null }
}

function actOf(ctx: Ctx, v: unknown, where: string): ScriptedAct | null {
  if (!isObj(v) || !str(v.action)) { ctx.out.push(`${where}: act は { action: 操作, args: { … } } で書きます`); return null }
  const action = str(v.action)!
  const recordId = v.record === undefined ? null : str(v.record)
  const type: TypeDefinition | undefined = recordId
    ? ctx.loaded.world.types.get(ctx.loaded.data.records.find(r => r.id === recordId)?.type ?? '')
    : ctx.recordType ? ctx.loaded.world.types.get(ctx.recordType) : undefined
  if (recordId && !ctx.loaded.data.records.some(r => r.id === recordId)) { ctx.out.push(`${where}: 記録「${recordId}」は見本データにありません`); return null }
  const def = type && Object.prototype.hasOwnProperty.call(type.actions, action) ? type.actions[action] : undefined
  if (!def) { ctx.out.push(`${where}: 操作「${action}」は型にありません`); return null }
  if (!def.who.includes('ai')) { ctx.out.push(`${where}: 操作「${action}」は AI ができる操作ではありません（who に ai がありません）`); return null }
  if (!reaches(def, callOf({ kind: 'ai', runId: ctx.recordType === null ? null : 'run' }))) {
    ctx.out.push(ctx.recordType === null
      ? `${where}: 操作「${action}」は、AIへの相談からは呼べません（via に screen を入れてください）`
      : `${where}: 操作「${action}」は、手順の実行からは呼べません（via に run を入れてください）`)
    return null
  }
  const args = v.args === undefined ? {} : v.args
  if (!isObj(args) || Object.values(args).some(x => !['string', 'number', 'boolean'].includes(typeof x))) { ctx.out.push(`${where}: args は { 名前: 値 } で書きます`); return null }
  for (const k of Object.keys(args)) if (!(k in def.args)) ctx.out.push(`${where}: 操作「${action}」に args「${k}」はありません`)
  return { ...(recordId ? { record: recordId } : {}), action, args: args as ScriptedAct['args'], ...(typeof v.note === 'string' ? { note: v.note } : {}) }
}

function sheetOf(ctx: Ctx, v: unknown, where: string): SheetContent | undefined {
  if (v === undefined) return undefined
  if (typeof v === 'string') {
    const mail = ctx.seed?.documents[v]
    if (!mail || mail.kind !== 'mail') { ctx.out.push(`${where}: sheet の「${v}」は、world のファイルのメールの文書ではありません`); return undefined }
    const of = (kind: string) => mail.blocks.filter(b => b.kind === kind)
    const name = of('to_name')[0]?.text
    v = { to: name ? `${String(name)} <${String(of('to')[0]?.text)}>` : of('to')[0]?.text, subject: of('subject')[0]?.text, body: of('body').map(b => String(b.text)).join('\n\n'), attachments: of('attachment').map(b => b.text) }
  }
  if (!isObj(v) || !str(v.to) || !str(v.body)) { ctx.out.push(`${where}: sheet は { to: 宛先, subject: 件名, body: 本文, attachments: [ … ] } で書きます`); return undefined }
  const attachments = v.attachments === undefined ? [] : Array.isArray(v.attachments) && v.attachments.every(a => typeof a === 'string') ? v.attachments as string[] : null
  if (!attachments) ctx.out.push(`${where}: sheet の attachments はファイル名の並びです`)
  return { to: str(v.to)!, ...(str(v.subject) ? { subject: str(v.subject)! } : {}), body: String(v.body), ...(attachments && attachments.length ? { attachments } : {}) }
}

function itemsOf(ctx: Ctx, list: unknown, where: string): ScriptItem[] {
  if (!Array.isArray(list)) { ctx.out.push(`${where}: 出来事の並び（- で始まる行）で書きます`); return [] }
  const items: ScriptItem[] = []
  list.forEach((raw, i) => {
    const at = `${where} ${i + 1} 番目`
    if (typeof raw === 'string' && (SCRIPT_KINDS as readonly string[]).includes(raw)) raw = { [raw]: null }
    if (!isObj(raw)) { ctx.out.push(`${at}: 「種類: 中身」の形で書きます`); return }
    const kinds = Object.keys(raw).filter(k => !['pause', 'then', 'sheet', 'choices', 'freeText', 'icon', 'detail'].includes(k))
    if (kinds.length !== 1) { ctx.out.push(`${at}: 出来事の種類を1つ書きます（${[...SCRIPT_KINDS, 'act'].join('・')}）`); return }
    const kind = kinds[0]
    const pause = raw.pause === undefined ? PAUSE[kind] ?? 500 : raw.pause
    if (typeof pause !== 'number' || !Number.isInteger(pause) || pause < 0 || pause > 30_000) { ctx.out.push(`${at}: pause は 0〜30000（ミリ秒）です`); return }
    if (kind === 'act') { const act = actOf(ctx, raw.act, at); if (act) items.push({ pause, act }); return }
    if (kind === 'make') {
      if (typeof raw.make === 'string' && ctx.seed?.documents[raw.make]) items.push({ pause, make: raw.make })
      else ctx.out.push(`${at}: make は、台本の world のファイルの documents にある文書の名前です`)
      return
    }
    if (!(SCRIPT_KINDS as readonly string[]).includes(kind)) {
      ctx.out.push(runEventKindSpec(kind)
        ? `${at}: 「${kind}」は台本には書けません（見る人の操作や本体が出す出来事です）。書けるのは ${SCRIPT_KINDS.join('・')}・act`
        : `${at}: 「${kind}」は、まだ無い出来事の種類です。書けるのは ${SCRIPT_KINDS.join('・')}・act`)
      return
    }
    const value = raw[kind]
    const body: Record<string, unknown> = typeof value === 'string' && TEXT_FIELD[kind] ? { [TEXT_FIELD[kind]]: value } : isObj(value) ? { ...value } : value === null && (kind === 'run_done') ? {} : (() => { ctx.out.push(`${at}: ${kind} の中身は文か { … } です`); return {} })()
    for (const k of ['icon', 'detail', 'freeText'] as const) if (raw[k] !== undefined) body[k] = raw[k]
    if (kind === 'ask') {
      const c = raw.choices
      body.choices = isObj(c) ? Object.entries(c).map(([id, label]) => ({ id, label })) : Array.isArray(c) ? c : []
      if (body.freeText === undefined) body.freeText = false
    }
    if (kind === 'show' && typeof body.data === 'string' && body.data.endsWith('.json')) body.data = readJson(ctx, body.data, at)
    if (kind === 'deliverable') {
      body.id = `d${++ctx.deliverables}`
      if (Array.isArray(body.lines)) { body.preview = { lines: body.lines }; delete body.lines }
    }
    if (kind === 'confirm') {
      const action = body.action === 'approve' ? 'approve' : 'send'
      body.ref = { kind: action === 'send' ? 'mail_draft' : 'approval', id: `x${++ctx.drafts}` }
    }
    // The envelope and the wait's id are the player's, never the script's: a body cannot rename its kind or pick its id.
    for (const k of ['kind', 'seq', 'at', 'runId', 'waitId']) delete body[k]
    if (kind === 'ask' || kind === 'confirm') body.waitId = 'w0'
    const parsed = parseRunEvent({ ...body, seq: 1, at: '2026-01-01T00:00:00Z', runId: 'r', kind })
    if (!parsed.ok) { ctx.out.push(`${at}: ${parsed.notYet ? `「${kind}」はまだ無い種類です` : parsed.problem}`); return }
    const { seq: _s, at: _a, runId: _r, waitId: _w, ...event } = parsed.event as RunEvent & { waitId?: string }
    void _s; void _a; void _r; void _w
    const branches: Record<string, ScriptItem[]> = {}
    if (raw.then !== undefined) {
      if (!isObj(raw.then) || (kind !== 'ask' && kind !== 'confirm')) ctx.out.push(`${at}: then は ask と confirm にだけ書けます（{ 答え: [ … ] }）`)
      else for (const [key, l] of Object.entries(raw.then)) {
        const ok = kind === 'ask'
          ? ((body.choices as Array<{ id: string }>).some(c => c.id === key) || (key === 'text' && body.freeText === true))
          : ['sent', 'approved', 'discarded'].includes(key) && (key === 'discarded' || key === (body.action === 'approve' ? 'approved' : 'sent'))
        if (!ok) ctx.out.push(`${at}: then の「${key}」はこの${kind === 'ask' ? '問いの選ぶもの（または text）' : '確かめの結果（sent / approved / discarded）'}ではありません`)
        branches[key] = itemsOf(ctx, l, `${at} の then.${key}`)
      }
    }
    if (raw.sheet !== undefined && kind !== 'confirm') ctx.out.push(`${at}: sheet は confirm にだけ書けます`)
    const sheet = kind === 'confirm' ? sheetOf(ctx, raw.sheet, at) : undefined
    if (kind === 'confirm' && body.action === 'approve') ctx.out.push(`${at}: 承認の確かめ（action: approve）は、本物の画面のデモではまだ見せられません（送る確かめ action: send だけです）`)
    if (kind === 'confirm' && !sheet) ctx.out.push(`${at}: confirm には、本体の確かめの窓に出す sheet を書きます`)
    items.push({ pause, event: event as unknown as ScriptedEvent, ...(Object.keys(branches).length ? { branches } : {}), ...(sheet ? { sheet } : {}) })
  })
  return items
}

/** Every way through a run's answers, as the full record the engine would keep; each must pass the contract. */
function pathProblems(script: RunScript, recordId: string): string[] {
  const out = new Set<string>()
  let paths = 0
  const walk = (queue: ScriptItem[], events: Array<Record<string, unknown>>, waits: number) => {
    if (++paths > MAX_PATHS) return
    const ev = [...events]
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i]
      if (!('event' in item)) continue
      const spec = runEventKindSpec(item.event.kind)
      if (!spec?.opens) { ev.push({ ...item.event }); if (spec?.ends) break; continue }
      const waitId = `w${waits + 1}`
      ev.push({ ...item.event, waitId })
      const rest = queue.slice(i + 1)
      const answers: Array<[string, Record<string, unknown>]> = spec.opens === 'ask'
        ? [...(item.event.choices as Array<{ id: string }>).map(c => [c.id, { kind: 'answered', waitId, choice: c.id }] as [string, Record<string, unknown>]),
          ...(item.event.freeText ? [['text', { kind: 'answered', waitId, text: '（書いた答え）' }] as [string, Record<string, unknown>]] : [])]
        : [[item.event.action === 'approve' ? 'approved' : 'sent', { kind: 'confirmed', waitId, outcome: item.event.action === 'approve' ? 'approved' : 'sent' }], ['discarded', { kind: 'cancelled', waitId, reason: 'discarded' }]]
      for (const [key, closing] of answers) walk([...(item.branches?.[key] ?? []), ...rest], [...ev, closing], waits + 1)
      // A wait nobody can close is a way that stops there: it is checked as it stands.
      if (answers.length === 0) check(ev)
      return
    }
    if (!ev.some(e => runEventKindSpec(e.kind as string)?.ends)) ev.push({ kind: 'run_done' })
    check(ev)
  }
  const check = (ev: Array<Record<string, unknown>>) => {
    const full = ev.map((e, i) => {
      const r = parseRunEvent({ seq: i + 1, at: '2026-01-01T00:00:00Z', runId: 'r', ...e })
      if (!r.ok) throw new Error(r.notYet ? r.kind : r.problem)
      return r.event
    })
    for (const p of runEventsProblems(full)) out.add(p)
  }
  walk(script.items, [{ kind: 'run_started', record: { id: recordId }, step: { name: script.step, label: script.label } }], 0)
  const found = [...out]
  if (paths > MAX_PATHS) found.push(`答えの分かれ道が多すぎます（${MAX_PATHS} 通りまで）`)
  return found
}

/** The `runs:` and `consult:` of a script (`y` is the parsed script.yaml), or the problems as sentences. */
export function readRunScripts(y: Record<string, unknown>, scriptPath: string, loaded: Loaded, sources: Array<{ where: string; text: string }>, seed: AssumedSeed | null = null): { runs: RunScript[]; consult: ConsultItem[]; problems: string[] } {
  const problems: string[] = []
  const runs: RunScript[] = []
  const { manifest } = loaded.world
  if (y.runs !== undefined) {
    if (!isObj(y.runs)) problems.push('runs は { 手順の名前: ファイル } で書きます')
    else for (const [step, rel] of Object.entries(y.runs)) {
      const decl = Object.prototype.hasOwnProperty.call(manifest.steps, step) ? manifest.steps[step] : undefined
      if (!decl) { problems.push(`runs の「${step}」は plugin.yaml の steps にありません（${Object.keys(manifest.steps).join(' / ') || '手順がありません'}）`); continue }
      if (typeof rel !== 'string') { problems.push(`runs の「${step}」は実行の台本のファイル（台本からの相対パス）です`); continue }
      const path = resolve(dirname(scriptPath), rel)
      let text: string
      try { text = readFileSync(path, 'utf8') } catch { problems.push(`実行の台本「${rel}」が読めません`); continue }
      sources.push({ where: rel, text })
      const parsed = parseYamlLite(text)
      if (!parsed.ok) { problems.push(`${rel} の ${parsed.line} 行目: ${parsed.error}`); continue }
      const v = parsed.value
      if (!isObj(v)) { problems.push(`${rel}: label・events を持つ形で書きます`); continue }
      for (const k of Object.keys(v)) if (!['label', 'sealed', 'events'].includes(k)) problems.push(`${rel}: 「${k}」は実行の台本の項目にありません（label・sealed・events）`)
      const ctx: Ctx = { loaded, dir: dirname(path), file: rel, out: problems, sources, deliverables: 0, drafts: 0, recordType: decl.for.type, seed }
      const script: RunScript = { step, label: str(v.label) ?? decl.label, ...(v.sealed === true ? { sealed: true } : {}), items: itemsOf(ctx, v.events, rel) }
      // A sealed run's question is answered in the core's own place, which the demo does not have yet: it would wait forever.
      if (script.sealed && JSON.stringify(script.items).includes('"kind":"ask"')) problems.push(`${rel}: 封をした実行（sealed: true）には、まだ ask を書けません（画面からは答えられず、本体の答える場所がデモにまだ無いため）`)
      const record = loaded.data.records.find(r => r.type === decl.for.type)
      if (problems.length === 0) problems.push(...pathProblems(script, record?.id ?? `${decl.for.type}-000000`).map(p => `${rel}: ${p}`))
      runs.push(script)
    }
  }
  const consult: ConsultItem[] = []
  if (y.consult !== undefined) {
    if (!Array.isArray(y.consult)) problems.push('consult は { q: 問い, a: 答え, does: [ … ] } の並びで書きます')
    else y.consult.forEach((c, i) => {
      const where = `consult の ${i + 1} 番目`
      if (!(isObj(c) && str(c.q) && str(c.a) && str(c.q)!.length <= 2000 && str(c.a)!.length <= 4000)) { problems.push(`${where}: { q: 問い, a: 答え } で書きます（問いは 2000 字、答えは 4000 字まで）`); return }
      for (const k of Object.keys(c)) if (!['q', 'a', 'does', 'also', 'about'].includes(k)) problems.push(`${where}: 「${k}」は consult の項目にありません（q・a・does・also・about）`)
      const also = c.also === undefined ? [] : Array.isArray(c.also) && c.also.every(w => str(w)) ? c.also as string[] : null
      if (!also) problems.push(`${where}: also は言葉の並びです（この言葉が入った問いにも、同じ答えを出します）`)
      if (c.about !== undefined && !loaded.data.records.some(r => r.id === c.about)) problems.push(`${where}: about の記録「${String(c.about)}」は見本データにありません`)
      if (consult.some(x => x.q === str(c.q))) problems.push(`${where}: 同じ問いが2つあります（問いの文で答えを選ぶので、1つにします）`)
      const does: ConsultDoes[] = []
      const ctx: Ctx = { loaded, dir: dirname(scriptPath), file: 'script.yaml', out: problems, sources, deliverables: 0, drafts: 0, recordType: null, seed }
      if (c.does !== undefined && !Array.isArray(c.does)) problems.push(`${where}: does は道具の並び（- tool: 候補を出す …）で書きます`)
      else (c.does as unknown[] ?? []).forEach((d, j) => {
        const at = `${where} の does ${j + 1}`
        if (isObj(d) && isObj(d.shorten) && str(d.tool)) {
          const s = d.shorten
          if (seed?.documents[String(s.document)]?.blocks.some(b => b.id === s.block) && loaded.data.records.some(r => r.id === s.record)) does.push({ tool: str(d.tool)!, shorten: { recordId: String(s.record), documentId: seed.documents[String(s.document)].id, blockId: String(s.block) } })
          else problems.push(`${at}: shorten は { record, document, block } で、world のファイルにある文書と段落を書きます`)
          return
        }
        if (!isObj(d) || !str(d.tool) || str(d.tool)!.length > 40 || (d.show === undefined) === (d.act === undefined)) { problems.push(`${at}: { tool: 道具の名前（40 字まで）, show: { … } } か { tool, act: { record, action, args } } のどちらかで書きます`); return }
        if (d.show !== undefined) {
          const v = isObj(d.show) ? { ...d.show } : null
          if (v && typeof v.data === 'string' && v.data.endsWith('.json')) v.data = readJson(ctx, v.data, at)
          // The tool's result exactly as the screen will get it (contract version 2).
          const r = v && parseRunEvent({ ...v, kind: 'consult_show', consultId: 'c', seq: 1, at: '2026-01-01T00:00:00Z' })
          if (!r || !r.ok) { problems.push(`${at}: show は { shape: 形の名前, title: 見出し, data: JSON } です${r && !r.ok && !r.notYet ? `（${r.problem}）` : ''}`); return }
          const e = r.event as { shape: string; title?: string; data: unknown }
          does.push({ tool: str(d.tool)!, show: { shape: e.shape, ...(e.title ? { title: e.title } : {}), data: e.data } })
        } else {
          if (!isObj(d.act) || !str(d.act.record)) { problems.push(`${at}: act には、変える記録（record）を書きます（相談は実行の外なので、どの記録かを決めておきます）`); return }
          const act = actOf(ctx, d.act, at)
          if (act) does.push({ tool: str(d.tool)!, act })
        }
      })
      consult.push({ q: str(c.q)!, a: str(c.a)!, does, ...(also?.length ? { also } : {}), ...(typeof c.about === 'string' ? { about: c.about } : {}) })
    })
  }
  return { runs, consult, problems }
}
