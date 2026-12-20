/**
 * The server end of a plugin screen's bridge (plan 4b B6 「橋の関所」,
 * `.claude/rules/plugin-frame.md`). A call is allowed only in the overlap of
 *
 * 1. what the company granted the plugin: the version the frame runs is one the
 *    agent policy lists now (contract-2 business plugin, turned on, on the shelf
 *    for this company, not stopped by the operator, the fingerprint the company
 *    chose — `pluginsFor`, the same list the app keeps packages by) and its
 *    package declares a screen with this bridge version (`ui.bridge`);
 * 2. the operation's own scope: only the plugin's own types; an action only when
 *    its type says `via: [… plugin …]`, a plugin operation only when the business
 *    plugin's use says so — and then only as an approval request (no direct run:
 *    approving and sending are the core's cards);
 * 3. the person's own rights: every call runs as the member (their session),
 *    through the same services as the core's screens (read filters, `who`…).
 *
 * Whatever the reason, the bridge itself refuses with one answer
 * (`PLUGIN_BRIDGE_REFUSED`) that tells nothing apart — another company's plugin,
 * one turned off, a type that is not the plugin's, a record the person cannot
 * read and a missing one look the same. A change made through it is recorded as
 * the person's, with `via` = the plugin and version (ledger cause `plugin`).
 */
import { PLUGIN_BRIDGE_VERSION, PLUGIN_BRIDGE_REFUSED, type PluginBridgeOp } from '../../../shared/types/plugin-bridge'
import type { DistributedPlugin } from '../../../shared/types/plugins'
import type { RecordDetail, RecordQueryResult } from '../../../shared/types/records'
import { viaOf } from '../../../shared/core/record-types'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import type { PluginShelf } from './plugin-shelf'
import type { ActorInput } from '../record-engine'

/** Query keys a plugin screen may use (no `implements`, no file links, no old connections). */
const QUERY_KEYS = new Set(['type', 'state', 'fields', 'linkedTo', 'link', 'sort', 'text', 'limit', 'offset', 'countOnly'])
/** What a plugin screen may send with an action (no attached files: the bridge opens no files). */
const ACT_KEYS = new Set(['expectedVersion', 'note', 'args', 'links', 'decision'])

export interface PluginBridgeDeps {
  /** What the company's apps may keep now (services/plugins/plugin-distribution.ts `pluginsFor`). */
  listed: (companyId: string) => Promise<DistributedPlugin[]>
  /** The same list's answer for one version now, with no await (plugin-distribution.ts `listedNow`). */
  listedNow: (companyId: string, pluginId: string, version: string, fingerprint: string) => boolean
  shelf: Pick<PluginShelf, 'find'>
  records: {
    query(member: Member, body: unknown): Outcome<RecordQueryResult>
    /**
     * The record and its record links, read with no await between the read check and the answer (records.ts
     * `detailNow`, second authorization review #3): a frame never gets what was read before a revocation.
     */
    get(member: Member, recordId: string): Outcome<RecordDetail>
  }
  /** The membership now (null = no longer a member): read again after the grant's await (second authorization review #3). */
  memberNow: (companyId: string, userId: string) => Member | null
  act(member: Member, actor: ActorInput, recordId: string, action: string, body: unknown): Promise<Outcome<unknown>>
  /** Make (never run) an approval request for a plugin operation (services/approvals.ts `request`). */
  requestApproval(member: Member, actor: ActorInput, pluginId: string, recordId: string | null, operation: string, body: unknown): Promise<Outcome<unknown>>
  /** An approval request's card as `member` sees it now (services/approvals.ts `get`): the card answered after a request. */
  approvalCard(member: Member, approvalId: string): Promise<Outcome<{ approval: unknown }>>
}

const refused = () => refuse('forbidden', PLUGIN_BRIDGE_REFUSED.error, { code: PLUGIN_BRIDGE_REFUSED.code })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

