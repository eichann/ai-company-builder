// 係 C2: the consultation's AI puts marks on the plugin screen on view. A mark is a record id, field names and a fixed
// kind — no value, no free text — only for a record the screen said, read now by the member and by the screen's plugin,
// and it goes back only to the frame the message was sent with, while it is on view.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { z } from 'zod'
import { fieldsOfRecordAnswer, markFor, readConsultEventsArgs, readMarkInput, readScreenEvent, type ScreenEvent } from '../shared/screen-events'
import { SCREEN_EVENTS_KEPT, screenEventArrived, screenEventsAfter, screenGone, screenSaid } from '../src/shared/lib/screenContext'
import { SCREEN_MARK_TOOL, SCREEN_MARKS_PER_TURN, withScreenMarkTool } from '../electron/records/screen-mark'
import { buildChatRequestBody, type ChatRequestSources } from '../src/features/chat/chatRequestBody'
import type { RecordTools } from '../electron/records/tools'

const DEAL = 'deal-abc123'
const OTHER = 'deal-zzz999'
const said = { recordId: DEAL, selected: [OTHER] }
const reads = (m: Record<string, string[]>) => async (id: string) => (id in m ? { fields: m[id] } : null)
const event = (recordId = DEAL): ScreenEvent => ({ kind: 'consult_show', consultId: 'consult-0123abcd', shape: 'acb_marks', data: { recordId, fields: ['amount'], mark: 'look' } })

test('a mark is a record id, field names and one of three kinds — nothing else travels', () => {
  assert.deepEqual(readMarkInput({ recordId: DEAL, fields: ['amount', 'amount'], mark: 'check' }), { recordId: DEAL, fields: ['amount'], mark: 'check' })
  for (const bad of [{ recordId: DEAL, fields: [], mark: 'look', note: '金額は 48 万円' }, { recordId: DEAL, fields: ['金額'], mark: 'look' }, { recordId: DEAL, fields: [], mark: 'shout' }, { recordId: 'x', fields: [], mark: 'look' }]) {
    assert.equal(readMarkInput(bad), null, JSON.stringify(bad))
  }
  assert.deepEqual(readScreenEvent(event()), event())
  assert.equal(readScreenEvent({ ...event(), text: 'the answer' }), null)
  assert.equal(readScreenEvent({ ...event(), shape: 'cards' }), null)
  assert.equal(readScreenEvent({ ...event(), data: { ...event().data, value: 480000 } }), null)
  assert.deepEqual(readConsultEventsArgs({ after: 0, version: 2 }), { after: 0, version: 2 })
  for (const bad of [{ after: -1, version: 2 }, { after: 0 }, { after: 0, version: 2, more: 1 }, { after: 1.5, version: 2 }]) assert.equal(readConsultEventsArgs(bad), null)
  assert.deepEqual(fieldsOfRecordAnswer({ record: { id: DEAL, fields: { amount: 1 } } }, DEAL), { fields: ['amount'] })
  assert.equal(fieldsOfRecordAnswer({ record: { id: OTHER, fields: { amount: 1 } } }, DEAL), null)
})

test('a mark only for a record the screen said, read now by the member and by the screen\'s plugin, on fields both read', async () => {
  const member = reads({ [DEAL]: ['amount', 'margin', 'stage'], [OTHER]: ['amount'], 'deal-secret1': ['amount'] })
  const plugin = reads({ [DEAL]: ['amount', 'stage'], [OTHER]: ['amount'], 'deal-secret1': ['amount'] })
  assert.deepEqual(await markFor({ recordId: DEAL, fields: ['amount', 'stage'], mark: 'look' }, said, member, plugin), { ok: true, mark: { recordId: DEAL, fields: ['amount', 'stage'], mark: 'look' } })
  assert.equal((await markFor({ recordId: OTHER, fields: ['amount'], mark: 'check' }, said, member, plugin)).ok, true)
  // Not said by the screen; not the plugin's to read; not the member's; a field the plugin is not handed.
  assert.equal((await markFor({ recordId: 'deal-secret1', fields: [], mark: 'look' }, said, member, plugin)).ok, false)
  assert.equal((await markFor({ recordId: DEAL, fields: [], mark: 'look' }, said, member, reads({}))).ok, false)
  assert.equal((await markFor({ recordId: DEAL, fields: [], mark: 'look' }, said, reads({}), plugin)).ok, false)
  assert.equal((await markFor({ recordId: DEAL, fields: ['margin'], mark: 'look' }, said, member, plugin)).ok, false)
  assert.equal((await markFor({ recordId: DEAL, fields: [], mark: 'look' }, said, member, async () => { throw new Error('offline') })).ok, false)
})

