/* eslint-disable react-refresh/only-export-components -- standalone demo page entry, never hot-reloaded as a module */
// The plugin kit's one-file demo host (plugin-kit/src/demo/export.ts builds this page and puts its data inline). The
// REAL renderer — AppShell with とまり on the left and the consultation chat on the right, the plugin frame with its
// bridge host, the mail card as the core's send confirmation — over a fake preload API; the plugin's own screen (its
// ui/ files) in the real frame; the sample company in memory (the kit's world and fake bridge, the same gate the kit
// tests against the server). No server, no AI, no network: the page's policy refuses it.
//
// - AI runs (run-event contract, shared/core/run-events.ts) play from the script through the kit's run player; ops the
//   app does not have yet reach it through the frame host's preview hook (`previewOps`, never passed by the app).
// - A run that waits to send opens the core's mail card (the real MailDraftCard) in a dialog; sending settles the run.
// - The consult is the real chat: a question sent there gets the scripted answer as a mocked chat-server turn, with
//   the real tool rows; each tool's result reaches the screen as the contract's consult events (consult.events).
// - The guide (left) walks the demo's script: it presses what the script says (on the screen, the mail card, the chat),
//   checks what the screen shows, and keeps the viewer's notes. It is the only part that is not ACB.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/i18n'
import '../../src/index.css'
import { useAppStore } from '../../src/stores/appStore'
import { useAuthStore } from '../../src/stores/authStore'
import { AppShell } from '../../src/app/AppShell'
import { MailDraftCard } from '../../src/features/chat/components/MailDraftCard'
import { Dialog, DialogCloseButton, DialogTitle } from '../../src/shared/ui/Dialog'
import { runCommand } from '../../src/shared/commands/commands'
import { markAgentLogNoticeSeen } from '../../src/shared/lib/agentLogNotice'
import { pluginTabId } from '../../src/features/plugins/model'
import { screensOfPackage } from '../../electron/features/plugins/screens'
import { summaryView } from '../../shared/record-views'
import { installElectronAPI, type ElectronAPI } from '../ui/fixtures/electron-api'
import type { OutboundMailView } from '../../../shared/types/outbound-mail'
import type { PluginBridgeAnswer } from '../../shared/plugin-bridge-ops'
import { createWorld } from '../../../plugin-kit/src/world'
import { createFakeBridge, frameAnswer } from '../../../plugin-kit/src/fake-bridge'
import { createRunPlayer, type SheetRequest } from '../../../plugin-kit/src/run-player'
import { createConsultChannel } from '../../../plugin-kit/src/consult-channel'
import { RUN_OPS, type PluginBridgeOp } from '../../../plugin-kit/src/contract'
import type { DemoData } from '../../../plugin-kit/src/demo/data'
import type { ConsultItem } from '../../../plugin-kit/src/demo/run-script'
import type { DemoCheck, DemoStep } from '../../../plugin-kit/src/demo/script'

const data = JSON.parse(document.getElementById('acb-demo-data')!.textContent!) as DemoData
const COMPANY = 'demo'
const ROOT = '/Users/demo/見本の会社'
const PORT = 1
const REF = { id: data.plugin.id, version: data.plugin.version }

try { localStorage.clear() } catch { /* a file page may have none */ }

// --- The sample company, the bridge's gate, the runs and the consult (the kit's, in memory) ----------------------
const newWorld = () => createWorld({ manifest: data.manifest, types: new Map(data.types), data: data.sample })
const world = newWorld()
const sheets = { current: null as SheetRequest | null, listeners: new Set<() => void>() }
const setSheet = (s: SheetRequest | null) => { sheets.current = s; for (const l of sheets.listeners) l() }
const newPlayer = () => createRunPlayer(data.runs, {
  now: () => Date.now(),
  act: async (recordId, act, by) => {
    const member = world.memberOf(by)
    const got = member && world.get(member, recordId)
    if (!member || !got || !got.ok) return `記録「${recordId}」がありません`
    const r = await world.act(member, { kind: 'ai' }, recordId, act.action, { expectedVersion: got.value.record.version, ...(act.args ? { args: act.args } : {}), ...(act.note ? { note: act.note } : {}) })
    return r.ok ? null : String(r.body.error)
  },
  // The core opens its send confirmation by itself (design decision #4), one at a time, for the run's owner.
  openSheet: request => { if (request.by === bridge.viewer && !sheets.current) setSheet(request) },
})
const player = newPlayer()
const channel = createConsultChannel({ now: () => Date.now() })
const bridge = createFakeBridge(world, { runs: player, consult: channel, viewer: data.steps[0]?.as ?? data.sample.viewer })
setInterval(() => { void player.pump() }, 150)

