/**
 * `acb-kit inspect`: what the target company runs, as one person sees it — before the AI changes a plugin.
 *
 * Built only from the answers the server gives that person (it decides what they may see):
 * - `GET /api/companies/:id` (their role) and `GET …/me/agent-policy` (the business plugins handed to their app:
 *   id, version, fingerprint, current or pinned);
 * - each listed version's package (`GET …/plugins/:id/package/:version`, the files the app gets), read with the
 *   core's own parser: types (states, money fields), operations (who, via, decision), roles, settings, steps, screens;
 * - the limits their AI works under: `GET /api/records-ai/plugins` with a record token of the kind their chat AI
 *   gets (`act`: a read token lists only reads), made for this one listing and revoked right after — nothing is
 *   written with it (each operation's writable fields, `auto` or `prior`);
 * - owners and admins only (others get 403 and nothing is shown): every install, connectors too (version, on / off,
 *   why it does not run), and per business plugin the field policies in force and the mapping's problems.
 */
import { validatePluginPackage, type PluginManifest, type TypeDefinition } from './contract'
import type { Req } from './real/api'

export interface InspectReport {
  company: { id: string; name: string | null; role: string | null }
  plugins: Array<{
    id: string
    version: string
    use: string
    fingerprint: string
    label?: string
    connector?: string | null
    types?: Record<string, { states: string[]; final: string[]; money: string[]; actions: Record<string, { who: string[]; via: string[] }> }>
    operations?: Record<string, { who: string[]; via: string[]; decision: boolean }>
    roles?: string[]
    settings?: Record<string, { kind: string; default: unknown }>
    steps?: Record<string, { for: string; start: string; tools: string[] }>
    screens?: string[]
    problems?: string[]
  }>
  /** What the caller's AI may run now: per plugin, per operation, the fields it writes and whether each asks first. */
  aiLimits: Array<{ plugin: string; operation: string; kind: string; decision: boolean; fields: Record<string, string>; policy?: string }> | null
  /** Owners and admins: every install of the company (connectors included). Null for anyone else. */
  installs: Array<{ id: string; version: string; enabled: boolean; problem: string | null; mappingVersion: number; policies?: Record<string, string>; mappingErrors?: string[] }> | null
}

const decode = (b64: string) => Buffer.from(b64, 'base64').toString('utf8')

/** One package as the app receives it, read with the core's parser. */
function readPackage(files: Array<{ path: string; base64: string }>): { manifest: PluginManifest; types: Record<string, TypeDefinition> } | { errors: string[] } {
  const text = (p: string) => { const f = files.find(x => x.path === p); return f ? decode(f.base64) : null }
  const manifest = text('plugin.yaml')
  if (manifest === null) return { errors: ['plugin.yaml がありません'] }
  const types: Record<string, string> = {}
  const steps: Record<string, string> = {}
  for (const f of files) {
    const t = /^types\/([^/]+)\.md$/.exec(f.path)
    if (t) types[t[1]] = decode(f.base64)
    if (/^steps\/[^/]+\.md$/.test(f.path)) steps[f.path] = decode(f.base64)
  }
  const ui = files.filter(f => f.path.startsWith('ui/')).map(f => f.path)
  const parsed = validatePluginPackage({ manifest, types, mapping: text('mapping.yaml'), steps, ui })
  return parsed.ok ? { manifest: parsed.value.manifest, types: parsed.value.types } : { errors: parsed.errors }
}

