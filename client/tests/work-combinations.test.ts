// The examples of work the tools make together (shared/core/work-combinations.ts): each names tools that exist, taken
// from where the tools are made — so a tool renamed or removed fails here, not in a consultation that was told it is there.
// Run: npx tsx --test tests/work-combinations.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecordTools } from '../electron/records/tools'
import { recordToolProviders } from '../electron/records/tool-providers'
import type { RecordTurnAccess } from '../electron/records/api'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { PLUGIN_BRIDGE_OPS } from '../../shared/types/plugin-bridge'
import { BRIDGE_LOCAL_OPS } from '../shared/plugin-bridge-ops'
import { referenceSchemas } from '../electron/consultations/tools'
import { COMPANY_FILE_TOOL_NAMES } from '../electron/company-files/tools'
import { REVIEW_TOOL } from '../shared/review-request'
import { WEB_RESEARCH_TOOL } from '../shared/web-research'
import { BROWSER_BROWSE_TOOL, BROWSER_WORK_TOOL } from '../shared/browser-browse'
import { ARRIVAL_READ_TOOL } from '../shared/ai-turn-steps/step-arrival'
import { JOB_REPORT_TOOL } from '../shared/ai-turn-steps/job'
import { PROPOSAL_FOLDER_TOOL } from '../shared/ai-turn-steps/set-watch'
import { CHOICE_TOOL_NAMES } from '../shared/choice-prompt'
import { AGENT_IDS, agentCan } from '../shared/agents/registry'
import { secondOpinionToolName } from '../shared/agents/second-opinion'
import { builtinToolDisplay } from '../shared/tool-display'
import { WORK_COMBINATIONS, workCombinationsText } from '../../shared/core/work-combinations'
import { WORK_COMBINATIONS_TOOL } from '../electron/features/work-combinations/tool'

function access(boundToRun: boolean): RecordTurnAccess {
  const call = async (_method: string, path: string) => (path === '/types' ? { types: coreTypeDefinitions().map(definition => ({ definition })) } : path === '/plugins' ? { plugins: [] } : { available: true, granted: true, picks: [] })
  return { scope: 'act', boundToRun, memberTurn: !boundToRun, call, close: async () => {} } as unknown as RecordTurnAccess
}

/** The record server's tools as a turn gets them, the ones only a run holds included. */
async function recordTools(boundToRun = false) {
  const providers = recordToolProviders({
    drivePicking: { pick: async () => ({ ok: true, picks: [], refused: [] }) as never },
    paths: { validate: p => p, add() {}, rootOf: () => '/co' },
    privateFolders: { readable: async () => [] } as never,
    reminders: { userId: () => 'u1' } as never,
  }, { companyId: 'co', companyRoot: '/co', conversationId: 'c1', onAppCard: () => {} })
  const tools = await createRecordTools(access(boundToRun), undefined, { toolProviders: providers, jobProposals: true, companyId: 'co', conversationId: 'c1' })
  assert.ok(tools)
  return tools
}

test('every tool an example names exists', async () => {
  const known = new Set<string>([
    ...(await recordTools()).specs.map(s => s.name), ...(await recordTools(true)).specs.map(s => s.name),
    ...Object.keys(referenceSchemas), ...COMPANY_FILE_TOOL_NAMES, REVIEW_TOOL, WEB_RESEARCH_TOOL,
    ...AGENT_IDS.filter(id => agentCan(id, 'secondOpinion')).map(secondOpinionToolName),
    // Given to one run alone, by the run that holds it.
    ARRIVAL_READ_TOOL, JOB_REPORT_TOOL, PROPOSAL_FOLDER_TOOL,
    BROWSER_BROWSE_TOOL, BROWSER_WORK_TOOL, ...[...CHOICE_TOOL_NAMES].map(n => n.split('__').at(-1)!),
    ...PLUGIN_BRIDGE_OPS, ...BRIDGE_LOCAL_OPS,
  ])
  const gone = WORK_COMBINATIONS.flatMap(c => c.tools).filter(t => !known.has(t) && !builtinToolDisplay(t))
  assert.deepEqual([...new Set(gone)], [])
})

test('an AI reads first that these are examples, and what is missing is said apart from what can be done', () => {
  const lines = workCombinationsText().split('\n')
  assert.match(lines[0], /例です.*断る理由に使わない/)
  const apart = lines.findIndex(l => l.startsWith('部品が足りない例'))
  for (const c of WORK_COMBINATIONS) {
    const at = lines.findIndex(l => l.startsWith(`- ${c.trouble}：`))
    assert.equal(at > apart, c.missing !== undefined, c.trouble)
    if (c.missing) assert.ok(lines[at].includes(`足りない=${c.missing}`), c.trouble)
  }
})

test('a consultation can read the examples when it wants; a run does not carry them', async () => {
  const consultation = await recordTools()
  assert.equal(await consultation.execute(WORK_COMBINATIONS_TOOL, {}), workCombinationsText())
  // Never the whole text in every turn: only the one line saying where it is.
  assert.ok(!consultation.instructions.includes(WORK_COMBINATIONS[0].trouble))
  assert.ok(!(await recordTools(true)).specs.some(s => s.name === WORK_COMBINATIONS_TOOL))
})