/** The ops the app does not have yet, answered by the kit's bridge (the real frame host hands them here). */
const previewOps = {
  names: Object.keys(RUN_OPS),
  call: async (op: string, args: unknown): Promise<PluginBridgeAnswer> => {
    const r = await bridge.onFrameMessage({ id: 0, op, args })
    if (!r) return { ok: false, error: { code: 'FAILED', message: 'うまくいきませんでした' } }
    const { id: _id, ...answer } = r
    void _id
    return answer
  },
}

/** Each `acb-plugin://<id>/<version>/ui/…` page as a local copy (the kit put its files inline). */
const frameUrls = new Map<string, string>()
const frameUrl = (src: string) => {
  const entry = src.slice(src.indexOf('/ui/') + 1)
  if (!frameUrls.has(entry)) frameUrls.set(entry, URL.createObjectURL(new Blob([data.frames[entry] ?? '<p>この画面はデモにありません</p>'], { type: 'text/html' })))
  return frameUrls.get(entry)!
}

// --- The core's send confirmation: the real mail card over the draft the run made --------------------------------
const draftOf = (s: SheetRequest, state: OutboundMailView['state'] = 'draft'): OutboundMailView => {
  const run = player.all().find(r => r.runId === s.runId)
  const member = world.memberOf(bridge.viewer)
  const got = run && member ? world.get(member, run.recordId) : null
  const fields: Record<string, unknown> = got && got.ok ? got.value.record.fields : {}
  const put = (t: string) => t.replace(/\{\{([a-z][a-z0-9_]*)\}\}/g, (_m, f: string) => (fields[f] == null ? '' : String(fields[f])))
  const c = s.sheet
  const to = c ? put(c.to) : ''
  return {
    id: `outbound_message-demo${s.waitId.replace(/\W/g, '').padStart(6, '0')}`, state, version: 1, hash: `sha256:${'d'.repeat(64)}`, channel: 'email',
    interactionId: null, from: 'demo@example.com', to: to ? [{ ref: `r${'1'.repeat(24)}`, email: to, name: to, source: 'thread', firstTime: false }] : [], cc: [],
    subject: c?.subject ? put(c.subject) : s.title, body: c ? put(c.body) : '', bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: null,
    sentAt: state === 'sent' ? new Date().toISOString() : null, providerMessageId: null, lastChangedBy: 'ai', updatedAt: new Date().toISOString(),
    ...(c?.attachments?.length ? { attachments: c.attachments.map((name, i) => ({ name, size: 120_000 + i, sha256: `${i}`.repeat(64).slice(0, 64), bytesDeleted: false })) } : {}),
  } as OutboundMailView
}
async function settleSheet(outcome: 'sent' | 'discarded') {
  const s = sheets.current
  if (!s) return
  await player.settle(s.runId, s.waitId, outcome === 'sent' ? (s.action === 'approve' ? 'approved' : 'sent') : 'discarded')
  sheetPressed(outcome === 'sent' ? (s.action === 'approve' ? '承認する' : '送る') : 'この下書きを捨てる')
  setTimeout(() => setSheet(null), outcome === 'sent' ? 900 : 0)
}

