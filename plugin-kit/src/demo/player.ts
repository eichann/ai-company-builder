/**
 * The demo's player: runs in the exported HTML (bundled by export.ts), with no server and no network.
 * The plugin's screens run in a sandboxed frame as in the app, answered by the kit's fake bridge over the sample
 * company in memory. ［次へ］ walks the script: it presses the step's button when the viewer has not, checks
 * what the script says is seen (and shows when the screens no longer match it), and moves on. The viewer may click
 * anything on the screens; ［最初から］ starts the sample company again. Notes (「ここが分かりにくい」) stay in
 * the page until written out as a JSON file.
 *
 * AI runs (the script's `runs:`): the run player (run-player.ts) plays each step's events to the screen through the
 * fake bridge, as the run engine will. When a run waits to send or approve, the core's sheet opens here, outside the
 * frame (the screen cannot touch it, and it sends nothing: it is the demo's stand-in for the core's own). The side
 * consult (`consult:`) answers only the questions the script wrote, beside the screen — no AI is in the demo.
 */
import { createFakeBridge } from '../fake-bridge'
import { createWorld } from '../world'
import { createRunPlayer, type RunScript, type SheetRequest } from '../run-player'
import type { PluginManifest, TypeDefinition } from '../contract'
import type { SampleData } from '../sample-data'
import type { DemoCheck, DemoStep } from './script'
import type { ConsultItem } from './run-script'

export interface DemoData {
  title: string
  plugin: { id: string; version: string; label: string }
  manifest: PluginManifest
  types: Array<[string, TypeDefinition]>
  sample: SampleData
  /** Screen entry → the frame's whole document. */
  frames: Record<string, string>
  steps: DemoStep[]
  runs: RunScript[]
  consult: ConsultItem[]
  /** How long a check waits for the screen (longer when AI runs play between a press and what it shows). */
  checkWaitMs: number
}

interface Note { step: number; stepTitle: string; screen: string; text: string; at: string }
type FrameMessage =
  | { kind: 'ready' }
  | { kind: 'target'; found: number }
  | { kind: 'pressed' }
  | { kind: 'press-failed' }
  | { kind: 'checked'; id: number; missing: string[] }

const data = JSON.parse(document.getElementById('acb-demo-data')!.textContent!) as DemoData
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const frame = $<HTMLIFrameElement>('frame')

let world = newWorld()
let player = newPlayer()
let bridge = createFakeBridge(world, { runs: player })
let index = 0
let pressed = false
let entering = 0
let port: MessagePort | null = null
let checkSeq = 0
const checks = new Map<number, (missing: string[]) => void>()
const notes: Note[] = []
let onPressed: (() => void) | null = null
/** The screen's document has loaded (told by the frame itself: the frame's first empty page never says so). */
let onFrameReady: (() => void) | null = null
/** Sheet presses the viewer made ahead of the script (the next sheet step takes them as its own). */
const ahead: string[] = []
/** The sheet open now (one at a time, as in the app). */
let sheet: SheetRequest | null = null
let sheetOpenedAt = 0

function newWorld() {
  return createWorld({ manifest: data.manifest, types: new Map(data.types), data: data.sample })
}

function newPlayer() {
  return createRunPlayer(data.runs, {
    now: () => Date.now(),
    // The AI's change, as the person whose PC runs it (the step's viewer), with the AI as the actor.
    act: async (recordId, act, by) => {
      const member = world.memberOf(by)
      const got = member && world.get(member, recordId)
      if (!member || !got || !got.ok) return `記録「${recordId}」がありません`
      const r = await world.act(member, { kind: 'ai' }, recordId, act.action, { expectedVersion: got.value.record.version, ...(act.args ? { args: act.args } : {}), ...(act.note ? { note: act.note } : {}) })
      return r.ok ? null : String(r.body.error)
    },
    openSheet: request => openSheet(request),
  })
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string | null>): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  for (const c of children) if (c !== null) e.append(c)
  return e
}

function toFrame(message: Record<string, unknown>) {
  frame.contentWindow?.postMessage({ type: 'acb-demo', ...message }, '*')
}

/** What the script says is seen, asked of the frame (it waits for the screen to draw, longer while AI runs play). */
function checkInFrame(list: DemoCheck[]): Promise<string[]> {
  if (list.length === 0) return Promise.resolve([])
  const id = ++checkSeq
  return new Promise(resolve => { checks.set(id, resolve); toFrame({ kind: 'check', id, checks: list, wait: data.checkWaitMs }) })
}

