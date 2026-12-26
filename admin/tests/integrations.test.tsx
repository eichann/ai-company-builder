// 「つなぎ先」 (connector plugins, milestone 3 P8): who sees it, that a key is
// shown by its name and last 4 only, that the practice HubSpot is said
// plainly, that the table view writes YAML the server's strict reader takes
// back unchanged (stage never offered for writing, comments aside), that an
// automatic field is saved only after the workflow acknowledgement is ticked
// and then sent as `acknowledgeAuto`, that 「HubSpot に聞いて確かめる」 sends
// the text being edited and shows what does not match, that who may read the
// outside system through the relay is chosen by department / member and an
// empty choice is said plainly (the server refuses turning on), and that the
// page speaks without jargon.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'

import IntegrationsPage from '@/app/companies/[id]/integrations/page'
import { ConnectorDetailPage } from '@/app/companies/[id]/integrations/connector-detail'
import { BusinessDetailPage, BusinessListPage, BusinessesLeftCard } from '@/components/business/business-pages'
import { SkillShelfPage } from '@/components/skill-shelf/skill-shelf-page'
import { StatusBadge } from '@/components/plugins/plugin-parts'
import { NAV_ITEMS } from '@/components/app/app-shell'
import type { BrokerKeySummary, BrokerView, Capabilities, CoreConnectorsView, GoogleAdminView, GoogleGrantSummary, PluginDetail, PluginListItem, SlackAdminView, SlackGrantSummary } from '@/lib/api'
import { autoUnavailable, changeMappingField, changeUnattended, closingNote, mappingRows, mappingToYaml, unattendedOf } from '@/lib/integrations'
import { parseYamlLite } from '../../shared/core/yaml-lite'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { COMPANY_ID, managerCapabilities, ok, ownerCapabilities } from './fixtures'
import type { Call } from './mock-api'

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }))
/** The tab a page is opened on (`?tab=`), set before rendering it. */
const nav = vi.hoisted(() => ({ search: '' }))
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => `/companies/co_123/integrations`,
  useSearchParams: () => new URLSearchParams(nav.search),
}))
afterEach(() => { nav.search = '' })

const MAPPING = `# 会社の読み替え表
deal:
  visible_to_folder: 営業部
  import:
    pipelines: [default]
    updated_within_days: 180
    max: 500
  fields:
    title:      { from: dealname, write: false }
    stage:      { from: dealstage, write: false, values: { appointmentscheduled: first_meeting, qualifiedtobuy: proposal } }
    confidence: { from: hs_forecast_probability, write: true, values: { "0.8": a, "0.5": b, "0.2": c } }
    next_step:  { from: hs_next_step, write: true }
    amount:     { from: amount, write: true }
  links:
    customer:   { from_association: companies }
people:
  owners:
    "75123001": u_member
policy:
  amount: prior
`

/** The connector (owner decision 2026-11-01): a shared part with the key and who may read it; no mapping. */
const pkg = {
  id: 'hubspot', label: 'HubSpot', version: '0.3.0', kind: 'official' as const, role: 'connector' as const, description: null, service: 'hubspot', host: 'api.hubapi.com',
  scopes: [], operationScopes: {}, types: [], operations: [], fingerprint: 'f', stopped: false, connector: null,
}
/** The business using it: the records' shape, the mapping and the import. */
const salesPkg = {
  ...pkg, id: 'corporate-sales', label: '法人営業', version: '0.2.0', role: 'business' as const, service: '', host: '', types: ['deal', 'customer'],
  connector: { id: 'hubspot', minVersion: '0.3.0', label: 'HubSpot', records: true },
}
const item: PluginListItem = {
  id: 'hubspot', versions: [pkg],
  install: {
    version: '0.3.0', enabled: false, keyId: 'k1', mappingVersion: 0, connectionId: 'c1', accountId: null, managedSince: null,
    updatedAt: '2026-10-31T00:00:00.000Z', updatedBy: 'u_owner', problem: 'off',
  },
}
const detail: PluginDetail = {
  plugin: item, mapping: null, mappingVersions: [], policies: [], labels: {}, mappingErrors: [], autoAcknowledgements: [],
  history: [{ action: 'install', at: '2026-10-31T00:00:00.000Z', by: 'u_owner', change: {} }],
  readScope: { departmentIds: [], userIds: [] },
}
const salesItem: PluginListItem = {
  id: 'corporate-sales', versions: [salesPkg],
  install: { ...item.install!, version: '0.2.0', keyId: null, enabled: true, problem: null, mappingVersion: 1, connectionId: 'c2' },
}
const salesDetail: PluginDetail = {
  plugin: salesItem,
  mapping: { version: 1, text: MAPPING, createdAt: '2026-10-31T00:00:00.000Z', createdBy: 'u_owner' },
  mappingVersions: [{ version: 1, createdAt: '2026-10-31T00:00:00.000Z', createdBy: 'u_owner' }],
  policies: [
    { operation: 'update_deal', object: 'deal', field: 'confidence', policy: 'prior' },
    { operation: 'update_deal', object: 'deal', field: 'next_step', policy: 'auto' },
    { operation: 'update_deal', object: 'deal', field: 'amount', policy: 'prior' },
  ],
  labels: { deal: { label: '案件', fields: { title: '件名', stage: '段階', confidence: '確度', next_step: '次のアクション', amount: '金額' } } },
  mappingErrors: [],
  autoAcknowledgements: [],
  history: [{ action: 'install', at: '2026-10-31T00:00:00.000Z', by: 'u_owner', change: {} }],
  readScope: { departmentIds: [], userIds: [] },
}

const SECRET = 'pat-fake-NOT-REAL-admin-integrations-9876'
const key: BrokerKeySummary = {
  id: 'k1', scope: 'company', ownerUserId: null, ownerName: null, service: 'hubspot', displayName: '営業の HubSpot', last4: SECRET.slice(-4),
  destinations: { hosts: ['api.hubapi.com'], pathPrefixes: [], models: [] },
  audience: { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] },
  caps: { requestsPerDay: null, tokensPerDay: null, requestsPerMemberPerDay: null, tokensPerMemberPerDay: null },
  allowPrivateContent: false, status: 'active', createdAt: '2026-10-30T00:00:00.000Z', createdBy: 'u_owner',
  updatedAt: '2026-10-30T00:00:00.000Z', updatedBy: 'u_owner', secretUpdatedAt: '2026-10-30T00:00:00.000Z', usableBy: [], usageToday: { requests: 0, tokens: 0 },
}
const broker = (practice: boolean): BrokerView => ({
  status: { enabled: true, reason: null },
  settings: { memberKeysAllowed: true, internalHosts: [], updatedAt: null, updatedBy: null },
  services: [{ service: 'hubspot', label: 'HubSpot', builtin: true, category: 'tool', rule: 'company-only', ownKeyHosts: [], defaultHosts: ['api.hubapi.com'], companyKeys: 1, userKeys: 0, updatedAt: null, relay: null, readOnly: true, defaultKeyId: null, practice }],
  keys: [key],
  departments: [],
  history: [],
})

const GOOGLE_SECRET = 'fake-google-secret-NOT-REAL-admin-1234'
const googleGrant: GoogleGrantSummary = {
  userId: 'u_member', memberEmail: 'tanaka@example.com', memberName: '田中 太郎', googleEmail: 'tanaka@example.com',
  features: ['minutes'], featuresOff: [], scopes: [], status: 'active', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', lastUsedAt: null,
}
const googleView = (over: Partial<GoogleAdminView> = {}): GoogleAdminView => ({
  vaultEnabled: true, configured: true, clientId: '123-abc.apps.googleusercontent.com', secretLast4: GOOGLE_SECRET.slice(-4), domain: 'example.com',
  enabled: true, redirectUri: 'https://acb.example.com/api/oauth/google/callback', practice: false, operatorStopped: false,
  updatedAt: '2026-11-01T00:00:00.000Z', updatedBy: 'u_owner', grants: [googleGrant], history: [],
  picker: { configured: false, appId: null, apiKeyLast4: null, pageUrl: 'https://acb.example.com/api/google-picker' },
  featuresOff: [], companyFeatures: ['minutes', 'mail', 'inbox'], ...over,
})

const SLACK_SECRET = 'fake-slack-secret-NOT-REAL-admin-5678'
const SLACK_BOT = 'xoxb-fake-NOT-REAL-admin-bot-0000'
const slackGrant: SlackGrantSummary = {
  userId: 'u_member', memberEmail: 'tanaka@example.com', slackEmail: 'tanaka@example.com',
  features: ['read', 'notices'], featuresOff: ['notices'], status: 'active', lastUsedAt: null,
}
const slackView = (over: Partial<SlackAdminView> = {}): SlackAdminView => ({
  vaultEnabled: true, configured: true, teamId: 'T0DIV', clientId: '1111.2222', clientSecretLast4: SLACK_SECRET.slice(-4), hasBotToken: true,
  enabled: true, operatorStopped: false, practice: false,
  redirectUri: 'https://acb.example.com/api/oauth/slack/callback', eventsUrl: 'https://acb.example.com/api/slack/events/c1',
  grants: [slackGrant], history: [], ...over,
})