function SendSheet() {
  const sheet = useSyncExternalStore(cb => { sheets.listeners.add(cb); return () => { sheets.listeners.delete(cb) } }, () => sheets.current)
  if (!sheet) return null
  return (
    <Dialog onClose={() => setSheet(null)} labelledBy="demo-sheet-title" size="lg">
      <div className="flex items-start justify-between gap-2"><DialogTitle id="demo-sheet-title">{sheet.title}</DialogTitle><DialogCloseButton onClick={() => setSheet(null)} /></div>
      <p className="mt-1 text-small text-text-muted">宛先・件名・本文を本体の画面で確かめてから送ります。プラグインの画面からは送れません（デモなので、本物のメールは送りません）。</p>
      <div className="mt-3"><MailDraftCard card={{ id: `demo-${sheet.waitId}`, companyId: COMPANY, conversationId: null, draft: draftOf(sheet), byAi: true, at: new Date().toISOString() }} /></div>
    </Dialog>
  )
}

// --- The consult: a mocked chat-server turn per scripted question ------------------------------------------------
const encoder = new TextEncoder()
const sse = (chunk: unknown) => encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`)
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
let consultSeq = 0
const consultDone = new Set<string>()

function lastUserText(body: unknown): string {
  const messages = (body as { messages?: Array<{ role?: string; parts?: Array<{ type?: string; text?: string }>; content?: string }> })?.messages ?? []
  const last = [...messages].reverse().find(m => m.role === 'user')
  return (last?.parts?.filter(p => p.type === 'text').map(p => p.text ?? '').join('') ?? last?.content ?? '').trim()
}

function consultTurn(item: ConsultItem | undefined): Response {
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: unknown) => controller.enqueue(sse(chunk))
      const consultId = `c${++consultSeq}`
      send({ type: 'start', messageId: `assistant-demo-${consultId}` })
      send({ type: 'start-step' })
      if (!item) {
        send({ type: 'text-start', id: 't0' })
        send({ type: 'text-delta', id: 't0', delta: 'デモなので、用意した問いにだけ答えます。左の案内の「AI に聞けること」から選んでください。' })
        send({ type: 'text-end', id: 't0' })
      } else {
        channel.emit({ kind: 'consult_asked', consultId, text: item.q })
        // The AI's tool calls, as the real chat shows them (the line words come with the call, as main adds them).
        for (const [i, d] of item.does.entries()) {
          const toolCallId = `${consultId}-tool${i}`
          const display = { label: d.tool, running: `${d.tool}…`, many: `${d.tool}（{n} 回）` }
          send({ type: 'tool-input-available', toolCallId, toolName: `mcp__acb__${d.show ? 'show_on_screen' : 'record_action'}`, dynamic: true, providerExecuted: true, input: {}, providerMetadata: { acb: { display } } })
          await sleep(900)
          if (d.show) channel.emit({ kind: 'consult_show', consultId, ...d.show })
          if (d.act) {
            const member = world.memberOf(bridge.viewer)
            const got = member && world.get(member, d.act.record!)
            const r = member && got && got.ok ? await world.act(member, { kind: 'ai' }, d.act.record!, d.act.action, { expectedVersion: got.value.record.version, ...(d.act.args ? { args: d.act.args } : {}) }) : null
            if (r && r.ok) channel.emit({ kind: 'consult_changed', consultId, recordIds: [d.act.record!] })
          }
          send({ type: 'tool-output-available', toolCallId, dynamic: true, providerExecuted: true, output: 'ok' })
        }
        send({ type: 'text-start', id: 't1' })
        for (let i = 0; i < item.a.length; i += 12) { send({ type: 'text-delta', id: 't1', delta: item.a.slice(i, i + 12) }); await sleep(30) }
        send({ type: 'text-end', id: 't1' })
        channel.emit({ kind: 'consult_answered', consultId, text: item.a })
        consultDone.add(item.q)
      }
      send({ type: 'finish-step' })
      send({ type: 'finish', finishReason: 'stop' })
      controller.close()
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } })
}

const realFetch = window.fetch.bind(window)
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
  if (!url.startsWith(`http://127.0.0.1:${PORT}/`)) return realFetch(input, init)
  const path = new URL(url).pathname
  if (path === '/api/rate-limits') return json({ rateLimits: null })
  if (path.startsWith('/api/prompt-suggestion/')) return json({ suggestion: null })
  if (path === '/api/chat') {
    let body: unknown = null
    try { body = JSON.parse(typeof init?.body === 'string' ? init.body : '') } catch { /* not ours */ }
    const text = lastUserText(body)
    return consultTurn(data.consult.find(c => text.includes(c.q)))
  }
  return json({})
}

