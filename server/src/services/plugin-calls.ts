/**
 * A contract-3 connector's declared reads (plugins.md "Contract 3"): `read`,
 * `search` and `document`. The gate is an operation's, narrower — a person is
 * present (no execution run), the records switch, `active()`, the AI stops,
 * `who` through `mayRunAt`, the member's share of the pace — and every refusal
 * sends nothing. Then one call through the connector, with the actor's header;
 * the answer goes through the `returns` allow-list (`keepDeclared`), and one line
 * goes to the access log before anything is handed back: a read that cannot be
 * logged is not shown.
 *
 * Nothing of an answer is stored: not in the ledger, an operation record or the
 * log, which holds plain id inputs only. Personal values are shown to whoever
 * passed `who`; a sensitive field only comes through a call declaring it, so its
 * `who` is what guards it.
 */
import { CALL_CURSOR_RE, CALL_TEXT_INPUT_MAX, keepDeclared, citeLink, pointersOf, type CallResultState, type KeptEntry, type PluginCall, type PluginCallRequest, type PluginCallListing, type PluginCalling } from '../../shared/core/plugins'
import type { PluginDataField, PluginReturn } from '../../shared/core/plugin-declaration'
import { mayHaveLeft, sendOutcomeOf } from '../../shared/core/send-outcome'
import type { AiRunFailureClass } from '../../shared/core/ai-runs'
import type { AgentStopPolicy, AgentStopToolKind } from '../../shared/types/agent-stop'
import type { PluginAccessLogEntry, PluginCallAnswer, PluginCallFailureDetails, PluginPacedCount } from '../../shared/types/plugins'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { Member } from './access'
import { requireFullAccess } from './access'
import { ok, refuse, type Outcome } from './outcome'
import { EXTERNAL_ID_RE, withNow, type ConnectorResult, type PluginConnector, type Precheck } from './plugin-connector'
import { notActive, type OperationActor } from './plugin-operation-common'
import type { PluginOperationService } from './plugin-operations'
import type { ActivePlugin, PluginService } from './plugins'
import { PLUGINS_FORBIDDEN, PLUGIN_NOT_FOUND } from './plugin-service-common'
import { PROCEDURE_UNAVAILABLE } from './procedure-refusals'
import { RECORDS_DISABLED } from './records'
import { logCode, logId, logWarn } from '../lib/error-log'

export const ACCESS_LOG_RETENTION_DAYS = 365
const ACCESS_LOG_LIMIT = 200
/** How far back the access log's view shows the paced counts. */
const PACED_SHOWN_DAYS = 30
const ACCESS_LOG_CURSOR_RE = /^\d{4}-\d{2}-\d{2}T[0-9:.]{1,20}Z~[A-Za-z0-9-]{1,64}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T[0-9:.+Z-]{1,30})?$/
const EMAIL_RE = /^[^\s@]{1,100}@[^\s@]{1,200}$/
/** How long a checked account stands: a service's limit is small, and every read asking it too would halve it. */
const ACCOUNT_CHECK_MS = 5 * 60_000
const ACTOR_PREFIX = 'acb_member_'
/** One member's share of the connection's pace: a looping AI leaves the rest for the team. */
const MEMBER_SHARE = 4
/** The same pace when the declaration names none. */
const DEFAULT_PER_MINUTE = 60
/** The tool kinds whose stop ends a read: this is the AI reaching a service outside, over the web. */
const STOPPED_BY: readonly AgentStopToolKind[] = ['mcp-external', 'web']

type Part = 'page' | 'list' | 'search' | null
export type CallActor = OperationActor
/** What one `act` did: applied (with what its `returns` keep), refused by the service (its code), not sent, or unknown. */
export type CallActAnswer =
  | { outcome: 'applied'; data: KeptEntry | null }
  | { outcome: 'refused'; failure: AiRunFailureClass; code?: string; status?: number; rateLimited: boolean }
  | { outcome: 'not-sent'; reason: string }
  | { outcome: 'unknown' }

