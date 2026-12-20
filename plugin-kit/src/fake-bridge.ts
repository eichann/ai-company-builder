/**
 * The fake bridge: what a plugin screen meets in the app, without a server.
 *
 * Three layers, each matched to the real one:
 * 1. the frame's message — read with the app's own `parseBridgeMessage` (client/shared/plugin-bridge.ts), so a
 *    message the app would refuse is refused here with the same code (`BAD_REQUEST`, `UNKNOWN_OP`);
 * 2. the server's gate — the same scope as server/src/services/operations/door.ts (only the types and fields the
 *    plugin hands its screen — `hands`, read by the same `handedTypes` —, the same keys, an action only
 *    `via: plugin`, an operation only as an approval request, one refusal for all of it), checked against the real
 *    gate by tests/server-contract.test.ts on a table of calls;
 * 3. the answer — turned into what the frame receives the way the app's main process does
 *    (client/electron/features/plugins/bridge-ipc.ts): `{ ok, data }` or `{ ok: false, error: { code, message } }`.
 *
 * `GATE` is keyed by every op of `PLUGIN_BRIDGE_OPS`: a new op in the contract fails the kit's typecheck until
 * the fake answers it.
 */
import {
  BRIDGE_ERROR, PLUGIN_BRIDGE_REFUSED, PLUGIN_BRIDGE_VERSION, bridgeVersionOf, handedTypes, parseBridgeMessage, viaOf,
  type PluginBridgeAnswer, type PluginBridgeOp, type RecordSummary,
} from './contract'
import type { Actor, Member, Outcome, Refusal, World } from './world'

const QUERY_KEYS = new Set(['type', 'state', 'fields', 'linkedTo', 'link', 'sort', 'text', 'limit', 'offset', 'countOnly'])
const ACT_KEYS = new Set(['expectedVersion', 'note', 'args', 'links', 'decision'])

const refused = (): Refusal => ({ ok: false, kind: 'forbidden', body: { error: PLUGIN_BRIDGE_REFUSED.error, code: PLUGIN_BRIDGE_REFUSED.code } })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

type Answer = Outcome<{ status: 200 | 202; value: unknown }>
/** The fields a type hands the screen (null: every field). */
type Fields = ReadonlySet<string> | null
interface GateContext { world: World; member: Member; actor: Actor; pluginTypes: Set<string>; fieldsOf: (type: string) => Fields; narrowed: boolean; pluginId: string }

/** A record as the screen gets it: its own facts, and only the handed fields (server: operations/handed.ts). */
const handed = (r: RecordSummary, fields: Fields): RecordSummary =>
  ({ ...r, fields: Object.fromEntries(Object.entries(r.fields).filter(([k]) => fields === null || fields.has(k))) })
/** A query names only handed fields to filter or sort by. */
const asksHandedOnly = (fields: Fields, a: Record<string, unknown>): boolean => fields === null || [
  ...(isObj(a.fields) ? Object.keys(a.fields) : []), ...(isObj(a.sort) && typeof a.sort.field === 'string' ? [a.sort.field] : []),
].every(n => fields.has(n))
type Handler = (ctx: GateContext, a: Record<string, unknown>) => Answer | Promise<Answer>

const recordOf = (ctx: GateContext, recordId: unknown) => {
  if (typeof recordId !== 'string') return null
  const got = ctx.world.get(ctx.member, recordId)
  return got.ok && ctx.pluginTypes.has(got.value.record.type) ? got.value : null
}