// --- The preload API -------------------------------------------------------------------------------------------
const noop = () => {}
const recordCard = (recordId: string) => {
  const member = world.memberOf(bridge.viewer)
  const got = member && world.get(member, recordId)
  if (!member || !got || !got.ok) return null
  const def = world.typeOf(member, got.value.record.type)
  const view = summaryView(got.value.record as never, def as never)
  const fields = Object.entries(got.value.record.fields).filter(([, v]) => v != null && v !== '').map(([k, v]) => ({ label: def?.fields[k]?.label ?? k, value: String(v) }))
  return { record: { ...view, typeLabel: def?.label ?? got.value.record.type }, version: got.value.record.version, fields, history: [], links: [] }
}
const api: Partial<ElectronAPI> = {
  getDepartments: async () => ({ success: true, data: [] }),
  sparseGetExclusions: async () => ({ success: true, enabled: false, excluded: [] }) as never,
  exists: async (path: string) => path === ROOT,
  readDirectoryTree: async () => [],
  readDirectory: async () => [],
  getMyDepartments: async () => ({ success: true, departmentIds: [] }),
  listSkills: async () => ({ success: true, skills: [] }) as never,
  getWriteAccess: async () => ({ version: 'v1', role: 'member', all: false, scopes: [] }) as never,
  getMyPrivateFolders: async () => ({ success: true, folders: [] }),
  gitLog: async () => ({ success: true, commits: [] }),
  getTaskList: async () => ({ success: true, data: { available: true, listDepartmentIds: null, items: [] } }) as never,
  getNotificationsState: async () => ({ available: true, myTurn: { total: 0, items: [], resting: 0 }, notices: { available: true, unread: 0, items: [] } }) as never,
  // The plugin's screens, read by the app's own reading of its declaration; every bridge call through the kit's gate.
  getPluginScreens: async () => {
    const s = screensOfPackage(REF, data.manifestText, new Set(data.packageFiles))
    return { success: true, screens: s ? [s] : [] }
  },
  callPluginBridge: async (_companyId: string, _plugin: unknown, op: string, args: unknown) => frameAnswer(await bridge.call(op as PluginBridgeOp, (args ?? {}) as Record<string, unknown>)),
  getRecordCard: async (_c: string, recordId: string) => { const c = recordCard(recordId); return (c ? { success: true, card: c } : { success: false, error: '（デモ）見本にない記録です' }) as never },
  listPersonSteps: async () => [],
  // The core's send confirmation answers from the run's draft; sending settles the run (nothing leaves the page).
  getOutboundMail: async () => (sheets.current ? { success: true, draft: draftOf(sheets.current) } : { success: false, offline: false, code: null, error: '（デモ）' }),
  getOutboundMailRecipients: async () => ({ success: false, offline: false, code: null, error: '（デモ）宛先の候補は読み込みません' }),
  sendOutboundMail: async () => {
    const s = sheets.current
    if (!s) return { success: false, offline: false, code: null, error: '（デモ）' }
    const sent = draftOf(s, 'sent')
    void settleSheet('sent')
    return { success: true, draft: sent, outcome: 'sent', message: '（デモ）送ったことにしました。本物のメールは送りません。' }
  },
  discardOutboundMail: async () => {
    const s = sheets.current
    if (!s) return { success: false, offline: false, code: null, error: '（デモ）' }
    void settleSheet('discarded')
    return { success: true, draft: draftOf(s, 'discarded' as OutboundMailView['state']) }
  },
  // The chat: the real panel over a mocked chat server (above).
  getChatServerInfo: async () => ({ port: PORT, authToken: 'demo' }),
  getClaudeCodeStatus: async () => ({ available: true, authenticated: true, cliPath: '/usr/local/bin/claude', version: 'demo', error: null, checkedAt: Date.now() }),
  getAuthMode: async () => 'claude-code',
  hasApiKey: async () => false,
  getPermissionMode: async () => 'auto',
  getChatSessionSummaries: async () => [],
  searchChatSessions: async () => [],
  getChatSession: async () => null,
  listBrowserPlans: async () => ({ ok: true, inbox: { plans: [], unsure: [] } }),
  getAgentInteractions: async () => [],
  getHandoff: async () => ({ status: 'waiting', message: '', canUpdate: false, pendingTurns: 0 }) as never,
  saveChatSession: async () => ({ status: 'saved', revision: 1 }) as never,
  flushChatSession: () => ({ status: 'saved', revision: 1 }) as never,
  voiceInput: {
    capabilities: async () => ({ available: false, reason: 'デモでは音声入力を使えません', retryable: false }),
    devices: async () => ({ ok: true, devices: [] }),
    start: async () => {}, stop: async () => {}, cancel: async () => {},
    onEvent: () => () => {},
  } as never,
  onRecordsChanged: () => noop,
}
installElectronAPI(api)