export async function inspectCompany(req: Req, companyId: string): Promise<InspectReport> {
  const api = `/api/companies/${companyId}`
  const company = await req('GET', api)
  if (company.status !== 200) throw new Error(`この会社を見られません（HTTP ${company.status}）`)
  const report: InspectReport = { company: { id: companyId, name: company.data?.name ?? null, role: company.data?.role ?? null }, plugins: [], aiLimits: null, installs: null }

  const policy = await req('GET', `${api}/me/agent-policy`)
  for (const p of (policy.data?.plugins ?? []) as Array<{ id: string; version: string; fingerprint: string; use: string }>) {
    const entry: InspectReport['plugins'][number] = { id: p.id, version: p.version, use: p.use, fingerprint: p.fingerprint }
    const pkg = await req('GET', `${api}/plugins/${p.id}/package/${p.version}`)
    if (pkg.status !== 200) { entry.problems = [`包みを受け取れません（HTTP ${pkg.status}${pkg.body?.code ? ` ${pkg.body.code}` : ''}）`]; report.plugins.push(entry); continue }
    const read = readPackage(pkg.data?.files ?? [])
    if ('errors' in read) { entry.problems = read.errors; report.plugins.push(entry); continue }
    const { manifest: m, types } = read
    entry.label = m.label
    entry.connector = m.uses ? `${m.uses.connector.id} >= ${m.uses.connector.minVersion}` : null
    entry.types = Object.fromEntries(Object.entries(types).map(([name, t]) => [name, {
      states: t.states, final: t.final,
      money: Object.entries(t.fields).filter(([, f]) => (f as { money?: boolean }).money === true).map(([f]) => f),
      actions: Object.fromEntries(Object.entries(t.actions ?? {}).map(([a, d]) => [a, { who: d.who ?? [], via: (d as { via?: string[] }).via ?? [] }])),
    }]))
    entry.operations = Object.fromEntries(Object.entries(m.uses?.operations ?? {}).map(([n, o]) => [n, { who: o.who, via: (o as { via?: string[] }).via ?? ['screen', 'run'], decision: o.decision === true }]))
    entry.roles = Object.keys(m.roles)
    entry.settings = Object.fromEntries(Object.entries(m.settings).map(([n, s]) => [n, { kind: s.kind, default: s.default }]))
    entry.steps = Object.fromEntries(Object.entries(m.steps).map(([n, s]) => [n, { for: `${s.for.type}:${s.for.state}`, start: s.start, tools: s.tools }]))
    entry.screens = m.ui ? [...(m.ui.tab ? [`tab ${m.ui.tab.entry}`] : []), ...m.ui.recordSections.map(r => `record ${r.type} ${r.entry}`)] : []
    report.plugins.push(entry)
  }

  // The caller's AI, as their chat AI is given it: a token for this one listing, revoked right after.
  const token = await req('POST', `${api}/me/record-tokens`, { conversationId: 'acb-kit-inspect', agent: 'claude-code', scope: 'act' })
  if (token.status < 300 && typeof token.data?.token === 'string') {
    try {
      const tools = await req('GET', '/api/records-ai/plugins', undefined, { authorization: `Bearer ${token.data.token}` })
      if (tools.status === 200) {
        report.aiLimits = []
        for (const p of (tools.data?.plugins ?? []) as Array<{ id: string; operations: Array<{ name: string; kind: string; decision: boolean; fields: Array<{ name: string; policy: string }>; policy?: string }> }>) {
          for (const o of p.operations) report.aiLimits.push({ plugin: p.id, operation: o.name, kind: o.kind, decision: o.decision, fields: Object.fromEntries(o.fields.map(f => [f.name, f.policy])), ...(o.policy ? { policy: o.policy } : {}) })
        }
      }
    } finally {
      await req('DELETE', `${api}/me/record-tokens/${token.data.tokenId}`)
    }
  }

  // Owners and admins: every install (connectors too) and the policies in force.
  const list = await req('GET', `${api}/plugins`)
  if (list.status === 200) {
    report.installs = []
    const items = (Array.isArray(list.data) ? list.data : list.data?.plugins ?? []) as Array<{ id: string; install: { version: string; enabled: boolean; mappingVersion: number; problem?: string | null } | null; problem?: string | null }>
    for (const it of items) {
      if (!it.install) continue
      const row: NonNullable<InspectReport['installs']>[number] = { id: it.id, version: it.install.version, enabled: it.install.enabled, problem: it.install.problem ?? it.problem ?? null, mappingVersion: it.install.mappingVersion }
      const detail = await req('GET', `${api}/plugins/${it.id}`)
      if (detail.status === 200 && Array.isArray(detail.data?.policies) && detail.data.policies.length) {
        row.policies = Object.fromEntries(detail.data.policies.map((p: { operation: string; field: string; policy: string }) => [`${p.operation}.${p.field}`, p.policy]))
        row.mappingErrors = detail.data.mappingErrors ?? []
      }
      report.installs.push(row)
    }
  }
  return report
}

export function renderInspect(r: InspectReport): string {
  const out = [`会社 ${r.company.name ?? r.company.id}（あなたの役割: ${r.company.role ?? '不明'}）`]
  if (r.plugins.length === 0) out.push('あなたのアプリに配られている業務のプラグインはありません')
  for (const p of r.plugins) {
    out.push('', `■ ${p.label ?? p.id} ${p.id}@${p.version}（${p.use === 'pinned' ? '進行中の仕事が使う前の版' : '使っている版'}）${p.connector ? ` つなぎ先 ${p.connector}` : ''}`)
    for (const e of p.problems ?? []) out.push(`  ✗ ${e}`)
    for (const [t, d] of Object.entries(p.types ?? {})) out.push(`  型 ${t}: 状態 ${d.states.join(' → ')}${d.money.length ? `／お金の欄 ${d.money.join(', ')}（いつも承認）` : ''}`)
    for (const [o, d] of Object.entries(p.operations ?? {})) out.push(`  操作 ${o}: だれ ${d.who.join(', ')}／どこから ${d.via.join(', ')}${d.decision ? '／理由が要る' : ''}`)
    if (p.roles?.length) out.push(`  役割 ${p.roles.join(', ')}`)
    for (const [s, d] of Object.entries(p.steps ?? {})) out.push(`  手順 ${s}: ${d.for}（${d.start === 'ai_turn' ? 'AI が自動で' : '人が始める'}）道具 ${d.tools.join(', ')}`)
    if (p.settings && Object.keys(p.settings).length) out.push(`  設定 ${Object.keys(p.settings).join(', ')}（いまの本体はまだ値を読みません）`)
    if (p.screens?.length) out.push(`  画面 ${p.screens.join(', ')}`)
  }
  out.push('', 'あなたの AI ができること（承認なし = auto、承認のお願い = prior）:')
  if (!r.aiLimits || r.aiLimits.length === 0) out.push('  なし')
  else for (const l of r.aiLimits) out.push(`  ${l.plugin}.${l.operation}（${l.kind}${l.decision ? '・理由が要る' : ''}）${Object.entries(l.fields).map(([f, p]) => `${f}=${p}`).join(' ')}${l.policy ? ` 作る=${l.policy}` : ''}`)
  if (r.installs) {
    out.push('', '会社に入っているもの（オーナー・管理者だけに見える）:')
    for (const i of r.installs) {
      out.push(`  ${i.id}@${i.version} ${i.enabled ? 'オン' : 'オフ'}${i.problem ? `（動かない: ${i.problem}）` : ''}${i.mappingVersion ? ` 読み替え表 v${i.mappingVersion}` : ''}`)
      if (i.policies) out.push(`    欄の決まり ${Object.entries(i.policies).map(([f, p]) => `${f}=${p}`).join(' ')}`)
      for (const e of i.mappingErrors ?? []) out.push(`    ✗ ${e}`)
    }
  }
  return out.join('\n')
}
