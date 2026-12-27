// What a chat turn's request hands the agent when the turn is not an ordinary consultation's: a narrowed conversation's
// (client/shared/turn-tools.ts) and an unattended step's (ai-turns.md). One row per field of the request, both answers side
// by side, so a field added to the request does not compile until someone says who gets it. Only what is listed as given is
// copied: a field the table does not know is left out.
import type { TurnTools } from '../../shared/turn-tools'
import type { AgentConnection } from './connection'

export type TurnRequest = Parameters<AgentConnection['createChatModel']>[0]

/** The parts of `TurnTools` that are on or off as a whole. */
type TurnToolSwitch = { [K in keyof TurnTools]: TurnTools[K] extends boolean ? K : never }[keyof TurnTools]

interface Given {
  /** A narrowed conversation's turn: always, never, or as that part of its `TurnTools` says. */
  narrowed: boolean | TurnToolSwitch
  /** An unattended step's turn: its record tools and what the turn itself needs; nothing that asks or tells a person. */
  unattended: boolean
}

const GIVEN: { readonly [K in keyof Required<TurnRequest>]: Given } = {
  // The turn itself.
  workingDirectory: { narrowed: true, unattended: true },
  appSessionId: { narrowed: true, unattended: true },
  modelId: { narrowed: true, unattended: true },
  effort: { narrowed: true, unattended: true },
  resumeId: { narrowed: true, unattended: true },
  projectRootMarker: { narrowed: true, unattended: true },
  turnEnv: { narrowed: true, unattended: true },
  standingInstructions: { narrowed: true, unattended: false },
  contextCompaction: { narrowed: true, unattended: false },
  // What holds the turn back: always given.
  unattended: { narrowed: true, unattended: true },
  ownTools: { narrowed: true, unattended: true },
  appMcpOnly: { narrowed: true, unattended: true },
  writeGuard: { narrowed: true, unattended: true },
  privateReads: { narrowed: true, unattended: true },
  sandbox: { narrowed: true, unattended: true },
  toolStop: { narrowed: true, unattended: true },
  companySite: { narrowed: true, unattended: true },
  // What the app hears of it.
  onEvent: { narrowed: true, unattended: true },
  toolEventContext: { narrowed: true, unattended: true },
  // A person in the conversation.
  askUser: { narrowed: true, unattended: false },
  steering: { narrowed: true, unattended: false },
  onPromptSuggestion: { narrowed: true, unattended: false },
  // Tools.
  records: { narrowed: true, unattended: true },
  references: { narrowed: true, unattended: false },
  companyFiles: { narrowed: true, unattended: false },
  review: { narrowed: true, unattended: false },
  appCommands: { narrowed: true, unattended: false },
  webResearch: { narrowed: 'webResearch', unattended: false },
  browserRequest: { narrowed: 'browser', unattended: false },
  browserInspect: { narrowed: 'browser', unattended: false },
  browserSiteAsk: { narrowed: 'browser', unattended: false },
  browserStandIn: { narrowed: 'browser', unattended: false },
  secondOpinion: { narrowed: 'secondOpinion', unattended: false },
  // A narrowed conversation does not run department Skills, so none are listed (plugins.md "Department Skills in a consultation").
  skillFolders: { narrowed: false, unattended: false },
}

function only(request: TurnRequest, given: (row: Given) => boolean): TurnRequest {
  const fields = (Object.keys(GIVEN) as (keyof TurnRequest)[]).filter(field => request[field] !== undefined && given(GIVEN[field]))
  return Object.fromEntries(fields.map(field => [field, request[field]]))
}

/** A narrowed conversation's request: what its tools leave it, and its own `ownTools`. */
export function givenToNarrowedTurn(request: TurnRequest, tools: TurnTools): TurnRequest {
  return {
    ...only(request, ({ narrowed }) => (typeof narrowed === 'string' ? tools[narrowed] : narrowed)),
    ...(tools.ownTools !== 'all' ? { ownTools: tools.ownTools } : {}),
  }
}

/** The request an agent works from: an unattended step's holds only what such a step gets, any other is as given. */
export function givenToTurn(request: TurnRequest): TurnRequest {
  return request.unattended ? only(request, ({ unattended }) => unattended) : request
}
