/**
 * DEMO ONLY. Stands in for the server's bridge end for the 「ACB開発の地図」 demo: today's ops (records.query /
 * records.get / records.act) answered in their real shapes from the fake world, and the PROPOSED ops
 * (`proposed-ops.ts`) on the demo path.
 */
import type { PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import type { RecordDetail, RecordQueryResult, RecordSummary } from '../../../../shared/types/records'
import { PEOPLE, PEOPLE_LIST, type World } from './world'

const ok = (data: unknown): PluginBridgeAnswer => ({ ok: true, data })
const refused = (): PluginBridgeAnswer => ({ ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: 'この画面からはできない操作です' } })
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const AT = '2026-12-17T07:00:00.000Z'
/** The plugin's type names (a business plugin may not reuse a core type name such as `decision`) → the world's kinds. */
const TYPE_NAME: Record<string, string> = {
  area: 'feature_area', feature: 'feature', decision: 'design_decision', history: 'feature_event', plan: 'plan_item',
  idea: 'idea', question: 'open_question', work: 'pull_request', change: 'change_note', draft: 'event_draft',
}
const KIND_OF: Record<string, string> = Object.fromEntries(Object.entries(TYPE_NAME).map(([k, v]) => [v, k]))
const TYPES = ['area', 'feature', 'decision', 'history', 'plan', 'idea', 'question', 'work', 'change', 'draft'] as const

/** Words that mean the same in how people ask (the core's search would own this). */
const SAME: Record<string, string[]> = { 返信: ['返信', '返事'], 返事: ['返事', '返信'], 見える: ['見える', '見え', '見せ', '見る'] }

