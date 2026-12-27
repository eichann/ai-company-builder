/* eslint-disable react-refresh/only-export-components -- standalone demo page entry, never hot-reloaded as a module */
// The plugin kit's one-file demo host (plugin-kit/src/demo/export.ts builds this page and puts its data inline). The
// REAL renderer — AppShell with とまり on the left and the consultation chat on the right, the plugin frame with its
// bridge host, the mail card as the core's send confirmation — over a fake preload API; the plugin's own screen (its
// ui/ files) in the real frame; the sample company in memory (the kit's world and fake bridge, the same gate the kit
// tests against the server). No server, no AI, no network: the page's policy refuses it.
//
// - What the screen calls goes through the kit's fake bridge, which knows the same three lists as ACB (the server's
//   ops, the app's ops, the run contract's ops): the run contract's core ops this app does not list itself reach it
//   through the frame host's demo hook (`demoStandIns`, never passed by the app). Any other op is UNKNOWN_OP, as in
//   ACB; the frame tells the page (FRAME_HELPER), and the export's trial refuses such a demo.
// - A run that waits to send opens the core's mail card (the real MailDraftCard) in a dialog; sending settles the run.
// - The consult is the real chat: a question sent there gets the scripted answer as a mocked chat-server turn, with
//   the real tool rows; each tool's result reaches the screen as the contract's consult events (consult.events).
// - The guide (one line above ACB) walks the demo's script: it presses what the script says (on the screen, the mail card, the chat),
//   checks what the screen shows, and keeps the viewer's notes. It is the only part that is not ACB.
// First: the storage and the frames of a page the app's HTML viewer opens.
import { HAS_ORIGIN, pageAddress, SHOWN_AT } from './closed-page'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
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
import { screenNow } from '../../src/shared/lib/screenContext'
import { SCREEN_EVENT_PART_TYPE } from '../../shared/screen-events'
import { pluginTabId } from '../../src/features/plugins/model'
import { screensOfPackage } from '../../electron/features/plugins/screens'
import { summaryView } from '../../shared/record-views'
import { installElectronAPI, type ElectronAPI } from '../ui/fixtures/electron-api'
import type { ChatSession } from '../../shared/chat-history'
import type { NoticesState } from '../../shared/notifications-app'
import type { OutboundMailView } from '../../../shared/types/outbound-mail'
import { BRIDGE_ERROR, OUTSIDE_NOT_HERE_TEXT, type PluginBridgeAnswer } from '../../shared/plugin-bridge-ops'
import { createWorld } from '../../../plugin-kit/src/world'
import { createFakeBridge } from '../../../plugin-kit/src/fake-bridge'
import { createRunPlayer, type SheetRequest } from '../../../plugin-kit/src/run-player'
import { pageFunctions } from '../../../plugin-kit/src/demo/page-functions'
import { clockBandText } from '../../../plugin-kit/src/demo/clock-band'
import { aiBandBrief, aiBandFull, aiBandSource } from '../../../plugin-kit/src/demo/ai-band'
import { createPreparedSets, mailPerson, NOT_SENT_NOTE } from '../../../plugin-kit/src/demo/prepared'
import { askedFromScreen, createDemoApprovals, writeRules } from '../../../plugin-kit/src/demo/approvals'
import { OUTSIDE_NOTE, OUTSIDE_WAITING, outsideRows, outsideTitle } from '../../../plugin-kit/src/demo/outside-look'
import { createConsultChannel } from '../../../plugin-kit/src/demo-consult'
import { RUN_OPS } from '../../../plugin-kit/src/contract'
import { createNotYetMarks, NOT_YET_MARK } from '../../../plugin-kit/src/demo/not-yet'
import type { MailPress } from '../../../plugin-kit/src/demo/prepared'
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
const newWorld = () => createWorld({ manifest: data.manifest, types: new Map(data.types), data: data.sample, ...(data.mapping ? { writeRules: writeRules({ manifest: data.manifest, types: Object.fromEntries(data.types), mapping: data.mapping }) } : {}), ...(story.at ? { now: storyNow } : {}) })
const world = newWorld()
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
/**
 * What the plugin's screen told ACB it shows (`screen.context`) is the app's own: the real frame host keeps it
 * (src/shared/lib/screenContext.ts) and the real chat sends it with each message, as in ACB. The guide reads it there.
 */
const screenContextNow = () => screenNow(COMPANY)?.context ?? null
/** The guide's line follows it (the keeper has no listeners: it is read when the chat sends). */
const watchScreenContext = (cb: () => void) => { const t = setInterval(cb, 400); return () => clearInterval(t) }
/** What the plugin's screen told ACB it shows, in words (the consult AI would read these again with the member's rights). */
function shownNow(): string {
  const { recordId, fields = [] } = screenContextNow() ?? {}
  const member = world.memberOf(bridge.viewer)
  const got = recordId && member ? world.get(member, recordId) : null
  if (!member || !got || !got.ok) return ''
  const type = world.typeOf(member, got.value.record.type)
  return `${got.value.record.title}（${fields.map(f => type?.fields[f]?.label ?? f).join('・')}）`
}
const bridge = createFakeBridge(world, { runs: player, consult: channel, runFunction: pageFunctions, pages: data.pages, viewer: data.steps[0]?.as ?? data.sample.viewer })
setInterval(() => { void player.pump().then(sawRuns) }, 150)

