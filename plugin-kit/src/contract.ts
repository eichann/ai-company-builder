/**
 * The only door from the kit into the core: the public contracts a business plugin is written against.
 *
 * - `shared/core` — the one copy of the package rules the shelf, the server and the app apply
 *   (`validatePluginPackage`, type definitions, settings, fingerprint v2).
 * - `shared/types` — the bridge's ops and its one refusal, the record answers a screen receives.
 * - `client/shared/plugin-bridge*` — how the app reads a frame's message and which CSP the frame gets.
 * - `client/shared/ai-turn-steps/plugin.ts` — the first message and the tool ceiling of a step the AI does (run-step).
 *
 * Nothing else of the core is imported by the kit's code (tests/boundary.test.ts), and nothing of the
 * core imports the kit. When the core changes one of these, the kit follows by type errors and by
 * tests/server-contract.test.ts (the fake bridge against the server's real gate).
 */
export {
  validatePluginPackage, parsePluginManifest, settingValueProblem, PLUGIN_PACKAGE_DIR_RE, isPluginPackagePath,
} from '../../shared/core/plugins'
export type { PluginCallRequest, PluginManifest, PluginPackage, PluginReturn, PluginSetting, OperationUse, PluginStep } from '../../shared/core/plugin-declaration'
export { asksFirst, comparePluginVersions, roleOfWho, PLUGIN_ACTORS, isArrivalStep, isReplyStep, isSettledStep, isTriggeredStep } from '../../shared/core/plugin-declaration'
export { combineUse } from '../../shared/core/plugin-package'
export { approverFor } from '../../shared/core/plugin-policies'
export { DEFAULT_APPROVERS, parsePluginMapping, type PluginMapping } from '../../shared/core/plugin-mapping'
export { APPROVER_LABELS, type ApproverSpec } from '../../shared/core/approvals'
export { stepRunNameProblems } from '../../shared/core/plugin-run-step-name'
export { OK_REASONS_APP_VERSION } from '../../shared/core/approvals'
export { PLUGIN_STEP_TOOLS, PLUGIN_BRIDGE_VERSIONS } from '../../shared/core/plugin-flow-declaration'
export { handedTypes, HAND_ENTRANCES, CREATE_PLACES } from '../../shared/core/plugin-hands-declaration'
export type { HandedType, HandedCreate, PluginHands } from '../../shared/core/plugin-hands-declaration'
export { aiTurnStates, viaOf, reachOf, reaches, callOf, VIA_READING, isMoneyField, RECORD_TITLE_ARG, actionWho, isCorrection, asGiven, mayLeaveOut, givesNothing, NOTHING_GIVEN, normalizeRecordTitle, setsRecordTitle, implementsInterface, parseTagsValue } from '../../shared/core/record-types'
export { RECORD_TITLE_CHANGE, doneByHand, ledgerCause, type LedgerEntry } from '../../shared/core/record-ledger'
export { countRows, sumRows } from '../../shared/core/record-aggregates'
export { parseRecordQuery, queryProblem } from '../../shared/core/record-query'
export { checkValue, notOnCreate, NOTE_MAX } from '../../shared/core/record-values'
export { computeInputOf, computeInputProblem, computeAnswerProblem, runTable, COMPUTE_LIMITS, COMPUTE_TOO_MANY_TEXT, FUNCTION_FILE_RE, rowsWithinLimits } from '../../shared/core/plugin-compute-declaration'
export type { PluginCompute, ComputeInput, ComputeRows, ComputeRow } from '../../shared/core/plugin-compute-declaration'
export { documentEmptyText, documentInput, fillDocument } from '../../shared/core/plugin-documents-declaration'
export { runCompute, functionExpression, COMPUTE_ENGINE_LIMITS } from '../../shared/core/plugin-compute-run'
export type { ComputeEngine, ComputeEngineResult, ComputeRun } from '../../shared/core/plugin-compute-run'
export { sheetCell } from '../../shared/core/plugin-sheets-declaration'
export { compareTypeDefinitions } from '../../shared/core/record-types'
export type { TypeDefinition, ActionDef, ActionVia, FieldDef, FieldKind } from '../../shared/core/record-types'
export { loosenedRules, offeringOnly, okByLabel, okNeededBy, readOkBy, ruleRefusal, rulesBrokenBy, rulesUnmetBy, shownRulesOnly, unmetRules } from '../../shared/core/type-rules'
export type { BrokenRule, RuleGap, TypeRule } from '../../shared/core/type-rules'
export { CREATE_NOT_ALLOWED, DUPLICATE_RECORD, shownUniqueOnly, UNIQUE_DEFAULT_SAY, uniqueKeysOf } from '../../shared/core/type-create'
export type { UniqueKey } from '../../shared/core/type-create'
export { validateTypeDefinition, parseTypeFile, FIELD_KINDS, ACTION_ACTORS, ACTION_VIA, interfaceNames, interfaceDef } from '../../shared/core/record-types'
export { coreTypeDefinitions } from '../../shared/core/core-types'
export { RECORD_ID_RE, isPersonalPath } from '../../shared/core/records'
// A made document's paragraphs and version as the app's `documents.read` answers them (one rule; the hash handed in).
export { DOCUMENT_MAX_BYTES, DOCUMENT_NOT_READ_TEXT, DOCUMENT_TEXT_KINDS, consultOpenWith, documentVersionWith, paragraphsWith, type DocumentAnswer, type Sha256Hex } from '../../client/shared/document-paragraphs'
export { parseYamlLite } from '../../shared/core/yaml-lite'
export { TYPE_LAYER_WORDS, carriesPluginId } from '../../shared/core/plugin-declaration-rules'
export { sameReadersByRole } from '../../shared/core/who-subjects'
export { canonicalJson } from '../../shared/core/fixed-content'
export { FULL_ACCESS_ROLES } from '../../shared/core/permissions'
export { OUTSIDE_FALLBACK } from '../../shared/core/outside-words'
export type { ApprovalStatusLine, ChangesAnswer, LinkedHeading, OutsideWriteAnswer, RecordHistoryAnswer, RecordHistoryEntry, RecordTrailEntry } from '../../shared/types/plugin-bridge-answers'
export { pluginFingerprintV2, PLUGIN_SIGNATURE_FILE } from '../../shared/core/plugin-fingerprint'
export { BRIDGE_OPS_NEEDING_PRESS, NOT_PRESSED, PRESS_NEEDS_UI_APP, PLUGIN_BRIDGE_OPS, PLUGIN_BRIDGE_REFUSED, PLUGIN_BRIDGE_VERSION, PLUGIN_BRIDGE_V2_OPS, PLUGIN_BRIDGE_V3_OPS, PLUGIN_BRIDGE_V4_OPS, bridgeSpeaks, bridgeVersionOf } from '../../shared/types/plugin-bridge'
export type { PluginBridgeOp } from '../../shared/types/plugin-bridge'
export type { RecordSummary, RecordDetail, RecordLinkView, RecordQueryResult } from '../../shared/types/records'
export { bridgeArgKeys, bridgeArgsProblem, bridgeArgsRefusal } from '../../shared/types/plugin-bridge-args'
export { APP_UI_VERSION, BRIDGE_ERROR, BRIDGE_LOCAL_OPS, appOpNeedsPress, parseBridgeCall } from '../../client/shared/plugin-bridge-ops'
export type { PluginBridgeAnswer, BridgeCall } from '../../client/shared/plugin-bridge-ops'
export { pluginFrameCsp, bridgeHello, parseBridgeMessage, BRIDGE_HELLO_TYPE } from '../../client/shared/plugin-bridge'
export type { BridgeFrameContext } from '../../client/shared/plugin-bridge'
// What the app passes from the consultation's AI to a screen: the demo shows only that.
export { MARKS_SHAPE, readMarkInput, type ScreenMark } from '../../client/shared/screen-events'
export { parsePluginStepTurns, parsePluginStepsOn, parseProcedurePin, pluginStepFirstMessage, pluginStepToolAccess } from '../../client/shared/ai-turn-steps/plugin'
export type { PluginStepToolAccess, QueuedPluginStep } from '../../client/shared/ai-turn-steps/plugin'
export { computeAnswerForAi, computeInputNote, computeOfTool, computeRefusalForAi, computeRequest, computeToolDescription, computeToolName } from '../../shared/core/plugin-compute-tools'
export type { PluginAiCompute, PluginAiOperation, PluginAiTools } from '../../shared/types/plugins'
export { holdsWords, isSystemOnly } from '../../shared/core/record-types'
// When the member's AI may make a record: the server asks the same one.
export { aiMayPlace, type AiMade } from '../../shared/core/bundle-place'
export { argDefaultOf, isActorArg, SERVICE_OWNED_TYPES, SERVICE_STATE_TYPES, SLOT_FIELDS } from '../../shared/core/core-types'
export { featuresFrom, toolAllowed } from '../../shared/core/features'
export { recordTypeViewOnly, typeRetirementsFrom } from '../../shared/core/type-retirement'
export { stepMayCompute, stepRunMayWrite } from '../../shared/core/plugin-step-runs'
// What `check` says each step's AI may reach (step-reach.ts): the server's and the app's own rules, never a second table.
export { automaticStepCeiling, connectorRoleOnlyReads, deliverableFolderOf } from '../../shared/core/plugin-step-runs'
export { stepAllowsCall, stepAllowsOperation } from '../../shared/core/plugin-step-connector'
export { jobStepCeiling } from '../../shared/core/plugin-step-jobs'
export { CONNECTOR_ROLES } from '../../shared/core/connector-roles'
export type { JobStepEvent } from '../../shared/core/triggers'

