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
// - The guide (one line above ACB) walks the demo's script: it presses what the script says (on the screen, the mail card, the chat),
//   checks what the screen shows, and keeps the viewer's notes. It is the only part that is not ACB.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/i18n'
import '../../src/index.css'
import './guide.css'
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
import type { NoticesState } from '../../shared/notifications-app'
import { emitter } from '../ui/fixtures/electron-api'
import type { ChatSession } from '../../shared/chat-history'
import type { OutboundMailView } from '../../../shared/types/outbound-mail'
import type { PluginBridgeAnswer } from '../../shared/plugin-bridge-ops'
import { createWorld } from '../../../plugin-kit/src/world'
import { createFakeBridge, frameAnswer } from '../../../plugin-kit/src/fake-bridge'
import { createRunPlayer, type SheetRequest } from '../../../plugin-kit/src/run-player'
import { pageFunctions } from '../../../plugin-kit/src/demo/page-functions'
import { createConsultChannel } from '../../../plugin-kit/src/consult-channel'
import { ASSUMED_OPS, createAssumedOps } from '../../../plugin-kit/src/demo/assumed-ops'
import { ApproverPhone } from './ApproverPhone'
import { OutsideLook } from './OutsideLook'
import { RUN_OPS, type PluginBridgeOp } from '../../../plugin-kit/src/contract'
import type { DemoData } from '../../../plugin-kit/src/demo/data'
import type { ConsultItem } from '../../../plugin-kit/src/demo/run-script'
import type { DemoCheck, DemoStep } from '../../../plugin-kit/src/demo/script'

const data = JSON.parse(document.getElementById('acb-demo-data')!.textContent!) as DemoData
const COMPANY = 'demo'
const ROOT = '/Users/demo/見本の会社'
const PORT = 1
const REF = { id: data.plugin.id, version: data.plugin.version }

// This demo company's own keys only: a page opened from a file may share its storage with other files.
try { for (const k of Object.keys(localStorage)) if (k.includes(`:${COMPANY}`)) localStorage.removeItem(k) } catch { /* a file page may have none */ }

// --- The sample company, the bridge's gate, the runs and the consult (the kit's, in memory) ----------------------
/** The story's clock (a step's `at`, Japan): what the sample company writes carries it, not the hour the demo is shown at. */
const story = { at: data.steps[0]?.at ?? null as string | null }
const storyNow = () => (story.at ? new Date(`${story.at}:00+09:00`) : new Date()).toISOString()
/** The app's own clock tells the story's time too (the chat's hours): the step's minute, then up to a minute of it. */
const RealDate = Date
let storySince = performance.now()
const setStory = (at: string) => { story.at = at; storySince = performance.now() }
if (story.at) {
  const appNow = () => new RealDate(`${story.at}:00`).getTime() + Math.min(55_000, performance.now() - storySince)
  window.Date = new Proxy(RealDate, {
    construct: (D, args: unknown[]) => (args.length === 0 ? new D(appNow()) : Reflect.construct(D, args) as Date),
    apply: () => new RealDate(appNow()).toString(),
    get: (D, k) => (k === 'now' ? appNow : Reflect.get(D, k)),
  })
}
const newWorld = () => createWorld({ manifest: data.manifest, types: new Map(data.types), data: data.sample, ...(story.at ? { now: storyNow } : {}) })
const world = newWorld()
/** The ops ACB does not have, played for this demo only (none when its script brings no `world:`): refused in the app. */
const approvalListeners = new Set<() => void>()
let approvalsSeen = 0
/** The record whose outside look is open (OutsideLook.tsx). */
let outsideOpen: string | null = null
const closeOutside = () => { outsideOpen = null; approvalsSeen++; for (const l of approvalListeners) l() }
const assumed = data.world ? createAssumedOps(world, data.world, {
  now: storyNow, later: (fn, ms) => { setTimeout(fn, ms) },
  openConsult: text => { void runCommand('chat.insertText', { text }).catch(() => {}) },
  openOutside: recordId => { outsideOpen = recordId; approvalsSeen++; for (const l of approvalListeners) l() },
  onChange: () => { approvalsSeen++; for (const l of approvalListeners) l() },
}) : null
const sheets = { current: null as SheetRequest | null, listeners: new Set<() => void>() }
const setSheet = (s: SheetRequest | null) => { sheets.current = s; for (const l of sheets.listeners) l() }
/** Confirmations that came while another was open, or of a run whose owner is not the one looking now. */
const waitingSheets: SheetRequest[] = []
/** The next waiting confirmation of the one looking now (after one closed, or the viewer changed). */
const nextSheet = () => {
  if (sheets.current) return
  const i = waitingSheets.findIndex(w => w.by === bridge.viewer)
  if (i >= 0) setSheet(waitingSheets.splice(i, 1)[0])
}
const newPlayer = () => createRunPlayer(data.runs, {
  now: () => performance.now(),
  stamp: storyNow,
  make: (recordId, document) => assumed?.make(document, recordId) ?? null,
  act: async (recordId, act, by) => {
    const member = world.memberOf(by)
    const got = member && world.get(member, recordId)
    if (!member || !got || !got.ok) return `記録「${recordId}」がありません`
    const r = await world.act(member, { kind: 'ai' }, recordId, act.action, { expectedVersion: got.value.record.version, ...(act.args ? { args: act.args } : {}), ...(act.note ? { note: act.note } : {}) })
    return r.ok ? null : String(r.body.error)
  },
  // The core opens its send confirmation by itself (design decision #4), one at a time, for the run's owner.
  openSheet: request => {
    if (request.by === bridge.viewer && !sheets.current) { setSheet(request); return }
    const same = (w: SheetRequest | null) => w?.runId === request.runId && w.waitId === request.waitId
    if (!same(sheets.current) && !waitingSheets.some(same)) waitingSheets.push(request)
  },
})
const player = newPlayer()
const channel = createConsultChannel({ now: () => Date.now() })
const contextListeners = new Set<() => void>()
channel.onContext(() => { for (const l of contextListeners) l() })
/** What the plugin's screen told ACB it shows, in words (the consult AI would read these again with the member's rights). */
function shownNow(): string {
  const { recordId, fields = [] } = channel.context ?? {}
  const member = world.memberOf(bridge.viewer)
  const got = recordId && member ? world.get(member, recordId) : null
  if (!member || !got || !got.ok) return ''
  const type = world.typeOf(member, got.value.record.type)
  return `${got.value.record.title}（${fields.map(f => type?.fields[f]?.label ?? f).join('・')}）`
}
const bridge = createFakeBridge(world, { runs: player, consult: channel, ...(assumed ? { assumed } : {}), runFunction: pageFunctions, viewer: data.steps[0]?.as ?? data.sample.viewer })
setInterval(() => { void player.pump() }, 150)