/** A step that went wrong stays wrong until the next step (a later check never covers it up). */
let broken = false
/** The step (its token) whose screen has loaded and got its bridge. */
let readyFor = -1

function setStatus(state: 'wait' | 'ok' | 'ng', text: string) {
  if (broken && state !== 'ng') return
  if (state === 'ng') broken = true
  const s = $('check')
  s.dataset.state = state
  s.textContent = text
}

async function verify(list: DemoCheck[], when: string): Promise<boolean> {
  if (list.length === 0) return true
  const missing = await checkInFrame(list)
  if (missing.length > 0) { setStatus('ng', `台本と画面が合いません（${when}）: ${missing.join('、')} が見えません`); return false }
  return true
}

window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow || !event.data || event.data.type !== 'acb-demo-frame') return
  const m = event.data as FrameMessage
  const press = data.steps[index].press
  const button = press && 'button' in press ? press.button : ''
  if (m.kind === 'checked') { checks.get(m.id)?.(m.missing); checks.delete(m.id) }
  else if (m.kind === 'ready') onFrameReady?.()
  else if (m.kind === 'pressed') { pressed = true; onPressed?.() }
  else if (m.kind === 'press-failed') setStatus('ng', `台本のボタン［${button}］が画面にありません`)
  // Not there yet is normal while the screen draws (［次へ］ waits for it); two or more is the script's to fix.
  else if (m.kind === 'target' && m.found > 1 && !pressed) setStatus('ng', `［${button}］が ${m.found} つあります（台本の in で絞ってください）`)
})

// ---- the core's sheet (the demo's stand-in: it sends nothing) ----------------------------------------------------

/** The sheet's button the step is about glows, like a screen's. */
function markSheet() {
  for (const b of Array.from(document.querySelectorAll('#sheet [data-acb-demo-target]'))) b.removeAttribute('data-acb-demo-target')
  const press = data.steps[index]?.press
  if (!sheet || pressed || !press || !('sheet' in press)) return
  const b = Array.from(document.querySelectorAll<HTMLButtonElement>('#sheet button')).find(x => x.textContent === press.sheet)
  b?.setAttribute('data-acb-demo-target', '')
}

/** Sheets of runs whose owner is not the one looking now: shown when they look again (a sheet is its owner's alone). */
const waiting: SheetRequest[] = []

function openSheet(request: SheetRequest) {
  if (sheet && sheet.waitId === request.waitId && sheet.runId === request.runId) return
  if (request.by !== bridge.viewer || sheet) {
    if (!waiting.some(w => w.runId === request.runId && w.waitId === request.waitId)) waiting.push(request)
    return
  }
  sheet = request
  sheetOpenedAt = Date.now()
  const c = request.sheet && fill(request.runId, request.sheet)
  const send = request.action === 'approve' ? '承認する' : '送る'
  $('sheet-title').textContent = request.title
  const rows = $('sheet-rows')
  rows.replaceChildren(
    el('dt', {}, request.action === 'approve' ? '承認する人' : '宛先'), el('dd', {}, c?.to ?? ''),
    ...(c?.subject ? [el('dt', {}, '件名'), el('dd', {}, c.subject)] : []),
    ...(c?.attachments?.length ? [el('dt', {}, '添付'), el('dd', {}, c.attachments.join('、'))] : []),
  )
  $('sheet-body').textContent = c?.body ?? ''
  const go = $<HTMLButtonElement>('sheet-go')
  go.textContent = send
  // Not pressable for a moment after it opens (design 4-1): a click meant for the screen never sends.
  go.disabled = true
  setTimeout(() => { if (sheet === request) go.disabled = false }, 500)
  $('sheet-wrap').hidden = false
  frame.inert = true
  markSheet()
  $<HTMLButtonElement>('sheet-cancel').focus()
}

/** The sheet's words with `{{field}}` read from the run's record (the core shows its own draft of that record). */
function fill(runId: string, content: NonNullable<SheetRequest['sheet']>): NonNullable<SheetRequest['sheet']> {
  const run = player.all().find(r => r.runId === runId)
  const member = world.memberOf(bridge.viewer)
  const got = run && member ? world.get(member, run.recordId) : null
  const fields: Record<string, unknown> = got && got.ok ? got.value.record.fields : {}
  const put = (t: string) => t.replace(/\{\{([a-z][a-z0-9_]*)\}\}/g, (_m, f: string) => (fields[f] == null ? '' : String(fields[f])))
  return { to: put(content.to), body: put(content.body), ...(content.subject ? { subject: put(content.subject) } : {}), ...(content.attachments ? { attachments: content.attachments.map(put) } : {}) }
}