import { APP_OP_NEEDS_PRESS } from '../../client/shared/plugin-bridge-ops'
import { PLUGIN_BRIDGE_OPS as SERVER } from '../../shared/types/plugin-bridge'
/** Every op a screen may call: the server's, and every one the app answers itself (its own, and a run's it holds, `runs.open` among them). */
export const BRIDGE_OPS: readonly string[] = [...new Set<string>([...SERVER, ...Object.keys(APP_OP_NEEDS_PRESS)])]
export {
  RUN_EVENTS_VERSION, RUN_EVENT_KINDS, RUN_EVENT_ENVELOPE, RUN_OPS, CONFIRM_ACTIONS, mayWrite, parseRunEvent, parseRunOpArgs, runEventForScreen, runEventKindSpec, runEventKindsFor, runEventsContract, runEventsProblems,
} from '../../shared/core/run-events'
export type { RunEvent, RunEventKind, RunEventOf, RunEventKindSpec, RunEventWriter, ParsedRunEvent, RunOp } from '../../shared/core/run-events'
// Which of those the app really sends today: the demo says so where it plays another.
export { APP_KINDS_AFTER_CONFIRM, APP_RUN_EVENT_KINDS } from '../../client/shared/run-events-sent'
// What the app calls its own AI tools: `acb-kit connectors` lists them beside a connector's operations.
export { ACB_TOOL_DISPLAYS } from '../../client/shared/acb-tool-displays'
/** A value as the record engine keeps it (the demo's outside window reads the practice company's writes in it). */
export type { LedgerValue } from '../../shared/core/record-ledger'