export interface PluginCallDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  plugins: Pick<PluginService, 'active' | 'outsideWordsFor'>
  connector: Pick<PluginConnector, 'callDeclared'>
  gate: PluginOperationService['gate']
  /** The stops in force for this member: the company's and their own, the whole AI or a tool kind. */
  aiStops: (member: Member) => AgentStopPolicy
  /** Identifies the key's current value (`<keyId>.<secretUpdatedAt>`); null: no such key. */
  keyStamp: (companyId: string, keyId: string) => string | null
  companyIds: () => string[]
  /** The AI's reads also go to the AI action log. */
  recordAiRead: (companyId: string, userId: string, e: { conversationId: string | null; call: string; host: string; path: string; status: number | null; ok: boolean }) => void
}

/**
 * A read an outside work asks for (outside-works.md "Reads around a work"; design memo 「外から届いた仕事に相手を固定した
 * 読む道具」 §5-2 step 8). Made only by services/outside-works.ts, inside the server — never from a request — so a
 * consultation's AI can never hold one. The AI stays the AI: its stops and the logs are the AI's.
 */
export interface WorkReadPermit {
  /**
   * A read about the work's person (`id: whose` / `id_from`, its `{id}` filled by the server): owner decision D2 — a
   * call whose `who` lacks `ai` passes when the member passes it as a person, at the first check and before every send.
   */
  personLinked: boolean
  /** Leave the call's sensitive fields out of the answer, lists' entries too (owner decision D3). */
  dropSensitive: boolean
  /**
   * The work's own checks (its run, generation, lease, plugins, state), synchronous: asked before every attempt and
   * once more right before the request leaves, after the key was revealed. Non-null: nothing is sent.
   */
  check: () => string | null
  /** Set when the read went out (a work gives its reserved count back only when nothing did). */
  sent: { value: boolean }
  /**
   * The business plugin + connector pair (`ActivePlugin.fingerprint`) the work's run is pinned to: the read is made only
   * with exactly that pair's declaration (its path and its fields' classes), never another loaded meanwhile. Null: none.
   */
  fingerprint: string | null
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined)
const badInput = (error: string) => refuse('bad-request', error, { code: 'CALL_INPUT_INVALID' })

/** The request a call's part makes: a read is GET, a search POST, a document's page and list GET and its search POST. */
function requestOf(call: PluginCall, part: unknown): { request: PluginCallRequest; listing: PluginCallListing | null; method: 'GET' | 'POST'; part: Part } | null {
  if (call.kind === 'read') return part === undefined || part === null ? { request: call, listing: null, method: 'GET', part: null } : null
  if (call.kind === 'search') return part === undefined || part === null ? { request: call, listing: call, method: 'POST', part: null } : null
  if (call.kind !== 'document') return null
  if (part === 'page') return { request: call.page, listing: null, method: 'GET', part }
  if (part === 'list' && call.list) return { request: call.list, listing: call.list, method: 'GET', part }
  if (part === 'search' && call.search) return { request: call.search, listing: call.search, method: 'POST', part }
  return null
}

function inputProblem(request: PluginCallRequest, input: Record<string, unknown>): string | null {
  for (const name of Object.keys(input)) if (!own(request.inputs, name)) return `入力「${name}」はこの呼び出しにありません`
  for (const [name, rule] of Object.entries(request.inputs)) {
    const v = input[name]
    if (v === undefined || v === null) { if (rule.required) return `入力「${name}」が要ります`; continue }
    const fits = rule.kind === 'id' ? typeof v === 'string' && EXTERNAL_ID_RE.test(v)
      : rule.kind === 'text' ? typeof v === 'string' && v !== '' && v.length <= CALL_TEXT_INPUT_MAX && (!rule.choices || rule.choices.includes(v))
        : rule.kind === 'number' ? typeof v === 'number' && Number.isFinite(v) && !(rule.min !== undefined && v < rule.min) && !(rule.max !== undefined && v > rule.max)
          : rule.kind === 'boolean' ? typeof v === 'boolean'
            : typeof v === 'string' && DATE_RE.test(v)
    if (!fits) return `入力「${name}」の形が違います`
  }
  return null
}

/** The core's failure class of what the connector answered: the declaration's table first. */
function failureOf(r: Extract<ConnectorResult, { ok: false }>, errors: PluginCalling['errors']): AiRunFailureClass {
  const declared = r.code ? own(errors?.map, r.code) : undefined
  if (declared) return declared
  if (r.kind === 'refused') return r.status === 401 || r.status === 403 ? 'permission' : 'bad-input'
  return 'temporary'
}