/** What the AI's runs played that today's app does not do yet, by step (not-yet.ts); the guide marks those steps. */
const notYetMarks = createNotYetMarks(data.notYet)
const notYetListeners = new Set<() => void>()
let guideStep = 0
let notYetSeen = 0
function sawRuns() {
  // The export's trial reads the marks once no run is still letting out (demo/play.ts).
  document.documentElement.dataset.acbDemoRunning = String(player.all().some(r => r.state === 'running'))
  if (!notYetMarks.saw(player.all(), guideStep)) return
  notYetSeen++
  // The export's trial reads them off the page, for the FDE (demo/play.ts).
  document.documentElement.dataset.acbDemoNotYet = JSON.stringify(data.steps.map((_, i) => notYetMarks.of(i)))
  for (const l of notYetListeners) l()
}

// --- 「確かめて送る」: the app's own card over what the script says the AI prepared (plugin-kit/src/demo/prepared.ts) ----
/** Something was pressed to go: from then on the guide says that nothing did, whatever step is on view. */
const notSent = { said: false, listeners: new Set<() => void>() }
const sayNotSent = () => {
  notSent.said = true
  // The export's trial holds the page to it (demo/play.ts).
  document.documentElement.dataset.acbDemoPressedSend = 'true'
  for (const l of notSent.listeners) l()
}
const prepared = createPreparedSets({ world, now: storyNow, viewer: () => bridge.viewer, from: 'demo@example.com', onPress: sayNotSent })
/** What waits for someone's OK — asked for from the plugin's screen, or by a set's change — on the app's own card (approvals.ts). */
const approvals = createDemoApprovals({ world, viewer: () => bridge.viewer, service: data.service, keepers: [askedFromScreen(world), prepared.asks], onPress: sayNotSent })
/** 決めること is read again when the app's main process would tell it to. */
const decideListeners = new Set<(change: { companyId: string }) => void>()
const decideChanged = () => { for (const l of decideListeners) l({ companyId: COMPANY }) }
/** The step's own press, once the practice company answered it (not a button pressed too early, which sends nothing). */
function preparedPressed(step: number) {
  if (step === guideStep) onPressed?.()
  // The card folds what went, so its top may be above what is on view: what became of the press is brought back to it.
  setTimeout(() => document.querySelector('.demo-acb [data-prepared-set]')?.scrollIntoView({ block: 'start' }), 150)
}

// Each answer takes a moment, as the server's does: a screen that asks many at once meets the app's turns here too.
const answerAtOnce = bridge.serverCall
bridge.serverCall = async (op, args, pressed) => { await sleep(30); const answer = await answerAtOnce(op, args, pressed); if (op === 'approvals.request') decideChanged(); return answer }

/** The run contract's core ops (ui.confirm, consult.events…), answered by the kit's bridge where this app has none. */
const demoStandIns = {
  names: Object.entries(RUN_OPS).filter(([, o]) => o.where === 'core').map(([name]) => name),
  call: async (op: string, args: unknown, pressed: boolean): Promise<PluginBridgeAnswer> => {
    const r = await bridge.onFrameMessage({ id: 0, op, args }, pressed)
    if (!r) return { ok: false, error: { code: 'FAILED', message: 'うまくいきませんでした' } }
    const { id: _id, ...answer } = r
    void _id
    return heard(op, answer)
  },
}
/**
 * Ops nobody has, seen where the screen cannot go around it: every call that leaves the app's frame host comes
 * through a stand-in or the server's door (demo/play.ts reads them off the page; FRAME_HELPER's report is a hint).
 */
const unknownOps = new Set<string>()
function heard(op: string, answer: PluginBridgeAnswer): PluginBridgeAnswer {
  if (!answer.ok && answer.error.code === 'UNKNOWN_OP') {
    unknownOps.add(op.slice(0, 64))
    document.documentElement.dataset.acbDemoUnknownOps = [...unknownOps].join(' ')
  }
  return answer
}

/**
 * Each `acb-plugin://<id>/<version>/ui/…` page as a copy in the page (the kit put its files inline). One set of copies per
 * opening (`openings`): a screen the script comes back to gets a new address, so the app mounts a new frame for it and
 * the screen reads the records again, as when a member opens it.
 */