const coreView = (over: { enabled?: boolean; candidates?: string[]; choice?: string | null } = {}): CoreConnectorsView => {
  const enabled = over.enabled ?? true
  const candidates = over.candidates ?? (enabled ? ['google'] : [])
  const choiceNeeded = candidates.length > 1 && !over.choice
  const served = choiceNeeded ? null : over.choice ?? candidates[0] ?? null
  return {
    connectors: [{
      id: 'google', label: 'Google Workspace', summary: 'メンバーが自分で許可すると、予定・メール・Meet の議事録を ACB が読みます。', status: enabled ? 'on' : 'off',
      configured: true, enabled, operatorStopped: false,
      roles: [
        { role: 'calendar', label: '予定を読む', operations: ['read'], capabilities: [] },
        { role: 'mail', label: 'メールを読む・送る', operations: ['read', 'send'], capabilities: [] },
      ],
      capabilities: [{ id: 'drive', label: 'Drive で選んだものを読む・置く' }],
    }],
    roles: [
      { role: 'calendar', label: '予定を読む', candidates, choice: over.choice ?? null, servedBy: served, choiceNeeded },
      { role: 'chat', label: 'チャットの連絡を受け取る・返す', candidates: [], choice: null, servedBy: null, choiceNeeded: false },
    ],
  }
}

