/**
 * DEMO ONLY. Stands in for the server's bridge end (B6 `services/plugin-bridge.ts`) for the
 * corporate-sales screen demo: today's ops answered in their real shapes from the fake world, and
 * the PROPOSED ops (`proposed-ops.ts`) answered on the demo path. The real app sends today's ops
 * through main to `POST /api/companies/:companyId/plugin-bridge`; the preview page's faked preload
 * (`callPluginBridge`) sends them here instead.
 */
import type { PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import type { RecordDetail, RecordQueryResult, RecordSummary } from '../../../../shared/types/records'
import { CONFIDENCE_LABEL, PEOPLE, STAGES, stageLabel, type Deal, type World } from './world'

const ok = (data: unknown): PluginBridgeAnswer => ({ ok: true, data })
/** The bridge's one refusal (shared/types/plugin-bridge.ts PLUGIN_BRIDGE_REFUSED). */
const refused = (): PluginBridgeAnswer => ({ ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: 'この画面からはできない操作です' } })
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function summary(d: Deal): RecordSummary {
  return {
    id: d.id, type: 'deal', typeVersion: 5, title: d.title, summary: '', path: null, state: 'open', version: d.version, updatedAt: d.updatedAt,
    fields: {
      stage: d.stage, confidence: d.confidence, amount: d.amount, close_date: d.closeDate, next_step: d.nextStep, assignee: d.assignee,
      // Shown words, as the server's record view gives a choice's label (the frame never re-derives them).
      stage_label: stageLabel(d.stage), confidence_label: CONFIDENCE_LABEL[d.confidence], assignee_name: PEOPLE[d.assignee] ?? '', customer: d.customer,
      next_meeting: d.nextMeeting,
    },
  }
}

export function createFakeServer(world: World) {
  /** Today's ops (bridge: 1), in the server's answer shapes. */
  function today(op: string, args: Record<string, unknown>): PluginBridgeAnswer {
    if (op === 'records.query') {
      if (args.type !== 'deal') return refused()
      let list = world.deals()
      const f = isObj(args.fields) ? args.fields : {}
      if (typeof f.stage === 'string') list = list.filter(d => d.stage === f.stage)
      const sorted = [...list].sort((a, b) => (args.sort && isObj(args.sort) && args.sort.field === 'updated_at') ? b.updatedAt.localeCompare(a.updatedAt) || b.amount - a.amount : b.amount - a.amount)
      const limit = typeof args.limit === 'number' ? args.limit : 50
      const result: RecordQueryResult = { total: sorted.length, records: args.countOnly ? [] : sorted.slice(0, limit).map(summary) }
      return ok(result)
    }
    if (op === 'records.get') {
      const d = typeof args.recordId === 'string' ? world.deal(args.recordId) : null
      if (!d) return refused()
      // Links only to records of the plugin's types (deal, customer): meetings, mails… are not here.
      const detail: RecordDetail = { record: summary(d), links: [] }
      return ok(detail)
    }
    if (op === 'records.act' || op === 'approvals.request') return refused() // not used by this screen in the demo
    return refused()
  }

  /** PROPOSED ops (demo path only). */
  async function proposed(op: string, args: Record<string, unknown>): Promise<PluginBridgeAnswer> {
    const id = typeof args.recordId === 'string' ? args.recordId : ''
    const deal = id ? world.deal(id) : null
    switch (op) {
      case 'records.aggregate': {
        if (args.type !== 'deal' || args.groupBy !== 'stage') return refused()
        const groups = STAGES.map(s => {
          const ds = world.deals().filter(d => d.stage === s.key)
          return { value: s.key, label: s.label, count: ds.length, sum: { amount: ds.reduce((n, d) => n + d.amount, 0) } }
        })
        return ok({ groups })
      }
      case 'records.linked':
        if (!deal) return refused()
        return ok({ records: world.linked(deal.id) })
      case 'activity.list': {
        if (!deal) return refused()
        const writes = world.writes(deal.id)
        return ok({ entries: world.activities(deal.id), writes, sheet: world.sheetRow(deal.id) })
      }
      case 'approvals.status':
        if (!deal) return refused()
        return ok({
          approvals: world.approvals(deal.id).map(a => ({
            id: a.id, label: a.label, beforeShown: a.beforeShown, afterShown: a.afterShown, state: a.state,
            approver: PEOPLE['u-mori'], note: a.note, decidedAt: a.decidedAt,
          })),
        })
      case 'files.read': {
        if (!deal) return refused()
        const deck = world.decks(deal.id).find(d => d.path === args.path)
        return deck ? ok({ path: deck.path, kind: 'slides', deck }) : refused()
      }
      case 'connector.read': {
        if (!deal || args.operation !== 'refresh_deal') return refused()
        await new Promise(r => setTimeout(r, 600))
        return ok({ record: summary(deal), checkedAt: new Date().toISOString(), same: true })
      }
      case 'changes.next': {
        const since = typeof args.since === 'number' ? args.since : 0
        const seq = await world.waitForChange(since)
        return ok({ seq, banner: world.banner, step: world.step })
      }
      default:
        return { ok: false, error: { code: 'UNKNOWN_OP', message: 'unknown op' } }
    }
  }

  return { today, proposed }
}
export type FakeServer = ReturnType<typeof createFakeServer>