const me = data.sample.people.find(p => p.id === bridge.viewer) ?? data.sample.people[0]
markAgentLogNoticeSeen(me.id)
useAuthStore.setState({ user: { id: me.id, email: `${me.id}@example.com`, name: me.name, image: null, emailVerified: true } })
useAppStore.setState({ currentCompany: { id: COMPANY, name: '見本の会社（デモ）', rootPath: ROOT, departments: [], createdAt: new Date() } })
try {
  localStorage.setItem(`editor:${COMPANY}`, JSON.stringify({ openFiles: [], activeFilePath: null, leftTab: pluginTabId(REF) }))
  // The chat pane a little narrower than the first look, so the plugin's screen has the room (as a member would set it).
  const pane = (id: string) => ({ type: 'pane', id })
  localStorage.setItem(`layout:${COMPANY}`, JSON.stringify({ version: 2, trees: {
    screen: { type: 'split', id: 'screen', direction: 'row', children: [pane('side'), pane('chat')], sizes: [null, 380] },
    files: { type: 'split', id: 'files', direction: 'row', children: [pane('fileTree'), pane('editor')], sizes: [230, null] },
    middle: { type: 'split', id: 'middle', direction: 'column', children: [pane('tabs'), pane('bottom')], sizes: [null, 260] },
  } }))
} catch { /* a file page may have none */ }

// The chat pane is narrow, so its list of consultations opens over it: fold it once, as a member would.
const foldChatList = (tries = 40) => {
  const scrim = document.querySelector<HTMLButtonElement>('[aria-label="AIへの相談の一覧を閉じる"]')
  if (scrim) scrim.click()
  else if (tries > 0) setTimeout(() => foldChatList(tries - 1), 100)
}
foldChatList()

// --- The guide: the script walked step by step (the only part of the page that is not ACB) -----------------------
interface Note { step: number; stepTitle: string; screen: string; text: string; at: string }