test('the mark tool emits only a decided mark, as a fixed answer; every other tool is the turn\'s own', async () => {
  const emitted: ScreenEvent[] = []
  const base: RecordTools = { specs: [], execute: async name => `ran ${name}`, close: async () => {}, instructions: '' } as unknown as RecordTools
  const tools = withScreenMarkTool(base, { said, member: reads({ [DEAL]: ['amount'] }), plugin: reads({ [DEAL]: ['amount'] }), consultId: 'consult-0123abcd', emit: e => { emitted.push(e) } })
  assert.ok(tools.specs.some(s => s.name === SCREEN_MARK_TOOL && s.display.label === '画面に印を出しました'))
  assert.equal(await tools.execute('records_get', {}), 'ran records_get')
  assert.equal(await tools.execute(SCREEN_MARK_TOOL, { recordId: DEAL, fields: ['amount'], mark: 'look' }), '画面に印を出しました。')
  assert.match(await tools.execute(SCREEN_MARK_TOOL, { recordId: OTHER, fields: [], mark: 'look' }), /error/)
  assert.deepEqual(emitted, [event()])
  for (let i = 0; i < SCREEN_MARKS_PER_TURN + 2; i++) await tools.execute(SCREEN_MARK_TOOL, { recordId: DEAL, fields: ['amount'], mark: 'look' })
  assert.equal(emitted.length, SCREEN_MARKS_PER_TURN)
  // Calls made at the same time count against the same limit (Codex review).
  const together: ScreenEvent[] = []
  const at = withScreenMarkTool(base, { said, member: reads({ [DEAL]: ['amount'] }), plugin: reads({ [DEAL]: ['amount'] }), consultId: 'consult-0123abcd', emit: e => { together.push(e) } })
  await Promise.all(Array.from({ length: SCREEN_MARKS_PER_TURN + 3 }, () => at.execute(SCREEN_MARK_TOOL, { recordId: DEAL, fields: ['amount'], mark: 'look' })))
  assert.equal(together.length, SCREEN_MARKS_PER_TURN)
  assert.ok(tools.specs.find(s => s.name === SCREEN_MARK_TOOL)!.schema instanceof z.ZodObject)
})

test('a write of the AI tells the screen which of its records changed (consult_changed): only those it said, both still read', async () => {
  const emitted: ScreenEvent[] = []
  const version: Record<string, number> = { [DEAL]: 3, [OTHER]: 7, 'deal-hidden1': 1 }
  const versioned = (who: Record<string, boolean>) => async (id: string) => (who[id] ? { fields: ['amount'], version: version[id] } : null)
  const spec = (name: string, pureRead?: true) => ({ name, pureRead }) as unknown as RecordTools['specs'][number]
  const base = {
    specs: [spec('records_act'), spec('records_query', true)],
    execute: async (name: string) => { if (name === 'records_act') { version[DEAL]++; version['deal-hidden1']++ } return `ran ${name}` },
    close: async () => {}, instructions: '',
  } as unknown as RecordTools
  const both = { [DEAL]: true, [OTHER]: true, 'deal-hidden1': true }
  const tools = withScreenMarkTool(base, { said, member: versioned(both), plugin: versioned(both), consultId: 'consult-0123abcd', emit: e => { emitted.push(e) } })
  assert.equal(await tools.execute('records_act', {}), 'ran records_act')
  // DEAL moved; OTHER did not; deal-hidden1 moved but the screen never said it.
  assert.deepEqual(emitted, [{ kind: 'consult_changed', consultId: 'consult-0123abcd', recordIds: [DEAL] }])
  await tools.execute('records_query', {})
  assert.equal(emitted.length, 1, 'a pure read tells nothing')
  // A record the member no longer reads after the write is not named.
  const gone = withScreenMarkTool(base, { said, member: versioned({ [OTHER]: true }), plugin: versioned(both), consultId: 'consult-0123abcd', emit: e => { emitted.push(e) } })
  await gone.execute('records_act', {})
  assert.equal(emitted.length, 1)
  // What travels is read exactly; the store keeps only the ids the frame said.
  const changed: ScreenEvent = { kind: 'consult_changed', consultId: 'consult-0123abcd', recordIds: [DEAL] }
  assert.deepEqual(readScreenEvent(changed), changed)
  for (const bad of [{ ...changed, recordIds: [] }, { ...changed, recordIds: ['x'] }, { ...changed, note: 'x' }, { ...changed, recordIds: Array(12).fill(DEAL) }]) assert.equal(readScreenEvent(bad), null, JSON.stringify(bad))
  const f = Symbol('changed')
  screenSaid(f, { companyId: 'c1', via: { pluginId: 'sales', version: '1.0.0' }, context: { recordId: DEAL, fields: [], selected: [] }, onView: () => true })
  assert.equal(screenEventArrived(f, 'c1', { ...changed, recordIds: [OTHER] }), false)
  assert.equal(screenEventArrived(f, 'c1', { ...changed, recordIds: [DEAL, OTHER] }), true)
  assert.deepEqual(screenEventsAfter(f, 0).map(e => e.kind === 'consult_changed' ? e.recordIds : null), [[DEAL]])
  screenGone(f)
})

