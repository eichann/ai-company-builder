/**
 * DEMO ONLY. Stands in for the server's bridge end (B6 `services/plugin-bridge.ts`) for the dev-decisions screen
 * demo: today's ops (records.query / get / act) answered in their real shapes from the fake world, and the PROPOSED
 * ops (`proposed-ops.ts`) answered on the demo path. The real app sends today's ops through main to
 * `POST /api/companies/:companyId/plugin-bridge`; the preview page's faked preload sends them here instead.
 */
import type { PluginBridgeAnswer } from '../../../shared/plugin-bridge-ops'
import type { RecordDetail, RecordQueryResult, RecordSummary } from '../../../../shared/types/records'
import { FOLDER, topicFile, topicPath, type Change, type Finding, type World } from './world'

const ok = (data: unknown): PluginBridgeAnswer => ({ ok: true, data })
const refused = (): PluginBridgeAnswer => ({ ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: 'この画面からはできない操作です' } })
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export function createFakeServer(world: World) {
  const topicName = (key: string) => world.topic(key)?.name ?? key
  function changeSummary(c: Change): RecordSummary {
    const approval = c.approvalId ? world.approval(c.approvalId) : null
    return {
      id: c.id, type: 'dev_change', typeVersion: 1, title: c.title, summary: c.summary, path: null, state: c.state, version: c.version, updatedAt: '2026-12-17T05:00:00.000Z',
      fields: {
        number: c.no, topic: c.topic, topic_label: topicName(c.topic), kind: c.kind, by: c.by, at: c.at, base_version: c.baseVersion, applied_version: c.appliedVersion ?? null,
        sent_back: c.sentBack ?? null, writing: c.writing ?? false, approval_id: c.approvalId ?? null, approval_state: approval?.state ?? null,
        diff: c.diff, source_title: c.source?.title ?? null, source_id: c.source?.recordId ?? null, pr: c.pr ?? null,
        // Lists as JSON text, as a record field holds them.
        tests: JSON.stringify(c.tests), history: JSON.stringify(c.history),
      },
    }
  }
  function findingSummary(f: Finding): RecordSummary {
    return {
      id: f.id, type: 'dev_finding', typeVersion: 1, title: f.text, summary: f.evidence, path: null, state: f.state, version: f.version, updatedAt: '2026-12-17T06:00:00.000Z',
      fields: { number: f.no, kind: f.kind, topic: f.topic, topic_label: topicName(f.topic), rule_ids: JSON.stringify(f.ruleIds), first_seen: f.firstSeen, last_seen: f.lastSeen, resolution: f.resolution ?? null },
    }
  }

  /** Today's ops (bridge: 1), in the server's answer shapes. */
  function today(op: string, args: Record<string, unknown>): PluginBridgeAnswer {
    if (op === 'records.query') {
      const states = Array.isArray(args.state) ? args.state as string[] : null
      const f = isObj(args.fields) ? args.fields : {}
      let records: RecordSummary[]
      if (args.type === 'dev_change') records = world.changes().map(changeSummary)
      else if (args.type === 'dev_finding') records = world.findings().map(findingSummary)
      else return refused()
      if (states) records = records.filter(r => states.includes(r.state ?? ''))
      if (typeof f.topic === 'string') records = records.filter(r => r.fields.topic === f.topic)
      const result: RecordQueryResult = { total: records.length, records: args.countOnly ? [] : records.slice(0, typeof args.limit === 'number' ? args.limit : 50) }
      return ok(result)
    }
    if (op === 'records.get') {
      const id = typeof args.recordId === 'string' ? args.recordId : ''
      const c = world.change(id)
      const f = world.finding(id)
      if (!c && !f) return refused()
      const detail: RecordDetail = { record: c ? changeSummary(c) : findingSummary(f!), links: [] }
      return ok(detail)
    }
    if (op === 'records.act') {
      const id = typeof args.recordId === 'string' ? args.recordId : ''
      const done = world.act(id, String(args.action), typeof args.note === 'string' ? args.note : undefined)
      return done ? ok({ done: true }) : refused()
    }
    return refused() // approvals.request: the AI's step asks, never this screen
  }

  /** PROPOSED ops (demo path only). */
  async function proposed(op: string, args: Record<string, unknown>): Promise<PluginBridgeAnswer> {
    const path = typeof args.path === 'string' ? args.path : ''
    // Only inside the folder the plugin declares (`folders: [AI戦略推進/projects/ACB開発]`), read only.
    const inFolder = path === FOLDER || path.startsWith(`${FOLDER}/`)
    switch (op) {
      case 'files.list': {
        if (path !== `${FOLDER}/決定`) return refused()
        return ok({ files: world.topics().map(t => ({ path: topicPath(t), name: `${t.name}.md`, version: t.version })) })
      }
      case 'files.read': {
        if (!inFolder) return refused()
        const t = world.topics().find(x => topicPath(x) === path)
        if (t) return ok({ path, version: t.version, text: topicFile(t) })
        if (path === `${FOLDER}/点検/最新.md`) {
          const c = world.check
          return ok({ path, version: 'check', text: [`- 点検した日：${c.at}`, `- 次の点検：${c.next}`, `- 照らしたテストの一覧：${c.listOf}`, `- 見た範囲：話題 ${c.topics}・決まり ${c.rules}・指しているテスト ${c.tests}`, ...c.couldNot.map(x => `- 点検できなかった範囲：${x}`)].join('\n') })
        }
        return refused()
      }
      case 'files.applyApproved': {
        const id = typeof args.recordId === 'string' ? args.recordId : ''
        await new Promise(r => setTimeout(r, 500))
        const r = world.apply(id)
        return r.ok ? ok({ version: r.version }) : { ok: false, error: { code: r.code, message: r.code === 'BASE_CHANGED' ? `ファイルが変わっています（今は ${r.now}）。差分を作り直してください` : 'まだ承認されていません' } }
      }
      case 'changes.next': {
        const since = typeof args.since === 'number' ? args.since : 0
        const seq = await world.waitForChange(since)
        return ok({ seq, banner: world.banner, focus: world.focus, step: world.step })
      }
      default:
        return { ok: false, error: { code: 'UNKNOWN_OP', message: 'unknown op' } }
    }
  }

  return { today, proposed }
}