function closeSheet() {
  sheet = null
  $('sheet-wrap').hidden = true
  frame.inert = false
}

/** A waiting sheet of the one looking now, if any (after a sheet closed or the viewer changed). */
function nextSheet() {
  if (sheet) return
  const i = waiting.findIndex(w => w.by === bridge.viewer)
  if (i >= 0) openSheet(waiting.splice(i, 1)[0])
}

async function settleSheet(outcome: 'done' | 'discarded') {
  const s = sheet
  if (!s) return
  const press = data.steps[index]?.press
  const label = outcome === 'done' ? (s.action === 'approve' ? '承認する' : '送る') : 'この下書きを捨てる'
  if (press && 'sheet' in press && press.sheet === label && !pressed) { pressed = true; onPressed?.() }
  // Pressed ahead of the script (in a step that does not press the sheet): the next sheet step counts it as done.
  else if (!(press && 'sheet' in press)) ahead.push(label)
  closeSheet()
  setTimeout(nextSheet, 0)
  await player.settle(s.runId, s.waitId, outcome === 'discarded' ? 'discarded' : s.action === 'approve' ? 'approved' : 'sent')
}

$('sheet-go').addEventListener('click', () => { if (Date.now() - sheetOpenedAt >= 500) void settleSheet('done') })
$('sheet-cancel').addEventListener('click', () => {
  const press = data.steps[index]?.press
  if (press && 'sheet' in press && press.sheet === 'やめる' && !pressed) { pressed = true; onPressed?.() }
  // Closing is not an answer: the run still waits (the screen can ask for the sheet again).
  closeSheet()
})
$('sheet-discard').addEventListener('click', () => { void settleSheet('discarded') })
document.addEventListener('keydown', e => { if (e.key === 'Escape' && sheet) closeSheet() })

// ---- the side consult (scripted questions and answers only) -------------------------------------------------------

/** The question being answered now: the next one waits for it (none is dropped). */
let consulting: Promise<void> = Promise.resolve()
function ask(item: ConsultItem): Promise<void> {
  consulting = consulting.then(() => answerConsult(item))
  return consulting
}
async function answerConsult(item: ConsultItem): Promise<void> {
  const log = $('consult-log')
  log.append(el('p', { class: 'consult-q' }, item.q))
  const a = el('p', { class: 'consult-a' })
  log.append(a)
  log.scrollTop = log.scrollHeight
  // The written answer, shown as it would arrive (a few characters at a time).
  for (let i = 0; i <= item.a.length; i += 3) { a.textContent = item.a.slice(0, i); log.scrollTop = log.scrollHeight; await new Promise(r => setTimeout(r, 18)) }
  a.textContent = item.a
  a.dataset.done = 'true'
}

function drawConsult() {
  const box = $('consult-asks')
  if (!box) return
  box.replaceChildren(...data.consult.map(item => {
    const b = el('button', { type: 'button', class: 'consult-chip' }, item.q)
    b.addEventListener('click', () => {
      const step = data.steps[index]
      if (step.consult === item.q && !pressed) {
        pressed = true
        const token = entering
        // Only the step that asked moves on (not one entered since, after ［最初から］ or ［次へ］).
        void ask(item).then(() => { if (token === entering) onPressed?.() })
        return
      }
      void ask(item)
    })
    return b
  }))
  markConsult()
}

function markConsult() {
  const step = data.steps[index]
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('.consult-chip'))) {
    if (step?.consult === b.textContent && !pressed) b.setAttribute('data-acb-demo-target', '')
    else b.removeAttribute('data-acb-demo-target')
  }
}

// ---- walking the script -----------------------------------------------------------------------------------------

/** After the step's button is pressed (by the viewer or by ［次へ］): what the script says is seen next. */
async function afterPress(step: DemoStep, token: number) {
  markSheet(); markConsult()
  setStatus('wait', '画面が変わるのを待っています…')
  const ok = await verify(step.then, '押したあと')
  if (token !== entering) return
  if (ok) setStatus('ok', '台本どおりです。［次へ］で進みます')
  $('next').focus()
}