test('a mark goes back only to the frame the message was sent with, while it is on view, for a record it said; gone with it', () => {
  const via = { pluginId: 'sales', version: '1.0.0' }
  let shown = true
  const a = Symbol('a'), b = Symbol('b')
  screenSaid(a, { companyId: 'c1', via, context: { recordId: DEAL, fields: [], selected: [] }, onView: () => shown })
  screenSaid(b, { companyId: 'c1', via, context: { recordId: OTHER, fields: [], selected: [] }, onView: () => true })
  assert.equal(screenEventArrived(a, 'c1', event()), true)
  assert.equal(screenEventArrived(a, 'c2', event()), false)
  assert.equal(screenEventArrived(a, 'c1', event(OTHER)), false)
  assert.equal(screenEventArrived(null, 'c1', event()), false)
  assert.deepEqual(screenEventsAfter(b, 0), [])
  // Each frame numbers its own marks from 1.
  assert.equal(screenEventArrived(b, 'c1', event(OTHER)), true)
  assert.deepEqual(screenEventsAfter(b, 0).map(e => e.seq), [1])
  const [first] = screenEventsAfter(a, 0)
  assert.equal(first.seq, 1)
  assert.equal(first.data.recordId, DEAL)
  assert.deepEqual(screenEventsAfter(a, first.seq), [])
  // Hidden: nothing arrives, nothing is read.
  shown = false
  assert.equal(screenEventArrived(a, 'c1', event()), false)
  assert.deepEqual(screenEventsAfter(a, 0), [])
  shown = true
  for (let i = 0; i < SCREEN_EVENTS_KEPT + 5; i++) screenEventArrived(a, 'c1', event())
  assert.equal(screenEventsAfter(a, 0).length, SCREEN_EVENTS_KEPT)
  screenGone(a)
  assert.deepEqual(screenEventsAfter(a, 0), [])
  screenGone(b)
})

test('each request names the frame its say came from (none on an unattended step\'s turn); the tool is for a member\'s own message', () => {
  const ref = <T>(current: T) => ({ current })
  const frame = Symbol('f')
  const target = ref<symbol | null>(null)
  const sources: ChatRequestSources = {
    authMode: ref('claude-code'), agentSession: ref(null), workingDirectory: ref('/w'), companyId: ref('c'), companyRootPath: ref('/w'),
    activeDepartment: ref(undefined), modelId: ref(undefined), effort: ref('medium'), promptSuggestions: () => true,
    appSessionId: ref('s1'), claudeSessionId: ref(null), pendingImages: ref([]), pendingFilePaths: ref([]), handoffRequest: ref(null),
    aiTurnStep: ref('minutes-reading'), screenTarget: target,
    screenNow: () => ({ frame, companyId: 'c', via: { pluginId: 'sales', version: '1.0.0' }, context: { recordId: DEAL, fields: [], selected: [] }, onView: () => true }),
  }
  target.current = frame
  assert.equal(buildChatRequestBody(sources).screenVia, undefined)
  assert.equal(target.current, null)
  assert.deepEqual(buildChatRequestBody(sources).screenVia, { pluginId: 'sales', version: '1.0.0' })
  assert.equal(target.current, frame)
  const server = readFileSync(fileURLToPath(new URL('../electron/chat-server.ts', import.meta.url)), 'utf8')
  assert.match(server, /const markSaid = screenText && records && companyId && config\.pluginRecordRead && !requestedPluginStep && requestedStep === undefined\n\s*&& 'area' in stepLookup && !stepLookup\.area\n/)
})
