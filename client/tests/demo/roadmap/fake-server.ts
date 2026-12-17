/**
 * DEMO ONLY. Stands in for the server's bridge end (B6 `services/plugin-bridge.ts`) for the
 * 「ACBでできること・これから」 demo: today's ops (records.query / get / act / approvals.request) answered in their
 * real shapes from the fake world, and the PROPOSED ops (`proposed-ops.ts`) on the demo path. The real app sends
 * today's ops through main to `POST /api/companies/:companyId/plugin-bridge`; the preview page's faked preload
 * sends them here instead.
 */
import type { PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import type { RecordDetail, RecordQueryResult, RecordSummary } from '../../../../shared/types/records'
import { PEOPLE, PEOPLE_LIST, type Ability, type News, type PlanItem, type Wish, type World } from './world'

const ok = (data: unknown): PluginBridgeAnswer => ({ ok: true, data })
const refused = (): PluginBridgeAnswer => ({ ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: 'この画面からはできない操作です' } })
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const AT = '2026-12-17T07:00:00.000Z'
const rec = (id: string, type: string, title: string, state: string | null, fields: Record<string, unknown>): RecordSummary =>
  ({ id, type, typeVersion: 1, title, summary: '', path: null, state, version: 1, updatedAt: AT, fields } as unknown as RecordSummary)

export function createFakeServer(world: World) {
  const ability = (a: Ability) => rec(a.id, 'ability', a.text, null, { area: a.area, where: a.where, since: a.since, is_new: a.isNew ?? false, from_wish: a.fromWish ?? null })
  const plan = (p: PlanItem) => rec(p.id, 'plan_item', p.title, p.status, {
    area: p.area, what: p.what, bucket: p.bucket, when: p.when, updated: p.updated, why: p.why ?? null,
    slipped_was: p.slipped?.was ?? null, slipped_why: p.slipped?.why ?? null,
    steps: JSON.stringify(p.steps ?? []), from_wish: p.fromWish?.id ?? null, from_wish_people: p.fromWish?.people ?? null,
  })
  const wish = (w: Wish) => rec(w.id, 'wish', w.title, w.state, {
    by: w.by, by_name: PEOPLE[w.by], at: w.at, words: w.words, area: w.area,
    partly: w.partly?.text ?? null, partly_ability: w.partly?.abilityId ?? null, merged: w.merged ?? null,
    metoo: JSON.stringify(w.metoo.map(m => ({ name: PEOPLE[m.who], team: PEOPLE_LIST.find(p => p.id === m.who)?.team, situation: m.situation, mine: m.who === world.viewer }))),
    answer: w.answer ? JSON.stringify({ ...w.answer, by: PEOPLE[w.answer.by] }) : null, plan_id: w.planId ?? null,
    approval_id: w.approvalId ?? null, approval_state: w.approvalId ? world.approval(w.approvalId)?.state ?? null : null,
  })
  const news = (n: News) => rec(n.id, 'weekly_news', n.week, 'checked', { checked: n.checked, items: JSON.stringify(n.items) })

  function all(type: unknown): RecordSummary[] | null {
    if (type === 'ability') return world.abilities().map(ability)
    if (type === 'plan_item') return world.plans().map(plan)
    if (type === 'wish') return world.wishes().map(wish)
    if (type === 'weekly_news') return world.news().map(news)
    return null
  }

  /** Today's ops (bridge: 1), in the server's answer shapes. */
  function today(op: string, args: Record<string, unknown>): PluginBridgeAnswer {
    if (op === 'records.query') {
      const records = all(args.type)
      if (!records) return refused()
      const result: RecordQueryResult = { total: records.length, records: records.slice(0, typeof args.limit === 'number' ? args.limit : 50) }
      return ok(result)
    }
    if (op === 'records.get') {
      const id = typeof args.recordId === 'string' ? args.recordId : ''
      const found = ['ability', 'plan_item', 'wish', 'weekly_news'].flatMap(t => all(t) ?? []).find(r => r.id === id)
      if (!found) return refused()
      const detail: RecordDetail = { record: found, links: [] }
      return ok(detail)
    }
    if (op === 'records.act') {
      const id = typeof args.recordId === 'string' ? args.recordId : ''
      const done = world.act(id, String(args.action), typeof args.note === 'string' ? args.note.slice(0, 200) : undefined)
      return done ? ok({ done: true }) : refused()
    }
    if (op === 'approvals.request') {
      // operation `answer_wish` (who: [role:decider], decision: true): the screen asks, the core's card approves.
      const input = isObj(args.input) ? args.input : {}
      const d = input.decision
      if (args.operation !== 'answer_wish' || (d !== 'do' && d !== 'dont' && d !== 'hold') || typeof args.recordId !== 'string') return refused()
      const a = world.requestAnswer(args.recordId, d, typeof input.when === 'string' ? input.when : null, typeof input.reason === 'string' ? input.reason.slice(0, 300) : '')
      return a ? ok({ outcome: 'approval-requested', approval: { id: a.id }, existing: false }) : refused()
    }
    return refused()
  }

  /** PROPOSED ops (demo path only). */
  async function proposed(op: string, args: Record<string, unknown>): Promise<PluginBridgeAnswer> {
    switch (op) {
      case 'records.create': {
        if (args.type !== 'wish' || !isObj(args.fields) || typeof args.fields.words !== 'string' || !args.fields.words.trim()) return refused()
        const w = world.postWish(world.viewer, args.fields.words.trim().slice(0, 1000))
        return ok({ recordId: w.id })
      }
      case 'viewer.get': {
        const p = PEOPLE_LIST.find(x => x.id === world.viewer)!
        return ok({ name: p.name, team: p.team, roles: p.roles, today: world.today })
      }
      case 'changes.next': {
        const since = typeof args.since === 'number' ? args.since : 0
        const seq = await world.waitForChange(since)
        return ok({ seq, banner: world.banner, focus: world.focus })
      }
      default:
        return { ok: false, error: { code: 'UNKNOWN_OP', message: 'unknown op' } }
    }
  }

  return { today, proposed }
}