async function applyAi(step: DemoStep): Promise<string | null> {
  const ai = step.ai!
  const member = world.memberOf(step.as)
  const got = member && world.get(member, ai.record)
  if (!member || !got || !got.ok) return `記録「${ai.record}」がありません`
  // Applied as the AI would have done it (who: ai), with the outputs it was recorded giving.
  const r = await world.act(member, { kind: 'ai' }, ai.record, ai.action, { expectedVersion: got.value.record.version, args: ai.args, ...(ai.note ? { note: ai.note } : {}) })
  return r.ok ? null : `${r.body.error}（${String(r.body.code ?? '')}）`
}

/** The screen of the step, unless it is already open (runs keep playing on the screen the viewer is on). */
const sameScreen = (i: number) => i > 0 && data.steps[i - 1].screen.id === data.steps[i].screen.id && data.steps[i - 1].as === data.steps[i].as && !data.steps[i].ai

async function enter(i: number) {
  const reuse = sameScreen(i) && readyFor === entering
  index = i
  const token = ++entering
  const step = data.steps[i]
  pressed = false
  broken = false
  onPressed = () => { void afterPress(step, token) }
  bridge.viewAs(step.as)
  nextSheet()
  $('step-count').textContent = `${i + 1} / ${data.steps.length}`
  $('step-title').textContent = step.title
  $('step-say').textContent = step.say
  $('step-as').textContent = `${step.asName}として見ています・画面: ${step.screen.label}`
  $<HTMLButtonElement>('next').textContent = i === data.steps.length - 1 ? 'おしまい' : '次へ'
  $<HTMLButtonElement>('next').disabled = false
  const aiBox = $('ai')
  aiBox.replaceChildren()
  aiBox.hidden = !step.ai
  markSheet(); markConsult()
  setStatus('wait', '画面を開いています…')
  if (step.ai) {
    const ai = step.ai
    const problem = await applyAi(step)
    if (token !== entering) return
    aiBox.append(...[
      el('p', { class: 'badge' }, 'AI の出力（記録）'),
      el('p', { class: 'muted' }, `${ai.recorded.from === '手書き' ? '手で書いた見本' : 'テスト会社で動かした AI の答え'}を、そのまま再生しています（${ai.recorded.on}）`),
      ai.says ? el('p', { class: 'says' }, ai.says) : null,
      el('p', { class: 'muted' }, `「${ai.actionLabel}」${ai.shown.map(([label, v]) => ` ${label}: ${String(v)}`).join('、')}`),
    ].filter(e => e !== null))
    if (problem) { setStatus('ng', `AI の出力（記録）が、いまの見本に当てはまりません: ${problem}`); showFrame(step, token); return }
  }
  if (reuse) { readyFor = token; void opened(step, token) } else showFrame(step, token)
  // The viewer already pressed this step's sheet button in an earlier step: it is done.
  const sp = step.press
  if (sp && 'sheet' in sp && ahead[0] === sp.sheet) { ahead.shift(); pressed = true; onPressed?.() }
}

/** The step's screen is there: mark its button, check what it shows. */
async function opened(step: DemoStep, token: number) {
  // The step's button glows (none when the step presses nothing on the screen: a kept screen forgets the last one).
  toFrame({ kind: 'target', press: step.press && 'button' in step.press ? step.press : null })
  const ok = await verify(step.shows, '開いたとき')
  if (token !== entering || pressed) return
  const press = step.press
  if (ok) setStatus('ok', press ? `光っている［${'button' in press ? press.button : press.sheet}］を押すか、［次へ］で進みます` : step.consult ? `光っている問いを押すか、［次へ］で進みます` : '台本どおりです。［次へ］で進みます')
}

function showFrame(step: DemoStep, token: number) {
  if (port) port.close()
  port = null
  onFrameReady = async () => {
    onFrameReady = null
    if (token !== entering || !frame.contentWindow) return
    readyFor = token
    const ch = new MessageChannel()
    port = ch.port1
    const mine = port
    port.onmessage = async e => {
      const reply = await bridge.onFrameMessage(e.data)
      if (reply && mine === port) mine.postMessage(reply)
    }
    frame.contentWindow.postMessage(step.screen.hello, '*', [ch.port2])
    await opened(step, token)
  }
  frame.srcdoc = data.frames[step.screen.entry]
}