type Reply = { status?: number; body: unknown }
/** What a quiet company answers when a test names nothing else: no roles declared, no kind of work, no endpoint. */
function quiet(method: string, url: string): Reply | undefined {
  if (method !== 'GET') return undefined
  if (/\/plugins\/[^/]+\/roles$/.test(url)) return { body: ok({ pluginId: 'x', label: 'x', roles: [], overrides: [], history: [] }) }
  if (/\/plugins\/[^/]+\/step-jobs$/.test(url)) return { body: ok({ steps: [] }) }
  if (/\/plugins\/[^/]+\/audience$/.test(url)) return { body: ok({ chosen: true, revision: 1, subjects: [{ type: 'everyone', id: '' }], records: 0, cannotReadFolder: [] }) }
  if (url.endsWith('/groups')) return { body: ok({ groups: [] }) }
  if (url.endsWith('/outside-work-routes')) return { body: ok({ routes: [] }) }
  return undefined
}
function stubApi(caps: Capabilities, extra: Record<string, Reply | ((call: Call) => Reply)> = {}, practice = false, plugins: PluginListItem[] = [item]) {
  const routes = {
    ...companyRoutes(caps),
    [`GET ${base}/plugins`]: { body: ok({ plugins }) },
    [`GET ${base}/plugins/hubspot`]: { body: ok(detail) },
    [`GET ${base}/plugins/corporate-sales`]: { body: ok(salesDetail) },
    [`GET ${base}/broker`]: { body: ok(broker(practice)) },
    [`GET ${base}/google`]: { body: ok(googleView({ configured: false, clientId: null, secretLast4: null, domain: null, enabled: false, grants: [] })) },
    [`GET ${base}/connectors`]: { body: ok(coreView()) },
    [`GET ${base}/slack`]: { body: ok(slackView({ configured: false, teamId: null, clientId: null, clientSecretLast4: null, hasBotToken: false, enabled: false, grants: [] })) },
    ...extra,
  } as Record<string, Reply | ((call: Call) => Reply)>
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = decodeURIComponent(String(input))
    const method = init?.method ?? 'GET'
    const call: Call = { method, url, headers: {}, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
    calls.push(call)
    const route = routes[`${method} ${url}`] ?? quiet(method, url)
    const reply = !route ? { status: 404, body: { error: `no fixture for ${method} ${url}` } } : typeof route === 'function' ? route(call) : route
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return calls
}

describe('the table view of the mapping', () => {
  it('writes YAML the strict reader takes back as the same value (quoted ids and numbers, Japanese folders)', () => {
    const parsed = parseYamlLite(MAPPING)
    if (!parsed.ok) throw new Error(parsed.error)
    const again = parseYamlLite(mappingToYaml(parsed.value as Record<string, never>))
    expect(again).toEqual(parsed)
    const odd = { deal: { fields: { next_step: { from: 'a "quoted" value: with # and , [x]', write: true } } }, policy: { next_step: 'auto' }, people: { owners: { '007': 'null', yes: 'true' } } }
    expect(parseYamlLite(mappingToYaml(odd))).toEqual({ ok: true, value: odd })
  })

  it('the unattended choice: preparing is the default and left unwritten; the other is the server\'s own word', () => {
    expect(unattendedOf(MAPPING)).toBe('prepare')
    const auto = changeUnattended(MAPPING, 'auto-fields')
    expect(unattendedOf(auto)).toBe('auto-fields')
    const v = parseYamlLite(auto)
    expect(v.ok && (v.value as Record<string, unknown>).unattended).toBe('auto_fields')
    // Not an object: the table does not list it as one.
    const rows = mappingRows(auto, [])
    expect(rows.ok && rows.rows.some((r) => r.object === 'unattended')).toBe(false)
    const back = parseYamlLite(changeUnattended(auto, 'prepare'))
    expect(back.ok && 'unattended' in (back.value as Record<string, unknown>)).toBe(false)
    // A list written as text is shown as a list, never as one of the two, and stays through a save of the table.
    const listed = `${MAPPING}\nunattended: [next_step, confidence]\n`
    expect(unattendedOf(listed)).toEqual({ listed: ['next_step', 'confidence'] })
    const kept = parseYamlLite(listed)
    expect(kept.ok && unattendedOf(mappingToYaml(kept.value as Record<string, never>))).toEqual({ listed: ['next_step', 'confidence'] })
  })

  it('a choice sets write and an explicit policy; reading only drops the policy; the stage is automatic only with closing stages', () => {
    const auto = changeMappingField(MAPPING, 'deal', 'confidence', { choice: 'auto' })
    const rows = mappingRows(auto, [])
    if (!rows.ok) throw new Error(rows.error)
    expect(rows.rows.find((r) => r.field === 'confidence')).toMatchObject({ choice: 'auto', from: 'hs_forecast_probability' })
    const v = parseYamlLite(auto)
    expect(v.ok && (v.value as Record<string, Record<string, unknown>>).policy).toEqual({ amount: 'prior', confidence: 'auto' })

    const read = changeMappingField(auto, 'deal', 'amount', { choice: 'read' })
    const r2 = parseYamlLite(read)
    expect(r2.ok && (r2.value as Record<string, Record<string, unknown>>).policy).toEqual({ confidence: 'auto' })
    expect(r2.ok && ((r2.value as Record<string, Record<string, Record<string, Record<string, unknown>>>>).deal.fields.amount.write)).toBe(false)

    // A policy the text leaves to the package's defaults shows what the server says is in force.
    const fromServer = mappingRows(MAPPING, salesDetail.policies)
    expect(fromServer.ok && fromServer.rows.find((r) => r.field === 'next_step')?.choice).toBe('auto')
    // A field whose write by an AI waits for its person: marked from the server's word, and still so once saved as 自動.
    const asks = salesDetail.policies.map((v) => (v.field === 'next_step' ? { ...v, aiAsks: true as const } : v))
    const marked = mappingRows(changeMappingField(MAPPING, 'deal', 'next_step', { choice: 'auto' }), asks)
    expect(marked.ok && marked.rows.filter((r) => r.aiAsks).map((r) => r.field)).toEqual(['next_step'])
    const stage = fromServer.ok ? fromServer.rows.find((r) => r.field === 'stage')! : null
    expect(stage?.closing).toEqual({ stagesNamed: MAPPING.includes('closing_stages') })
    // Without closing stages the stage is never offered as automatic; with them it is, and says that won / lost still ask.
    const without = mappingRows(MAPPING.replace(/^closing_stages:.*$/m, ''), [])
    const withStages = mappingRows(`${MAPPING.replace(/^closing_stages:.*$/m, '')}\nclosing_stages: [won]\n`, [])
    const rowOf = (r: typeof without) => (r.ok ? r.rows.find((x) => x.field === 'stage')! : null)
    expect(autoUnavailable(rowOf(without)!)).toBe(true)
    expect(closingNote(rowOf(without)!)).toContain('自動にはできません')
    expect(autoUnavailable(rowOf(withStages)!)).toBe(false)
    expect(closingNote(rowOf(withStages)!)).toContain('承認が要ります')
  })
})

describe('つなぎ先', () => {
  it('is in the menu for owners and admins only, and a member never loads anything', async () => {
    const nav = NAV_ITEMS.find((i) => i.segment === 'integrations')!
    expect(nav.label).toBe('つなぎ先')
    expect(nav.visible?.({ isAdmin: false, isManager: true, canViewAgentEvents: true })).toBe(false)
    expect(nav.visible?.({ isAdmin: true, isManager: false, canViewAgentEvents: false })).toBe(true)
    const calls = stubApi(managerCapabilities)
    renderInCompany(<IntegrationsPage />)
    expect(await screen.findByText('このページはオーナーと管理者だけが使えます')).toBeInTheDocument()
    expect(calls.some((c) => c.url.includes('/plugins') || c.url.includes('/broker'))).toBe(false)
  })

  it('names the key by its name and last 4, says when HubSpot is the practice one, and uses no jargon', async () => {
    stubApi(ownerCapabilities, {}, true)
    nav.search = 'tab=key'
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    expect(await screen.findByRole('option', { name: `営業の HubSpot（末尾 ${SECRET.slice(-4)}）` })).toBeInTheDocument()
    expect(await screen.findByText(/練習用の HubSpot につながっています/)).toBeInTheDocument()
    const text = document.body.textContent ?? ''
    for (const word of ['プラグイン', 'オントロジー', '型']) expect(text).not.toContain(word)
  })

  it('someone the 対応表 names has left the company: said on the business, whatever tab, with the row to fix on the mapping', async () => {
    const left = { ...salesItem, install: { ...salesItem.install!, mappingPeople: [{ id: 'u_member', gone: false }, { id: 'u_left', gone: true }] } }
    const extra = { [`GET ${base}/plugins/corporate-sales`]: { body: ok({ ...salesDetail, plugin: left }) } }
    stubApi(ownerCapabilities, extra, false, [left])
    nav.search = ''
    const first = renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    expect(await screen.findByText(/会社にいない人が 1 人います/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '対応表を直す' })).toHaveAttribute('href', '?tab=mapping')
    expect(document.body.textContent).not.toContain('u_left')
    first.unmount()
    nav.search = 'tab=mapping'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    expect(await screen.findByText(/対応表の u_left を/)).toBeInTheDocument()
  })

  it("the business's mapping as a table: each field by its Japanese name, the stage not automatic without closing stages, no jargon", async () => {
    stubApi(ownerCapabilities, {}, false, [salesItem])
    nav.search = 'tab=mapping'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    // The mapping table arrives with the detail (its own request).
    expect(await screen.findByText('受注・失注になる段階（closing_stages）を書くまで、自動にはできません')).toBeInTheDocument()
    const stage = screen.getByRole('combobox', { name: 'stage の書き戻し' })
    expect([...stage.querySelectorAll('option')].map((o) => o.textContent)).not.toContain('自動で書き戻す')
    // Each field by its Japanese name, the identifier only as small print beside it.
    const confidence = screen.getByRole('combobox', { name: 'confidence の書き戻し' }).closest('tr')!
    expect(confidence.querySelector('td')!.textContent).toBe('案件・確度deal.confidence')
    const text = document.body.textContent ?? ''
    for (const word of ['プラグイン', 'オントロジー', '型']) expect(text).not.toContain(word)
  })

  it('an automatic field is saved only after the workflow check is ticked, then sent as acknowledgeAuto', async () => {
    const saves: Call[] = []
    const calls = stubApi(ownerCapabilities, {
      [`PUT ${base}/plugins/corporate-sales/mapping`]: (call) => {
        saves.push(call)
        const body = call.body as { acknowledgeAuto: string[] }
        if (!body.acknowledgeAuto.includes('confidence')) {
          return { status: 400, body: { error: 'x', code: 'AUTO_NEEDS_ACKNOWLEDGEMENT', fields: ['confidence'], acknowledgement: 'この欄の変更をきっかけに動く HubSpot のワークフローがないか確かめました' } }
        }
        return { body: ok({ ...salesDetail, mapping: { ...salesDetail.mapping!, version: 2, text: (call.body as { text: string }).text } }) }
      },
    }, false, [salesItem])
    nav.search = 'tab=mapping'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'confidence の書き戻し' }), 'auto')
    await userEvent.click(screen.getByRole('button', { name: '保存（新しい版にする）' }))
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: '確認して保存する' })
    expect(confirm).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'この欄の変更をきっかけに動く HubSpot のワークフローがないか確かめました' }))
    await userEvent.click(confirm)
    await waitFor(() => expect(saves).toHaveLength(2))
    expect(saves[0].body).toMatchObject({ acknowledgeAuto: [] })
    expect(saves[1].body).toMatchObject({ acknowledgeAuto: ['confidence'] })
    const saved = parseYamlLite((saves[1].body as { text: string }).text)
    expect(saved.ok && (saved.value as Record<string, Record<string, unknown>>).policy).toMatchObject({ confidence: 'auto' })
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2)
  })

  it('「HubSpot に聞いて確かめる」 sends the text being edited and shows what does not match', async () => {
    const calls = stubApi(ownerCapabilities, {
      [`POST ${base}/plugins/corporate-sales/mapping/check`]: () => ({
        body: ok({ reachable: true, reason: null, checkedAt: '2026-10-31T00:00:00.000Z', objects: { deal: { errors: ['欄「next_step」の項目「hs_next_stepp」は、つなぎ先にありません'], warnings: [] } } }),
      }),
    }, false, [salesItem])
    nav.search = 'tab=mapping'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    const input = await screen.findByRole('textbox', { name: 'next_step の HubSpot の項目' })
    await userEvent.clear(input)
    await userEvent.type(input, 'hs_next_stepp')
    await userEvent.click(screen.getByRole('button', { name: 'HubSpot に聞いて確かめる' }))
    expect(await screen.findByText('欄「next_step」の項目「hs_next_stepp」は、つなぎ先にありません')).toBeInTheDocument()
    const sent = calls.find((c) => c.url.endsWith('/mapping/check'))!.body as { text: string }
    expect(sent.text).toContain('hs_next_stepp')
    // Nothing saved by asking.
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('when HubSpot cannot be asked it says so in plain words', async () => {
    stubApi(ownerCapabilities, {
      [`POST ${base}/plugins/corporate-sales/mapping/check`]: { body: ok({ reachable: false, reason: 'key-rejected', checkedAt: '2026-10-31T00:00:00.000Z', objects: {} }) },
    }, false, [salesItem])
    nav.search = 'tab=mapping'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    await userEvent.click(await screen.findByRole('button', { name: 'HubSpot に聞いて確かめる' }))
    expect(await screen.findByText(/HubSpot に聞けませんでした：鍵が受け付けられませんでした/)).toBeInTheDocument()
  })

  it('who may read HubSpot: nobody until chosen (said plainly); departments and members are sent by id', async () => {
    const saves: Call[] = []
    stubApi(ownerCapabilities, {
      [`PUT ${base}/plugins/hubspot/read-scope`]: (call) => {
        saves.push(call)
        return { body: ok({ ...detail, readScope: call.body }) }
      },
      [`PUT ${base}/plugins/hubspot/enabled`]: { status: 409, body: { error: 'x', code: 'READ_SCOPE_REQUIRED' } },
    })
    // Turning on without a choice (「鍵と接続」's switch): the server's refusal in plain words.
    nav.search = 'tab=key'
    const keyTab = renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    const error = vi.spyOn(toast, 'error')
    await userEvent.click(await screen.findByRole('switch', { name: 'このつなぎ先を使う' }))
    await waitFor(() => expect(error).toHaveBeenCalledWith('保存できませんでした', { description: expect.stringMatching(/先に「読める人」（部署かメンバー）を選んで保存してください/) }))
    keyTab.unmount()
    nav.search = 'tab=readers'
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    const section = await screen.findByRole('region', { name: 'HubSpot を読める人' })
    expect(within(section).getByText('まだ誰も選ばれていません（いまは誰も読めません）。')).toBeInTheDocument()

    await userEvent.click(within(section).getByRole('checkbox', { name: '営業部' }))
    await userEvent.click(within(section).getByRole('checkbox', { name: '田中 太郎' }))
    await userEvent.click(within(section).getByRole('button', { name: '読める人を保存' }))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0].body).toEqual({ departmentIds: ['d_sales'], userIds: ['u_member'] })
  })
})