const makeOpening = () => {
  const urls = new Map<string, string>()
  return (src: string) => {
    const entry = src.slice(src.indexOf('/ui/') + 1)
    if (!urls.has(entry)) urls.set(entry, pageAddress(data.frames[entry] ?? '<p>この画面はデモにありません</p>'))
    return urls.get(entry)!
  }
}
const openings = { current: { frameUrl: makeOpening(), demoStandIns, previewDocument }, listeners: new Set<() => void>() }
const openAgain = () => {
  channel.openScreen()
  openings.current = { frameUrl: makeOpening(), demoStandIns, previewDocument }; for (const l of openings.listeners) l() }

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
  const to = c ? mailPerson(put(c.to)) : null
  return {
    id: `outbound_message-demo${`${s.runId}${s.waitId}`.replace(/\W/g, '')}`, state, version: edited?.version ?? 1, hash: `sha256:${'d'.repeat(64)}`, channel: 'email',
    interactionId: null, from: 'demo@example.com', to: to ? [{ ref: `r${'1'.repeat(24)}`, email: to.email, name: to.name, source: 'thread', firstTime: false }] : [], cc: [],
    subject: edited?.subject ?? (c?.subject ? put(c.subject) : s.title), body: edited?.body ?? (c ? put(c.body) : ''), bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: null,
    sentAt: state === 'sent' ? storyNow() : null, providerMessageId: null, lastChangedBy: edited ? 'human' : 'ai', updatedAt: storyNow(),
    ...(c?.attachments?.length ? { attachments: c.attachments.map((name, i) => ({ name, size: 120_000 + i, sha256: Array.from(name, ch => ch.charCodeAt(0).toString(16)).join('').padEnd(64, '0').slice(0, 64), bytesDeleted: false })) } : {}),
  } as OutboundMailView
}
async function settleSheet(outcome: 'sent' | 'discarded') {
  const s = sheets.current
  if (!s || s.by !== bridge.viewer) return
  if (outcome === 'sent') sayNotSent()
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

// --- A document a screen made (documents.make): shown over the app; the demo keeps no file -------------------------
interface Paper { name: string; html: string }
const papers = { open: null as Paper | null, listeners: new Set<() => void>() }
const showPaper = (p: Paper | null) => { if (papers.open === p) return; papers.open = p; for (const l of papers.listeners) l() }
/** Filled by the kit's gate as the server fills it. */
async function previewDocument(args: { recordId: string; document: string }): Promise<PluginBridgeAnswer> {
  const made = await bridge.serverCall('compute.document', { ...args }, true)
  if (!made.ok) return made
  const { html, name } = made.data as Paper
  showPaper({ name, html })
  return { ok: true, data: { name: `${name}.html` } }
}
function PaperView() {
  const paper = useSyncExternalStore(cb => { papers.listeners.add(cb); return () => { papers.listeners.delete(cb) } }, () => papers.open)
  if (!paper) return null
  return (
    <Dialog onClose={() => showPaper(null)} labelledBy="demo-paper-title" size="lg">
      <div className="flex items-start justify-between gap-2"><DialogTitle id="demo-paper-title">{paper.name}</DialogTitle><DialogCloseButton onClick={() => showPaper(null)} /></div>
      <p className="mt-1 text-small text-text-muted">できた資料です。ACB では、今日のフォルダに入って開きます（デモなので、ファイルは残りません）。</p>
      <iframe id="demo-paper" title={paper.name} sandbox="" srcDoc={paper.html} className="demo-paper" />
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
/** What the real chat sent with the question being answered (chatRequestBody.ts: the screen's say on view). */
let sentContext: { recordId?: string } | null = null
/** The open record's title, as the screen told ACB (null: none, or not one the member reads). */
function openRecord(): { id: string; title: string } | null {
  const id = sentContext?.recordId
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
      /** The consultation's id as main writes it on a screen event (`consult-…`). */
      const screenConsultId = `consult-demo-${String(consultSeq).padStart(4, '0')}`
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
        const instead = notAbout(item)
        const said = instead ?? item.a
        // The AI's tool calls, as the real chat shows them (the line words come with the call, as main adds them).
        for (const [i, d] of (instead ? [] : item.does).entries()) {
          const toolCallId = `${consultId}-tool${i}`
          const display = { label: d.tool, running: `${d.tool}…`, many: d.tool }
          send({ type: 'tool-input-available', toolCallId, toolName: `mcp__acb__${d.show ? 'show_on_screen' : 'record_action'}`, dynamic: true, providerExecuted: true, input: {}, providerMetadata: { acb: { display } } })
          await sleep(900)
          // The app answers consult.events itself (#1473): its marks reach the screen the way main sends them, as the
          // turn's transient part the real chat keeps for the frame the question was asked on (screenContext.ts).
          const toScreen = (event: object) => send({ type: SCREEN_EVENT_PART_TYPE, data: { ...event, consultId: screenConsultId }, transient: true })
          if (d.show) { channel.emit({ kind: 'consult_show', consultId, ...d.show }, by); toScreen({ kind: 'consult_show', shape: d.show.shape, data: d.show.data }) }
          let refused: string | null = null
          if (d.act) {
            const member = world.memberOf(by)
            const got = member && world.get(member, d.act.record!)
            const r = member && got && got.ok ? await world.act(member, { kind: 'ai', consult: true }, d.act.record!, d.act.action, { expectedVersion: got.value.record.version, ...(d.act.args ? { args: d.act.args } : {}), ...(d.act.note ? { note: d.act.note } : {}) }) : null
            if (r && r.ok) { channel.emit({ kind: 'consult_changed', consultId, recordIds: [d.act.record!] }, by); toScreen({ kind: 'consult_changed', recordIds: [d.act.record!] }) }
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
  if (path === '/api/generate-title') return json({ title: '' })
  if (path === '/api/chat') {
    let body: unknown = null
    try { body = JSON.parse(typeof init?.body === 'string' ? init.body : '') } catch { /* not ours */ }
    const text = lastUserText(body)
    const said = (body as { screenContext?: unknown } | null)?.screenContext
    sentContext = typeof said === 'object' && said !== null ? said as { recordId?: string } : null
    return consultTurn(answerFor(text))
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
  // A meeting's card shows what the AI read of it.
  const summary = got.value.record.fields.summary_text
  if (typeof summary === 'string') view.summary = summary
  const fields = Object.entries(got.value.record.fields).filter(([k, v]) => k !== 'summary_text' && v != null && v !== '').map(([k, v]) => ({ label: def?.fields[k]?.label ?? k, value: String(v) }))
  return { record: { ...view, typeLabel: def?.label ?? got.value.record.type }, version: got.value.record.version, fields, history: [], links: [] }
}
const quietNotices: NoticesState = { available: true, myTurn: { total: 0, items: [], resting: 0 }, notices: { available: true, unread: 0, items: [] } } as NoticesState
/** What the 「承認のお願い」 card offers besides ［承認する］. */
const NOT_PLAYED = { success: false as const, offline: false, code: null, error: 'デモでは、ここは［承認する］だけが押せます。' }
const peopleNames = () => Object.fromEntries(data.sample.people.map(p => [p.id, p.name]))
const mailAnswer = (r: MailPress) => (r.ok ? { success: true as const, draft: r.draft } : { success: false as const, offline: false, code: r.code, error: r.error })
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
  // ACB's own 受け箱, as a member has it (nothing has come in this story).
  getNotificationsState: async () => quietNotices,
  refreshNotifications: async () => quietNotices as never,
  watchNotifications: async () => {},
  onNotificationsChanged: (() => noop) as never,
  markNotificationsRead: async () => ({ success: true }) as never,
  getDecideState: async () => { const items = [...approvals.rows(), ...prepared.rows()]; return { status: 'ready', checkedAt: storyNow(), answer: { available: true, items, total: items.length, coverage: [], checkedAt: storyNow() } } },
  watchDecide: async () => {},
  onDecideChanged: (cb => { decideListeners.add(cb); return () => { decideListeners.delete(cb) } }) as ElectronAPI['onDecideChanged'],
  // The plugin's screens, read by the app's own reading of its declaration; every bridge call through the kit's gate.
  getPluginScreens: async () => {
    const s = screensOfPackage(REF, data.manifestText, new Set(data.packageFiles))
    return { success: true, screens: s ? [s] : [] }
  },
  // The server's ops (the app's ops and stand-ins never come here): the kit's gate, refusing what the server has not.
  callPluginBridge: async (_companyId: string, _plugin: unknown, op: string, args: unknown, pressed?: true) => heard(op, await bridge.serverCall(op, (args ?? {}) as Record<string, unknown>, pressed === true)),
  // A screen's ［外で開く］: the demo has no outside service to open, so the app's fixed refusal (nothing opens, no error).
  openPluginOutside: async () => ({ ok: false, error: { code: BRIDGE_ERROR.notAvailable, message: OUTSIDE_NOT_HERE_TEXT } }),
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
  // 「確かめて送る」 on a record's page, and each of its things on its own card (nothing leaves the page).
  getPreparedSet: async (_c, recordId) => ({ success: true, prepared: prepared.of(recordId), names: {} }),
  pressPreparedSet: async (_c, runId, input) => {
    const r = await prepared.press(runId, input)
    if (!r.ok) return { success: false, offline: false, code: r.code, error: r.error }
    await sleep(300)
    decideChanged()
    preparedPressed(r.step)
    return { success: true, press: r.press }
  },
  getApproval: async (_c, id) => {
    const approval = approvals.of(id)
    return approval ? { success: true, approval, names: peopleNames() } : { success: false, offline: false, code: null, error: '（デモ）見本にないお願いです' }
  },
  approveApproval: async (_c, id, hash, reason) => {
    const r = await approvals.approve(id, hash, reason)
    if (!r.ok) return { success: false, offline: false, code: r.code, error: r.error, ...(r.approval ? { approval: r.approval, names: peopleNames() } : {}) }
    await sleep(300)
    decideChanged()
    const step = guideStep
    // The app closes the card once it is answered: the record is opened, where what became of it is seen, and checked there.
    if (data.steps[step]?.approval?.record === r.approval.recordId) setTimeout(() => {
      void runCommand('record.open', { recordId: r.approval.recordId! }).catch(() => {}).then(() => { if (guideStep === step) onPressed?.() })
    }, 200)
    return { success: true, approval: r.approval, names: peopleNames() }
  },
  sendBackApproval: async () => NOT_PLAYED,
  withdrawApproval: async () => NOT_PLAYED,
  // The core's send confirmation answers from the run's draft; sending settles the run (nothing leaves the page).
  getOutboundMail: async (_c, id) => (prepared.mail(id) ? { success: true, draft: prepared.mail(id)! } : sheets.current ? { success: true, draft: draftOf(sheets.current) } : { success: false, offline: false, code: null, error: '（デモ）' }),
  getOutboundMailRecipients: async (_c, id) => {
    const draft = prepared.mail(id) ?? (sheets.current && draftOf(sheets.current))
    if (!draft) return { success: false, offline: false, code: null, error: '（デモ）' }
    return { success: true, draft, recipients: { recipients: [...draft.to, ...draft.cc] } } as never
  },
  addOutboundMailRecipient: async () => ({ success: false, offline: false, code: null, error: 'デモなので、宛先は足せません。' }),
  updateOutboundMail: async (_c, id, edit) => {
    if (prepared.mail(id)) return mailAnswer(prepared.editMail(id, edit))
    const s = sheets.current
    if (!s) return { success: false, offline: false, code: null, error: '（デモ）' }
    const e = edit as { subject?: string; body?: string; toRefs?: string[] }
    if (e.toRefs && e.toRefs.length === 0) return { success: false, offline: false, code: null, error: '宛先を1つは選んでください。' }
    editSheet(s, { ...(e.subject !== undefined ? { subject: e.subject } : {}), ...(e.body !== undefined ? { body: e.body } : {}) })
    return { success: true, draft: draftOf(s) }
  },
  openOutboundMailAttachment: async () => ({ success: false, offline: false, error: 'デモなので、添付のファイルは開けません。中身はプラグインの画面で読めます。' }),
  readOutboundMailAttachmentPages: async () => ({ success: true, pages: null }),
  removeOutboundMailAttachment: async () => {
    return { success: false, offline: false, code: null, error: 'デモなので、付いているファイルは外せません。' }
  },
  sendOutboundMail: async (_c, id, hash) => {
    if (prepared.mail(id)) {
      const r = await prepared.sendMail(id, hash)
      if (r.ok) { decideChanged(); preparedPressed(r.step) }
      return r.ok ? { success: true, draft: r.draft, outcome: 'sent', message: '（デモ）送ったことにしました。本物のメールは送りません。' } : mailAnswer(r)
    }
    const s = sheets.current
    if (!s) return { success: false, offline: false, code: null, error: '（デモ）' }
    const sent = draftOf(s, 'sent')
    void settleSheet('sent')
    return { success: true, draft: sent, outcome: 'sent', message: '（デモ）送ったことにしました。本物のメールは送りません。' }
  },
  discardOutboundMail: async (_c, id) => {
    if (prepared.mail(id)) return { success: false, offline: false, code: null, error: 'デモなので、この下書きは捨てられません。' }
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
  decideChanged()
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
  return document.querySelector<HTMLIFrameElement>(`iframe[sandbox="allow-scripts"][title="${title ?? ''}"][${SHOWN_AT}="${at}"]`)
}
/** Show the step's screen: the plugin's tab, or the record whose card holds the section. */
async function showScreen(step: DemoStep) {
  const ctx = step.screen.hello.context as { slot?: string; recordId?: string } | undefined
  if (ctx?.slot === 'record_section' && ctx.recordId) {
    leavePluginTab()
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
  if (m.kind === 'unknown-op' && typeof (m as { op?: unknown }).op === 'string') heard((m as { op: string }).op, { ok: false, error: { code: 'UNKNOWN_OP', message: '' } })
  if (m.kind === 'busy') document.documentElement.dataset.acbDemoBusy = 'true'
  if (m.kind === 'checked') for (const w of frameWaiters) if (w.id === m.id) { frameWaiters.delete(w); w.resolve(m.missing ?? []) }
})
/** A send / discard in the core's mail card: the sheet step's press (or one made ahead of the script). */
function sheetPressed(label: string) {
  if (sheetStep === label) onPressed?.()
  else ahead.push(label)
}
async function until(done: () => boolean, maxMs = 30_000) { const t = performance.now(); while (!done() && performance.now() - t < maxMs) await sleep(60) }
const appButton = (name: string) => Array.from(document.querySelectorAll<HTMLElement>('.demo-acb button')).find(b => b.getClientRects().length > 0 && !b.hasAttribute('disabled') && (b.closest('[data-inbox-row]') ?? b).textContent?.includes(name) && b.textContent?.trim())
/** A step on one of the app's own cards that write outside: 「確かめて送る」 on a record's page, or an approver's 「承認のお願い」. */
const onAppCard = (step: DemoStep) => !!step.prepared || !!step.approval
/** A step on ACB's own page: one of its places, or one of those cards. */
const onAcbPage = (step: DemoStep) => !!step.app || onAppCard(step)
/** Out of the plugin's tab, to ACB's own first place (a record opens beside it). */
const leavePluginTab = () => document.querySelector<HTMLButtonElement>('[data-destination-strip] button:not([data-destination^="plugin:"]):not([data-destination="tomari"])')?.click()
/**
 * In little room (a narrow window, or 「外のサービスでの見え方」 beside it) a record's page does not fit beside the list and the
 * consultation: both are put away with the app's own buttons while the step is on view, and come back after it.
 */
function makeRoom(): () => void {
  if ((document.querySelector('.demo-acb')?.clientWidth ?? 0) >= 1000) return noop
  const put = Array.from(document.querySelectorAll<HTMLButtonElement>('.demo-acb [role="group"][aria-label="画面の形"] button[aria-pressed="true"]'))
  for (const b of put) b.click()
  return () => { for (const b of put) if (b.isConnected && b.getAttribute('aria-pressed') === 'false') b.click() }
}
/** What waits for the one looking on the step's record, on its own card, their words in it (they can change them); a problem, or null. */
async function openApproval({ record, reason }: NonNullable<DemoStep['approval']>, pressing: boolean): Promise<string | null> {
  const asked = approvals.on(record)
  const title = world.record(record)?.title ?? ''
  if (!asked || (pressing && asked.state === 'pending' && !asked.viewerMayApprove)) {
    const who = approvals.whoMay(record)
    return who.length === 0 ? `「${title}」に、承認を待っているお願いがありません（前の手順で、お願いする操作を押してください）`
      : `「${title}」のお願いを承認できるのは ${who.join('・')} です（as を合わせてください。だれが承認するかは、読み替え表の approval_by です）`
  }
  leavePluginTab()
  await runCommand('card.open', { kind: 'approval', id: asked.id }).catch(() => {})
  const words = () => document.querySelector<HTMLTextAreaElement>('.demo-acb [role="group"][aria-label="承認のお願い"] textarea')
  if (!pressing || asked.state !== 'pending') return null
  await until(() => !!words(), 5000)
  const box = words()
  // As typed: React hears its own setter's input only.
  if (box && !box.value.trim()) { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, reason); box.dispatchEvent(new Event('input', { bubbles: true })) }
  return null
}
/** What is seen in ACB's own place (a step with `app`), outside the plugin's frame. */
const inApp = (c: DemoCheck) => Array.from(document.querySelectorAll<HTMLElement>('.demo-acb')).some(e => e.innerText.includes(c.text))
async function checkIn(step: DemoStep, all: DemoCheck[]): Promise<string[]> {
  if (all.length === 0) return []
  let given = false
  // Seen around the screen, or in it (the frame looks for as long as the demo waits), whichever comes first.
  const around = until(() => given || all.every(inApp), onAcbPage(step) ? 15_000 : data.checkWaitMs).then(() => (all.every(inApp) ? [] : null))
  const inside = checkFrame(step, all).then(missing => (missing.length && all.every(inApp) ? [] : missing))
  const first = await Promise.race(onAcbPage(step) ? [inside, around.then(r => r ?? inside)] : [inside])
  given = true
  return first
}
async function checkFrame(step: DemoStep, list: DemoCheck[]): Promise<string[]> {
  // An entry of ACB's own opens the screen: its frame may still be on its way.
  if (onAcbPage(step)) await until(() => !!frameOf(step)?.contentWindow && ready.has(frameOf(step)!.contentWindow!), 15_000)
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
function markApp(name: string | null, itsClick = true) {
  if (markedApp) { markedApp.removeAttribute('data-acb-demo-target'); markedApp.style.outline = ''; markedApp = null }
  const b = name ? appButton(name) : null
  if (!b) return
  markedApp = b
  b.setAttribute('data-acb-demo-target', '')
  Object.assign(b.style, { outline: '3px solid #f5a524', outlineOffset: '-2px' })
  // A row of お知らせ tells it once its screen is open (above); 「確かめて送る」 once it is answered (`preparedPressed`).
  if (itsClick && !b.closest('[data-inbox-row]')) b.addEventListener('click', () => { if (markedApp === b) { markApp(null); onPressed?.() } }, { once: true })
}
/** Ask the consult a scripted question in the real chat (typed into its input and sent, as a member would). */
async function askInChat(q: string) {
  await runCommand('chat.insertText', { text: q }).catch(() => {})
  await sleep(300)
  const input = Array.from(document.querySelectorAll<HTMLElement>('.cm-content')).find(e => e.getClientRects().length > 0)
  input?.focus()
  input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }))
}
/** Press a button of the core's mail card in its dialog: 送る = ［この内容で送る］ (the real card). */
async function pressSheet(label: string): Promise<boolean> {
  const button = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent?.trim() === text && !b.disabled)
  if (label === 'やめる') { document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="閉じる"]')?.click(); return true }
  if (label === 'この下書きを捨てる') { const b = button('捨てる'); b?.click(); return !!b }
  // The real button counts a press only once its mail has been on screen a moment (MailSendButton.tsx).
  for (let i = 0; i < 30; i++) {
    const send = button('この内容で送る')
    if (i === 0) send?.scrollIntoView({ block: 'nearest' })
    if (send && send.getAttribute('aria-disabled') !== 'true') { send.click(); return true }
    await sleep(100)
  }
  return false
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
const keepsScreen = (i: number) => i > 0 && !data.steps[i].ai && !onAppCard(data.steps[i - 1]) && data.steps[i - 1].screen.id === data.steps[i].screen.id && data.steps[i - 1].as === data.steps[i].as
let openedFor = 0

/** What the guide says of a step: once pressed its `after`; `say` spoke of what was to be pressed on such a card, so it goes. */
const lineOf = (step: DemoStep, pressed: boolean) => (!pressed ? step.say : step.after ?? (onAppCard(step) ? '' : step.say))

function Guide({ side }: { side: HTMLElement | null }) {
  const [index, setIndex] = useState(0)
  const [state, setState] = useState<{ tone: 'wait' | 'ok' | 'ng'; text: string }>({ tone: 'wait', text: '画面を開いています…' })
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [pressed, setPressed] = useState(false)
  const [notes, setNotes] = useState<Note[]>(keptNotes)
  const [note, setNote] = useState('')
  const [more, setMore] = useState(false)
  // The AI output band opens per step: a new step starts it folded again.
  const [aiOpen, setAiOpen] = useState(false)
  useEffect(() => { setAiOpen(false) }, [index])
  const context = useSyncExternalStore(watchScreenContext, screenContextNow)
  const step = data.steps[index]
  const press = step.press
  const saidNotSent = useSyncExternalStore(cb => { notSent.listeners.add(cb); return () => { notSent.listeners.delete(cb) } }, () => notSent.said)
  useSyncExternalStore(cb => { notYetListeners.add(cb); return () => { notYetListeners.delete(cb) } }, () => notYetSeen)
  useEffect(() => { try { sessionStorage.setItem(NOTES_KEY, JSON.stringify(notes)) } catch { /* a file page may have none */ } }, [notes])

  // Entering a step: its viewer, its screen, its button marked, what it shows checked; a press (by the viewer or by
  // ［次へ］) checks what the script says is seen after it.
  useEffect(() => {
    let live = true
    let wasPressed = false
    let putBack = noop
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
    guideStep = index
    showPaper(null)
    onAnswered = step.consult ? q => { if (q === step.consult) onPressed?.() } : null
    if (step.at) setStory(step.at)
    setPressed(false)
    void (async () => {
      setState({ tone: 'wait', text: '画面を開いています…' })
      viewAs(step.as)
      const problem = await applyAi(index)
      if (!live) return
      if (problem) { setState({ tone: 'ng', text: `AI の出力（記録）が、いまの見本に当てはまりません: ${problem}` }); return }
      if (onAcbPage(step)) {
        openedFor = index
        if (step.prepared) {
          prepared.open(index, step.prepared, step.as)
          decideChanged()
          leavePluginTab()
          await runCommand('record.open', { recordId: step.prepared.record }).catch(() => {})
          if (live) putBack = makeRoom()
        } else if (step.approval) {
          const problem = await openApproval(step.approval, !!press)
          if (!live) return
          if (problem) { setState({ tone: 'ng', text: problem }); return }
          putBack = makeRoom()
        } else document.querySelector<HTMLButtonElement>(`[data-destination="${step.app}"]`)?.click()
        if (step.open) await runCommand('record.open', { recordId: step.open }).catch(() => {})
        // Its way in ACB's own place (お知らせ's tab), pressed as the member would.
        for (const name of step.go ?? []) { await until(() => !!appButton(name), 3000); appButton(name)?.click(); await sleep(300) }
        const missing = await checkIn(step, step.shows)
        if (!live || wasPressed) return
        if (missing.length && !strayed) { setState({ tone: 'ng', text: `台本と画面が合いません（開いたとき）: ${missing.join('、')} が見えません` }); return }
        await sleep(400)
        if (!live || wasPressed) return
        if (press && 'app' in press) markApp(press.app, !onAppCard(step))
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
      const onScreen = press && !('sheet' in press) && !('app' in press) ? press : null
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
    return () => { live = false; putBack(); markApp(null); onPressed = null; onAnswered = null; sheetStep = null }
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
          if (onAppCard(step)) {
            // The real button counts a press only once what it sends has been on screen a moment (useSettledPress.ts).
            appButton(press.app)?.scrollIntoView({ block: 'center' })
            await until(() => pressedRef() || appButton(press.app)?.getAttribute('aria-disabled') !== 'true', 5000)
            if (pressedRef()) return
          }
          appButton(press.app)?.click()
          await until(() => pressedRef(), 8000)
          if (!pressedRef()) { setState({ tone: strayed ? 'ok' : 'ng', text: strayed ? GO_ON : `台本の［${press.app}］が画面にありません` }); if (strayed) setPressed(true); return }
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
      // What became of the press stays on view long enough to be read (it is the whole point of its step).
      await sleep(onAppCard(step) ? 2500 : 600)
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
          {/* The app's viewer saves no file and keeps nothing: said, instead of a button that does nothing. */}
          {HAS_ORIGIN && <button type="button" disabled={notes.length === 0} className="rounded-control border border-border-control bg-surface px-2 py-1 text-small disabled:opacity-disabled" onClick={exportNotes}>ファイルに書き出す</button>}
        </div>
        {!HAS_ORIGIN && <p className="mt-1 text-caption text-text-muted">ここでは、感想をファイルに書き出せません。閉じるか［最初から］を押すと消えます。残したいときは、このファイルをブラウザで開いてください。</p>}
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
        <p className="demo-bar-title"><span id="step-count" className="demo-bar-small">{index + 1} / {data.steps.length}</span>{'　'}<span id="step-title">{done ? 'おしまい' : step.title}</span>{!done && !step.already && notYetMarks.of(index).length > 0 && <span id="not-yet" className="demo-bar-later">{NOT_YET_MARK}</span>}</p>
        {/* Beside a card that says 「送りました」, and on every step after it. */}
        {saidNotSent && <p id="demo-not-sent" role="status" className="demo-bar-not-sent">{NOT_SENT_NOTE}</p>}
        <p id="step-say" className="demo-bar-say">{done ? '見てくださってありがとうございました。どの画面も、このまま触れます。' : lineOf(step, pressed)}</p>
        {/* A step started by a time: an example of that step's run (the demo's own clock does not move). */}
        {!done && clockBandText(step) !== null && <p id="clock" role="status" className="demo-bar-small">{clockBandText(step)}</p>}
        {step.ai && !done && (
          <div id="ai" className="demo-bar-ai">
            <b className="badge" title={aiBandSource(step.ai)}>AI の出力（記録）</b>
            {/* Folded by default (one line; the script picks what it shows with ai_shows); opened: every argument. */}
            <span>{aiOpen ? `${aiBandSource(step.ai)}。${aiBandFull(step.ai)}` : aiBandBrief(step.ai)}</span>
            <button type="button" id="ai-open" aria-expanded={aiOpen} className="demo-bar-link" onClick={() => setAiOpen(!aiOpen)}>{aiOpen ? 'たたむ' : '中身を見る'}</button>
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
      {!done && step.outside && side && createPortal(<OutsideLook key={step.outside} recordId={step.outside} />, side)}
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

/**
 * 「外のサービスでの見え方」 (outside-look.ts): one sample record as the connected service would list it, beside the app,
 * the fields this demo wrote there marked. Read again a few times a second (a press in the screen writes outside).
 */
function OutsideLook({ recordId }: { recordId: string }) {
  const [, tick] = useState(0)
  const [open, setOpen] = useState(true)
  useEffect(() => { const t = setInterval(() => tick(n => n + 1), 400); return () => clearInterval(t) }, [])
  const imported = data.sample.records.find(r => r.id === recordId)
  const look = imported && data.outside.find(l => l.type === imported.type)
  if (!imported || !look) return null
  const nameOf = (id: string) => data.sample.people.find(p => p.id === id)?.name ?? null
  const rows = outsideRows(look, imported, world.outsideWritesOf(recordId), approvals.waitingFields(recordId), world.types.get(look.type), nameOf)
  const time = (at: string) => new RealDate(at).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' })
  return (
    <aside id="outside-look" aria-label={outsideTitle(look.service)} className="demo-outside">
      <div className="demo-outside-head">
        <b>{outsideTitle(look.service)}</b>
        <button type="button" id="outside-open" aria-expanded={open} className="demo-outside-fold" onClick={() => setOpen(!open)}>{open ? 'たたむ' : '開く'}</button>
      </div>
      {open && (
        <>
          <p className="demo-outside-title">{imported.title}</p>
          <dl className="demo-outside-rows">
            {rows.map(r => (
              <div key={r.field} data-wrote={r.wroteAt ? 'true' : 'false'} data-waiting={r.waiting ? 'true' : 'false'} className="demo-outside-row">
                <dt>{r.heading}</dt>
                <dd>{r.value}{r.wroteAt && <span className="demo-outside-when">{time(r.wroteAt)} に ACB から</span>}{r.waiting && <span className="demo-outside-when">{OUTSIDE_WAITING}</span>}</dd>
              </div>
            ))}
          </dl>
          <p className="demo-outside-note">{OUTSIDE_NOTE}</p>
        </>
      )}
    </aside>
  )
}

function Page() {
  const [side, setSide] = useState<HTMLElement | null>(null)
  const pluginPreview = useSyncExternalStore(cb => { openings.listeners.add(cb); return () => { openings.listeners.delete(cb) } }, () => openings.current)
  return (
    <div className="demo-page">
      <Guide side={side} />
      {/* 「外のサービスでの見え方」 has a column of its own beside the app while a step shows it, so it never covers the screen (12/23 trial). */}
      <div className="demo-body">
        <div className="demo-acb"><AppShell pluginPreview={pluginPreview} /></div>
        <div ref={setSide} className="demo-side" />
      </div>
      <SendSheet />
      <PaperView />
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Page />)