export function createFakeServer(world: World, openCode: (path: string, label: string) => void) {
  const rec = (id: string, type: string, title: string, fields: Record<string, unknown>): RecordSummary =>
    ({ id, type: TYPE_NAME[type], typeVersion: 1, title, summary: '', path: null, state: null, version: 1, updatedAt: AT, fields } as unknown as RecordSummary)
  const j = (v: unknown) => JSON.stringify(v ?? null)

  function all(type: string): RecordSummary[] {
    switch (type) {
      case 'area': return world.areas().map(a => rec(a.id, type, a.name, { line: a.line, topic: a.topic }))
      case 'feature': return world.features().map(f => rec(f.id, type, f.name, { area: f.area, line: f.line, now: j(f.now ?? []), sources: j(f.sources ?? []), summarized_at: f.summarizedAt ?? null }))
      case 'decision': return world.decisions().map(d => rec(d.id, type, d.text, { num: d.num, feature: d.feature, date: d.date, why: d.why, by: PEOPLE[d.by], replaces: j(d.replaces), test: d.test ?? null, is_new: !!d.isNew }))
      case 'history': return world.history().map(h => rec(h.id, type, h.text, { feature: h.feature, date: h.date, kind: h.kind, pr: h.pr ?? null, decision: h.decision ?? null, is_new: !!h.isNew }))
      case 'draft': return world.drafts().map(h => rec(h.id, type, h.text, { feature: h.feature, date: h.date, kind: h.kind, pr: h.pr ?? null, decision: h.decision ?? null, from: h.draft?.from ?? '' }))
      case 'plan': return world.plans().map(p => rec(p.id, type, p.title, { feature: p.feature, status: p.status, when: p.when, pr: p.pr ?? null, from_decision: p.fromDecision ?? null, slipped: p.slipped ?? null, is_new: !!p.isNew }))
      case 'idea': return world.ideas().map(i => rec(i.id, type, i.text, { feature: i.feature, by: PEOPLE[i.by], date: i.date, state: i.state, reason: i.reason ?? null, is_new: !!i.isNew }))
      case 'question': return world.questions().map(q => rec(q.id, type, q.title, { feature: q.feature, asked: q.asked, from: q.from, background: q.background, options: j(q.options), recommend: j(q.recommend), answer: j(q.answer) }))
      case 'work': return world.work().map(w => rec(`work-${w.pr}`, type, w.title, { pr: w.pr, feature: w.feature, state: w.state, note: w.note ?? null, decisions: j(w.decisions ?? []), since: w.since ?? null }))
      case 'change': return world.changes().map(c => rec(c.id, type, c.text, { at: c.at, kind: c.kind, feature: c.feature, ref: j(c.ref ?? {}) }))
      default: return []
    }
  }

  /** Today's ops (bridge: 1), in the server's answer shapes. */
  function today(op: string, args: Record<string, unknown>): PluginBridgeAnswer {
    if (op === 'records.query') {
      const kind = typeof args.type === 'string' ? KIND_OF[args.type] ?? '' : ''
      if (!(TYPES as readonly string[]).includes(kind)) return refused()
      const records = all(kind)
      const result: RecordQueryResult = { total: records.length, records: records.slice(0, typeof args.limit === 'number' ? args.limit : 50) }
      return ok(result)
    }
    if (op === 'records.get') {
      const found = TYPES.flatMap(t => all(t)).find(r => r.id === args.recordId)
      if (!found) return refused()
      const detail: RecordDetail = { record: found, links: [] }
      return ok(detail)
    }
    if (op === 'records.act') {
      const id = typeof args.recordId === 'string' ? args.recordId : ''
      const note = typeof args.note === 'string' ? args.note.slice(0, 400) : ''
      const action = String(args.action)
      // 決めること: the type's actions answer_<option> (who: [role:decider]); 経緯 drafts: confirm / drop.
      if (action.startsWith('answer_')) return world.answer(id, action.slice('answer_'.length), note) ? ok({ done: true }) : refused()
      if ((action === 'promote' || action === 'drop') && world.ideas().some(i => i.id === id)) return world.decideIdea(id, action === 'promote', note) ? ok({ done: true }) : refused()
      if (action === 'confirm' || action === 'drop') return world.confirmDraft(id, action === 'confirm') ? ok({ done: true }) : refused()
      return refused()
    }
    return refused()
  }

  function search(q: string) {
    const words = q.split(/[\s\u3000]+/).filter(Boolean)
    const hit = (text: string) => words.every(w => (SAME[w] ?? [w]).some(s => text.includes(s)))
    const fname = (id: string) => world.feature(id)?.name ?? ''
    const out: Array<{ kind: string; id: string; feature: string; title: string; sub: string; date?: string }> = []
    for (const f of world.features()) if (hit(`${f.name} ${f.line} ${(f.now ?? []).join(' ')} ${world.areas().find(a => a.id === f.area)?.name}`)) out.push({ kind: 'feature', id: f.id, feature: f.id, title: f.name, sub: f.line })
    for (const d of world.decisions()) if (hit(`${d.text} ${d.why} ${fname(d.feature)}`)) out.push({ kind: 'decision', id: d.id, feature: d.feature, title: `${d.num} ${d.text}`, sub: `なぜ：${d.why}`, date: d.date })
    for (const h of world.history()) if (hit(`${h.text} ${fname(h.feature)}`)) out.push({ kind: 'history', id: h.id, feature: h.feature, title: h.text, sub: h.pr ? `#${h.pr}` : '', date: h.date })
    for (const w of world.work()) if (hit(`${w.title} ${fname(w.feature)}`)) out.push({ kind: 'work', id: `work-${w.pr}`, feature: w.feature, title: `#${w.pr} ${w.title}`, sub: '' })
    for (const i of world.ideas()) if (hit(`${i.text} ${fname(i.feature)}`)) out.push({ kind: 'idea', id: i.id, feature: i.feature, title: i.text, sub: `${PEOPLE[i.by]}さん`, date: i.date })
    return out
  }

  /** PROPOSED ops (demo path only). */
  async function proposed(op: string, args: Record<string, unknown>): Promise<PluginBridgeAnswer> {
    switch (op) {
      case 'records.create': {
        if (args.type !== 'idea' || !isObj(args.fields) || typeof args.fields.text !== 'string' || typeof args.fields.feature !== 'string') return refused()
        const i = world.addIdea(args.fields.feature, args.fields.text.slice(0, 500), world.viewer)
        return i ? ok({ recordId: i.id }) : refused()
      }
      case 'records.search': return ok({ hits: search(typeof args.q === 'string' ? args.q.slice(0, 100) : '') })
      case 'viewer.get': {
        const p = PEOPLE_LIST.find(x => x.id === world.viewer)!
        return ok({ name: p.name, team: p.team, roles: p.roles, today: '12/17（木）', lastSeen: '12/16（水）18:40' })
      }
      case 'changes.next': {
        const seq = await world.waitForChange(typeof args.since === 'number' ? args.since : 0)
        return ok({ seq, banner: world.banner, focus: world.focus })
      }
      case 'code.open': {
        if (typeof args.path !== 'string') return refused()
        openCode(args.path, typeof args.label === 'string' ? args.label : args.path)
        return ok(null)
      }
      default:
        return { ok: false, error: { code: 'UNKNOWN_OP', message: 'unknown op' } }
    }
  }

  return { today, proposed }
}