/** The ops the app does not have yet, answered by the kit's bridge (the real frame host hands them here). */
const previewOps = {
  names: [...Object.keys(RUN_OPS), ...(assumed ? Object.keys(ASSUMED_OPS) : [])],
  call: async (op: string, args: unknown): Promise<PluginBridgeAnswer> => {
    const r = await bridge.onFrameMessage({ id: 0, op, args })
    if (!r) return { ok: false, error: { code: 'FAILED', message: 'うまくいきませんでした' } }
    const { id: _id, ...answer } = r
    void _id
    return answer
  },
}

/**
 * Each `acb-plugin://<id>/<version>/ui/…` page as a local copy (the kit put its files inline). One set of copies per
 * opening (`openings`): a screen the script comes back to gets a new address, so the app mounts a new frame for it and
 * the screen reads the records again, as when a member opens it.
 */
const makeOpening = () => {
  const urls = new Map<string, string>()
  return (src: string) => {
    const entry = src.slice(src.indexOf('/ui/') + 1)
    if (!urls.has(entry)) urls.set(entry, URL.createObjectURL(new Blob([data.frames[entry] ?? '<p>この画面はデモにありません</p>'], { type: 'text/html' })))
    return urls.get(entry)!
  }
}
const openings = { current: { frameUrl: makeOpening(), previewOps }, listeners: new Set<() => void>() }
const openAgain = () => {
  channel.openScreen()
  openings.current = { frameUrl: makeOpening(), previewOps }; for (const l of openings.listeners) l() }

// --- The core's send confirmation: the real mail card over the draft the run made --------------------------------
/** What the viewer changed in the card (the draft is the core's own: the plugin's screen does not see it). */
const sheetEdits = new Map<string, { version: number; subject?: string; body?: string }>()
const editSheet = (s: SheetRequest, change: { subject?: string; body?: string }) => { const key = `${s.runId}${s.waitId}`; const e = sheetEdits.get(key); sheetEdits.set(key, { ...e, ...change, version: (e?.version ?? 1) + 1 }) }
const draftOf = (s: SheetRequest, state: OutboundMailView['state'] = 'draft'): OutboundMailView => {
  const edited = sheetEdits.get(`${s.runId}${s.waitId}`)
  const run = player.all().find(r => r.runId === s.runId)
  const member = world.memberOf(bridge.viewer)
  const got = run && member ? world.get(member, run.recordId) : null
  const fields: Record<string, unknown> = got && got.ok ? got.value.record.fields : {}
  const put = (t: string) => t.replace(/\{\{([a-z][a-z0-9_]*)\}\}/g, (_m, f: string) => (fields[f] == null ? '' : String(fields[f])))
  const c = s.sheet
  // `名前 <address>`, or the address alone.
  const [, toName, to] = /^(?:(.*?)\s*<)?([^<>]*)>?$/.exec(c ? put(c.to) : '') ?? ['', '', '']
  return {
    id: `outbound_message-demo${`${s.runId}${s.waitId}`.replace(/\W/g, '')}`, state, version: edited?.version ?? 1, hash: `sha256:${'d'.repeat(64)}`, channel: 'email',
    interactionId: null, from: 'demo@example.com', to: to ? [{ ref: `r${'1'.repeat(24)}`, email: to, name: toName || to, source: 'thread', firstTime: false }] : [], cc: [],
    subject: edited?.subject ?? (c?.subject ? put(c.subject) : s.title), body: edited?.body ?? (c ? put(c.body) : ''), bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: null,
    sentAt: state === 'sent' ? storyNow() : null, providerMessageId: null, lastChangedBy: edited ? 'human' : 'ai', updatedAt: storyNow(),
    ...(c?.attachments?.length ? { attachments: c.attachments.map((name, i) => ({ name, size: 120_000 + i, sha256: Array.from(name, ch => ch.charCodeAt(0).toString(16)).join('').padEnd(64, '0').slice(0, 64), bytesDeleted: false })) } : {}),
  } as OutboundMailView
}
async function settleSheet(outcome: 'sent' | 'discarded') {
  const s = sheets.current
  if (!s || s.by !== bridge.viewer) return
  await player.settle(s.runId, s.waitId, outcome === 'sent' ? (s.action === 'approve' ? 'approved' : 'sent') : 'discarded')
  sheetPressed(outcome === 'sent' ? (s.action === 'approve' ? '承認する' : '送る') : 'この下書きを捨てる')
  // The card says it was sent for a moment, then closes (only itself: another run's may have opened meanwhile).
  setTimeout(() => { if (sheets.current === s) setSheet(null); nextSheet() }, outcome === 'sent' ? 900 : 0)
}

/** Closing is not an answer: the run still waits, and the screen can ask for the confirmation again. */
function closeSheet() {
  setSheet(null)
  if (sheetStep === 'やめる') onPressed?.()
}

function SendSheet() {
  const sheet = useSyncExternalStore(cb => { sheets.listeners.add(cb); return () => { sheets.listeners.delete(cb) } }, () => sheets.current)
  if (!sheet) return null
  return (
    <Dialog onClose={closeSheet} labelledBy="demo-sheet-title" size="lg">
      <div className="flex items-start justify-between gap-2"><DialogTitle id="demo-sheet-title">{sheet.title}</DialogTitle><DialogCloseButton onClick={closeSheet} /></div>
      <p className="mt-1 text-small text-text-muted">宛先・件名・本文を本体の画面で確かめてから送ります。プラグインの画面からは送れません（デモなので、本物のメールは送りません）。</p>
      <div className="mt-3"><MailDraftCard key={`${sheet.runId}-${sheet.waitId}`} card={{ id: `demo-${sheet.runId}-${sheet.waitId}`, companyId: COMPANY, conversationId: null, draft: draftOf(sheet), byAi: true, at: new Date().toISOString() }} /></div>
    </Dialog>
  )
}