/** The plugin frame of a step's screen, once it is in the page. */
function frameOf(step: DemoStep): HTMLIFrameElement | null {
  const title = step.screen.hello.context && 'recordId' in step.screen.hello.context
    ? data.manifest.ui?.recordSections.find(s => step.screen.label.includes(s.label))?.label
    : data.manifest.ui?.tab?.label
  return document.querySelector<HTMLIFrameElement>(`iframe[sandbox="allow-scripts"][title="${title ?? ''}"]`)
}
/** Show the step's screen: the plugin's tab, or the record whose card holds the section. */
async function showScreen(step: DemoStep) {
  const ctx = step.screen.hello.context as { slot?: string; recordId?: string } | undefined
  if (ctx?.slot === 'record_section' && ctx.recordId) {
    document.querySelector<HTMLButtonElement>('[data-destination-strip] button:not([data-destination^="plugin:"])')?.click()
    await runCommand('record.open', { recordId: ctx.recordId })
  } else document.querySelector<HTMLButtonElement>(`[data-destination="${pluginTabId(REF)}"]`)?.click()
}
const toFrame = (f: HTMLIFrameElement | null, m: Record<string, unknown>) => f?.contentWindow?.postMessage({ type: 'acb-demo', ...m }, '*')
const ready = new WeakSet<Window>()
const frameWaiters = new Set<{ resolve: (missing: string[]) => void; id: number }>()
let checkSeq = 0
/** The step's own press happened (by the viewer or by ［次へ］): who listens now. */
let onPressed: (() => void) | null = null
/** Sheet buttons the viewer pressed in a step that did not ask for them: the next sheet step takes them as its own. */
const ahead: string[] = []
let sheetStep: string | null = null
window.addEventListener('message', e => {
  const m = e.data as { type?: string; kind?: string; id?: number; missing?: string[] } | null
  if (!m || m.type !== 'acb-demo-frame' || !e.source) return
  if (m.kind === 'ready') ready.add(e.source as Window)
  if (m.kind === 'pressed') onPressed?.()
  if (m.kind === 'checked') for (const w of frameWaiters) if (w.id === m.id) { frameWaiters.delete(w); w.resolve(m.missing ?? []) }
})
/** A send / discard in the core's mail card: the sheet step's press (or one made ahead of the script). */
function sheetPressed(label: string) {
  if (sheetStep === label) onPressed?.()
  else ahead.push(label)
}
async function until(done: () => boolean, maxMs = 30_000) { const t = Date.now(); while (!done() && Date.now() - t < maxMs) await sleep(60) }
async function checkIn(step: DemoStep, list: DemoCheck[]): Promise<string[]> {
  if (list.length === 0) return []
  const f = frameOf(step)
  if (!f?.contentWindow) return list.map(c => `「${c.text}」`)
  const id = ++checkSeq
  return new Promise(resolve => { frameWaiters.add({ resolve, id }); toFrame(f, { kind: 'check', id, checks: list, wait: data.checkWaitMs }) })
}
/** Ask the consult a scripted question in the real chat (typed into its input and sent, as a member would). */
async function askInChat(q: string) {
  await runCommand('chat.insertText', { text: q }).catch(() => {})
  await sleep(300)
  const input = document.querySelector<HTMLElement>('.cm-content')
  input?.focus()
  input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }))
}
/** Press a button of the core's mail card in its dialog: 送る = ［確かめて送る］ then ［この内容で送る］ (the real confirmation). */
async function pressSheet(label: string): Promise<boolean> {
  const button = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent?.trim() === text && !b.disabled)
  if (label === 'やめる') { document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="閉じる"]')?.click(); if (sheets.current) setSheet(null); sheetPressed('やめる'); return true }
  if (label === 'この下書きを捨てる') { const b = button('捨てる'); b?.click(); return !!b }
  const first = button('確かめて送る')
  if (!first) return false
  first.click()
  await until(() => !!button('この内容で送る'), 3000)
  const second = button('この内容で送る')
  second?.click()
  return !!second
}