export function createPluginBridge(deps: PluginBridgeDeps) {
  /** The package the frame runs, when the company grants it a bridge now; else null. */
  async function granted(member: Member, pluginId: string, version: string) {
    const listed = (await deps.listed(member.companyId)).find(p => p.id === pluginId && p.version === version)
    // The list was awaited: turned off, moved on or unpinned meanwhile → not granted.
    if (!listed || !deps.listedNow(member.companyId, pluginId, version, listed.fingerprint)) return null
    const found = deps.shelf.find(member.companyId, pluginId, version)
    if (!found) return null
    const m = found.pkg.manifest
    if (m.role !== 'business' || m.ui === null || m.ui.bridge !== PLUGIN_BRIDGE_VERSION) return null
    return { manifest: m, types: new Set(m.types), fingerprint: listed.fingerprint }
  }

  return {
    /** One bridge call (POST /plugin-bridge). The route has parsed the shape; everything else is checked here. */
    async call(asked: Member, req: { pluginId: string; version: string; op: PluginBridgeOp; args: Record<string, unknown> }): Promise<Outcome<{ status: 200 | 202; value: unknown }>> {
      const plugin = await granted(asked, req.pluginId, req.version)
      if (!plugin) return refused()
      // The membership as it is after that await: a member removed or demoted meanwhile reads with what they have now.
      const member = deps.memberNow(asked.companyId, asked.userId)
      if (!member) return refused()
      const actor: ActorInput = { kind: 'human', via: { plugin: req.pluginId, version: req.version } }
      const a = req.args
      /** A record of the plugin's types the person can read, else null (one answer for all the rest). */
      const recordOf = (recordId: unknown, as: Member = member) => {
        if (typeof recordId !== 'string') return null
        const got = deps.records.get(as, recordId)
        return got.ok && plugin.types.has(got.value.record.type) ? got.value : null
      }
      /**
       * After a write's await (the engine, an approval request): the grant, the membership and the record asked again
       * before anything is answered (authorization review follow-up) — the plugin stopped, turned off or moved on, the
       * person removed, or the record taken from them meanwhile → the bridge's one answer, nothing of it handed out.
       */
      const stillNow = async (recordId: string | null): Promise<Held | null> => {
        if (!(await granted(asked, req.pluginId, req.version))) return null
        return holdsNow(recordId)
      }
      type Held = { member: Member; record: RecordDetail['record'] | null }
      /**
       * The synchronous part of `stillNow` (no await): the grant as listed now, the membership (with `role`, unchanged
       * since it was read) and the record. Asked last, after any await that builds what is answered (authorization review
       * follow-up round 3: the card of a request, built after `stillNow`).
       */
      const holdsNow = (recordId: string | null, role?: string): Held | null => {
        if (!deps.listedNow(asked.companyId, req.pluginId, req.version, plugin.fingerprint)) return null
        const now = deps.memberNow(asked.companyId, asked.userId)
        if (now === null || (role !== undefined && now.role !== role)) return null
        if (recordId === null) return { member: now, record: null }
        const fresh = recordOf(recordId, now)
        return fresh ? { member: now, record: fresh.record } : null
      }
      /** A ledger line of record links (`links.*`, ids comma-joined) only when every record it names is one the screen may read now. */
      const linksShown = (value: unknown, as: Member): boolean => {
        if (value === null || value === undefined || value === '') return true
        if (typeof value !== 'string') return false
        return value.split(',').every(id => recordOf(id, as) !== null)
      }

      switch (req.op) {
        case 'records.query': {
          if (typeof a.type !== 'string' || !plugin.types.has(a.type) || Object.keys(a).some(k => !QUERY_KEYS.has(k))) return refused()
          const r = deps.records.query(member, a)
          return r.ok ? ok({ status: 200, value: r.value }) : r
        }
        case 'records.get': {
          if (Object.keys(a).some(k => k !== 'recordId')) return refused()
          const detail = recordOf(a.recordId)
          if (!detail) return refused()
          // Only what the screen's scope covers: links to records of the plugin's types (no files).
          const links = detail.links.filter(l => 'record' in l && l.record !== undefined && plugin.types.has(l.record.type))
          return ok({ status: 200, value: { record: detail.record, links } })
        }
        case 'records.act': {
          const { recordId, action, ...body } = a
          if (typeof action !== 'string' || Object.keys(body).some(k => !ACT_KEYS.has(k))) return refused()
          const detail = recordOf(recordId)
          if (!detail) return refused()
          // The action's `via` is the engine's to check (one rule for every caller); its refusal is the bridge's one answer here.
          const r = await deps.act(member, actor, detail.record.id, action, body)
          if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'ACTION_NOT_FOUND')) return refused()
          const freshNow = await stillNow(detail.record.id)
          const freshRecord = freshNow?.record ?? null
          if (!freshNow || !freshRecord) return refused()
          if (!r.ok) return r
          // The engine's answer was projected before that await: the record is the one read now, and an entry line of
          // a field the fresh record no longer shows (a source value whose source was taken away) is left out — and a
          // line of record links naming a record the person no longer reads (or one outside the screen's types, or a
          // file link: the bridge opens no files) likewise (authorization review follow-up round 3).
          const v = r.value as { record?: { fields?: Record<string, unknown> }; entry?: { changes?: Array<{ field: string; before?: unknown; after?: unknown }> } }
          const before = Object.keys(v.record?.fields ?? {})
          const hidden = new Set(before.filter(k => !(k in (freshRecord.fields ?? {}))))
          const shownLine = (ch: { field: string; before?: unknown; after?: unknown }) => !hidden.has(ch.field)
            && (!ch.field.startsWith('links.') || (linksShown(ch.before, freshNow.member) && linksShown(ch.after, freshNow.member)))
          const entry = v.entry && Array.isArray(v.entry.changes) ? { ...v.entry, changes: v.entry.changes.filter(shownLine) } : v.entry
          return ok({ status: 200, value: { ...v, record: freshRecord, ...(entry !== undefined ? { entry } : {}) } })
        }
        case 'approvals.request': {
          const { recordId, operation, input } = a
          if (typeof operation !== 'string' || Object.keys(a).some(k => !['recordId', 'operation', 'input'].includes(k))) return refused()
          if (input !== undefined && !isObj(input)) return refused()
          // The business plugin's use of the operation, in the version the frame runs: it must name `plugin` in `via`.
          const use = plugin.manifest.uses ? own(plugin.manifest.uses.operations, operation) : undefined
          if (!use || !viaOf(use).includes('plugin')) return refused()
          let target: string | null = null
          if (recordId !== null && recordId !== undefined) {
            const detail = recordOf(recordId)
            if (!detail) return refused()
            target = detail.record.id
          }
          // Only ever a request: the checks there apply too (who, the installed version's `via`, the step gate, the policy must be prior).
          const r = await deps.requestApproval(member, actor, req.pluginId, target, operation, input ?? {})
          if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'OPERATION_NOT_FOUND')) return refused()
          const held = await stillNow(target)
          if (!held) return refused()
          if (!r.ok) return r
          // The card in the answer was built before that await: built again for the person as they are now, then the
          // grant, the membership (same role) and the record asked once more with no await (`holdsNow`).
          const made = r.value as { approval?: { id?: unknown } }
          if (!made.approval || typeof made.approval.id !== 'string') return refused()
          const card = await deps.approvalCard(held.member, made.approval.id)
          if (!card.ok || !holdsNow(target, held.member.role)) return refused()
          return ok({ status: 202, value: { ...made, approval: card.value.approval } })
        }
      }
      return refused()
    },
  }
}

export type PluginBridge = ReturnType<typeof createPluginBridge>