// --- The consult: a mocked chat-server turn per scripted question ------------------------------------------------
const encoder = new TextEncoder()
const sse = (chunk: unknown) => encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`)
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
let consultSeq = 0
/** How many times each question was answered to the end. */
const consultDone = new Map<string, number>()
/** The step that asks one of the questions listens for its answer, whoever sent it. */
let onAnswered: ((q: string) => void) | null = null

function lastUserText(body: unknown): string {
  const messages = (body as { messages?: Array<{ role?: string; parts?: Array<{ type?: string; text?: string }>; content?: string }> })?.messages ?? []
  const last = [...messages].reverse().find(m => m.role === 'user')
  return (last?.parts?.filter(p => p.type === 'text').map(p => p.text ?? '').join('') ?? last?.content ?? '').trim()
}

/** The scripted answer to a question: the question itself, or one that holds a word another answer also takes. */
const answerFor = (text: string) => data.consult.find(c => c.q === text) ?? data.consult.find(c => c.also?.some(w => text.includes(w)))
/** The open record's title, as the screen told ACB (null: none, or not one the member reads). */
function openRecord(): { id: string; title: string } | null {
  const id = channel.context?.recordId
  const member = world.memberOf(bridge.viewer)
  const got = id && member ? world.get(member, id) : null
  return got && got.ok ? { id: got.value.record.id, title: got.value.record.title } : null
}
/** Said instead of the script's answer when it would not be true of what is open now. */
function notAbout(item: ConsultItem): string | null {
  const open = openRecord()
  if (!item.about || open?.id === item.about) return null
  return `${open ? `いま開いているのは「${open.title}」です` : 'いまは、どの案件も開いていません'}。このデモで答えを用意してあるのは「${world.record(item.about)?.title ?? ''}」なので、そちらを開いてから聞いてください。`
}

function consultTurn(item: ConsultItem | undefined): Response {
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: unknown) => controller.enqueue(sse(chunk))
      const consultId = `c${++consultSeq}`
      // The person who asked, for the whole turn (the script may move on to another one's eyes meanwhile).
      const by = bridge.viewer
      send({ type: 'start', messageId: `assistant-demo-${consultId}` })
      send({ type: 'start-step' })
      if (!item) {
        send({ type: 'text-start', id: 't0' })
        send({ type: 'text-delta', id: 't0', delta: 'デモなので、用意した問いにだけ答えます。上の案内の「AI に聞けること」から選んでください。' })
        send({ type: 'text-end', id: 't0' })
      } else {
        channel.emit({ kind: 'consult_asked', consultId, text: item.q }, by)
        const open = assumed ? openRecord() : null
        if (open) {
          const line = `いま開いている「${open.title}」を読む`
          send({ type: 'tool-input-available', toolCallId: `${consultId}-look`, toolName: 'mcp__acb__record_get', dynamic: true, providerExecuted: true, input: {}, providerMetadata: { acb: { display: { label: line, running: `${line}…`, many: line } } } })
          await sleep(700)
          send({ type: 'tool-output-available', toolCallId: `${consultId}-look`, dynamic: true, providerExecuted: true, output: 'ok' })
        }
        const instead = notAbout(item)
        let said = instead ?? item.a
        // The AI's tool calls, as the real chat shows them (the line words come with the call, as main adds them).
        for (const [i, d] of (instead ? [] : item.does).entries()) {
          const toolCallId = `${consultId}-tool${i}`
          const display = { label: d.tool, running: `${d.tool}…`, many: d.tool }
          send({ type: 'tool-input-available', toolCallId, toolName: `mcp__acb__${d.show ? 'show_on_screen' : 'record_action'}`, dynamic: true, providerExecuted: true, input: {}, providerMetadata: { acb: { display } } })
          await sleep(900)
          if (d.show) channel.emit({ kind: 'consult_show', consultId, ...d.show }, by)
          let refused: string | null = null
          if (d.shorten) { refused = assumed ? assumed.shorten(d.shorten) : 'できません'; if (refused) said = `${refused}。ほかの段落を直したいときは、画面でその段落を押してください。` }
          if (d.act) {
            const member = world.memberOf(by)
            const got = member && world.get(member, d.act.record!)
            const r = member && got && got.ok ? await world.act(member, { kind: 'ai', consult: true }, d.act.record!, d.act.action, { expectedVersion: got.value.record.version, ...(d.act.args ? { args: d.act.args } : {}), ...(d.act.note ? { note: d.act.note } : {}) }) : null
            if (r && r.ok) channel.emit({ kind: 'consult_changed', consultId, recordIds: [d.act.record!] }, by)
            else refused = r ? String(r.body.error) : '記録がありません'
          }
          send(refused === null
            ? { type: 'tool-output-available', toolCallId, dynamic: true, providerExecuted: true, output: 'ok' }
            : { type: 'tool-output-error', toolCallId, dynamic: true, providerExecuted: true, errorText: refused })
        }
        send({ type: 'text-start', id: 't1' })
        for (let i = 0; i < said.length; i += 12) { send({ type: 'text-delta', id: 't1', delta: said.slice(i, i + 12) }); await sleep(30) }
        send({ type: 'text-end', id: 't1' })
        channel.emit({ kind: 'consult_answered', consultId, text: said }, by)
        consultDone.set(item.q, (consultDone.get(item.q) ?? 0) + 1)
        onAnswered?.(item.q)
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
  // The app names a consultation after its first answer; here after what is open.
  if (path === '/api/generate-title') return json({ title: assumed ? openRecord()?.title ?? '' : '' })
  if (path === '/api/chat') {
    let body: unknown = null
    try { body = JSON.parse(typeof init?.body === 'string' ? init.body : '') } catch { /* not ours */ }
    const text = lastUserText(body)
    return consultTurn(answerFor(text))
  }
  return json({})
}

// --- The preload API -------------------------------------------------------------------------------------------
const noop = () => {}
/** ACB's own お知らせ: one entry of the script's that moves on (the same id, newer words), in the real 受け箱. */
const noticesChanged = emitter<{ companyId: string }>()
const notice = { point: 0, read: false, at: '' }
function moveNotice(point: number) {
  if (point <= notice.point) return
  Object.assign(notice, { point, read: false, at: storyNow() })
  noticesChanged.emit({ companyId: COMPANY })
}
function noticesState(): NoticesState {
  const n = notice.point > 0 ? data.world?.notice[notice.point - 1] : undefined
  const items = n ? [{ id: 'notice-demo', kind: n.kind, recordId: n.recordId, recordType: world.record(n.recordId)?.type ?? '', recordTitle: n.title, version: notice.point, text: n.text, createdAt: notice.at, read: notice.read }] : []
  return { available: true, myTurn: { total: 0, items: [], resting: 0 }, notices: { available: true, unread: n && !notice.read ? 1 : 0, items } } as NoticesState
}
/** The entry at its last point opens the plugin's screen (the app opens the record's card there). */
document.addEventListener('click', e => {
  const row = e.target instanceof Element ? e.target.closest('[data-inbox-row]') : null
  const last = data.world?.notice.length ?? 0
  const n = data.world?.notice[last - 1]
  if (!row || !n || notice.point !== last || !row.textContent?.includes(n.title)) return
  e.preventDefault()
  e.stopPropagation()
  notice.read = true
  noticesChanged.emit({ companyId: COMPANY })
  const pressed = !!row.querySelector('[data-acb-demo-target]') || row.hasAttribute('data-acb-demo-target')
  void openFromNotice(n.recordId).then(() => { if (pressed) onPressed?.() })
}, true)
async function openFromNotice(recordId: string) {
  const step = data.steps[0]
  await showScreen(step)
  await until(() => !!frameOf(step)?.contentWindow && ready.has(frameOf(step)!.contentWindow!), 15_000)
  await askFrame(step, { kind: 'go', names: ['案件の一覧', world.record(recordId)?.title ?? ''] })
}
const recordCard = (recordId: string) => {
  const member = world.memberOf(bridge.viewer)
  const got = member && world.get(member, recordId)
  if (!member || !got || !got.ok) return null
  const def = world.typeOf(member, got.value.record.type)
  const view = summaryView(got.value.record as never, def as never)
  // A meeting's card shows what the AI read of it.
  const summary = got.value.record.fields.summary_text
  if (typeof summary === 'string') view.summary = summary
  const fields = Object.entries(got.value.record.fields).filter(([k, v]) => k !== 'summary_text' && v != null && v !== '').map(([k, v]) => ({ label: def?.fields[k]?.label ?? k, value: String(v) }))
  return { record: { ...view, typeLabel: def?.label ?? got.value.record.type }, version: got.value.record.version, fields, history: [], links: [] }
}
/** とまり's one conversation, kept for this page only. */
let tomariSession: ChatSession = { id: 'tomari-demo0000000000000000000000', companyId: COMPANY, title: 'とまり', messages: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as unknown as ChatSession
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
  // The sample's own tasks, so やること is a place someone works in.
  getTaskList: async () => ({ success: true, data: { available: true, listDepartmentIds: null, items: data.sample.records.filter(r => r.type === 'task' && r.fields?.assignee === bridge.viewer).map(r => ({
    id: r.id, type: 'task', typeLabel: 'やること', title: r.title, state: r.state, stateLabel: 'これから', version: 0, due: r.fields?.due ?? null, tags: [], turn: 'mine', waitingFor: null, personal: false, own: true, actingFor: null, bundle: null, finishedAt: null,
  })) } }) as never,
  getNotificationsState: async () => noticesState(),
  refreshNotifications: async () => noticesState() as never,
  watchNotifications: async () => {},
  onNotificationsChanged: noticesChanged.subscribe as never,
  getDecideState: async () => ({ status: 'ready', checkedAt: storyNow(), answer: { items: [], total: 0 } }) as never,
  markNotificationsRead: async () => { notice.read = true; noticesChanged.emit({ companyId: COMPANY }); return { success: true } as never },
  // The plugin's screens, read by the app's own reading of its declaration; every bridge call through the kit's gate.
  getPluginScreens: async () => {
    const s = screensOfPackage(REF, data.manifestText, new Set(data.packageFiles))
    return { success: true, screens: s ? [s] : [] }
  },
  callPluginBridge: async (_companyId: string, _plugin: unknown, op: string, args: unknown) => frameAnswer(await bridge.call(op as PluginBridgeOp, (args ?? {}) as Record<string, unknown>)),
  getRecordCard: async (_c: string, recordId: string) => { const c = recordCard(recordId); return (c ? { success: true, card: c } : { success: false, error: '（デモ）見本にない記録です' }) as never },
  getTaskCard: async (_c, recordId) => {
    const base = recordCard(recordId)
    const rec = world.record(recordId)
    if (!base || !rec) return { success: false, offline: false, error: '（デモ）見本にない記録です' }
    const f = rec.fields ?? {}
    const text = (k: string) => (typeof f[k] === 'string' ? f[k] : null)
    const person = (id: string | null) => data.sample.people.find(p => p.id === id)?.name.replace(/（.*）$/, '') ?? null
    const bundle = recordCard(String(rec.links?.bundle ?? ''))
    return { success: true, card: {
      record: { ...base.record, summary: '', state: rec.state, version: base.version }, due: text('due'), tags: [], purpose: text('purpose'), fields: [],
      roles: { assignee: true, requester: false, okGiver: false, reviewer: false }, names: { assignee: person(text('assignee')), requester: person(text('requested_by')), reviewer: null },
      reviewerId: null, assigneeId: text('assignee'), self: { id: bridge.viewer, name: person(bridge.viewer) }, whenDone: null, bundle: bundle?.record ?? null, teamMode: false, canSetBundle: false,
      origin: null, fromIncoming: false, review: null, actions: [], canSetTags: false, canEdit: { title: false, purpose: false }, okLine: null, prepSummary: null, prepared: [], files: [], localFiles: [], driveFiles: [],
      links: [], history: [], runs: [], people: [], wait: null, holidays: [],
    } }
  },
  listPersonSteps: async () => [],
  // The core's send confirmation answers from the run's draft; sending settles the run (nothing leaves the page).
  getOutboundMail: async () => (sheets.current ? { success: true, draft: draftOf(sheets.current) } : { success: false, offline: false, code: null, error: '（デモ）' }),
  getOutboundMailRecipients: async () => {
    if (!sheets.current) return { success: false, offline: false, code: null, error: '（デモ）' }
    const draft = draftOf(sheets.current)
    return { success: true, draft, recipients: { recipients: draft.to } } as never
  },
  addOutboundMailRecipient: async () => ({ success: false, offline: false, code: null, error: 'デモなので、宛先は足せません。' }),
  updateOutboundMail: async (_c, _id, edit) => {
    const s = sheets.current
    if (!s) return { success: false, offline: false, code: null, error: '（デモ）' }
    const e = edit as { subject?: string; body?: string; toRefs?: string[] }
    if (e.toRefs && e.toRefs.length === 0) return { success: false, offline: false, code: null, error: '宛先を1つは選んでください。' }
    editSheet(s, { ...(e.subject !== undefined ? { subject: e.subject } : {}), ...(e.body !== undefined ? { body: e.body } : {}) })
    return { success: true, draft: draftOf(s) }
  },
  openOutboundMailAttachment: async () => ({ success: false, offline: false, error: 'デモなので、添付のファイルは開けません。中身はプラグインの画面で読めます。' }),
  removeOutboundMailAttachment: async () => {
    return { success: false, offline: false, code: null, error: 'デモなので、付いているファイルは外せません。' }
  },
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
  // とまり, shown as to a member who has it on: its conversation starts empty and answers the scripted questions too.
  openTomari: async () => ({ offered: true, conversationId: 'tomari-demo0000000000000000000000' }),
  getTomariView: async () => ({ memo: [], compactions: [], health: 'ok', readOnly: false, revision: 1 }),
  getTomariSession: async () => tomariSession,
  saveTomariSession: async (_c, session) => { tomariSession = session; return { status: 'saved', revision: 1 } as never },
  flushTomariSession: () => ({ status: 'saved', revision: 1 }) as never,
  // The chat: the real panel over a mocked chat server (above).
  getChatServerInfo: async () => ({ port: PORT, authToken: 'demo' }),
  getClaudeCodeStatus: async () => ({ available: true, authenticated: true, cliPath: '/usr/local/bin/claude', version: 'demo', error: null, checkedAt: Date.now() }),
  getAuthMode: async () => 'claude-code',
  hasApiKey: async () => false,
  getPermissionMode: async () => 'auto',
  getChatSessionSummaries: async () => [],
  searchChatSessions: async () => [],
  getChatSession: async () => null,
  patchChatSession: async (_c: string, _id: string, patch: { title?: string }) => ({ title: patch.title ?? '', titleAutoGenerated: true }) as never,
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
/** Look as this person: the bridge's viewer and the app's signed-in member are always the same one. */
function viewAs(userId: string) {
  bridge.viewAs(userId)
  // A confirmation is its run's owner's alone: the one still open waits for them to be the one looking again.
  if (sheets.current && sheets.current.by !== userId) { waitingSheets.unshift(sheets.current); setSheet(null) }
  const p = data.sample.people.find(x => x.id === userId)
  if (p && useAuthStore.getState().user?.id !== p.id) {
    markAgentLogNoticeSeen(p.id)
    useAuthStore.setState({ user: { id: p.id, email: `${p.id}@example.com`, name: p.name, image: null, emailVerified: true } })
  }
  nextSheet()
}
viewAs(me.id)
useAppStore.setState({ currentCompany: { id: COMPANY, name: '見本の会社（デモ）', rootPath: ROOT, departments: [], createdAt: new Date() } })
try {
  localStorage.setItem(`editor:${COMPANY}`, JSON.stringify({ openFiles: [], activeFilePath: null, leftTab: data.steps[0]?.app ?? pluginTabId(REF) }))
  // The chat pane a little narrower than the first look, so the plugin's screen has the room (as a member would set it).
  const pane = (id: string) => ({ type: 'pane', id })
  localStorage.setItem(`layout:${COMPANY}`, JSON.stringify({ version: 2, trees: {
    screen: { type: 'split', id: 'screen', direction: 'row', children: [pane('side'), pane('chat')], sizes: [null, window.innerWidth < 1200 ? 330 : 380] },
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
/** The viewer's notes outlive ［最初から］ (a reload); this tab's alone. */
const NOTES_KEY = `acb-kit-demo-notes:${data.plugin.id}`
const keptNotes = (): Note[] => { try { return JSON.parse(sessionStorage.getItem(NOTES_KEY) ?? '[]') as Note[] } catch { return [] } }

/** The plugin frame of a step's screen, once it is in the page. */
function frameOf(step: DemoStep): HTMLIFrameElement | null {
  const title = step.screen.hello.context && 'recordId' in step.screen.hello.context
    ? data.manifest.ui?.recordSections.find(s => step.screen.label.includes(s.label))?.label
    : data.manifest.ui?.tab?.label
  // Only this opening's frame (the one before it may still be in the page for a moment).
  const at = openings.current.frameUrl(`acb-plugin://${REF.id}/${REF.version}/${step.screen.entry}`)
  return document.querySelector<HTMLIFrameElement>(`iframe[sandbox="allow-scripts"][title="${title ?? ''}"][src="${at}"]`)
}
/** Show the step's screen: the plugin's tab, or the record whose card holds the section. */
async function showScreen(step: DemoStep) {
  const ctx = step.screen.hello.context as { slot?: string; recordId?: string } | undefined
  if (ctx?.slot === 'record_section' && ctx.recordId) {
    document.querySelector<HTMLButtonElement>('[data-destination-strip] button:not([data-destination^="plugin:"]):not([data-destination="tomari"])')?.click()
    await runCommand('record.open', { recordId: ctx.recordId })
  } else document.querySelector<HTMLButtonElement>(`[data-destination="${pluginTabId(REF)}"]`)?.click()
}
const toFrame = (f: HTMLIFrameElement | null, m: Record<string, unknown>) => f?.contentWindow?.postMessage({ type: 'acb-demo', ...m }, '*')
const ready = new WeakSet<Window>()
const frameWaiters = new Set<{ resolve: (missing: string[]) => void; id: number }>()
let checkSeq = 0
/** The step's own press happened (by the viewer or by ［次へ］): who listens now. */
let onPressed: (() => void) | null = null
/** The viewer pressed something the script did not ask for: a step that then finds its button gone lets them go on. */
let strayed = false
const GO_ON = 'ここは、もう済んだか、いまは画面にありません。［次へ］で進みます'
/** Sheet buttons the viewer pressed in a step that did not ask for them: the next sheet step takes them as its own. */
const ahead: string[] = []
let sheetStep: string | null = null
window.addEventListener('message', e => {
  const m = e.data as { type?: string; kind?: string; id?: number; missing?: string[] } | null
  if (!m || m.type !== 'acb-demo-frame' || !e.source) return
  if (m.kind === 'ready') ready.add(e.source as Window)
  if (m.kind === 'pressed') onPressed?.()
  if (m.kind === 'strayed') strayed = true
  if (m.kind === 'checked') for (const w of frameWaiters) if (w.id === m.id) { frameWaiters.delete(w); w.resolve(m.missing ?? []) }
})
/** A send / discard in the core's mail card: the sheet step's press (or one made ahead of the script). */
function sheetPressed(label: string) {
  if (sheetStep === label) onPressed?.()
  else ahead.push(label)
}
async function until(done: () => boolean, maxMs = 30_000) { const t = performance.now(); while (!done() && performance.now() - t < maxMs) await sleep(60) }
const appButton = (name: string) => Array.from(document.querySelectorAll<HTMLElement>('.demo-acb button')).find(b => b.getClientRects().length > 0 && !b.hasAttribute('disabled') && (b.closest('[data-inbox-row]') ?? b).textContent?.includes(name) && b.textContent?.trim())
/** What is seen in ACB around the screen (a step of ACB's own place, or the demo's look at the outside). */
const inApp = (c: DemoCheck) => !!data.world && Array.from(document.querySelectorAll<HTMLElement>('.demo-acb, .demo-out')).some(e => e.innerText.includes(c.text))
async function checkIn(step: DemoStep, all: DemoCheck[]): Promise<string[]> {
  if (all.length === 0) return []
  let given = false
  // Seen around the screen, or in it (the frame looks for as long as the demo waits), whichever comes first.
  const around = until(() => given || all.every(inApp), step.app ? 15_000 : data.checkWaitMs).then(() => (all.every(inApp) ? [] : null))
  const inside = checkFrame(step, all).then(missing => (missing.length && all.every(inApp) ? [] : missing))
  const first = await Promise.race(data.world ? [inside, around.then(r => r ?? inside)] : [inside])
  given = true
  return first
}
async function checkFrame(step: DemoStep, list: DemoCheck[]): Promise<string[]> {
  // An entry of ACB's own opens the screen: its frame may still be on its way.
  if (step.app) await until(() => !!frameOf(step)?.contentWindow && ready.has(frameOf(step)!.contentWindow!), 15_000)
  const f = frameOf(step)
  if (!f?.contentWindow) return list.map(c => `「${c.text}」`)
  const id = ++checkSeq
  return new Promise(resolve => { frameWaiters.add({ resolve, id }); toFrame(f, { kind: 'check', id, checks: list, wait: data.checkWaitMs }) })
}
/** Ask the frame for one thing and wait for its answer ([]: yes / done). */
function askFrame(step: DemoStep, m: Record<string, unknown>): Promise<string[]> {
  const f = frameOf(step)
  if (!f?.contentWindow) return Promise.resolve(['no frame'])
  const id = ++checkSeq
  return new Promise(resolve => { frameWaiters.add({ resolve, id }); toFrame(f, { ...m, id }) })
}
const goTo = (step: DemoStep) => (step.go ? askFrame(step, { kind: 'go', names: step.go }) : Promise.resolve([]))
/** The step's button of ACB itself glows; pressing it is the step's press. */
let markedApp: HTMLElement | null = null
function markApp(name: string | null) {
  if (markedApp) { markedApp.removeAttribute('data-acb-demo-target'); markedApp.style.outline = ''; markedApp = null }
  const b = name ? appButton(name) : null
  if (!b) return
  markedApp = b
  b.setAttribute('data-acb-demo-target', '')
  Object.assign(b.style, { outline: '3px solid #f5a524', outlineOffset: '-2px' })
  // A row of お知らせ tells it once its screen is open (above).
  if (!b.closest('[data-inbox-row]')) b.addEventListener('click', () => { if (markedApp === b) { markApp(null); onPressed?.() } }, { once: true })
}
/** The approver's press, on their phone. */
let approvalStep: string | null = null
/** The approval on the phone: the oldest that waits. */
const askedFirst = () => assumed?.approvals().filter(a => a.state === 'pending').pop()
function decideApproval(id: string, label: string) {
  if (assumed?.decide(id, label === '承認する' ? 'approved' : 'sent_back', label === '承認する' ? undefined : '割引の理由をひとこと添えてください')) {
    // Done once nothing waits: a request of the viewer's own is answered on the phone too.
    if (approvalStep && !askedFirst()) onPressed?.()
  }
}
/** Ask the consult a scripted question in the real chat (typed into its input and sent, as a member would). */
async function askInChat(q: string) {
  await runCommand('chat.insertText', { text: q }).catch(() => {})
  await sleep(300)
  const input = Array.from(document.querySelectorAll<HTMLElement>('.cm-content')).find(e => e.getClientRects().length > 0)
  input?.focus()
  input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }))
}
/** Press a button of the core's mail card in its dialog: 送る = ［確かめて送る］ then ［この内容で送る］ (the real confirmation). */
async function pressSheet(label: string): Promise<boolean> {
  const button = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent?.trim() === text && !b.disabled)
  if (label === 'やめる') { document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="閉じる"]')?.click(); return true }
  if (label === 'この下書きを捨てる') { const b = button('捨てる'); b?.click(); return !!b }
  const first = button('確かめて送る')
  if (!first) return false
  first.click()
  await until(() => !!button('この内容で送る'), 3000)
  const second = button('この内容で送る')
  second?.click()
  return !!second
}