describe('業務 and つなぎ先 in two places (管理画面の整理 段1)', () => {
  it('「業務」 is in the menu for owners and admins only, beside つなぎ先; a manager never loads anything', async () => {
    const segments = NAV_ITEMS.map((i) => i.segment)
    expect(segments.indexOf('business')).toBe(segments.indexOf('integrations') - 1)
    const nav = NAV_ITEMS.find((i) => i.segment === 'business')!
    expect(nav.label).toBe('業務')
    expect(nav.visible?.({ isAdmin: false, isManager: true, canViewAgentEvents: true, isSkillEditor: true })).toBe(false)
    expect(nav.visible?.({ isAdmin: true, isManager: false, canViewAgentEvents: false })).toBe(true)
    const calls = stubApi(managerCapabilities, {}, false, [item, salesItem])
    renderInCompany(<BusinessListPage />)
    expect(await screen.findByText('このページはオーナーと管理者だけが使えます')).toBeInTheDocument()
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    await waitFor(() => expect(screen.getAllByText('このページはオーナーと管理者だけが使えます')).toHaveLength(3))
    for (const path of ['/plugins', '/broker', '/members', '/departments', '/google', '/slack', '/connectors']) {
      expect(calls.filter((c) => c.url.startsWith(`${base}${path}`)).map((c) => c.url)).toEqual([])
    }
  })

  it('つなぎ先 lists the connectors only, each to its own page, and says where the businesses went', async () => {
    stubApi(ownerCapabilities, {}, false, [item, salesItem])
    renderInCompany(<IntegrationsPage />)
    const open = await screen.findByRole('link', { name: 'HubSpot を開く' })
    expect(open).toHaveAttribute('href', `/companies/${COMPANY_ID}/integrations/hubspot`)
    // A business is no row of its own here: only named as the one using HubSpot, leading to 「業務」.
    const table = screen.getByRole('table', { name: 'つなぎ先の一覧' })
    expect(within(table).getAllByRole('row')).toHaveLength(2)
    expect(within(table).queryByRole('link', { name: '法人営業 を開く' })).toBeNull()
    expect(within(table).getByRole('link', { name: '法人営業' })).toHaveAttribute('href', `/companies/${COMPANY_ID}/business/corporate-sales`)
    expect(screen.getByText('業務（法人営業など）の設定は「業務」に移りました。')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '業務を開く' })).toHaveAttribute('href', `/companies/${COMPANY_ID}/business`)
  })

  it('業務 lists the businesses only, each to its own page; a connector is not there', async () => {
    stubApi(ownerCapabilities, {}, false, [item, salesItem])
    renderInCompany(<BusinessListPage />)
    expect(await screen.findByRole('link', { name: '法人営業 を開く' })).toHaveAttribute('href', `/companies/${COMPANY_ID}/business/corporate-sales`)
    expect(screen.getByText('つなぎ先「HubSpot」を使う業務です')).toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: '業務の一覧' })).getAllByRole('row')).toHaveLength(2)
    expect(screen.queryByRole('link', { name: 'HubSpot を開く' })).toBeNull()
    const text = document.body.textContent ?? ''
    for (const word of ['プラグイン', 'オントロジー', '型']) expect(text).not.toContain(word)
  })

  it('tabs are addressed by the URL (?tab=): a link opens one, an unknown one falls back to 概要', async () => {
    stubApi(ownerCapabilities, {}, false, [item, salesItem])
    nav.search = 'tab=roles'
    const roles = renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    const tabs = await screen.findByRole('navigation', { name: 'タブ' })
    expect(within(tabs).getByRole('link', { name: '役割' })).toHaveAttribute('aria-current', 'page')
    expect(within(tabs).getByRole('link', { name: '設定' })).toHaveAttribute('href', '/companies/co_123/integrations?tab=settings')
    roles.unmount()
    nav.search = 'tab=nonsense'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    expect(within(await screen.findByRole('navigation', { name: 'タブ' })).getByRole('link', { name: '概要' })).toHaveAttribute('aria-current', 'page')
  })

  it('最後に動いた: the newest work of each business, the newest event of each connector; — when none', async () => {
    const works = { works: [
      { id: 'w1', pluginId: 'corporate-sales', updatedAt: '2026-11-20T02:00:00.000Z' },
      { id: 'w2', pluginId: 'corporate-sales', updatedAt: '2026-11-21T03:00:00.000Z' },
      { id: 'w3', pluginId: 'another', updatedAt: '2026-11-25T03:00:00.000Z' },
    ] }
    stubApi(ownerCapabilities, {
      [`GET ${base}/outside-works?scope=all`]: { body: ok(works) },
      [`GET ${base}/webhook-endpoints`]: { body: ok({ endpoints: [], events: [], nextBefore: null }) },
    }, false, [item, salesItem])
    const list = renderInCompany(<BusinessListPage />)
    const row = (await screen.findByRole('link', { name: '法人営業 を開く' })).closest('tr')!
    await waitFor(() => expect(row).toHaveTextContent('2026/11/21'))
    list.unmount()
    renderInCompany(<IntegrationsPage />)
    const hub = (await screen.findByRole('link', { name: 'HubSpot を開く' })).closest('tr')!
    expect(hub).toHaveTextContent('—')
  })

  it('a business switched on that cannot run for its own reason (a changed package) says why, whichever tab is open', async () => {
    const changed: PluginListItem = { ...salesItem, install: { ...salesItem.install!, enabled: true, problem: 'package-changed' } }
    stubApi(ownerCapabilities, { [`GET ${base}/plugins/corporate-sales`]: { body: ok({ ...salesDetail, plugin: changed }) } }, false, [changed])
    nav.search = 'tab=roles'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    expect(await screen.findByText(/^いまは動いていません：/)).toBeInTheDocument()
  })

  it('a business whose version starts works from events has 仕事; one that does not, none; a connector has 知らせ', async () => {
    const withWorks = { ...salesItem, versions: [{ ...salesPkg, works: [{ name: 'reply', label: '返事の下書き', startOn: ['mail_arrived'] }] }] }
    stubApi(ownerCapabilities, { [`GET ${base}/plugins/corporate-sales`]: { body: ok({ ...salesDetail, plugin: withWorks }) } }, false, [item, withWorks])
    const a = renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    expect(within(await screen.findByRole('navigation', { name: 'タブ' })).getByRole('link', { name: '仕事' })).toHaveAttribute('href', '/companies/co_123/integrations?tab=work')
    a.unmount()
    const none = { ...salesItem, versions: [{ ...salesPkg, works: [] }] }
    stubApi(ownerCapabilities, { [`GET ${base}/plugins/corporate-sales`]: { body: ok({ ...salesDetail, plugin: none }) } }, false, [item, none])
    const b = renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    expect(within(await screen.findByRole('navigation', { name: 'タブ' })).queryByRole('link', { name: '仕事' })).toBeNull()
    b.unmount()
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    expect(within(await screen.findByRole('navigation', { name: 'タブ' })).getByRole('link', { name: '知らせ' })).toBeInTheDocument()
  })

  it('no business yet: said plainly', async () => {
    stubApi(ownerCapabilities, {}, false, [item])
    renderInCompany(<BusinessListPage />)
    expect(await screen.findByText('使える業務はまだありません')).toBeInTheDocument()
  })

  it('an old link to a business on つなぎ先 (or a connector on 業務) goes to its own place', async () => {
    router.replace.mockClear()
    stubApi(ownerCapabilities, {}, false, [item, salesItem])
    renderInCompany(<ConnectorDetailPage pluginId="corporate-sales" />)
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/companies/${COMPANY_ID}/business/corporate-sales`))
    renderInCompany(<BusinessDetailPage pluginId="hubspot" />)
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/companies/${COMPANY_ID}/integrations/hubspot`))
  })

  it('a connector the relay is closed to (requiresReadScope: false) shows no 「読める人」; one that needs them does', async () => {
    const closed: PluginListItem = { ...item, versions: [{ ...pkg, requiresReadScope: false }] }
    stubApi(ownerCapabilities, { [`GET ${base}/plugins/hubspot`]: { body: ok({ ...detail, plugin: closed }) } }, false, [closed])
    nav.search = 'tab=readers'
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    expect(await screen.findByText('このつなぎ先には要りません')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'HubSpot を読める人' })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('a connector that needs readers (requiresReadScope: true) shows 「読める人」', async () => {
    const open: PluginListItem = { ...item, versions: [{ ...pkg, requiresReadScope: true }] }
    stubApi(ownerCapabilities, { [`GET ${base}/plugins/hubspot`]: { body: ok({ ...detail, plugin: open }) } }, false, [open])
    nav.search = 'tab=readers'
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    expect(await screen.findByRole('region', { name: 'HubSpot を読める人' })).toBeInTheDocument()
  })
})

