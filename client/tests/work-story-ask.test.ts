/**
 * The AI asks in words 「この仕事、説明にまとめておきますか？」 (owner decision 2026-12-29: no button, no note file, no new
 * tool). Guards, over the chat server's own composition of a turn (each test fails when its guard is removed):
 * - an ordinary consultation the member is in, and とまり's own, are told they may ask;
 * - never: a company with 「仕事の説明」 off, a turn that only reads, an unattended step or run, a consultation とまり
 *   handed work to (a finishing started without a press too).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import type { RecordTurnAccess } from '../electron/records/api'
import { createChatServerConfig, type ChatServerConfigDeps } from '../electron/features/chat/server-config'
import { tomariTurnNarrowing } from '../electron/features/tomari/turn'
import { tomariSummaryMessageId } from '../shared/tomari-handoff'

const TYPES = coreTypeDefinitions()
const ASK = 'この仕事、説明にまとめておきますか？'
const TOMARI = 'tomari-conv'
const HANDED = 'handed-conv'
const FINISHING = 'finishing-conv'
const narrowing = tomariTurnNarrowing({
  isTomari: id => id === TOMARI, reads: () => [], isHanded: id => id === HANDED || id === FINISHING, isHeldFinishing: id => id === FINISHING,
})

interface Turn { on?: boolean; boundToRun?: boolean; scope?: 'read'; unattended?: boolean; messageId?: string }

/** What the AI is told in a turn of this consultation, as the chat server makes it. */
async function toldIn(conversationId: string, turn: Turn = {}): Promise<string> {
  let asked: 'read' | 'act' = 'act'
  const openTurnFor = async (_company: string, { scope }: { scope: 'read' | 'act' }) => {
    asked = scope
    const access: RecordTurnAccess = {
      scope: turn.scope ?? asked, ...(turn.boundToRun ? { boundToRun: true } : {}), close: async () => {},
      call: async (_method, path) => (path === '/types'
        ? { types: TYPES.map(definition => ({ definition, source: 'core', versions: [1] })), features: { workStories: turn.on !== false } }
        : {}),
    }
    return { access }
  }
  const deps = {
    narrowing, records: { openTurnFor }, history: { get: () => undefined }, privateFolders: { readable: () => [] }, claudeCli: {}, shellEnv: {},
  } as unknown as ChatServerConfigDeps
  const made = await createChatServerConfig(deps).createRecordTools!({
    companyId: 'co', conversationId, agent: 'claude-code', actions: true, memberTurn: !turn.unattended, jobProposals: !turn.unattended,
    onAppCard: () => {}, ...(turn.messageId ? { memberMessageId: turn.messageId } : {}),
  }, new AbortController().signal)
  assert.ok(made && !('unavailable' in made))
  return made.instructions
}

test('a consultation the member is in, and とまり, may ask; the company that turned 仕事の説明 off never does', async () => {
  for (const id of ['ordinary', TOMARI]) {
    assert.ok((await toldIn(id)).includes(ASK), id)
    assert.ok(!(await toldIn(id, { on: false })).includes(ASK), `${id} off`)
  }
})

test('nobody is asked in a turn that only reads or with nobody there', async () => {
  for (const turn of [{ boundToRun: true }, { unattended: true }, { scope: 'read' as const }]) {
    assert.ok(!(await toldIn('ordinary', turn)).includes(ASK), JSON.stringify(turn))
  }
  // ［まとめを聞く］'s turn of とまり only reads.
  const summary = tomariSummaryMessageId('group-0123456789abcdef')
  assert.ok(summary)
  assert.ok(!(await toldIn(TOMARI, { messageId: summary })).includes(ASK))
})

test('a consultation とまり handed work to is not asked, though it can still write a story when the member asks', async () => {
  for (const id of [HANDED, FINISHING]) {
    const told = await toldIn(id)
    assert.ok(!told.includes(ASK), id)
    assert.ok(told.includes('work_story_write'), id)
  }
})
