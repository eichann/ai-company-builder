/**
 * The demo's player: runs in the exported HTML (bundled by export.ts), with no server and no network.
 * The plugin's screens run in a sandboxed frame as in the app, answered by the kit's fake bridge over the sample
 * company in memory. ［次へ］ walks the script: it presses the step's button when the viewer has not, checks
 * what the script says is seen (and shows when the screens no longer match it), and moves on. The viewer may click
 * anything on the screens; ［最初から］ starts the sample company again. Notes (「ここが分かりにくい」) stay in
 * the page until written out as a JSON file.
 */
import { createFakeBridge, type RunFunction } from '../fake-bridge'
import { computeAnswerProblem, computeInputOf } from '../contract'
import { createWorld } from '../world'
import type { PluginManifest, TypeDefinition } from '../contract'
import type { SampleData } from '../sample-data'
import type { DemoCheck, DemoStep } from './script'
import { clockBandText } from './clock-band'

export interface DemoData {
  title: string
  plugin: { id: string; version: string; label: string }
  manifest: PluginManifest
  types: Array<[string, TypeDefinition]>
  sample: SampleData
  /** Screen entry → the frame's whole document. */
  frames: Record<string, string>
  steps: DemoStep[]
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
/**
 * The plugin's function files, put in the page as scripts of their own (export.ts, allowed by their hash): each is
 * pure, so the page runs it itself and the answer is held to the declared output as the kit and the server hold it.
 */
const pageFunctions: RunFunction = async (c, input, rows) => {
  const make = c.rule.kind === 'function' ? (globalThis as { __acbFunctions?: Record<string, unknown> }).__acbFunctions?.[c.rule.file] : undefined
  if (typeof make !== 'function') return { ok: false, message: '関数のファイルを動かせません' }
  let answer: unknown
  try {
    const f = make()
    if (typeof f !== 'function') return { ok: false, message: '関数の中でエラーになりました: function compute がありません' }
    answer = JSON.parse(JSON.stringify(f(JSON.parse(JSON.stringify(computeInputOf(c, input))), JSON.parse(JSON.stringify(rows)))))
  } catch (e) { return { ok: false, message: `関数の中でエラーになりました: ${e instanceof Error ? e.message : String(e)}` } }
  const problem = computeAnswerProblem(c, answer, new Set(Object.values(rows).flatMap(l => l.map(x => x.id))))
  return problem === null ? { ok: true, answer: answer as Record<string, unknown> } : { ok: false, message: problem }
}
let bridge = createFakeBridge(world, { runFunction: pageFunctions })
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

function newWorld() {
  return createWorld({ manifest: data.manifest, types: new Map(data.types), data: data.sample })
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

/** What the script says is seen, asked of the frame (it waits a few seconds for the screen to draw). */
function checkInFrame(list: DemoCheck[]): Promise<string[]> {
  if (list.length === 0) return Promise.resolve([])
  const id = ++checkSeq
  return new Promise(resolve => { checks.set(id, resolve); toFrame({ kind: 'check', id, checks: list }) })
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
  if (m.kind === 'checked') { checks.get(m.id)?.(m.missing); checks.delete(m.id) }
  else if (m.kind === 'ready') onFrameReady?.()
  else if (m.kind === 'pressed') { pressed = true; onPressed?.() }
  else if (m.kind === 'press-failed') setStatus('ng', `台本のボタン［${data.steps[index].press?.button}］が画面にありません`)
  // Not there yet is normal while the screen draws (［次へ］ waits for it); two or more is the script's to fix.
  else if (m.kind === 'target' && m.found > 1 && !pressed) setStatus('ng', `［${data.steps[index].press?.button}］が ${m.found} つあります（台本の in で絞ってください）`)
})

/** After the step's button is pressed (by the viewer or by ［次へ］): what the script says is seen next. */
async function afterPress(step: DemoStep, token: number) {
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

async function enter(i: number) {
  index = i
  const token = ++entering
  const step = data.steps[i]
  pressed = false
  broken = false
  onPressed = () => { void afterPress(step, token) }
  bridge.viewAs(step.as)
  $('step-count').textContent = `${i + 1} / ${data.steps.length}`
  $('step-title').textContent = step.title
  $('step-say').textContent = step.say
  $('step-as').textContent = `${step.asName}として見ています・画面: ${step.screen.label}`
  $<HTMLButtonElement>('next').textContent = i === data.steps.length - 1 ? 'おしまい' : '次へ'
  $<HTMLButtonElement>('next').disabled = false
  // A step started by a time: an example of that step's run (every other step hides the band again).
  const band = clockBandText(step)
  $('clock').textContent = band ?? ''
  $('clock').hidden = band === null
  const aiBox = $('ai')
  aiBox.replaceChildren()
  aiBox.hidden = !step.ai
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
  showFrame(step, token)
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
    if (step.press) toFrame({ kind: 'target', press: step.press })
    const ok = await verify(step.shows, '開いたとき')
    if (token !== entering || pressed) return
    if (ok) setStatus('ok', step.press ? `光っている［${step.press.button}］を押すか、［次へ］で進みます` : '台本どおりです。［次へ］で進みます')
  }
  frame.srcdoc = data.frames[step.screen.entry]
}

async function next() {
  const step = data.steps[index]
  const button = $<HTMLButtonElement>('next')
  if ($('check').dataset.state === 'ng') return
  if (step.press) {
    button.disabled = true
    const token = entering
    if (!pressed) {
      // The press is sent once the screen is there to receive it; the frame says when it could not find the button.
      await until(() => token !== entering || broken || readyFor === token)
      if (token !== entering || broken) { button.disabled = false; return }
      toFrame({ kind: 'press' })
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

function until(done: () => boolean): Promise<void> {
  return new Promise(resolve => { const tick = () => (done() ? resolve() : setTimeout(tick, 50)); tick() })
}

function finish() {
  ++entering
  $('step-title').textContent = 'おしまい'
  $('step-say').textContent = '見てくださってありがとうございました。分かりにくかったところは、左の欄に書いてファイルに書き出してください。'
  $<HTMLButtonElement>('next').disabled = true
  setStatus('ok', 'デモはここまでです')
}

function restart() {
  world = newWorld()
  bridge = createFakeBridge(world, { runFunction: pageFunctions })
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

$('next').addEventListener('click', () => { void next() })
$('restart').addEventListener('click', restart)
$('note-add').addEventListener('click', addNote)
$('note-export').addEventListener('click', exportNotes)
window.addEventListener('beforeunload', e => { if (notes.length > 0) e.preventDefault() })
void enter(0)