describe('a connector\'s own key, on its page (管理画面の整理 段2)', () => {
  const k2 = { ...key, id: 'k2', displayName: 'つなぎ先から登録', last4: 'ABCD' }
  const other = { ...key, id: 'k3', displayName: '同じサービスの別の鍵', last4: 'WXYZ' }

  it('registers with the connector\'s service and host only, chooses exactly the key the answer names, and saves only when asked', async () => {
    const posts: Call[] = []
    const calls = stubApi(ownerCapabilities, {
      [`POST ${base}/broker/keys`]: (call) => {
        posts.push(call)
        // Another key of the same service registered meanwhile comes first in the list: the id, not the list, decides.
        return { body: ok({ ...broker(false), keys: [other, key, k2], createdKeyId: 'k2' }) }
      },
      [`PUT ${base}/plugins/hubspot`]: (call) => ({ body: ok({ ...detail, plugin: { ...item, install: { ...item.install!, keyId: (call.body as { keyId: string }).keyId } } }) }),
    })
    nav.search = 'tab=key'
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    await userEvent.click(await screen.findByRole('button', { name: '鍵を登録する' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('「HubSpot」の鍵を登録')).toBeInTheDocument()
    const fixed = within(dialog).getByLabelText('このつなぎ先に決まっています')
    expect(fixed).toHaveTextContent('サービスHubSpot')
    expect(fixed).toHaveTextContent('送り先api.hubapi.com')
    expect(within(dialog).queryByRole('combobox', { name: 'サービス' })).toBeNull()
    expect(within(dialog).queryByRole('option', { name: 'その他（名前を入力）' })).toBeNull()
    await userEvent.type(within(dialog).getByLabelText('名前'), 'つなぎ先から登録')
    await userEvent.type(within(dialog).getByLabelText('キー'), 'pat-fake-NOT-REAL-from-connector-ABCD')
    expect(within(dialog).getByLabelText('キー')).toHaveAttribute('type', 'password')
    await userEvent.click(within(dialog).getByRole('button', { name: '登録' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].body).toMatchObject({ service: 'hubspot', displayName: 'つなぎ先から登録', destinations: { hosts: ['api.hubapi.com'] } })
    await waitFor(() => expect(screen.getByRole('combobox', { name: '鍵' })).toHaveValue('k2'))
    expect(screen.getByText('登録した鍵を選びました。［保存］を押すと、このつなぎ先で使います。')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/plugins/hubspot'))).toBe(false)
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url.endsWith('/plugins/hubspot'))?.body).toMatchObject({ keyId: 'k2' }))
  })

  it('an answer without the new key\'s id (an older server) chooses nothing', async () => {
    stubApi(ownerCapabilities, { [`POST ${base}/broker/keys`]: { body: ok({ ...broker(false), keys: [k2, key] }) } })
    nav.search = 'tab=key'
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    await userEvent.click(await screen.findByRole('button', { name: '鍵を登録する' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('名前'), 'つなぎ先から登録')
    await userEvent.type(within(dialog).getByLabelText('キー'), 'pat-fake-NOT-REAL-from-connector-ABCD')
    await userEvent.click(within(dialog).getByRole('button', { name: '登録' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('combobox', { name: '鍵' })).toHaveValue('k1')
    expect(screen.queryByText(/登録した鍵を選びました/)).toBeNull()
  })

  it('a service the console does not know (a contract-3 connector): the key goes only to the connector\'s host', async () => {
    const portal = { ...pkg, id: 'sample-portal', label: '見本のポータル', service: 'sample-portal', host: 'portal.sample.example', requiresReadScope: false }
    const portalItem: PluginListItem = { ...item, id: 'sample-portal', versions: [portal], install: { ...item.install!, keyId: null } }
    const posts: Call[] = []
    stubApi(ownerCapabilities, {
      [`GET ${base}/plugins/sample-portal`]: { body: ok({ ...detail, plugin: portalItem }) },
      [`POST ${base}/broker/keys`]: (call) => { posts.push(call); return { body: ok({ ...broker(false), createdKeyId: 'k9' }) } },
    }, false, [portalItem])
    nav.search = 'tab=key'
    renderInCompany(<ConnectorDetailPage pluginId="sample-portal" />)
    await userEvent.click(await screen.findByRole('button', { name: '鍵を登録する' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('このつなぎ先に決まっています')).toHaveTextContent('送り先portal.sample.example')
    expect(within(dialog).queryByLabelText('送ってよいホスト')).toBeNull()
    await userEvent.type(within(dialog).getByLabelText('名前'), 'ポータル')
    await userEvent.type(within(dialog).getByLabelText('キー'), 'pat-fake-NOT-REAL-portal-0000')
    await userEvent.click(within(dialog).getByRole('button', { name: '登録' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].body).toMatchObject({ service: 'sample-portal', destinations: { hosts: ['portal.sample.example'] } })
  })

  it('the key in use: its value replaced (password field, sent once) and stopped / resumed by its id', async () => {
    // Another key of the same service is listed first: only the one the install names is touched.
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/broker`]: { body: ok({ ...broker(false), keys: [other, key] }) },
      [`PUT ${base}/broker/keys/k1/secret`]: { body: ok({ ...broker(false), keys: [other, key] }) },
      [`PATCH ${base}/broker/keys/k1`]: { body: ok({ ...broker(false), keys: [other, { ...key, status: 'disabled' }] }) },
    })
    nav.search = 'tab=key'
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    const inUse = await screen.findByLabelText('使っている鍵')
    expect(screen.getAllByText(`営業の HubSpot（末尾 ${SECRET.slice(-4)}）`).some((e) => e.tagName !== 'OPTION')).toBe(true)
    await userEvent.click(within(inUse).getByRole('button', { name: '鍵の中身を入れ替える' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('新しいキー')).toHaveAttribute('type', 'password')
    await userEvent.type(within(dialog).getByLabelText('新しいキー'), 'pat-fake-NOT-REAL-replaced-1111')
    await userEvent.click(within(dialog).getByRole('button', { name: '差し替える' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT' && c.url.endsWith('/broker/keys/k1/secret'))?.body).toEqual({ secret: 'pat-fake-NOT-REAL-replaced-1111' }))
    await userEvent.click(within(await screen.findByLabelText('使っている鍵')).getByRole('button', { name: '鍵を止める' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'disabled' }))
    expect(await screen.findByRole('button', { name: '鍵を再開する' })).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('pat-fake-NOT-REAL-replaced-1111')
  })
})

describe('動くまでの準備 (管理画面の整理 段4, the approved mock)', () => {
  it('a business: n / m, the one next step with its place, the rest folded; the stopped line said once, inside', async () => {
    // HubSpot is installed with its key chosen but off, nobody named to read it (a relay connector): 読める人 is next.
    stubApi(ownerCapabilities, {}, false, [item, salesItem])
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    const setup = await screen.findByRole('region', { name: '動くまでの準備' })
    await waitFor(() => expect(setup.querySelector('[data-next-step]')?.getAttribute('data-next-step')).toBe('connector-readers'))
    expect(within(setup).getByRole('link', { name: /つなぎ先で決める/ })).toHaveAttribute('href', `/companies/${COMPANY_ID}/integrations/hubspot?tab=readers`)
    expect(within(setup).getByLabelText(/^\d+ \/ \d+ 済み$/)).toBeInTheDocument()
    expect(within(setup).getByText('済みの準備')).toBeInTheDocument()
    expect(setup.querySelector('[data-setup-row="connector-on"]')?.getAttribute('data-state')).toBe('waiting')
    expect(screen.getByRole('region', { name: 'いまの動き' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '使うつなぎ先' })).toBeInTheDocument()
  })

  it('a fact that could not be read is never taken as 「not set」: the card says so and offers to read again', async () => {
    stubApi(ownerCapabilities, { [`GET ${base}/broker`]: { status: 500, body: { error: 'x' } } }, false, [item, salesItem])
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    expect(await screen.findByRole('button', { name: /再読み込み/ })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '動くまでの準備' })).toBeNull()
  })

  it('a connector: 使えるまでの準備, and 鍵と接続 carries the count of what is left there', async () => {
    const noKey: PluginListItem = { ...item, install: { ...item.install!, keyId: null } }
    stubApi(ownerCapabilities, { [`GET ${base}/plugins/hubspot`]: { body: ok({ ...detail, plugin: noKey }) } }, false, [noKey, salesItem])
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    const setup = await screen.findByRole('region', { name: '使えるまでの準備' })
    await waitFor(() => expect(setup.querySelector('[data-next-step]')?.getAttribute('data-next-step')).toBe('connector-key'))
    expect(within(screen.getByRole('navigation', { name: 'タブ' })).getByRole('link', { name: '鍵と接続 1' })).toBeInTheDocument()
  })

  it('the lists say each one\'s 準備 n / m, and ホーム names the businesses with setup left', async () => {
    stubApi(ownerCapabilities, {}, false, [item, salesItem])
    const list = renderInCompany(<BusinessListPage />)
    const row = (await screen.findByRole('link', { name: '法人営業 を開く' })).closest('tr')!
    await waitFor(() => expect(within(row).getByLabelText(/^準備 \d+ \/ \d+ 済み$/)).toBeInTheDocument())
    list.unmount()
    renderInCompany(<BusinessesLeftCard />)
    const card = await screen.findByRole('region', { name: '準備が残っている業務' })
    expect(within(card).getByText('次にやること：つなぎ先「HubSpot」をオンにする')).toBeInTheDocument()
    expect(within(card).getByRole('link', { name: '法人営業 を開く' })).toHaveAttribute('href', `/companies/${COMPANY_ID}/business/corporate-sales`)
  })
})

describe('「Skill」 › 業務の手順 (管理画面の整理 段5)', () => {
  it('lists each business in use with its steps\' way, read only; 「変える」 leads to the step on the business\'s page', async () => {
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/plugins/corporate-sales/step-skills`]: { body: ok({ steps: [
        { step: 'proposal', label: '提案書を用意する', overridable: true, skill: 'sales-proposal-v1' },
        { step: 'thanks', label: 'お礼のメールを用意する', overridable: false, skill: null },
      ] }) },
      [`GET ${base}/skill-editors`]: { body: ok({ everyone: false, company: [], departments: [] }) },
    }, false, [item, salesItem])
    renderInCompany(<SkillShelfPage />)
    const group = await screen.findByRole('group', { name: '法人営業' })
    expect(await within(group).findByText('会社の Skill「sales-proposal-v1」')).toBeInTheDocument()
    expect(within(group).getByText('業務の手順書（置き換えられません）')).toBeInTheDocument()
    expect(within(group).getByRole('link', { name: '提案書を用意するのやり方を変える' })).toHaveAttribute('href', `/companies/${COMPANY_ID}/business/corporate-sales?tab=steps`)
    expect(within(group).queryByRole('link', { name: /お礼のメール/ })).toBeNull()
    expect(screen.queryByRole('group', { name: 'HubSpot' })).toBeNull()
    expect(calls.some((c) => c.url.endsWith('/plugins/hubspot/step-skills'))).toBe(false)
    expect(calls.some((c) => c.method !== 'GET')).toBe(false)
  })
})

describe('役割 of a business (plan C3)', () => {
  const roles = (userIds: string[]) => ok({
    pluginId: 'corporate-sales', label: '法人営業',
    roles: [{ name: 'sales_manager', label: '営業の責任者', description: '金額の承認をする人', userIds }],
    overrides: [], history: [],
  })
  it('lists each role by its label, says plainly when nobody holds it, and saves exactly the chosen members', async () => {
    const saves: Call[] = []
    stubApi(ownerCapabilities, {
      [`GET ${base}/plugins/corporate-sales/roles`]: { body: roles([]) },
      [`PUT ${base}/plugins/corporate-sales/roles/sales_manager`]: (call) => {
        saves.push(call)
        return { body: roles((call.body as { userIds: string[] }).userIds) }
      },
    }, false, [salesItem])
    nav.search = 'tab=roles'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    const section = await screen.findByRole('region', { name: '役割' })
    const role = within(section).getByRole('group', { name: '営業の責任者' })
    expect(within(role).getByText('まだ誰も選ばれていません。')).toBeInTheDocument()
    await userEvent.click(within(role).getByRole('checkbox', { name: '田中 太郎' }))
    await userEvent.click(within(role).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0].body).toEqual({ userIds: ['u_member'] })
    for (const word of ['プラグイン', 'オントロジー', '型']) expect(section.textContent).not.toContain(word)
  })
})

describe('つなぎ先 and the business using it, each on its own (owner decision 2026-11-01)', () => {
  it('a connector shows its key, readers and switch, no mapping or import, and names no business', async () => {
    const calls = stubApi(ownerCapabilities)
    nav.search = 'tab=key'
    renderInCompany(<ConnectorDetailPage pluginId="hubspot" />)
    expect(await screen.findByRole('combobox', { name: '鍵' })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'このつなぎ先を使う' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '取り込む' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'HubSpot に聞いて確かめる' })).toBeNull()
    expect(screen.getByText(/このつなぎ先を使うすべての業務の取り込みと書き戻しが、次の1回から止まります/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/先に「法人営業」/)
    expect(calls.some((c) => c.url.includes('/mapping'))).toBe(false)
  })

  it('a business says whether it is connected; while the connector is stopped it says so plainly and its records stay', async () => {
    const stopped: PluginListItem = { ...salesItem, install: { ...salesItem.install!, problem: 'connector-stopped' } }
    stubApi(ownerCapabilities, {
      [`GET ${base}/plugins/corporate-sales`]: { body: ok({ ...salesDetail, plugin: stopped }) },
    }, false, [stopped])
    nav.search = 'tab=mapping'
    const mapping = renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    // Its records stay; the import waits while the connector is stopped.
    expect(await screen.findByRole('button', { name: '取り込む' })).toBeDisabled()
    mapping.unmount()
    nav.search = 'tab=overview'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    expect(await screen.findByText('HubSpot との行き来は止まっています：つなぎ先がオフか、止まっています。記録はそのまま使えます。')).toBeInTheDocument()
    expect(screen.getByText('使っています')).toBeInTheDocument()
    expect(screen.getByText('案件や顧客などの記録を扱う業務です（外のサービスとは「HubSpot」でつなぎます）')).toBeInTheDocument()
    // No key or readers of its own: those are the connector's.
    expect(screen.queryByRole('combobox', { name: '鍵' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'HubSpot を読める人' })).toBeNull()
    const text = document.body.textContent ?? ''
    for (const word of ['プラグイン', 'オントロジー', '型']) expect(text).not.toContain(word)
  })

  it('a business not yet used says its records come at once and what the exchange with HubSpot needs', async () => {
    const fresh: PluginListItem = { ...salesItem, install: null }
    stubApi(ownerCapabilities, {
      [`GET ${base}/plugins/corporate-sales`]: { body: ok({ ...salesDetail, plugin: fresh, mapping: null }) },
    }, false, [fresh])
    nav.search = 'tab=overview'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    expect(await screen.findByText(/使い始めると、すぐに案件や顧客などの記録が使えます。HubSpot との行き来（取り込みと書き戻し）には、「HubSpot」（0\.3\.0 以上）も使い始めて、オンにしてください/)).toBeInTheDocument()
  })

  it("saving the mapping before the connector is there: the server's sentence names what is needed", async () => {
    const sentence = '先に「HubSpot」（0.3.0 以上）を入れてください（読み替え表は「HubSpot」の項目と照らし合わせます）'
    stubApi(ownerCapabilities, {
      [`PUT ${base}/plugins/corporate-sales/mapping`]: { status: 409, body: { error: sentence, code: 'CONNECTOR_REQUIRED', plugin: 'hubspot', minVersion: '0.3.0' } },
    }, false, [salesItem])
    const error = vi.spyOn(toast, 'error')
    nav.search = 'tab=mapping'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'amount の書き戻し' }), 'read')
    await userEvent.click(screen.getByRole('button', { name: '保存（新しい版にする）' }))
    await waitFor(() => expect(error).toHaveBeenCalledWith('保存できませんでした', { description: sentence }))
  })

  it('another HubSpot account found by the import: a new connection is started on the connector', async () => {
    const calls = stubApi(ownerCapabilities, {
      [`POST ${base}/plugins/corporate-sales/import`]: { status: 409, body: { error: 'x', code: 'ACCOUNT_CHANGED' } },
      [`POST ${base}/plugins/hubspot/connection/renew`]: { body: ok({ connectionId: 'c3' }) },
    }, false, [salesItem])
    nav.search = 'tab=mapping'
    renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    await userEvent.click(await screen.findByRole('button', { name: '取り込む' }))
    await userEvent.click(await screen.findByRole('button', { name: '新しいつなぎ先として始める' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '新しく始める' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/plugins/hubspot/connection/renew'))).toBe(true))
    expect(calls.some((c) => c.url.endsWith('/plugins/corporate-sales/connection/renew'))).toBe(false)
  })

  it('a business inside ACB only shows its version and switch: no key, readers, mapping or import', async () => {
    const acbOnly: PluginListItem = { ...salesItem, id: 'minutes-pack', versions: [{ ...salesPkg, id: 'minutes-pack', label: '会議の記録', connector: null }], install: { ...salesItem.install!, mappingVersion: 0 } }
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/plugins/minutes-pack`]: { body: ok({ ...salesDetail, plugin: acbOnly, mapping: null, mappingVersions: [], policies: [], labels: {} }) },
    }, false, [acbOnly])
    nav.search = 'tab=settings'
    renderInCompany(<BusinessDetailPage pluginId="minutes-pack" />)
    expect(await screen.findByText('案件や顧客などの記録を扱う業務です（外のサービスにはつなぎません）')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '版' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '鍵' })).toBeNull()
    expect(screen.queryByRole('button', { name: '取り込む' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'HubSpot に聞いて確かめる' })).toBeNull()
    expect(calls.some((c) => c.url.includes('/read-scope') || c.url.includes('/mapping'))).toBe(false)
  })
})

describe('a business names its own outside service, and shows a mapping and an import only when it has records', () => {
  /** The business's page once loaded (its tabs drawn). */
  const pageOf = async () => { await screen.findByRole('navigation', { name: 'タブ' }); return document.body }
  const tabNames = () => within(screen.getByRole('navigation', { name: 'タブ' })).getAllByRole('link').map((a) => a.textContent)
  const careDetail = (plugin: PluginListItem): PluginDetail => ({ ...salesDetail, plugin, mapping: null, mappingVersions: [], policies: [], labels: {} })
  const carePkg = {
    ...salesPkg, id: 'sample-portal-care', label: '見本のお問い合わせ', version: '0.1.0', types: ['inquiry'],
    connector: { id: 'sample-portal', minVersion: '1.0.0', label: '見本のポータル', records: false },
  }

  it('the service refuses the key: said on the business and on the connector, never 「動いています」; a stop said first is not replaced by it', async () => {
    const business: PluginListItem = { ...salesItem, install: { ...salesItem.install!, keyRefused: true } }
    const connector = (problem: null | 'off'): PluginListItem => ({ ...item, install: { ...item.install!, enabled: problem === null, problem, keyRefused: true } })
    stubApi(ownerCapabilities, { [`GET ${base}/plugins/corporate-sales`]: { body: ok({ ...salesDetail, plugin: business }) } }, false, [business])
    nav.search = 'tab=overview'
    const page = renderInCompany(<BusinessDetailPage pluginId="corporate-sales" />)
    expect(await screen.findByText('HubSpot の鍵が断られました。続くようなら、「つなぎ先」で新しい鍵にしてください。記録はそのまま使えます。')).toBeInTheDocument()
    expect(screen.queryByText('HubSpot とつながっています。')).toBeNull()
    page.unmount()
    const badge = render(<StatusBadge item={connector(null)} />)
    expect(badge.container).toHaveTextContent('鍵が断られました')
    expect(badge.container).not.toHaveTextContent('動いています')
    badge.rerender(<StatusBadge item={connector('off')} />)
    expect(badge.container).not.toHaveTextContent('鍵が断られました')
  })

  it('a business that only reads through calls (sample-portal-care): no mapping, no import, no HubSpot', async () => {
    const care: PluginListItem = { id: 'sample-portal-care', versions: [carePkg], install: { ...salesItem.install!, version: '0.1.0', mappingVersion: 0 } }
    const calls = stubApi(ownerCapabilities, { [`GET ${base}/plugins/sample-portal-care`]: { body: ok(careDetail(care)) } }, false, [care])
    nav.search = 'tab=overview'
    const overview = renderInCompany(<BusinessDetailPage pluginId="sample-portal-care" />)
    const page = await pageOf()
    expect(within(page).getByText('外のサービス「見本のポータル」を使う業務です')).toBeInTheDocument()
    expect(await within(page).findByText('見本のポータル とつながっています。')).toBeInTheDocument()
    expect(tabNames()).not.toContain('読み替え表')
    expect(within(page).queryByRole('button', { name: '取り込む' })).toBeNull()
    for (const word of ['HubSpot', '取り込み', '書き戻し', '案件や顧客', 'プラグイン', 'オントロジー', '型']) expect(page.textContent).not.toContain(word)
    overview.unmount()
    // Turning it off (「設定」's 危険な操作) says it reads, in the line and in the confirmation.
    nav.search = 'tab=settings'
    renderInCompany(<BusinessDetailPage pluginId="sample-portal-care" />)
    expect(await screen.findByText('オフにすると、この業務が 見本のポータル を読むことも、次の1回から止まります。記録は消えません')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '止める（オフにする）' }))
    expect(await screen.findByText('この業務が 見本のポータル を読むことが、次の1回から止まります。記録はそのまま残ります。')).toBeInTheDocument()
    expect(calls.some((c) => c.url.includes('/mapping') || c.url.includes('/import'))).toBe(false)
  })

  it('a business not yet used that only reads: what reading needs, no records or exchange promised', async () => {
    const fresh: PluginListItem = { id: 'sample-portal-care', versions: [carePkg], install: null }
    stubApi(ownerCapabilities, { [`GET ${base}/plugins/sample-portal-care`]: { body: ok(careDetail(fresh)) } }, false, [fresh])
    nav.search = 'tab=overview'
    renderInCompany(<BusinessDetailPage pluginId="sample-portal-care" />)
    const page = await pageOf()
    expect((await within(page).findAllByText('見本のポータル を読むには、「見本のポータル」（1.0.0 以上）も使い始めて、オンにしてください。')).length).toBeGreaterThan(0)
    expect(within(page).getByRole('button', { name: '使い始める' })).toBeInTheDocument()
    expect(page.textContent).not.toContain('取り込み')
  })

  it('its own description, when it declares one, is the line under its name', async () => {
    const described = { ...carePkg, description: '受講生からの相談に答えます' }
    const care: PluginListItem = { id: 'sample-portal-care', versions: [described], install: { ...salesItem.install!, version: '0.1.0', mappingVersion: 0 } }
    stubApi(ownerCapabilities, { [`GET ${base}/plugins/sample-portal-care`]: { body: ok(careDetail(care)) } }, false, [care])
    renderInCompany(<BusinessDetailPage pluginId="sample-portal-care" />)
    expect(within(await pageOf()).getByText('受講生からの相談に答えます')).toBeInTheDocument()
  })

  it('a business with a mapping on another service (sample-crm-sales): its mapping and import, named by its connector', async () => {
    const crmPkg = { ...salesPkg, id: 'sample-crm-sales', label: '見本の営業', connector: { id: 'sample-crm', minVersion: '0.1.0', label: '見本の CRM', records: true } }
    const crm: PluginListItem = { ...salesItem, id: 'sample-crm-sales', versions: [crmPkg] }
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/plugins/sample-crm-sales`]: { body: ok({ ...salesDetail, plugin: crm }) },
      [`POST ${base}/plugins/sample-crm-sales/mapping/check`]: { body: ok({ reachable: false, reason: 'key-rejected', checkedAt: '2026-10-31T00:00:00.000Z', objects: {} }) },
    }, false, [crm])
    nav.search = 'tab=mapping'
    const mapping = renderInCompany(<BusinessDetailPage pluginId="sample-crm-sales" />)
    const page = await pageOf()
    expect(within(page).getByText('案件や顧客などの記録を扱う業務です（外のサービスとは「見本の CRM」でつなぎます）')).toBeInTheDocument()
    expect(await within(page).findByRole('columnheader', { name: '見本の CRM の項目' })).toBeInTheDocument()
    expect(within(page).getByRole('textbox', { name: 'next_step の 見本の CRM の項目' })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: '取り込む' })).toBeInTheDocument()
    await userEvent.click(within(page).getByRole('button', { name: '見本の CRM に聞いて確かめる' }))
    expect(await within(page).findByText(/見本の CRM に聞けませんでした：/)).toBeInTheDocument()
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/plugins/sample-crm-sales/mapping/check'))).toBe(true))
    expect(page.textContent).not.toContain('HubSpot')
    mapping.unmount()
    nav.search = 'tab=settings'
    renderInCompany(<BusinessDetailPage pluginId="sample-crm-sales" />)
    expect(await screen.findByText('オフにすると、この業務の 見本の CRM との取り込みと書き戻しも、次の1回から止まります。記録は消えません')).toBeInTheDocument()
  })
})