/**
 * Why a call to the service did not give what was needed, for the log and the answer: the stage,
 * the connector's kind and fixed word, the status — never a body, a header value or a key.
 */
function failureDetails(stage: 'account-check' | 'call', r: ConnectorResult): PluginCallFailureDetails {
  if (r.ok) return { reason: stage, kind: 'unreadable', status: r.status, cause: 'unexpected-answer' }
  return { reason: stage, kind: r.kind, ...(r.status !== undefined ? { status: r.status } : {}), cause: r.reason }
}

/** The account check's sentence: what the admin can act on, in plain words. */
function accountUnreadableText(d: PluginCallFailureDetails): string {
  const head = 'つなぎ先のアカウントを確かめられません'
  if (d.kind === 'unreadable') return `${head}。つなぎ先の答えから、アカウントと環境を読み取れませんでした`
  if (d.status === 403) return `${head}。つなぎ先が 403 を返しました（入口で断られています）`
  if (d.status === 401) return `${head}。つなぎ先が 401 を返しました（鍵が受け付けられていません）`
  if (d.status !== undefined) return `${head}。つなぎ先が ${d.status} を返しました`
  if (d.kind === 'not-sent' || d.kind === 'unknown') return `${head}。つなぎ先に届きませんでした`
  return head
}

/** One line for a failed call: ids and fixed words only (the details above), never what was read or sent. */
function logFailure(companyId: string, pluginId: string, d: PluginCallFailureDetails) {
  logWarn('plugins', 'a call failed', { stage: logCode(d.reason), company: logId(companyId), plugin: logId(pluginId), kind: logCode(d.kind), status: d.status ?? null, cause: logCode(d.cause) })
}

/** An entry without the fields its rules declare sensitive, lists' entries too (a work's reads: owner decision D3). */
function withoutSensitive(entry: KeptEntry, rules: Record<string, PluginReturn | PluginDataField>): KeptEntry {
  const out: KeptEntry = {}
  for (const [name, value] of Object.entries(entry)) {
    const rule = own(rules, name)
    if (!rule) continue
    if ('each' in rule) { if (Array.isArray(value)) out[name] = value.map(e => withoutSensitive(e, rule.each)); continue }
    if (rule.dataClass === 'sensitive') continue
    out[name] = value
  }
  return out
}

/** The plain id inputs of a read: what the log may keep of them. A search word, or an id declared personal, is not. */
function loggedInputs(request: PluginCallRequest, input: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(input).filter((e): e is [string, string] => {
    const rule = own(request.inputs, e[0])
    return rule?.kind === 'id' && rule.dataClass === 'normal' && typeof e[1] === 'string'
  }))
}