async function next() {
  const step = data.steps[index]
  const button = $<HTMLButtonElement>('next')
  if ($('check').dataset.state === 'ng') return
  const press = step.press
  if (press || step.consult) {
    button.disabled = true
    const token = entering
    if (!pressed) {
      // The press is sent once its target is there: the screen loaded, the sheet opened (the run may still be playing).
      if (step.consult) {
        const item = data.consult.find(c => c.q === step.consult)!
        pressed = true
        await ask(item)
        if (token !== entering) return
        onPressed?.()
      } else if (press && 'sheet' in press) {
        await until(() => token !== entering || broken || sheet !== null, data.checkWaitMs)
        if (token !== entering || broken) { button.disabled = false; return }
        if (!sheet) { setStatus('ng', '本体の確かめの窓が開きませんでした（台本の runs に confirm がありますか？）'); button.disabled = false; return }
        const opened = sheet
        await until(() => token !== entering || sheet !== opened || Date.now() - sheetOpenedAt >= 500)
        if (token !== entering) return
        const b = sheet === opened ? Array.from(document.querySelectorAll<HTMLButtonElement>('#sheet button')).find(x => x.textContent === press.sheet && !x.disabled) : undefined
        if (!b) { setStatus('ng', `本体の確かめの窓に［${press.sheet}］がありません（承認の窓は［承認する］、送る窓は［送る］です）`); button.disabled = false; return }
        b.click()
      } else {
        await until(() => token !== entering || broken || readyFor === token)
        if (token !== entering || broken) { button.disabled = false; return }
        toFrame({ kind: 'press' })
      }
      await until(() => token !== entering || broken || pressed)
    }
    // What pressing changed is checked (and shown) before moving on, whoever pressed.
    await until(() => token !== entering || $('check').dataset.state !== 'wait')
    if (token !== entering || broken) { button.disabled = false; return }
    await new Promise(r => setTimeout(r, 700))
    if (token !== entering) return
  }
  if (index < data.steps.length - 1) await enter(index + 1)
  else finish()
}

function until(done: () => boolean, maxMs = Infinity): Promise<void> {
  const start = Date.now()
  return new Promise(resolve => { const tick = () => (done() || Date.now() - start > maxMs ? resolve() : setTimeout(tick, 50)); tick() })
}

function finish() {
  ++entering
  $('step-title').textContent = 'おしまい'
  $('step-say').textContent = '見てくださってありがとうございました。分かりにくかったところは、左の欄に書いてファイルに書き出してください。'
  $<HTMLButtonElement>('next').disabled = true
  setStatus('ok', 'デモはここまでです')
}

function restart() {
  closeSheet()
  waiting.length = 0
  ahead.length = 0
  world = newWorld()
  player = newPlayer()
  bridge = createFakeBridge(world, { runs: player })
  readyFor = -1
  const log = document.getElementById('consult-log')
  if (log) log.replaceChildren()
  void enter(0)
}

function addNote() {
  const box = $<HTMLTextAreaElement>('note-text')
  const text = box.value.trim()
  if (!text) return
  const step = data.steps[index]
  notes.push({ step: index + 1, stepTitle: step.title, screen: step.screen.label, text, at: new Date().toISOString() })
  box.value = ''
  $('note-list').append(el('li', {}, el('strong', {}, `${index + 1}. ${step.title}`), ` ${text}`))
  $('note-count').textContent = `${notes.length} 件`
  $<HTMLButtonElement>('note-export').disabled = false
}

function exportNotes() {
  const body = {
    kind: 'acb-kit/demo-feedback',
    demo: data.title,
    plugin: `${data.plugin.id}@${data.plugin.version}`,
    writtenAt: new Date().toISOString(),
    notes,
  }
  // A data: address, not a request: the file is made in this page and nothing is sent anywhere.
  const a = el('a', { href: `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(body, null, 2))}`, download: `demo-feedback-${data.plugin.id}.json` })
  document.body.append(a)
  a.click()
  a.remove()
}

// Runs play on even when no screen reads (so the core's sheet opens by itself, as decision #4 says).
setInterval(() => { void player.pump() }, 150)
$('next').addEventListener('click', () => { void next() })
$('restart').addEventListener('click', restart)
$('note-add').addEventListener('click', addNote)
$('note-export').addEventListener('click', exportNotes)
window.addEventListener('beforeunload', e => { if (notes.length > 0) e.preventDefault() })
drawConsult()
void enter(0)