describe('つなぎ先 → Google', () => {
  it('says meetings are recorded for their attendees and private events are skipped; no minutes folder or "which meetings" to choose', async () => {
    stubApi(ownerCapabilities, {
      [`GET ${base}/google`]: { body: ok(googleView({ practice: true })) },
      [`GET ${base}/google/minutes-folder`]: { body: ok({ folder: '営業部', choices: ['営業部'], meetings: 'external', bundleQuestionDays: 7 }) },
    })
    renderInCompany(<IntegrationsPage />)
    const note = await screen.findByTestId('minutes-attendees-note')
    expect(note).toHaveTextContent('出た人だけが見られる')
    expect(note).toHaveTextContent('「非公開」にした予定は記録しません')
    await screen.findByLabelText('どの案件・プロジェクトの会議かを聞く期間')
    expect(screen.queryByLabelText('議事録の置き場所')).toBeNull()
    expect(screen.queryByLabelText('読む会議')).toBeNull()
  })

  it('shows the address to register, sends the secret once (never shown), keeps it when left empty, stops a member, and uses no jargon', async () => {
    const saves: Call[] = []
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/google`]: { body: ok(googleView({ practice: true })) },
      [`PUT ${base}/google/client`]: (call) => { saves.push(call); return { body: ok(googleView({ practice: true })) } },
      [`DELETE ${base}/google/grants/u_member`]: { body: ok(googleView({ practice: true, grants: [{ ...googleGrant, status: 'stopped' }] })) },
    })
    renderInCompany(<IntegrationsPage />)
    expect(await screen.findByTestId('google-redirect-uri')).toHaveTextContent('https://acb.example.com/api/oauth/google/callback')
    expect(screen.getByText(/練習用の Google につながっています/)).toBeInTheDocument()
    expect(screen.getByTestId('google-grant-u_member')).toHaveTextContent('予定と議事録を読む')

    // A typed secret is sent once, in the PUT, and the field is emptied.
    const secret = screen.getByLabelText('クライアント シークレット')
    expect(secret).toHaveAttribute('type', 'password')
    expect(secret).toHaveAttribute('placeholder', expect.stringContaining(`末尾 ${GOOGLE_SECRET.slice(-4)}`))
    await userEvent.type(secret, GOOGLE_SECRET)
    await userEvent.click(screen.getByRole('button', { name: 'Google の設定を保存' }))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0].body).toEqual({ clientId: '123-abc.apps.googleusercontent.com', domain: 'example.com', clientSecret: GOOGLE_SECRET })
    await waitFor(() => expect(secret).toHaveValue(''))
    expect(document.body.innerHTML).not.toContain(GOOGLE_SECRET)
    // Changing only the domain never sends a secret.
    const domain = screen.getByLabelText('社内のドメイン')
    await userEvent.clear(domain)
    await userEvent.type(domain, 'example.co.jp')
    await userEvent.click(screen.getByRole('button', { name: 'Google の設定を保存' }))
    await waitFor(() => expect(saves).toHaveLength(2))
    expect(saves[1].body).toEqual({ clientId: '123-abc.apps.googleusercontent.com', domain: 'example.co.jp' })

    // 「止める」 asks first, then stops that member only.
    const row = screen.getByTestId('google-grant-u_member')
    await userEvent.click(within(row).getByRole('button', { name: '止める' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '止める' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === `${base}/google/grants/u_member`)).toBe(true))
    expect(await screen.findByText('止めました')).toBeInTheDocument()

    const text = document.body.textContent ?? ''
    for (const word of ['OAuth', 'スコープ', 'トークン', 'プラグイン', 'オントロジー']) expect(text).not.toContain(word)
  })
  it('会社で使うもの: one switch per feature, sent as { feature, on }', async () => {
    const saves: Call[] = []
    stubApi(ownerCapabilities, {
      [`GET ${base}/google`]: { body: ok(googleView()) },
      [`PUT ${base}/google/features`]: (call) => { saves.push(call); return { body: ok(googleView({ featuresOff: ['inbox'], companyFeatures: ['minutes', 'mail'] })) } },
    })
    renderInCompany(<IntegrationsPage />)
    const list = await screen.findByTestId('google-company-features')
    expect(list).toHaveTextContent('オン（下の「ファイル選び」を設定すると使えます）')
    const inbox = within(list).getByText('受信を読む').closest('li')!
    await userEvent.click(within(inbox).getByRole('button', { name: 'オフにする' }))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0].body).toEqual({ feature: 'inbox', on: false })
    expect(await within(inbox).findByRole('button', { name: 'オンにする' })).toBeInTheDocument()
  })
  it('Drive の ファイル選び: shows the origin to allow (Google sees only the origin), sends the API key once (password field), keeps it when left empty', async () => {
    const saves: Call[] = []
    const registered = googleView({ picker: { configured: true, appId: '123456789012', apiKeyLast4: 'wxyz', pageUrl: 'https://acb.example.com/api/google-picker' } })
    stubApi(ownerCapabilities, {
      [`GET ${base}/google`]: { body: ok(googleView()) },
      [`PUT ${base}/google/picker`]: (call) => { saves.push(call); return { body: ok(registered) } },
    })
    renderInCompany(<IntegrationsPage />)
    expect(await screen.findByTestId('google-picker-referrer')).toHaveTextContent(/^https:\/\/acb\.example\.com\/\*$/)
    expect(screen.getByRole('button', { name: 'ウェブサイトの制限に足す値をコピー' })).toBeInTheDocument()
    const key = screen.getByLabelText('API キー')
    expect(key).toHaveAttribute('type', 'password')
    const KEY = 'AIzaFAKE-NOT-REAL-picker-key-0000wxyz'
    await userEvent.type(key, KEY)
    await userEvent.type(screen.getByLabelText('プロジェクト番号'), '123456789012')
    await userEvent.click(screen.getByRole('button', { name: 'ファイル選びの設定を保存' }))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0].body).toEqual({ appId: '123456789012', apiKey: KEY })
    await waitFor(() => expect(key).toHaveValue(''))
    expect(document.body.innerHTML).not.toContain(KEY)
    expect(key).toHaveAttribute('placeholder', expect.stringContaining('末尾 wxyz'))
    await userEvent.click(screen.getByRole('button', { name: 'ファイル選びの設定を保存' }))
    await waitFor(() => expect(saves).toHaveLength(2))
    expect(saves[1].body).toEqual({ appId: '123456789012' })
  })
})

describe('つなぎ先 → Slack', () => {
  it('shows the two addresses and the rotation rule, sends secrets and the bot key once, keeps them when left empty, stops a member', async () => {
    const saves: Call[] = []
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/slack`]: { body: ok(slackView({ practice: true })) },
      [`PUT ${base}/slack/app`]: (call) => { saves.push(call); return { body: ok(slackView({ practice: true })) } },
      [`DELETE ${base}/slack/grants/u_member`]: { body: ok(slackView({ practice: true, grants: [{ ...slackGrant, status: 'stopped' }] })) },
    })
    renderInCompany(<IntegrationsPage />)
    expect(await screen.findByTestId('slack-redirect-uri')).toHaveTextContent('https://acb.example.com/api/oauth/slack/callback')
    expect(screen.getByTestId('slack-events-url')).toHaveTextContent('https://acb.example.com/api/slack/events/c1')
    expect(screen.getByTestId('slack-rotation-note')).toHaveTextContent('オフのまま')
    expect(screen.getByText(/練習用の Slack につながっています/)).toBeInTheDocument()
    // The member's own switch shows.
    expect(screen.getByTestId('slack-grant-u_member')).toHaveTextContent('大事な知らせを DM で受け取る（本人がオフ）')

    const secret = screen.getByLabelText('Slack のクライアント シークレット')
    const bot = screen.getByLabelText(/ボットの鍵/)
    expect(secret).toHaveAttribute('type', 'password')
    expect(bot).toHaveAttribute('type', 'password')
    await userEvent.type(secret, SLACK_SECRET)
    await userEvent.type(bot, SLACK_BOT)
    await userEvent.click(screen.getByRole('button', { name: 'Slack の設定を保存' }))
    await waitFor(() => expect(saves).toHaveLength(1))
    expect(saves[0].body).toEqual({ teamId: 'T0DIV', clientId: '1111.2222', clientSecret: SLACK_SECRET, botToken: SLACK_BOT })
    await waitFor(() => expect(secret).toHaveValue(''))
    expect(bot).toHaveValue('')
    expect(document.body.innerHTML).not.toContain(SLACK_SECRET)
    expect(document.body.innerHTML).not.toContain(SLACK_BOT)
    // Saving again without typing sends no secret.
    await userEvent.click(screen.getByRole('button', { name: 'Slack の設定を保存' }))
    await waitFor(() => expect(saves).toHaveLength(2))
    expect(saves[1].body).toEqual({ teamId: 'T0DIV', clientId: '1111.2222' })

    const row = screen.getByTestId('slack-grant-u_member')
    await userEvent.click(within(row).getByRole('button', { name: '止める' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '止める' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === `${base}/slack/grants/u_member`)).toBe(true))
  })
})