/** The steps whose recorded AI output was applied (each once), and what went wrong when it could not be. */
const aiApplied = new Map<number, string | null>()
/** A step's recorded AI output, written to the sample as the AI would have (who: ai). */
async function applyAi(index: number): Promise<string | null> {
  const { ai, as } = data.steps[index]
  if (!ai) return null
  if (aiApplied.has(index)) return aiApplied.get(index)!
  aiApplied.set(index, null)
  const member = world.memberOf(as)
  const got = member && world.get(member, ai.record)
  if (!member || !got || !got.ok) { aiApplied.set(index, `記録「${ai.record}」がありません`); return aiApplied.get(index)! }
  const r = await world.act(member, { kind: 'ai' }, ai.record, ai.action, { expectedVersion: got.value.record.version, args: ai.args, ...(ai.note ? { note: ai.note } : {}) })
  aiApplied.set(index, r.ok ? null : String(r.body.error))
  return aiApplied.get(index)!
}
/** Whether the step keeps the screen the step before it left open (runs keep playing on it). */
const keepsScreen = (i: number) => i > 0 && !data.steps[i].ai && data.steps[i - 1].screen.id === data.steps[i].screen.id && data.steps[i - 1].as === data.steps[i].as
let openedFor = 0

function Guide() {
  const [index, setIndex] = useState(0)
  const [state, setState] = useState<{ tone: 'wait' | 'ok' | 'ng'; text: string }>({ tone: 'wait', text: '画面を開いています…' })
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [pressed, setPressed] = useState(false)
  const [notes, setNotes] = useState<Note[]>(keptNotes)
  const [note, setNote] = useState('')
  const [more, setMore] = useState(false)
  const context = useSyncExternalStore(cb => { contextListeners.add(cb); return () => { contextListeners.delete(cb) } }, () => channel.context)
  const step = data.steps[index]
  const press = step.press
  useEffect(() => { try { sessionStorage.setItem(NOTES_KEY, JSON.stringify(notes)) } catch { /* a file page may have none */ } }, [notes])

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
      setState(missing.length && !strayed ? { tone: 'ng', text: `台本と画面が合いません（押したあと）: ${missing.join('、')} が見えません` } : { tone: 'ok', text: '台本どおりです。［次へ］で進みます' })
    }
    onPressed = () => { void afterPress() }
    sheetStep = press && 'sheet' in press ? press.sheet : null
    approvalStep = press && 'approval' in press ? press.approval : null
    approvalsSeen++; for (const l of approvalListeners) l()
    onAnswered = step.consult ? q => { if (q === step.consult) onPressed?.() } : null
    if (step.at) setStory(step.at)
    if (step.consult || step.app || (press && ('sheet' in press || 'approval' in press))) closeOutside()
    const later = step.notice ? setTimeout(() => moveNotice(step.notice!), 1800) : undefined
    setPressed(false)
    void (async () => {
      setState({ tone: 'wait', text: '画面を開いています…' })
      viewAs(step.as)
      const problem = await applyAi(index)
      if (!live) return
      if (problem) { setState({ tone: 'ng', text: `AI の出力（記録）が、いまの見本に当てはまりません: ${problem}` }); return }
      if (step.app) {
        document.querySelector<HTMLButtonElement>(`[data-destination="${step.app}"]`)?.click()
        openedFor = index
        if (step.open) await runCommand('record.open', { recordId: step.open }).catch(() => {})
        // Its way in ACB's own place (お知らせ's tab), pressed as the member would.
        for (const name of step.go ?? []) { await until(() => !!appButton(name), 3000); appButton(name)?.click(); await sleep(300) }
        const missing = await checkIn(step, step.shows)
        if (!live || wasPressed) return
        if (missing.length && !strayed) { setState({ tone: 'ng', text: `台本と画面が合いません（開いたとき）: ${missing.join('、')} が見えません` }); return }
        // The notice arrives first; what to press glows once it is there.
        if (step.notice) await until(() => !live || notice.point >= step.notice!, 6000)
        await sleep(400)
        if (!live || wasPressed) return
        if (press && 'app' in press) markApp(press.app)
        setState({ tone: 'ok', text: press ? '光っている所を押すか、［次へ］で進みます' : '台本どおりです。［次へ］で進みます' })
        return
      }
      if (openedFor !== index && !keepsScreen(index)) openAgain()
      openedFor = index
      await showScreen(step)
      await until(() => !!frameOf(step)?.contentWindow && ready.has(frameOf(step)!.contentWindow!), 15_000)
      if (!live) return
      // The step's frame, named for the screen test (the page may hold the tab's and a record card's at once).
      for (const f of Array.from(document.querySelectorAll('iframe[data-demo-screen]'))) f.removeAttribute('data-demo-screen')
      frameOf(step)?.setAttribute('data-demo-screen', '')
      await goTo(step)
      if (!live) return
      const onScreen = press && !('sheet' in press) && !('approval' in press) && !('app' in press) ? press : null
      toFrame(frameOf(step), { kind: 'target', press: onScreen })
      // The viewer went ahead of the script and did this already: it says so and goes on.
      if (press && !('sheet' in press) && step.then.length > 0 && (await askFrame(step, { kind: 'done', press: onScreen, checks: step.then })).length === 0) {
        if (live && !wasPressed) { wasPressed = true; setPressed(true); setState({ tone: 'ok', text: GO_ON }) }
        return
      }
      const missing = await checkIn(step, step.shows)
      if (!live || wasPressed) return
      if (missing.length && strayed) { wasPressed = true; setPressed(true); setState({ tone: 'ok', text: GO_ON }); return }
      if (missing.length) { setState({ tone: 'ng', text: `台本と画面が合いません（開いたとき）: ${missing.join('、')} が見えません` }); return }
      // The viewer pressed this step's sheet button ahead of the script: it is done.
      if (sheetStep && ahead[0] === sheetStep) { ahead.shift(); void afterPress(); return }
      setState({ tone: 'ok', text: press ? '光っている所を押すか、［次へ］で進みます' : step.consult ? '光っている問いを押すか、［次へ］で進みます' : index === data.steps.length - 1 ? 'ここまでです。どの画面も、このまま触れます' : '台本どおりです。［次へ］で進みます' })
    })()
    return () => { live = false; clearTimeout(later); if (step.notice) moveNotice(step.notice); markApp(null); onPressed = null; onAnswered = null; sheetStep = null; approvalStep = null }
  }, [index, step, press])

  async function next() {
    if (busy || state.tone === 'ng') return
    setBusy(true)
    try {
      if (!pressed && (press || step.consult)) {
        if (press && 'app' in press) {
          // Not before its press is listened for (the step may still be opening).
          await until(() => !!markedApp || pressedRef(), 8000)
          if (pressedRef()) return
          await until(() => !!appButton(press.app), 2000)
          appButton(press.app)?.click()
          await until(() => pressedRef(), 8000)
          if (!pressedRef()) { setState({ tone: strayed ? 'ok' : 'ng', text: strayed ? GO_ON : `台本の［${press.app}］が画面にありません` }); if (strayed) setPressed(true); return }
        } else if (press && 'approval' in press) {
          let waiting = askedFirst()
          if (!waiting && strayed) { setPressed(true); setState({ tone: 'ok', text: GO_ON }); return }
          if (!waiting) { setState({ tone: 'ng', text: '承認を待っているお願いがありません' }); return }
          for (; waiting; waiting = askedFirst()) decideApproval(waiting.id, press.approval)
          await until(() => pressedRef(), 3000)
        } else if (press && !('sheet' in press)) {
          await goTo(step)
          toFrame(frameOf(step), { kind: 'press' })
          await until(() => pressedRef(), 8000)
          if (!pressedRef() && strayed) { setPressed(true); setState({ tone: 'ok', text: GO_ON }); return }
          if (!pressedRef()) { setState({ tone: 'ng', text: `台本の［${press.button ?? Object.keys(press.fill ?? {})[0] ?? ''}］が画面にありません` }); return }
        } else if (press && 'sheet' in press) {
          // Closed without an answer: the run still waits, and the core shows its confirmation again.
          if (!sheets.current) for (const r of player.all()) { const wait = r.events.filter(e => e.kind === 'confirm').pop(); if (r.state === 'waiting' && r.by === bridge.viewer && wait?.kind === 'confirm') player.confirm(r.runId, wait.waitId, r.by) }
          await until(() => pressedRef() || (!!sheets.current && !!document.querySelector('[role="dialog"]')), strayed ? 1500 : data.checkWaitMs)
          if (!pressedRef() && !sheets.current && strayed) { setPressed(true); setState({ tone: 'ok', text: GO_ON }); return }
          if (!pressedRef() && !(await pressSheet(press.sheet))) { setState({ tone: 'ng', text: `本体の送る前の確かめに［${press.sheet}］がありません` }); return }
        } else if (step.consult) {
          await goTo(step)
          await askScripted(step.consult)
        }
      }
      // What pressing changed is checked (and shown) before moving on, whoever pressed.
      if (press || step.consult) await until(() => document.getElementById('check')?.dataset.state !== 'wait' && pressedRef(), data.checkWaitMs + 5000)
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
    const before = consultDone.get(q) ?? 0
    await askInChat(q)
    await until(() => (consultDone.get(q) ?? 0) > before, data.checkWaitMs)
    if ((consultDone.get(q) ?? 0) === before) { setState({ tone: 'ng', text: '「AIへの相談」から答えが返りませんでした' }); return }
  }

  function restart() { location.reload() }
  function exportNotes() {
    const body = { kind: 'acb-kit/demo-feedback', demo: data.title, plugin: `${data.plugin.id}@${data.plugin.version}`, writtenAt: new Date().toISOString(), notes }
    const a = document.createElement('a')
    a.href = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(body, null, 2))}`
    a.download = `demo-feedback-${data.plugin.id}.json`
    document.body.append(a); a.click(); a.remove()
  }

  const feedback = (
      <section className="rounded-card border border-border bg-surface-raised p-3">
        <h2 className="text-small font-semibold">ここが分かりにくい</h2>
        <textarea aria-label="ここが分かりにくい" value={note} onChange={e => setNote(e.target.value)} style={{ height: 64 }} className="mt-2 w-full rounded-control border border-border-control bg-surface p-2 text-small" placeholder="例: このボタンを押すと何が起きるのか分からない" />
        <div className="mt-1 flex items-center gap-2">
          <button type="button" className="rounded-control border border-border-control bg-surface px-2 py-1 text-small" onClick={() => { if (note.trim()) { setNotes([...notes, { step: index + 1, stepTitle: step.title, screen: step.screen.label, text: note.trim(), at: new Date().toISOString() }]); setNote('') } }}>この画面の感想を残す</button>
          <span className="text-caption text-text-muted">{notes.length} 件</span>
          <button type="button" disabled={notes.length === 0} className="rounded-control border border-border-control bg-surface px-2 py-1 text-small disabled:opacity-disabled" onClick={exportNotes}>ファイルに書き出す</button>
        </div>
      </section>
  )
  const glows = (q: string) => step.consult === q && !pressed
  const askButton = (q: string, look: string) => <button key={q} type="button" data-acb-demo-target={glows(q) ? '' : undefined} style={glows(q) ? { outline: '3px solid #f5a524', outlineOffset: 2 } : undefined} className={look} onClick={() => { setMore(false); void askScripted(q) }}>{q}</button>
  // The script no longer fits what the viewer did on their own: say so, and let them go on.
  const skip = state.tone === 'ng' && !busy && index < data.steps.length - 1 && <button type="button" id="skip" className="demo-bar-quiet" onClick={() => setIndex(index + 1)}>とばす</button>

  const at = step.at ? { day: `${Number(step.at.slice(5, 7))}/${Number(step.at.slice(8, 10))}（${'日月火水木金土'[new Date(`${step.at.slice(0, 10)}T00:00:00Z`).getUTCDay()]}）`, time: step.at.slice(11) } : null
  return (
    <aside id="demo-guide" data-pressed={pressed ? 'true' : 'false'} aria-label="デモの案内" className="demo-bar">
      <div className="demo-bar-when"><span className="demo-bar-small">デモ {at?.day}</span>{at && <span className="demo-bar-clock">{at.time}</span>}</div>
      <div aria-live="polite">
        <p className="demo-bar-title"><span id="step-count" className="demo-bar-small">{index + 1} / {data.steps.length}</span>{'　'}<span id="step-title">{done ? 'おしまい' : step.title}</span></p>
        <p id="step-say" className="demo-bar-say">{done ? '見てくださってありがとうございました。どの画面も、このまま触れます。' : step.say}</p>
        {step.ai && !done && (
          <div id="ai" className="demo-bar-ai">
            <b className="badge">AI の出力（記録）</b>
            <span>{step.ai.recorded.from === '手書き' ? '手で書いた見本' : 'テスト会社で動かした AI の答え'}（{step.ai.recorded.on}）を、そのまま再生しています。「{step.ai.actionLabel}」{step.ai.shown.map(([label, v]) => ` ${label}: ${String(v)}`).join('、')}{step.ai.says ? `。${step.ai.says}` : ''}</span>
          </div>
        )}
        <div className="demo-bar-line">
          <div id="consult-now">{step.consult && !done && !more && askButton(step.consult, 'demo-bar-ask')}</div>
          <p id="check" data-state={state.tone} className="demo-bar-check">{state.text}</p>
          {context?.recordId && <p id="screen-context" hidden={!more} className="demo-bar-check">画面が ACB に伝えている「いま見せている物」: {shownNow()}</p>}
        </div>
      </div>
      <div className="demo-bar-buttons">
        <button type="button" id="demo-more" aria-expanded={more} className="demo-bar-quiet" onClick={() => setMore(!more)}>AI に聞けること・感想</button>
        <button type="button" id="restart" className="demo-bar-quiet" onClick={restart}>最初から</button>
        {skip}
        <button type="button" id="next" disabled={busy || done} className="demo-bar-next" onClick={() => void next()}>{index === data.steps.length - 1 ? 'おしまい' : '次へ'}</button>
      </div>
      {more && (
        <div className="demo-more">
          <section className="rounded-card border border-border bg-surface-raised p-3">
            <h2 className="text-small font-semibold">AI に聞けること（右の「AIへの相談」に送ります）</h2>
            <div id="consult-asks" className="mt-2 grid gap-1">{data.consult.map(c => askButton(c.q, 'w-full rounded-control border border-border px-2 py-1 text-left text-small hover:bg-surface-sunken'))}</div>
          </section>
          {feedback}
          <p className="text-caption text-text-muted">どこにもつながりません。この帯と、「デモ」と書いた窓のほかは、本物の ACB の画面です。人・会社・金額は、すべて作りものです。</p>
        </div>
      )}
    </aside>
  )
}

/** The oldest approval that waits, as the approver sees it on their phone: what is asked, before and after. */
function Phone() {
  useSyncExternalStore(cb => { approvalListeners.add(cb); return () => { approvalListeners.delete(cb) } }, () => approvalsSeen)
  const waiting = askedFirst()
  if (!waiting?.recordId) return null
  const rec = world.record(waiting.recordId)
  const name = (id: string | undefined) => data.sample.people.find(p => p.id === id)?.name.replace(/（.*）$/, '') ?? ''
  const fields = new Map(data.types).get(rec?.type ?? '')?.fields ?? {}
  const shown = (v: unknown) => (typeof v === 'number' ? v.toLocaleString('ja-JP') : v == null ? '' : String(v))
  const word = (f: string, v: unknown) => fields[f]?.optionLabels?.[String(v)] ?? shown(v)
  const lines = Object.entries((waiting.input.fields ?? {}) as Record<string, unknown>).filter(([f, v]) => rec?.fields?.[f] !== v).map(([f, v]) => ({ label: fields[f]?.label ?? f, before: word(f, rec?.fields?.[f]), after: word(f, v) }))
  return <ApproverPhone request={{ id: waiting.id, approver: `${name(waiting.waitingFor[0])}さん`, asker: `${name(waiting.requestedBy)}さん`, title: rec?.title ?? '', lines }} glow={approvalStep} onPress={label => decideApproval(waiting.id, label)} />
}

/** The demo-only look at the outside systems, beside the screen. */
function Outside() {
  useSyncExternalStore(cb => { approvalListeners.add(cb); return () => { approvalListeners.delete(cb) } }, () => approvalsSeen)
  const rec = outsideOpen ? world.record(outsideOpen) : null
  const entry = data.world?.look
  if (!assumed || !rec || !entry || !data.frames[entry]) return null
  return <OutsideLook html={data.frames[entry]} look={{ recordId: rec.id, systems: assumed.outsideOf(rec.type) }} onClose={closeOutside} />
}

function Page() {
  const pluginPreview = useSyncExternalStore(cb => { openings.listeners.add(cb); return () => { openings.listeners.delete(cb) } }, () => openings.current)
  return (
    <div className="demo-page">
      <Guide />
      <div className="demo-acb"><AppShell pluginPreview={pluginPreview} /><Phone /><Outside /></div>
      <SendSheet />
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Page />)
