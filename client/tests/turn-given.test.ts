// What a turn's request hands the agent is decided in one place (electron/agents/turn-given.ts): the narrowed and the
// unattended turn get the fields listed for them and nothing else, a field nobody placed included.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { givenToNarrowedTurn, givenToTurn, type TurnRequest } from '../electron/agents/turn-given'
import { CONSULTATION_TOOLS } from '../shared/turn-tools'
import { TOMARI_FINISHING_TOOLS, TOMARI_TOOLS } from '../shared/tomari-tools'

// Every field of the request (the type asks for all of them) with a value of its own; the last one is in no table.
const EVERY: { [K in keyof Required<TurnRequest>]: string } = {
  workingDirectory: 'x', appSessionId: 'x', modelId: 'x', effort: 'x', resumeId: 'x', projectRootMarker: 'x', turnEnv: 'x',
  standingInstructions: 'x', contextCompaction: 'x', unattended: 'x', ownTools: 'x', appMcpOnly: 'x', writeGuard: 'x', privateReads: 'x',
  sandbox: 'x', toolStop: 'x', companySite: 'x', onEvent: 'x', toolEventContext: 'x', askUser: 'x', steering: 'x', onPromptSuggestion: 'x',
  records: 'x', references: 'x', companyFiles: 'x', review: 'x', appCommands: 'x', webResearch: 'x', browserRequest: 'x', browserInspect: 'x',
  browserSiteAsk: 'x', browserStandIn: 'x', secondOpinion: 'x', skillFolders: 'x',
}
const request = { ...EVERY, toolAddedTomorrow: 'x' } as unknown as TurnRequest
const leftOut = (given: TurnRequest) => Object.keys(request).filter(field => !(field in given)).sort()

const BROWSER = ['browserInspect', 'browserRequest', 'browserSiteAsk', 'browserStandIn']

test('an unattended step gets its records and what the turn itself needs: no other tool, and nothing that asks a person', () => {
  assert.deepEqual(Object.keys(givenToTurn(request)).sort(), [
    'appMcpOnly', 'appSessionId', 'companySite', 'effort', 'modelId', 'onEvent', 'ownTools', 'privateReads', 'projectRootMarker', 'records',
    'resumeId', 'sandbox', 'toolEventContext', 'toolStop', 'turnEnv', 'unattended', 'workingDirectory', 'writeGuard',
  ])
})

test('an ordinary consultation\'s request is handed on exactly as given', () => {
  const ordinary = { ...request, unattended: undefined }
  assert.equal(givenToTurn(ordinary), ordinary)
})

test('a narrowed turn leaves out what its tools say, department Skills, and a field nobody placed', () => {
  assert.deepEqual(leftOut(givenToNarrowedTurn(request, TOMARI_TOOLS)), [...BROWSER, 'secondOpinion', 'skillFolders', 'toolAddedTomorrow', 'webResearch'])
  assert.deepEqual(leftOut(givenToNarrowedTurn(request, TOMARI_FINISHING_TOOLS)), [...BROWSER, 'secondOpinion', 'skillFolders', 'toolAddedTomorrow'])
  assert.deepEqual(leftOut(givenToNarrowedTurn(request, CONSULTATION_TOOLS)), ['skillFolders', 'toolAddedTomorrow'])
  assert.equal(givenToNarrowedTurn(request, TOMARI_TOOLS).ownTools, 'read')
})