export function createPluginCalls(deps: PluginCallDeps) {
  const { companyData, clock, plugins, connector, gate } = deps
  /** connection → the key it was last seen right with, and when. A new key value is checked at once. */
  const accountSeen = new Map<string, { stamp: string; at: number }>()
  /** company | connection | member → the reads of the last minute. Refused ones do not count, so it stays bounded. */
  const memberReads = new Map<string, number[]>()

  /** The member's share of the pace: over it, refused before anything goes out, and no line in the log. */
  function overMemberShare(member: Member, plugin: ActivePlugin): boolean {
    const now = clock.nowMs()
    const key = `${member.companyId}|${plugin.connectionId}|${member.userId}`
    const recent = (memberReads.get(key) ?? []).filter(t => t > now - 60_000)
    const over = recent.length >= Math.ceil((plugin.manifest.calling?.limits?.perMinute ?? DEFAULT_PER_MINUTE) / MEMBER_SHARE)
    memberReads.set(key, over ? recent : [...recent, now])
    return over
  }

  /** The AI's stops, as a reason: the whole AI (company or member) or a tool kind that covers this read. */
  function aiStop(member: Member, actor: CallActor): string | null {
    if (actor.kind !== 'ai') return null
    const stops = deps.aiStops(member)
    return stops.all || stops.tools.some(t => STOPPED_BY.includes(t)) ? 'ai-stopped' : null
  }

  /**
   * The account and environment of the key. The package states the environment it must
   * be (`expected_environment`): stated and the same, or nothing reads. The account is
   * bound on first sight; another one → refused. Asked as `system`.
   */
  async function accountRefusal(member: Member, plugin: ActivePlugin, precheck: Precheck) {
    const info = plugin.manifest.accountInfo
    if (!info?.idField || !info.environmentField) return refuse('conflict', 'つなぎ先のアカウントを確かめられません', { code: 'ACCOUNT_UNREADABLE' })
    if (!info.expectedEnvironment) return refuse('conflict', 'このつなぎ先は、どの環境につなぐかが決められていないため読めません', { code: 'ENVIRONMENT_NOT_STATED' })
    const now = clock.nowMs()
    const stamp = deps.keyStamp(member.companyId, plugin.keyId)
    const seenBefore = accountSeen.get(plugin.connectionId)
    if (plugin.accountId !== null && stamp !== null && seenBefore?.stamp === `${stamp}.${info.expectedEnvironment}` && now - seenBefore.at < ACCOUNT_CHECK_MS) return null
    const r = await connector.callDeclared(member.companyId, plugin, { method: 'GET', path: info.path, actor: { member: 'system', email: null } }, precheck)
    const id = r.ok && isObj(r.body) ? r.body[info.idField] : undefined
    const environment = r.ok && isObj(r.body) ? r.body[info.environmentField] : undefined
    if (typeof id !== 'string' || typeof environment !== 'string' || !EXTERNAL_ID_RE.test(id) || !EXTERNAL_ID_RE.test(environment)) {
      // The stage and the status, so a gateway's 403 is not just "unreadable" (staging, 2026-11-06).
      const details = failureDetails('account-check', r)
      logFailure(member.companyId, plugin.connectorId, details)
      return refuse('conflict', accountUnreadableText(details), { code: 'ACCOUNT_UNREADABLE', details })
    }
    if (environment !== info.expectedEnvironment) return refuse('conflict', 'つなぎ先の環境が、決められたものと違います。管理者に確かめてください', { code: 'ENVIRONMENT_MISMATCH' })
    const seen = `${id}.${environment}`
    const changed = () => refuse('conflict', 'つなぎ先のアカウントが変わっています。管理者が新しいつなぎ先として始めるまで読めません', { code: 'ACCOUNT_CHANGED' })
    if (plugin.accountId !== null && plugin.accountId !== seen) return changed()
    if (plugin.accountId === null) {
      // The first bind is a write after the account's await: the call's precheck asked again first (as an import's).
      if (precheck.now?.()) return refuse('conflict', 'つなぎ先のアカウントを確かめられません', { code: 'ACCOUNT_UNREADABLE' })
      const repo = companyData.forCompany(member.companyId).plugins
      const bound = repo.bindAccount(plugin.connectorId, plugin.connectionId, seen, {
        id: deps.ids.newId(), pluginId: plugin.connectorId, action: 'account', at: clock.now(), by: 'connector', change: JSON.stringify({ connectionId: plugin.connectionId, accountId: seen }),
      })
      if (!bound && repo.install(plugin.connectorId)?.accountId !== seen) return changed()
    }
    if (stamp !== null) accountSeen.set(plugin.connectionId, { stamp: `${stamp}.${info.expectedEnvironment}`, at: now })
    return null
  }

  /** The address the service may be told: the member's own, verified by their Google grant; else none. */
  function verifiedEmail(member: Member): string | null {
    const grant = companyData.forCompany(member.companyId).connectors.grant('google', member.userId)
    return grant?.status === 'active' && EMAIL_RE.test(grant.accountEmail) ? grant.accountEmail : null
  }

  return {
    /** POST …/plugins/:pluginId/calls/:call { part?, input?, cursor? } — a person (session) or their AI (record token). */
    /**
     * `inWork`: asked by an outside work (services/outside-works.ts), which pins `{id}` to its own subject. A call that is
     * a work's read is refused anywhere else, so the generic call routes never read another subject with it.
     * `permit`: a work's read (`WorkReadPermit`), its checks before every send and after the key.
     */
    async read(member: Member, actor: CallActor, pluginId: string, name: string, body: unknown, inWork = false, workRun = false, permit: WorkReadPermit | null = null): Promise<Outcome<PluginCallAnswer>> {
      // `workRun`: the caller (outside-works.ts) checked the actor's run is this very work's own (its route scope did too).
      const stepRefusal = workRun ? null : await gate.callStepRefusal(member, actor, pluginId, name)
      if (stepRefusal) return stepRefusal
      const handle = companyData.forCompany(member.companyId)
      if (!handle.records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const active = await plugins.active(member.companyId, pluginId)
      if (!active.ok) return notActive(active.problem, plugins.outsideWordsFor(member.companyId, pluginId))
      if (aiStop(member, actor)) return refuse('forbidden', '管理者が AI の利用を一時停止しています。', { code: 'ACB_STOPPED' })
      const plugin = active.plugin
      // A work's read uses the very declaration its run is pinned to (the request and the answer's classes).
      if (permit?.fingerprint && plugin.fingerprint !== permit.fingerprint) return refuse('conflict', PROCEDURE_UNAVAILABLE.error, { code: PROCEDURE_UNAVAILABLE.code })
      const call = own(plugin.manifest.calls, name)
      if (!call) return refuse('not-found', 'この呼び出しはありません', { code: 'CALL_NOT_FOUND' })
      if (!inWork && Object.values(plugin.manifest.works ?? {}).some(w => w.read === name)) {
        return refuse('forbidden', 'この呼び出しは、仕事の中でだけ使えます', { code: 'CALL_IN_A_WORK' })
      }
      // D2: a work's read about its person, whose `who` lacks `ai`, is asked of the member as a person (never widened
      // for anything else: a consultation holds no permit). Before every send too (`precheckFor` below).
      const whoActor: CallActor = permit?.personLinked && actor.kind === 'ai' && !call.who.includes('ai') ? { kind: 'human', held: actor.held } : actor
      if (!gate.mayRunAt(member, whoActor, call.who, {}, '', { pluginId, recordId: null })) {
        return refuse('forbidden', actor.kind === 'ai' && !call.who.includes('ai') ? 'この呼び出しは AI からはできません' : 'この呼び出しをする権限がありません', { code: 'NOT_ALLOWED' })
      }
      if (!isObj(body)) return badInput('{ input } の形で送ってください')
      const target = requestOf(call, body.part)
      if (!target) return refuse('bad-request', 'この呼び出しでは使えません', { code: 'CALL_NOT_READABLE' })
      const input = body.input === undefined ? {} : body.input
      if (!isObj(input)) return badInput('input は { 名前: 値 } の形です')
      const problem = inputProblem(target.request, input)
      if (problem) return badInput(problem)
      const cursor = body.cursor
      if (cursor !== undefined && (typeof cursor !== 'string' || !CALL_CURSOR_RE.test(cursor) || !target.listing?.cursor)) return badInput('cursor は続きのある一覧だけです')
      if (overMemberShare(member, plugin)) {
        // Counted per member and hour, nothing else: a looping AI shows in the log's view without a row per refusal.
        handle.plugins.countPaced(pluginId, member.userId, clock.now().slice(0, 13))
        return refuse('rate-limited', '読む回数が多すぎます。少し待ってから、もう一度お試しください', { code: 'CALL_PACED' })
      }

      // The checks repeated before every attempt; a stop there is a refusal, not a read. A work's own checks after the
      // awaits (and once more after the key, `lastCheck`).
      const repeated = gate.precheckFor(member, whoActor, plugin, call.who, null, '', () => true)
      let stopped: string | null = null
      // The synchronous part (`now`) is asked again inside the way out, after the host lookup (Codex follow-up round 2).
      const nowCheck = () => { stopped = aiStop(member, actor) ?? repeated.now?.() ?? permit?.check() ?? null; return stopped }
      const precheck = withNow(async () => { stopped = aiStop(member, actor) ?? await repeated() ?? permit?.check() ?? null; return stopped }, nowCheck)
      const lastCheck = permit ? nowCheck : undefined
      const stoppedRefusal = (reason: string | null) => refuse('conflict', 'いまは読めません', { code: 'CALL_STOPPED', reason })
      const account = await accountRefusal(member, plugin, precheck)
      if (account) return stopped ? stoppedRefusal(stopped) : account

      const { id, ...others } = input
      const outsideValues: Record<string, unknown> = Object.fromEntries(Object.entries(others).filter(([, v]) => v !== undefined && v !== null))
      if (cursor !== undefined) outsideValues[target.listing!.cursor!.param] = cursor
      const out = { sent: false }
      const r = await connector.callDeclared(member.companyId, plugin, {
        method: target.method, path: target.request.path, ...(typeof id === 'string' ? { id } : {}),
        ...(target.method === 'GET' ? { query: Object.fromEntries(Object.entries(outsideValues).map(([k, v]) => [k, String(v)])) } : { body: outsideValues }),
        actor: { member: `${ACTOR_PREFIX}${member.userId}`, email: verifiedEmail(member) },
        onSend: () => { out.sent = true; if (permit) permit.sent.value = true }, ...(lastCheck ? { lastCheck } : {}),
      }, precheck)
      // The checks asked again after the outside answered (no await since): a stop meanwhile is a refusal, not a read. A
      // caller with its own permit (a work's read) asks its own after, with its own answer (WORK_MOVED, CONTEXT_MOVED…).
      if (!stopped && !permit) nowCheck()

      const empty = { call: name, part: target.part, data: null, items: null, next: null, cite: null }
      let answer: PluginCallAnswer
      let returned: ReturnType<typeof pointersOf> = { ids: [], more: 0 }
      if (r.ok) {
        const kept = keepDeclared(r.body, target.request.returns, target.listing?.items ?? null)
        if (permit?.dropSensitive) {
          if (kept.data) kept.data = withoutSensitive(kept.data, target.request.returns)
          if (kept.items) kept.items = kept.items.map(e => withoutSensitive(e, target.request.returns))
        }
        let { dropped } = kept
        // Who was read: a list's entries, or a single answer's own ids (a single answer's were missing before 2026-12-05).
        if (kept.items) returned = pointersOf(kept.items, target.request.returns)
        else if (kept.data) returned = pointersOf([kept.data], target.request.returns)
        // The next page's cursor reaches the AI and a URL: only its own shape, else the list ends here.
        const rawNext = target.listing?.cursor && isObj(r.body) ? r.body[target.listing.cursor.next] : undefined
        const next = typeof rawNext === 'string' && CALL_CURSOR_RE.test(rawNext) ? rawNext : null
        if (next === null && rawNext !== undefined && rawNext !== null) dropped++
        // The link travels only as `cite`, checked: the copy among the fields would be the same value unchecked.
        const citeField = target.part === 'page' && call.kind === 'document' ? call.cite : null
        const cite = citeField && isObj(r.body) ? citeLink(r.body[citeField], plugin.manifest.baseUrl.host) : null
        const data = kept.data as KeptEntry | null
        if (citeField && data && Object.prototype.hasOwnProperty.call(data, citeField)) {
          delete data[citeField]
          if (cite === null) dropped++
        }
        answer = { outcome: 'ok', ...empty, data, items: kept.items, next, cite, dropped }
      } else {
        const details = failureDetails('call', r)
        logFailure(member.companyId, pluginId, details)
        answer = { outcome: 'failed', ...empty, dropped: 0, failure: failureOf(r, plugin.manifest.calling?.errors ?? null), ...(r.code ? { code: r.code } : {}), details }
      }

      // One line for a read that went out, however it ended, also one stopped before its next attempt. It
      // may throw: a read that cannot be logged is not shown. Nothing went out (stopped first, the pace): no line.
      if (out.sent) {
        handle.plugins.addAccessLog({
          id: deps.ids.newId(), pluginId, call: target.part ? `${name}.${target.part}` : name, userId: member.userId, actorKind: actor.kind === 'ai' ? 'ai' : 'human',
          // A person's conversation id is what their app said: kept only for the AI's, whose token carries it.
          conversationId: actor.kind === 'ai' ? actor.conversationId ?? null : null, runId: actor.kind === 'ai' ? actor.runId ?? null : null,
          refs: JSON.stringify({ input: loggedInputs(target.request, input), returned: returned.ids, more: returned.more }),
          status: stopped ? 'stopped' : answer.outcome === 'ok' ? 'ok' : answer.failure!, dropped: answer.dropped, at: clock.now(),
        })
      }
      if (out.sent && actor.kind === 'ai') {
        deps.recordAiRead(member.companyId, member.userId, {
          conversationId: actor.conversationId ?? null, call: `${pluginId}/${name}`, host: plugin.manifest.baseUrl.host, path: target.request.path, status: r.ok ? r.status : r.status ?? null, ok: r.ok,
        })
      }
      return stopped ? stoppedRefusal(stopped) : ok(answer)
    },

    /**
     * A contract-3 `act` (outside-works.md): the same gate as a read (a person or their AI in a consultation, the
     * records switch, `active()`, the AI's stops, `who`, the inputs, the pace, the account), then **one** POST with
     * `idempotencyKey` (decided and stored by the caller before it is sent; never retried here). Only its caller
     * builds the inputs: a work pins the subject (services/outside-works.ts). Logged like a read.
     */
    async act(member: Member, actor: CallActor, pluginId: string, name: string, input: Record<string, unknown>, idempotencyKey: string, workRun = false): Promise<Outcome<CallActAnswer>> {
      const stepRefusal = workRun ? null : await gate.callStepRefusal(member, actor, pluginId, name)
      if (stepRefusal) return stepRefusal
      const handle = companyData.forCompany(member.companyId)
      if (!handle.records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const active = await plugins.active(member.companyId, pluginId)
      if (!active.ok) return notActive(active.problem, plugins.outsideWordsFor(member.companyId, pluginId))
      if (aiStop(member, actor)) return refuse('forbidden', '管理者が AI の利用を一時停止しています。', { code: 'ACB_STOPPED' })
      const plugin = active.plugin
      const call = own(plugin.manifest.calls, name)
      if (!call || call.kind !== 'act') return refuse('not-found', 'この呼び出しはありません', { code: 'CALL_NOT_FOUND' })
      if (!gate.mayRunAt(member, actor, call.who, {}, '', { pluginId, recordId: null })) {
        return refuse('forbidden', actor.kind === 'ai' && !call.who.includes('ai') ? 'この呼び出しは AI からはできません' : 'この呼び出しをする権限がありません', { code: 'NOT_ALLOWED' })
      }
      const problem = inputProblem(call, input)
      if (problem) return badInput(problem)
      if (overMemberShare(member, plugin)) {
        handle.plugins.countPaced(pluginId, member.userId, clock.now().slice(0, 13))
        return refuse('rate-limited', '回数が多すぎます。少し待ってから、もう一度お試しください', { code: 'CALL_PACED' })
      }
      const repeated = gate.precheckFor(member, actor, plugin, call.who, null, '', () => true)
      let stopped: string | null = null
      // The synchronous part (`now`) is asked again inside the way out, after the host lookup (Codex follow-up round 2).
      const precheck = withNow(async () => { stopped = aiStop(member, actor) ?? await repeated(); return stopped },
        () => { stopped = aiStop(member, actor) ?? repeated.now?.() ?? null; return stopped })
      const account = await accountRefusal(member, plugin, precheck)
      if (account) return stopped ? refuse('conflict', 'いまは書けません', { code: 'CALL_STOPPED', reason: stopped }) : account

      const out = { sent: false }
      const r = await connector.callDeclared(member.companyId, plugin, {
        method: 'POST', path: call.path, body: Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== null)),
        actor: { member: `${ACTOR_PREFIX}${member.userId}`, email: verifiedEmail(member) }, onSend: () => { out.sent = true }, idempotencyKey,
      }, precheck)
      let answer: CallActAnswer
      if (r.ok) {
        const kept = keepDeclared(r.body, call.returns, null)
        answer = { outcome: 'applied', data: kept.data as KeptEntry | null }
      } else if (r.kind === 'not-sent') {
        answer = { outcome: 'not-sent', reason: r.reason }
      } else if (mayHaveLeft(sendOutcomeOf(r))) {
        // A write whose answer did not arrive, or a 5xx: it may have been applied. Never re-sent here.
        answer = { outcome: 'unknown' }
      } else {
        answer = { outcome: 'refused', failure: failureOf(r, plugin.manifest.calling?.errors ?? null), ...(r.code ? { code: r.code } : {}), ...(r.status !== undefined ? { status: r.status } : {}), rateLimited: r.kind === 'rate-limited' }
      }
      if (!r.ok) logFailure(member.companyId, pluginId, failureDetails('call', r))
      if (out.sent) {
        handle.plugins.addAccessLog({
          id: deps.ids.newId(), pluginId, call: name, userId: member.userId, actorKind: actor.kind === 'ai' ? 'ai' : 'human',
          conversationId: actor.kind === 'ai' ? actor.conversationId ?? null : null, runId: actor.kind === 'ai' ? actor.runId ?? null : null,
          refs: JSON.stringify({ input: loggedInputs(call, input), returned: [], more: 0 }),
          status: answer.outcome === 'applied' ? 'ok' : answer.outcome === 'refused' ? answer.failure : answer.outcome === 'unknown' ? 'unknown-result' : 'stopped',
          dropped: 0, at: clock.now(),
        })
      }
      return ok(answer)
    },

    /**
     * The outcome of a write, asked by its idempotency key (the connector's `result`: `{id}` = the key), as `system`.
     * `not_found` only when the service says so (its mapped status, or a 404); anything else is `unreadable`.
     */
    async lookup(companyId: string, pluginId: string, idempotencyKey: string): Promise<CallResultState | 'unreadable'> {
      const active = await plugins.active(companyId, pluginId, { collectingFacts: true })
      if (!active.ok) return 'unreadable'
      const result = active.plugin.manifest.calling?.result
      if (!result) return 'unreadable'
      const r = await connector.callDeclared(companyId, active.plugin, { method: 'GET', path: result.path, id: idempotencyKey, actor: { member: 'system', email: null } }, async () => null)
      if (!r.ok) return r.kind === 'refused' && r.status === 404 ? 'not_found' : 'unreadable'
      const status = isObj(r.body) ? r.body[result.statusField] : undefined
      return typeof status === 'string' && own(result.map, status) ? result.map[status] : 'unreadable'
    },

    /**
     * GET …/plugins/:pluginId/access-log?before=<next>&limit=<n> — owner / admin, newest
     * first, at most 200 a page; `next` is the `before` of the next page, null at the end.
     */
    accessLog(member: Member, pluginId: string, page: { before?: string; limit?: string } = {}): Outcome<{ entries: PluginAccessLogEntry[]; next: string | null; paced: PluginPacedCount[] }> {
      const allowed = requireFullAccess(member, PLUGINS_FORBIDDEN)
      if (!allowed.ok) return allowed
      const repo = companyData.forCompany(member.companyId).plugins
      if (typeof pluginId !== 'string' || pluginId.length > 40 || !repo.install(pluginId)) return refuse('not-found', PLUGIN_NOT_FOUND.error, { code: PLUGIN_NOT_FOUND.code })
      if (page.before !== undefined && !ACCESS_LOG_CURSOR_RE.test(page.before)) return refuse('bad-request', 'before の形が違います', { code: 'BAD_CURSOR' })
      const limit = page.limit === undefined ? ACCESS_LOG_LIMIT : Number(page.limit)
      if (!Number.isInteger(limit) || limit < 1 || limit > ACCESS_LOG_LIMIT) return refuse('bad-request', `limit は 1〜${ACCESS_LOG_LIMIT} です`, { code: 'BAD_LIMIT' })
      const before = page.before === undefined ? null : { at: page.before.split('~')[0], id: page.before.split('~')[1] }
      const rows = repo.accessLog(pluginId, limit + 1, before)
      const shown = rows.slice(0, limit)
      const last = shown.at(-1)
      return ok({
        entries: shown.map(({ at, userId, actorKind, call, refs, status, dropped, conversationId, runId }) =>
          ({ at, userId, actorKind, call, refs: JSON.parse(refs) as PluginAccessLogEntry['refs'], status, dropped, conversationId, runId })),
        next: rows.length > limit && last ? `${last.at}~${last.id}` : null,
        paced: repo.paced(pluginId, new Date(clock.nowMs() - PACED_SHOWN_DAYS * 86_400_000).toISOString().slice(0, 13)),
      })
    },

    /** Removes rows past the year, every company through its own handle (`lib/plugin-access-log-retention.ts`). */
    cleanupAccessLog(): { deleted: number } {
      const keepFrom = new Date(clock.nowMs() - ACCESS_LOG_RETENTION_DAYS * 86_400_000).toISOString()
      let deleted = 0
      for (const companyId of deps.companyIds()) {
        const repo = companyData.forCompany(companyId).plugins
        deleted += repo.pruneAccessLog(keepFrom)
        repo.prunePaced(keepFrom.slice(0, 13))
      }
      return { deleted }
    },
  }
}

export type PluginCallService = ReturnType<typeof createPluginCalls>