function Guide() {
  const [index, setIndex] = useState(0)
  const [state, setState] = useState<{ tone: 'wait' | 'ok' | 'ng'; text: string }>({ tone: 'wait', text: '画面を開いています…' })
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [pressed, setPressed] = useState(false)
  const [notes, setNotes] = useState<Note[]>([])
  const [note, setNote] = useState('')
  const step = data.steps[index]
  const press = step.press

  // Entering a step: its viewer, its screen, its button marked, what it shows checked; a press (by the viewer or by
  // ［次へ］) checks what the script says is seen after it.
  useEffect(() => {
    let live = true
    let wasPressed = false
    const afterPress = async () => {
      if (wasPressed || !live) return
      wasPressed = true
      setPressed(true)
      setState({ tone: 'wait', text: '画面が変わるのを待っています…' })
      const missing = await checkIn(step, step.then)
      if (!live) return
      setState(missing.length ? { tone: 'ng', text: `台本と画面が合いません（押したあと）: ${missing.join('、')} が見えません` } : { tone: 'ok', text: '台本どおりです。［次へ］で進みます' })
    }
    onPressed = () => { void afterPress() }
    sheetStep = press && 'sheet' in press ? press.sheet : null
    setPressed(false)
    void (async () => {
      setState({ tone: 'wait', text: '画面を開いています…' })
      bridge.viewAs(step.as)
      await showScreen(step)
      await until(() => !!frameOf(step)?.contentWindow && ready.has(frameOf(step)!.contentWindow!), 15_000)
      if (!live) return
      toFrame(frameOf(step), { kind: 'target', press: press && 'button' in press ? press : null })
      const missing = await checkIn(step, step.shows)
      if (!live || wasPressed) return
      if (missing.length) { setState({ tone: 'ng', text: `台本と画面が合いません（開いたとき）: ${missing.join('、')} が見えません` }); return }
      // The viewer pressed this step's sheet button ahead of the script: it is done.
      if (sheetStep && ahead[0] === sheetStep) { ahead.shift(); void afterPress(); return }
      setState({ tone: 'ok', text: press ? '光っている所を押すか、［次へ］で進みます' : step.consult ? '光っている問いを押すか、［次へ］で進みます' : '台本どおりです。［次へ］で進みます' })
    })()
    return () => { live = false; onPressed = null; sheetStep = null }
  }, [step, press])

  async function next() {
    if (busy || state.tone === 'ng') return
    setBusy(true)
    try {
      if (!pressed && (press || step.consult)) {
        if (press && 'button' in press) {
          toFrame(frameOf(step), { kind: 'press' })
          await until(() => pressedRef(), 8000)
          if (!pressedRef()) { setState({ tone: 'ng', text: `台本のボタン［${press.button}］が画面にありません` }); return }
        } else if (press && 'sheet' in press) {
          await until(() => pressedRef() || (!!sheets.current && !!document.querySelector('[role="dialog"]')), data.checkWaitMs)
          if (!pressedRef() && !(await pressSheet(press.sheet))) { setState({ tone: 'ng', text: `本体の送る前の確かめに［${press.sheet}］がありません` }); return }
        } else if (step.consult) {
          await askScripted(step.consult)
        }
      }
      // What pressing changed is checked (and shown) before moving on, whoever pressed.
      await until(() => document.getElementById('check')?.dataset.state !== 'wait' && pressedRef(), data.checkWaitMs + 5000)
      if (document.getElementById('check')?.dataset.state === 'ng') return
      await sleep(600)
      if (index < data.steps.length - 1) setIndex(index + 1)
      else { setDone(true); setState({ tone: 'ok', text: 'デモはここまでです' }) }
    } finally { setBusy(false) }
  }
  /** Whether this step's press happened (read from the page, so a press the viewer made counts too). */
  function pressedRef() { return document.getElementById('demo-guide')?.dataset.pressed === 'true' }
  /** A scripted question, asked in the real chat; it is this step's press once the answer is in. */
  async function askScripted(q: string) {
    await askInChat(q)
    await until(() => consultDone.has(q), data.checkWaitMs)
    if (step.consult === q) onPressed?.()
  }

  function restart() { location.reload() }
  function exportNotes() {
    const body = { kind: 'acb-kit/demo-feedback', demo: data.title, plugin: `${data.plugin.id}@${data.plugin.version}`, writtenAt: new Date().toISOString(), notes }
    const a = document.createElement('a')
    a.href = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(body, null, 2))}`
    a.download = `demo-feedback-${data.plugin.id}.json`
    document.body.append(a); a.click(); a.remove()
  }

  return (
    <aside id="demo-guide" data-pressed={pressed ? 'true' : 'false'} aria-label="デモの案内" style={{ width: 290, position: 'relative', zIndex: 2147483000 }} className="flex shrink-0 flex-col gap-3 overflow-y-auto border-r border-border bg-surface-sunken p-3 text-body text-text">
      <div className="flex items-center gap-2">
        <span className="rounded-pill bg-text px-2 text-caption font-semibold text-surface">デモ</span>
        <span className="text-caption text-text-muted">どこにもつながりません。右は本物の ACB の画面です</span>
      </div>
      <h1 className="text-title font-semibold">{data.title}</h1>
      <section className="rounded-card border border-border bg-surface-raised p-3" aria-live="polite">
        <p className="text-caption text-text-muted" id="step-count">{index + 1} / {data.steps.length}</p>
        <h2 id="step-title" className="text-body font-semibold">{done ? 'おしまい' : step.title}</h2>
        <p id="step-say" className="mt-1 text-small leading-relaxed">{done ? '見てくださってありがとうございました。' : step.say}</p>
        <p id="check" data-state={state.tone} className={`mt-2 rounded-control px-2 py-1 text-small ${state.tone === 'ng' ? 'bg-danger-bg text-danger-text' : state.tone === 'ok' ? 'bg-success-bg text-success-text' : 'bg-info-bg text-info-text'}`}>{state.text}</p>
        <div className="mt-2 flex gap-2">
          <button type="button" id="restart" className="rounded-control border border-border-control bg-surface px-3 py-1 text-small" onClick={restart}>最初から</button>
          <button type="button" id="next" disabled={busy || done} className="rounded-control bg-primary px-3 py-1 text-small font-semibold text-on-primary disabled:opacity-disabled" onClick={() => void next()}>{index === data.steps.length - 1 ? 'おしまい' : '次へ'}</button>
        </div>
      </section>
      {data.consult.length > 0 && (
        <section className="rounded-card border border-border bg-surface-raised p-3">
          <h2 className="text-small font-semibold">AI に聞けること（右の「AIへの相談」に送ります）</h2>
          <ul id="consult-asks" className="mt-2 grid gap-1">
            {data.consult.map(c => (
              <li key={c.q}><button type="button" data-acb-demo-target={step.consult === c.q && !pressed ? '' : undefined}
                style={step.consult === c.q && !pressed ? { outline: '3px solid #f5a524', outlineOffset: 2 } : undefined}
                className="w-full rounded-control border border-border px-2 py-1 text-left text-small hover:bg-surface-sunken" onClick={() => void askScripted(c.q)}>{c.q}</button></li>
            ))}
          </ul>
        </section>
      )}
      <section className="rounded-card border border-border bg-surface-raised p-3">
        <h2 className="text-small font-semibold">ここが分かりにくい</h2>
        <textarea aria-label="ここが分かりにくい" value={note} onChange={e => setNote(e.target.value)} style={{ height: 64 }} className="mt-2 w-full rounded-control border border-border-control bg-surface p-2 text-small" placeholder="例: このボタンを押すと何が起きるのか分からない" />
        <div className="mt-1 flex items-center gap-2">
          <button type="button" className="rounded-control border border-border-control bg-surface px-2 py-1 text-small" onClick={() => { if (note.trim()) { setNotes([...notes, { step: index + 1, stepTitle: step.title, screen: step.screen.label, text: note.trim(), at: new Date().toISOString() }]); setNote('') } }}>この画面の感想を残す</button>
          <span className="text-caption text-text-muted">{notes.length} 件</span>
          <button type="button" disabled={notes.length === 0} className="rounded-control border border-border-control bg-surface px-2 py-1 text-small disabled:opacity-disabled" onClick={exportNotes}>ファイルに書き出す</button>
        </div>
      </section>
    </aside>
  )
}


createRoot(document.getElementById('root')!).render(
  <div className="flex h-screen">
    <Guide />
    <div className="relative min-w-0 flex-1"><AppShell pluginPreview={{ frameUrl, previewOps }} /></div>
    <SendSheet />
  </div>,
)