const GATE: Record<PluginBridgeOp, Handler> = {
  'records.query': (ctx, a) => {
    if (typeof a.type !== 'string' || !ctx.pluginTypes.has(a.type) || Object.keys(a).some(k => !QUERY_KEYS.has(k))) return refused()
    const fields = ctx.fieldsOf(a.type)
    if (!asksHandedOnly(fields, a)) return refused()
    // `hands.bridge` written: only from a record the screen reads, one step away (door.ts `asksHandedOnly`).
    if (ctx.narrowed) {
      const from = (v: unknown) => (isObj(v) ? v.id : undefined)
      if (a.linkedTo !== undefined && (!recordOf(ctx, from(a.linkedTo)) || ![undefined, 1].includes((a.linkedTo as { hops?: unknown }).hops as number))) return refused()
      if (a.link !== undefined && !recordOf(ctx, from(a.link))) return refused()
    }
    const r = ctx.world.query(ctx.member, a)
    return r.ok ? { ok: true, value: { status: 200, value: { ...r.value, records: r.value.records.map(x => handed(x, fields)) } } } : r
  },
  'records.get': (ctx, a) => {
    if (Object.keys(a).some(k => k !== 'recordId')) return refused()
    const detail = recordOf(ctx, a.recordId)
    if (!detail) return refused()
    const links = detail.links.flatMap(l => (l.record !== undefined && ctx.pluginTypes.has(l.record.type)
      ? [{ name: l.name, direction: l.direction, record: handed(l.record, ctx.fieldsOf(l.record.type)), ...(l.fixed ? { fixed: true } : {}), ...(l.origin ? { origin: true } : {}) }] : []))
    return { ok: true, value: { status: 200, value: { record: handed(detail.record, ctx.fieldsOf(detail.record.type)), links } } }
  },
  'records.act': async (ctx, a) => {
    const { recordId, action, ...body } = a
    if (typeof action !== 'string' || Object.keys(body).some(k => !ACT_KEYS.has(k))) return refused()
    const detail = recordOf(ctx, recordId)
    if (!detail) return refused()
    const r = await ctx.world.act(ctx.member, ctx.actor, detail.record.id, action, body)
    if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'ACTION_NOT_FOUND')) return refused()
    const fresh = recordOf(ctx, detail.record.id)
    if (!fresh) return refused()
    if (!r.ok) return r
    const fields = ctx.fieldsOf(fresh.record.type)
    const v = r.value as { entry?: { changes?: Array<{ field: string }> } }
    const entry = v.entry && Array.isArray(v.entry.changes)
      ? { ...v.entry, changes: v.entry.changes.filter(c => fields === null || c.field.startsWith('links.') || c.field === 'state' || c.field === 'title' || fields.has(c.field)) }
      : v.entry
    return { ok: true, value: { status: 200, value: { ...(r.value as object), record: handed(fresh.record, fields), ...(entry !== undefined ? { entry } : {}) } } }
  },
  'approvals.request': async (ctx, a) => {
    const { recordId, operation, input } = a
    if (typeof operation !== 'string' || Object.keys(a).some(k => !['recordId', 'operation', 'input'].includes(k))) return refused()
    if (input !== undefined && !isObj(input)) return refused()
    const use = ctx.world.manifest.uses ? own(ctx.world.manifest.uses.operations, operation) : undefined
    if (!use || !viaOf(use).includes('plugin')) return refused()
    let target: string | null = null
    if (recordId !== null && recordId !== undefined) {
      const detail = recordOf(ctx, recordId)
      if (!detail) return refused()
      target = detail.record.id
    }
    const r = await ctx.world.requestApproval(ctx.member, ctx.actor, ctx.pluginId, target, operation, input ?? {})
    if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'OPERATION_NOT_FOUND')) return refused()
    if (!r.ok) return r
    const made = r.value as { approval?: { id?: unknown } }
    if (!made.approval || typeof made.approval.id !== 'string') return refused()
    const card = await ctx.world.approvalCard(ctx.member, made.approval.id)
    if (!card.ok) return refused()
    // `hands.bridge` written: the card is the core's to show; the screen gets its id only.
    if (ctx.narrowed) return { ok: true, value: { status: 202, value: { ...made, approval: { id: made.approval.id } } } }
    return { ok: true, value: { status: 202, value: { ...made, approval: card.value.approval } } }
  },
  // Bridge 2's ops: the server answers them from PR ④ of 「業務の操作の口をひとつに」; until then, the one refusal.
  'records.count': () => refused(),
  'records.sum': () => refused(),
  'people.names': () => refused(),
  'me.roles': () => refused(),
  'records.create': () => refused(),
}