describe('つなぎ先 → つないでいるサービス', () => {
  it('shows Google with what it does and its state, switches it with its own switch, and uses no jargon', async () => {
    const calls = stubApi(ownerCapabilities, {
      [`PUT ${base}/connectors/google/enabled`]: { body: ok(coreView({ enabled: false })) },
      [`GET ${base}/google`]: { body: ok(googleView({ grants: [{ ...googleGrant, features: ['minutes', 'inbox'], featuresOff: ['inbox'] }] })) },
    })
    renderInCompany(<IntegrationsPage />)
    const row = await screen.findByTestId('connected-service-google')
    expect(row).toHaveTextContent('Google Workspace')
    expect(row).toHaveTextContent('動いています')
    expect(row).toHaveTextContent('予定を読む・メールを読む・送る・Drive で選んだものを読む・置く')
    expect(screen.getByTestId('connected-role-calendar')).toHaveTextContent('Google Workspace')
    expect(screen.getByTestId('connected-role-chat')).toHaveTextContent('つないでいるサービスがありません')
    // The admin sees which member turned 受信を読む off themselves.
    expect(await screen.findByTestId('google-grant-u_member')).toHaveTextContent('受信を読む（本人がオフ）')

    await userEvent.click(within(row).getByRole('button', { name: 'Google Workspace をオフにする' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url === `${base}/connectors/google/enabled`)).toBe(true))
    expect(calls.find((c) => c.method === 'PUT' && c.url === `${base}/connectors/google/enabled`)!.body).toEqual({ enabled: false })
    expect(await within(screen.getByTestId('connected-service-google')).findByText('オフ')).toBeInTheDocument()
    expect(screen.getByTestId('connected-role-calendar')).toHaveTextContent('つないでいるサービスがありません')

    const text = screen.getByTestId('connected-services').textContent ?? ''
    for (const word of ['OAuth', 'スコープ', 'トークン', 'プラグイン', '役目', 'ロール', 'connector']) expect(text).not.toContain(word)
  })

  it('only when two services could do the same job, the admin is asked which one; the choice is sent by id', async () => {
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/connectors`]: { body: ok(coreView({ candidates: ['google', 'microsoft365'] })) },
      [`PUT ${base}/connector-roles/calendar`]: { body: ok(coreView({ candidates: ['google', 'microsoft365'], choice: 'google' })) },
    })
    renderInCompany(<IntegrationsPage />)
    const select = await screen.findByLabelText('予定を読むに使うサービス')
    expect(select).toHaveValue('')
    expect(screen.queryByLabelText('チャットの連絡を受け取る・返すに使うサービス')).toBeNull()
    await userEvent.selectOptions(select, 'google')
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url === `${base}/connector-roles/calendar`)).toBe(true))
    expect(calls.find((c) => c.url === `${base}/connector-roles/calendar`)!.body).toEqual({ connectorId: 'google' })
  })
})