const STATUS: Record<Refusal['kind'], number> = { 'bad-request': 400, forbidden: 403, 'not-found': 404, conflict: 409 }
const NOT_AVAILABLE_TEXT = 'いまはこの画面から使えません'

/** What the app hands the frame for the server's answer (bridge-ipc.ts). */
export function frameAnswer(r: Answer): PluginBridgeAnswer {
  if (r.ok) return { ok: true, data: r.value.value ?? null }
  const status = STATUS[r.kind]
  const code = typeof r.body.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(r.body.code) ? r.body.code : null
  const message = typeof r.body.error === 'string' ? r.body.error.slice(0, 500) : NOT_AVAILABLE_TEXT
  return { ok: false, error: { code: code ?? (status === 404 ? BRIDGE_ERROR.notAvailable : `HTTP_${status}`), message } }
}

export interface BridgeLogEntry {
  at: string
  op: string
  ok: boolean
  code?: string
  /** `ui.open`'s target, as the core app would open it. */
  opened?: unknown
}

export function createFakeBridge(world: World, opts: { viewer?: string } = {}) {
  const manifest = world.manifest
  const handedToScreen = handedTypes(manifest, 'bridge')
  const pluginTypes = new Set(handedToScreen.keys())
  const fieldsOf = (type: string): Fields => {
    const h = handedToScreen.get(type)
    return h === undefined ? new Set() : h.fields === null ? null : new Set(h.fields)
  }
  // The grant: a business plugin's screen of a bridge version the server speaks (the app shows nothing else).
  const bridge = manifest.ui?.bridge ?? 0
  const granted = manifest.role === 'business' && manifest.ui !== null && Number.isInteger(bridge) && bridge >= 1 && bridge <= PLUGIN_BRIDGE_VERSION
  const log: BridgeLogEntry[] = []
  let viewer = opts.viewer ?? world.data.viewer

  /** One server op as the gate answers it (the shape server/src/services/operations/door.ts `bridge` returns). */
  async function call(op: PluginBridgeOp, args: Record<string, unknown>): Promise<Answer> {
    // An op newer than the screen's bridge version is not its to call (door.ts).
    if (!granted || bridgeVersionOf(op) > bridge) return refused()
    const member = world.memberOf(viewer)
    if (!member) return refused()
    const actor: Actor = { kind: 'human', via: { plugin: manifest.id, version: manifest.version } }
    return GATE[op]({ world, member, actor, pluginTypes, fieldsOf, narrowed: manifest.hands?.bridge !== undefined, pluginId: manifest.id }, args)
  }

  /** One message from the frame's port → the reply posted back on it (with its id), or null for none. */
  async function onFrameMessage(data: unknown): Promise<({ id: string | number } & PluginBridgeAnswer) | null> {
    const at = new Date().toISOString()
    const envelope = parseBridgeMessage(data)
    if (!envelope.ok) {
      log.push({ at, op: String((data as { op?: unknown } | null)?.op ?? '?'), ok: false, code: envelope.code })
      return envelope.id === null ? null : { id: envelope.id, ok: false, error: { code: envelope.code, message: envelope.message } }
    }
    const c = envelope.call
    if (c.op === 'ui.open') {
      log.push({ at, op: c.op, ok: true, opened: c.args })
      return { id: envelope.id, ok: true, data: null }
    }
    const answer = frameAnswer(await call(c.op, c.args))
    log.push({ at, op: c.op, ok: answer.ok, ...(answer.ok ? {} : { code: answer.error.code }) })
    return { id: envelope.id, ...answer }
  }

  return {
    call, onFrameMessage, log,
    /** Look through another person's eyes (the preview's 「この人で見る」). */
    viewAs(userId: string) { if (world.memberOf(userId)) viewer = userId },
    get viewer() { return viewer },
  }
}

export type FakeBridge = ReturnType<typeof createFakeBridge>
