// 「API キー」 (the key broker's admin page): who sees it, that a key's value is
// sent once and never shown, that editing never sends a value, that a
// destination which is not an exact host cannot be saved, that the two dials
// (which departments' work, which people) reach the request as chosen, that
// a generic service (K9) is saved only with https to one exact host and a
// safe header, its keys going only there, that one switch per built-in service
// allows own keys without typing a host, that the page says how a saved key's
// check went (and that a refused key was not saved) without ever showing it, a
// generic service's check path is a plain path, which company key a service
// uses when several exist (「このサービスは、この鍵を使う」), and what the page
// says when the server has no key-encryption key.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { describe, expect, it, vi } from 'vitest'

import ApiKeysPage from '@/app/companies/[id]/advanced/ai-safety/keys/page'
import { ADVANCED_ITEM } from '@/components/app/app-shell'
import type { BrokerKeySummary, BrokerView, Capabilities } from '@/lib/api'
import { base, companyRoutes, renderInCompany } from './company-harness'
import { managerCapabilities, ok, ownerCapabilities } from './fixtures'
import type { Call } from './mock-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => `/companies/co_123/api-keys`,
  useSearchParams: () => new URLSearchParams(),
}))

const FAKE = 'fake-test-key-NOT-REAL-admin-0123456789'

const services: BrokerView['services'] = [
  { service: 'gemini', label: 'Google Gemini', builtin: true, category: 'tool', rule: 'company-only', ownKeyHosts: [], defaultHosts: ['generativelanguage.googleapis.com'], companyKeys: 0, userKeys: 0, updatedAt: null, relay: null, readOnly: false, defaultKeyId: null, practice: false },
  { service: 'openai', label: 'OpenAI', builtin: true, category: 'tool', rule: 'company-only', ownKeyHosts: [], defaultHosts: ['api.openai.com'], companyKeys: 0, userKeys: 0, updatedAt: null, relay: null, readOnly: false, defaultKeyId: null, practice: false },
  { service: 'hubspot', label: 'HubSpot', builtin: true, category: 'system', rule: 'company-only', ownKeyHosts: [], defaultHosts: ['api.hubapi.com'], companyKeys: 0, userKeys: 0, updatedAt: null, relay: null, readOnly: false, defaultKeyId: null, practice: false },
]

const view: BrokerView = {
  status: { enabled: true, reason: null },
  settings: { memberKeysAllowed: true, internalHosts: [], updatedAt: null, updatedBy: null },
  services,
  keys: [],
  departments: [{ id: 'd_sales', name: '営業部', folder: '営業部' }, { id: 'd_dev', name: '開発部', folder: 'development' }],
  history: [],
}

const stored: BrokerKeySummary = {
  id: 'k1', scope: 'company', ownerUserId: null, ownerName: null, service: 'gemini', displayName: '営業用 Gemini', last4: FAKE.slice(-4),
  destinations: { hosts: ['generativelanguage.googleapis.com'], pathPrefixes: [], models: [] },
  audience: { allDepartments: false, departmentIds: ['d_sales'], everyone: false, addUserIds: ['u_owner'], removeUserIds: [] },
  caps: { requestsPerDay: null, tokensPerDay: null, requestsPerMemberPerDay: null, tokensPerMemberPerDay: null },
  allowPrivateContent: false, status: 'active', createdAt: '2026-10-30T00:00:00.000Z', createdBy: 'u_owner',
  updatedAt: '2026-10-30T00:00:00.000Z', updatedBy: 'u_owner', secretUpdatedAt: '2026-10-30T00:00:00.000Z',
  usableBy: [{ userId: 'u_owner', name: '佐藤 花子', email: 'sato@example.com', via: 'person' }],
  usageToday: { requests: 3, tokens: 1200 },
}

type Reply = { status?: number; body: unknown }
function stubApi(caps: Capabilities, extra: Record<string, Reply | ((call: Call) => Reply)> = {}) {
  const routes = { ...companyRoutes(caps), [`GET ${base}/broker`]: { body: ok(view) }, ...extra } as Record<string, Reply | ((call: Call) => Reply)>
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = decodeURIComponent(String(input))
    const method = init?.method ?? 'GET'
    const call: Call = { method, url, headers: {}, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
    calls.push(call)
    const route = routes[`${method} ${url}`]
    const reply = !route ? { status: 404, body: { error: `no fixture for ${method} ${url}` } } : typeof route === 'function' ? route(call) : route
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return calls
}

describe('API キー', () => {
  it('is in the menu for owners and admins only, and a member never loads the keys', async () => {
    // In the menu only through 「詳しい設定」 (owners and admins).
    expect(ADVANCED_ITEM.visible?.({ isAdmin: false, isManager: true, canViewAgentEvents: true })).toBe(false)
    expect(ADVANCED_ITEM.visible?.({ isAdmin: true, isManager: false, canViewAgentEvents: false })).toBe(true)
    const calls = stubApi(managerCapabilities)
    renderInCompany(<ApiKeysPage />)
    expect(await screen.findByText('このページはオーナーと管理者だけが使えます')).toBeInTheDocument()
    expect(calls.some((c) => c.url.includes('/broker'))).toBe(false)
  })

  it('a key a connector uses says so and leads to that connector (by the install\'s key id); a key no connector uses says nothing', async () => {
    const hub: BrokerKeySummary = { ...stored, id: 'k_hub', service: 'hubspot', displayName: '営業の HubSpot', destinations: { hosts: ['api.hubapi.com'], pathPrefixes: [], models: [] } }
    const install = { version: '0.3.0', enabled: true, keyId: 'k_hub', mappingVersion: 0, connectionId: 'c1', accountId: null, managedSince: null, updatedAt: '2026-10-31T00:00:00.000Z', updatedBy: 'u_owner', problem: null }
    const connector = { id: 'hubspot', label: '顧客管理', version: '0.3.0', kind: 'official', role: 'connector', description: null, service: 'hubspot', host: 'api.hubapi.com', scopes: [], operationScopes: {}, types: [], operations: [], fingerprint: 'f', stopped: false, connector: null }
    stubApi(ownerCapabilities, {
      [`GET ${base}/broker`]: { body: ok({ ...view, keys: [stored, hub] }) },
      [`GET ${base}/plugins`]: { body: ok({ plugins: [{ id: 'hubspot', versions: [connector], install }] }) },
    })
    renderInCompany(<ApiKeysPage />)
    const row = await screen.findByRole('listitem', { name: '営業の HubSpot' })
    expect(await within(row).findByText(/つなぎ先「顧客管理」で使っています/)).toBeInTheDocument()
    expect(within(row).getByRole('link', { name: '開く' })).toHaveAttribute('href', '/companies/co_123/integrations/hubspot')
    expect(within(screen.getByRole('listitem', { name: '営業用 Gemini' })).queryByText(/で使っています/)).toBeNull()
  })

  it('a key is sent once, in a password field, and the page shows only its last 4 afterwards', async () => {
    const calls = stubApi(ownerCapabilities, {
      [`POST ${base}/broker/keys`]: () => ({ body: ok({ ...view, keys: [stored] }) }),
    })
    renderInCompany(<ApiKeysPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'API キーを登録' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('名前'), '営業用 Gemini')
    const secret = within(dialog).getByLabelText('キー')
    expect(secret).toHaveAttribute('type', 'password')
    await userEvent.type(secret, FAKE)
    await userEvent.click(within(dialog).getByRole('radio', { name: '選んだ部署だけ' }))
    // No department chosen yet: nothing to save.
    expect(within(dialog).getByRole('button', { name: '登録' })).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('checkbox', { name: '営業部' }))
    await userEvent.click(within(dialog).getByRole('radio', { name: '指定した人だけ' }))
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: '田中 太郎の扱い' }), 'add')
    await userEvent.click(within(dialog).getByRole('button', { name: '登録' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({
      service: 'gemini',
      displayName: '営業用 Gemini',
      secret: FAKE,
      destinations: { hosts: ['generativelanguage.googleapis.com'], pathPrefixes: [], models: [] },
      audience: { allDepartments: false, departmentIds: ['d_sales'], everyone: false, addUserIds: ['u_member'], removeUserIds: [] },
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByText(`…${FAKE.slice(-4)}`)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(FAKE)
    expect(document.body.innerHTML).not.toContain(FAKE)
  })

  it('editing a key\'s settings never sends a value', async () => {
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/broker`]: { body: ok({ ...view, keys: [stored] }) },
      [`PATCH ${base}/broker/keys/k1`]: () => ({ body: ok({ ...view, keys: [stored] }) }),
    })
    renderInCompany(<ApiKeysPage />)
    await userEvent.click(await screen.findByRole('button', { name: '設定を変更' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByLabelText('キー')).not.toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('radio', { name: '全員' }))
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: '田中 太郎の扱い' }), 'remove')
    await userEvent.click(within(dialog).getByRole('radio', { name: '全社' }))
    await userEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    const body = calls.find((c) => c.method === 'PATCH')!.body as Record<string, unknown>
    expect(body).not.toHaveProperty('secret')
    // 全員 keeps only removals; 全社 drops the departments.
    expect(body.audience).toEqual({ allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: ['u_member'] })
  })

  it('saving a key whose people come by group sends back its lists and whoever was taken off (never brings them back)', async () => {
    const byGroup = { ...stored, audience: { allDepartments: true, departmentIds: [], everyone: false, groupIds: ['g1'], memberDepartmentIds: ['d_sales'], addUserIds: [], removeUserIds: ['u_member'] } }
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/broker`]: { body: ok({ ...view, keys: [byGroup] }) },
      [`PATCH ${base}/broker/keys/k1`]: () => ({ body: ok({ ...view, keys: [byGroup] }) }),
    })
    renderInCompany(<ApiKeysPage />)
    await userEvent.click(await screen.findByRole('button', { name: '設定を変更' }))
    const dialog = await screen.findByRole('dialog')
    const name = within(dialog).getByLabelText('名前')
    await userEvent.clear(name)
    await userEvent.type(name, '名前だけ変えた')
    await userEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    const body = calls.find((c) => c.method === 'PATCH')!.body as { audience: Record<string, unknown> }
    expect(body.audience).toMatchObject({ everyone: false, groupIds: ['g1'], memberDepartmentIds: ['d_sales'], removeUserIds: ['u_member'] })
  })

  it('a key whose people come by group: someone taken off shows as taken off, and putting them back off after a change keeps them off', async () => {
    // Before: under 指定した人 the choices were only 使えない (= follow the lists) and 使える, so a person taken off showed as
    // 使えない and, once changed, could only go back to follow — which the group lets use the key.
    const byGroup = { ...stored, audience: { allDepartments: true, departmentIds: [], everyone: false, groupIds: ['g1'], addUserIds: [], removeUserIds: ['u_member'] } }
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/broker`]: { body: ok({ ...view, keys: [byGroup] }) },
      [`PATCH ${base}/broker/keys/k1`]: () => ({ body: ok({ ...view, keys: [byGroup] }) }),
    })
    renderInCompany(<ApiKeysPage />)
    await userEvent.click(await screen.findByRole('button', { name: '設定を変更' }))
    const dialog = await screen.findByRole('dialog')
    const tanaka = within(dialog).getByRole('combobox', { name: '田中 太郎の扱い' }) as HTMLSelectElement
    expect(tanaka.value).toBe('remove')
    expect(within(tanaka).getAllByRole('option').map((o) => o.textContent)).toEqual(['所属・グループのとおり', '使える', '使えない（除外）'])
    await userEvent.selectOptions(tanaka, 'add')
    await userEvent.selectOptions(tanaka, 'remove')
    await userEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    const body = calls.find((c) => c.method === 'PATCH')!.body as { audience: Record<string, unknown> }
    expect(body.audience).toMatchObject({ addUserIds: [], removeUserIds: ['u_member'], groupIds: ['g1'] })
  })

  // #1192: a company key's people may come by 所属 or by group; the list of who can use it now says which.
  it('says the people a key reaches by 所属 and by group, and why each one can use it now', async () => {
    const byGroup: BrokerKeySummary = {
      ...stored,
      audience: { allDepartments: true, departmentIds: [], everyone: false, groupIds: ['g1'], memberDepartmentIds: ['d_sales'], addUserIds: ['u_owner'], removeUserIds: [] },
      usableBy: [
        { userId: 'u_owner', name: '佐藤 花子', email: null, via: 'person' },
        { userId: 'u_member', name: '田中 太郎', email: null, via: 'department' },
        { userId: 'u_admin', name: '鈴木 一郎', email: null, via: 'group' },
      ],
    }
    stubApi(ownerCapabilities, {
      [`GET ${base}/broker`]: { body: ok({ ...view, keys: [byGroup] }) },
      [`GET ${base}/groups`]: { body: ok({ groups: [{ id: 'g1', name: '経理チーム', memberIds: ['u_admin'], usedIn: [], createdAt: '2026-12-01T00:00:00.000Z' }] }) },
    })
    renderInCompany(<ApiKeysPage />)
    const people = await screen.findByText(/所属：営業部/)
    expect(people).toHaveTextContent('佐藤 花子、所属：営業部、グループ：経理チーム')
    await userEvent.click(screen.getByRole('button', { name: '今使える人（3人）' }))
    expect(screen.getByText('田中 太郎（所属で）')).toBeInTheDocument()
    expect(screen.getByText('鈴木 一郎（グループで）')).toBeInTheDocument()
    expect(screen.getByText('佐藤 花子')).toBeInTheDocument()
  })

  it('a built-in service\'s key goes to that service\'s host, also when its name is typed under その他 (staging: a HubSpot key saved with Gemini\'s host)', async () => {
    const calls = stubApi(ownerCapabilities, {
      [`POST ${base}/broker/keys`]: () => ({ body: ok(view) }),
    })
    renderInCompany(<ApiKeysPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'API キーを登録' }))
    const dialog = await screen.findByRole('dialog')
    // The form opens on the first service (Gemini); the name is then typed under その他.
    await userEvent.selectOptions(within(dialog).getByLabelText('サービス'), 'その他（名前を入力）')
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'サービス名' }), 'hubspot')
    await userEvent.type(within(dialog).getByLabelText('名前'), '営業の HubSpot')
    await userEvent.type(within(dialog).getByLabelText('キー'), FAKE)
    const hosts = within(dialog).getByRole('textbox', { name: '送ってよいホスト' })
    expect(hosts).toHaveValue('api.hubapi.com')
    expect(hosts).toHaveAttribute('readonly')
    await userEvent.click(within(dialog).getByRole('button', { name: '登録' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ service: 'hubspot', destinations: { hosts: ['api.hubapi.com'] } })
  })

  it('chosen from the list, a built-in service\'s host is fixed (no field that could keep another service\'s host)', async () => {
    const calls = stubApi(ownerCapabilities, {
      [`POST ${base}/broker/keys`]: () => ({ body: ok(view) }),
    })
    renderInCompany(<ApiKeysPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'API キーを登録' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.selectOptions(within(dialog).getByLabelText('サービス'), 'HubSpot')
    await userEvent.type(within(dialog).getByLabelText('名前'), 'H')
    await userEvent.type(within(dialog).getByLabelText('キー'), FAKE)
    await userEvent.type(within(dialog).getByRole('textbox', { name: '送ってよいホスト' }), '\ngenerativelanguage.googleapis.com')
    await userEvent.click(within(dialog).getByRole('button', { name: '登録' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ service: 'hubspot', destinations: { hosts: ['api.hubapi.com'] } })
  })

  it('a saved built-in key whose hosts are not its service\'s is marked to fix, and editing it sends the service\'s host', async () => {
    const wrong: BrokerKeySummary = { ...stored, id: 'k2', service: 'hubspot', displayName: '営業の HubSpot', destinations: { hosts: ['generativelanguage.googleapis.com'], pathPrefixes: [], models: [] } }
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/broker`]: { body: ok({ ...view, keys: [wrong] }) },
      [`PATCH ${base}/broker/keys/k2`]: () => ({ body: ok({ ...view, keys: [wrong] }) }),
    })
    renderInCompany(<ApiKeysPage />)
    expect(await screen.findByText(/送り先が HubSpot のものではないため、この鍵は使われていません/)).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: '設定を変更' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('textbox', { name: '送ってよいホスト' })).toHaveValue('api.hubapi.com')
    await userEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    expect(calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({ destinations: { hosts: ['api.hubapi.com'] } })
  })

  it('a destination that is not one exact host cannot be saved', async () => {
    const calls = stubApi(ownerCapabilities)
    renderInCompany(<ApiKeysPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'API キーを登録' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.selectOptions(within(dialog).getByLabelText('サービス'), 'その他（名前を入力）')
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'サービス名' }), 'my-crm')
    await userEvent.type(within(dialog).getByLabelText('名前'), 'x')
    await userEvent.type(within(dialog).getByLabelText('キー'), FAKE)
    await userEvent.type(within(dialog).getByRole('textbox', { name: '送ってよいホスト' }), 'api.example.com\n*.googleapis.com')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('*.googleapis.com')
    expect(within(dialog).getByRole('button', { name: '登録' })).toBeDisabled()
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('a generic service (K9) cannot be saved with an address that is not https to one exact public host', async () => {
    const calls = stubApi(ownerCapabilities)
    renderInCompany(<ApiKeysPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'サービスを登録' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('サービス名（英字）'), 'crm')
    await userEvent.type(within(dialog).getByLabelText('表示名'), '顧客管理')
    const url = within(dialog).getByLabelText('送り先（ベース URL）')
    for (const bad of ['http://api.crm.example.com', 'https://10.0.0.5', 'https://api.crm.example.com:8443', 'https://crm.internal']) {
      await userEvent.clear(url)
      await userEvent.type(url, bad)
      expect(within(dialog).getByRole('alert'), bad).toHaveTextContent('https://')
      expect(within(dialog).getByRole('button', { name: '登録' })).toBeDisabled()
    }
    // A header that would let the key frame or route the request.
    await userEvent.clear(url)
    await userEvent.type(url, 'https://api.crm.example.com/v2')
    await userEvent.selectOptions(within(dialog).getByLabelText('鍵の渡し方'), 'custom')
    await userEvent.type(within(dialog).getByLabelText('鍵を入れるヘッダの名前'), 'Host')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('ヘッダ')
    expect(within(dialog).getByRole('button', { name: '登録' })).toBeDisabled()
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('a generic service is registered with its destination and header, and its keys can go only to that host', async () => {
    const crm = {
      service: 'crm', label: '顧客管理', builtin: false, category: 'system' as const, rule: 'company-only' as const, ownKeyHosts: [], defaultHosts: ['api.crm.example.com'],
      companyKeys: 0, userKeys: 0, updatedAt: '2026-10-30T00:00:00.000Z',
      relay: { label: '顧客管理', host: 'api.crm.example.com', basePath: '/v2', header: 'authorization', format: 'Bearer {key}' },
    }
    const calls = stubApi(ownerCapabilities, {
      [`PUT ${base}/broker/relay-services/crm`]: () => ({ body: ok({ ...view, services: [...services, crm] }) }),
      [`POST ${base}/broker/keys`]: () => ({ body: ok({ ...view, services: [...services, crm] }) }),
    })
    renderInCompany(<ApiKeysPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'サービスを登録' }))
    let dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('サービス名（英字）'), 'crm')
    await userEvent.type(within(dialog).getByLabelText('表示名'), '顧客管理')
    await userEvent.clear(within(dialog).getByLabelText('送り先（ベース URL）'))
    await userEvent.type(within(dialog).getByLabelText('送り先（ベース URL）'), 'https://api.crm.example.com/v2')
    await userEvent.selectOptions(within(dialog).getByLabelText('種類'), 'system')
    await userEvent.click(within(dialog).getByRole('button', { name: '登録' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      label: '顧客管理', baseUrl: 'https://api.crm.example.com/v2', header: 'authorization', format: 'Bearer {key}', category: 'system',
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // The names a script reads in the app.
    expect(await screen.findByText('ACB_CRM_BASE_URL・ACB_CRM_API_KEY')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'API キーを登録' }))
    dialog = await screen.findByRole('dialog')
    await userEvent.selectOptions(within(dialog).getByLabelText('サービス'), 'crm')
    const hosts = within(dialog).getByRole('textbox', { name: '送ってよいホスト' })
    expect(hosts).toHaveAttribute('readonly')
    await userEvent.type(within(dialog).getByLabelText('名前'), 'CRM')
    await userEvent.type(within(dialog).getByLabelText('キー'), FAKE)
    await userEvent.click(within(dialog).getByRole('button', { name: '登録' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ service: 'crm', destinations: { hosts: ['api.crm.example.com'] } })
  })

  it('one switch lets members use own keys for a built-in service: only { allowed } is sent, no host typed', async () => {
    const on = services.map((s) => (s.service === 'gemini' ? { ...s, rule: 'company-first' as const, ownKeyHosts: ['generativelanguage.googleapis.com'] } : s))
    const calls = stubApi(ownerCapabilities, {
      [`PUT ${base}/broker/services/gemini/own-keys`]: () => ({ body: ok({ ...view, services: on }) }),
    })
    renderInCompany(<ApiKeysPage />)
    const row = await screen.findByRole('listitem', { name: 'Google Gemini' })
    // The detailed form (hosts typed by hand) stays closed for a service whose destination is known.
    expect(within(row).queryByRole('textbox', { name: 'Google Geminiの自分の鍵の送り先' })).not.toBeInTheDocument()
    await userEvent.click(within(row).getByRole('checkbox', { name: /メンバーが自分の鍵を使ってよい/ }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    const put = calls.find((c) => c.method === 'PUT')!
    expect([put.url, put.body]).toEqual([`${base}/broker/services/gemini/own-keys`, { allowed: true }])
    const after = await screen.findByRole('listitem', { name: 'Google Gemini' })
    expect(within(after).getByRole('checkbox', { name: /メンバーが自分の鍵を使ってよい/ })).toBeChecked()
    expect(within(after).getByText('generativelanguage.googleapis.com')).toBeInTheDocument()
    expect(within(after).getByText('決め方: 会社の鍵が優先、なければ自分の鍵')).toBeInTheDocument()
  })

  it('says how the one check of a saved key went, and a refused key is reported as not saved', async () => {
    const answers = [
      { body: ok({ ...view, keys: [stored], check: { service: 'gemini', result: 'valid' } }) },
      { status: 400, body: { error: 'The service refused this key (one read-only check request); it was not saved', code: 'KEY_REJECTED' } },
    ]
    stubApi(ownerCapabilities, {
      [`GET ${base}/broker`]: { body: ok({ ...view, keys: [stored] }) },
      [`PUT ${base}/broker/keys/k1/secret`]: () => answers.shift()!,
    })
    const success = vi.spyOn(toast, 'success')
    const error = vi.spyOn(toast, 'error')
    renderInCompany(<ApiKeysPage />)
    const replace = async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'キーを差し替える' }))
      const dialog = await screen.findByRole('dialog')
      await userEvent.type(within(dialog).getByLabelText('新しいキー'), FAKE)
      await userEvent.click(within(dialog).getByRole('button', { name: '差し替える' }))
    }
    await replace()
    await waitFor(() => expect(success).toHaveBeenCalledWith('キーを差し替えました', { description: '鍵が有効なことを確かめました' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await replace()
    await waitFor(() => expect(error).toHaveBeenCalledWith('保存できませんでした', { description: 'この鍵は使えませんでした（発行元の画面で確かめてください）。保存していません。' }))
    // The dialog stays open so the member can paste another key; nothing shows the value.
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(JSON.stringify([...success.mock.calls, ...error.mock.calls])).not.toContain(FAKE)
    expect(document.body.textContent).not.toContain(FAKE)
  })

  it('a generic service\'s check path must be a plain path (no query, no ..)', async () => {
    const calls = stubApi(ownerCapabilities)
    renderInCompany(<ApiKeysPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'サービスを登録' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('サービス名（英字）'), 'crm')
    await userEvent.type(within(dialog).getByLabelText('表示名'), '顧客管理')
    await userEvent.clear(within(dialog).getByLabelText('送り先（ベース URL）'))
    await userEvent.type(within(dialog).getByLabelText('送り先（ベース URL）'), 'https://api.crm.example.com/v2')
    const check = within(dialog).getByLabelText('鍵を確かめる住所（なくてもよい）')
    for (const bad of ['/me?x=1', '/../admin', 'me']) {
      await userEvent.clear(check)
      await userEvent.type(check, bad)
      expect(within(dialog).getByRole('alert'), bad).toHaveTextContent('鍵を確かめる住所')
      expect(within(dialog).getByRole('button', { name: '登録' })).toBeDisabled()
    }
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('with two company keys for a service the admin chooses which one it uses: only { keyId } is sent; one key needs no choice', async () => {
    const second: BrokerKeySummary = { ...stored, id: 'k2', displayName: '予備の Gemini', last4: 'ZZ99' }
    const stopped: BrokerKeySummary = { ...stored, id: 'k3', displayName: '止めた Gemini', last4: 'YY88', status: 'disabled' }
    const two = { ...view, keys: [stored, second, stopped] }
    const chosen = { ...two, services: services.map((s) => (s.service === 'gemini' ? { ...s, defaultKeyId: 'k2' } : s)) }
    const calls = stubApi(ownerCapabilities, {
      [`GET ${base}/broker`]: { body: ok(two) },
      [`PUT ${base}/broker/services/gemini/default-key`]: () => ({ body: ok(chosen) }),
    })
    renderInCompany(<ApiKeysPage />)
    const select = await screen.findByRole('combobox', { name: 'Google Gemini は、この鍵を使う' })
    // Nothing chosen: the page says the AI cannot use the company key until the admin chooses.
    expect(screen.getByRole('alert')).toHaveTextContent('どの鍵を使うか選んでください')
    // A stopped key cannot be chosen.
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['選んでいない', `営業用 Gemini（…${FAKE.slice(-4)}）`, '予備の Gemini（…ZZ99）'])
    await userEvent.selectOptions(select, 'k2')
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ keyId: 'k2' })
    await waitFor(() => expect(screen.queryByText(/どの鍵を使うか選んでください/)).not.toBeInTheDocument())
    expect(document.body.innerHTML).not.toContain(FAKE)
  })

  it('two company keys nobody may use both of: the choice is offered, but nothing says the AI cannot use them', async () => {
    // Before: any service with two keys and nothing chosen was said to stop until chosen, though each member's call
    // finds their one key (shared/core decideCompanyKey).
    const other: BrokerKeySummary = { ...stored, id: 'k2', displayName: '開発用 Gemini', last4: 'ZZ99', audience: { ...stored.audience, addUserIds: ['u_member'] }, usableBy: [{ userId: 'u_member', name: '田中 太郎', email: null, via: 'person' }] }
    stubApi(ownerCapabilities, { [`GET ${base}/broker`]: { body: ok({ ...view, keys: [stored, other] }) } })
    renderInCompany(<ApiKeysPage />)
    expect(await screen.findByRole('combobox', { name: 'Google Gemini は、この鍵を使う' })).toBeInTheDocument()
    expect(screen.queryByText(/どの鍵を使うか選んでください/)).not.toBeInTheDocument()
  })

  it('the warning says a member\'s own key is used only where the core would fall back to it (会社優先, no 全社 key to narrow to)', async () => {
    const both = (audience: BrokerKeySummary['audience']): BrokerKeySummary[] => [
      { ...stored, audience },
      { ...stored, id: 'k2', displayName: '予備の Gemini', last4: 'ZZ99', audience },
    ]
    const firstRule = services.map((s) => (s.service === 'gemini' ? { ...s, rule: 'company-first' as const } : s))
    // Two 全社 keys: the call narrows to them and stops (not-chosen) — an own key is not used.
    stubApi(ownerCapabilities, { [`GET ${base}/broker`]: { body: ok({ ...view, services: firstRule, keys: both({ ...stored.audience, allDepartments: true, departmentIds: [] }) }) } })
    const { unmount } = renderInCompany(<ApiKeysPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('どの鍵を使うか選んでください')
    expect(screen.getByRole('alert')).not.toHaveTextContent('自分の鍵')
    unmount()
    // Two keys for one department each: nothing narrows them (unsettled), so 会社優先 falls back to an own key.
    stubApi(ownerCapabilities, { [`GET ${base}/broker`]: { body: ok({ ...view, services: firstRule, keys: both(stored.audience) }) } })
    renderInCompany(<ApiKeysPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('自分の鍵があれば、自分の鍵を使います')
  })

  it('a service with one company key shows no choice', async () => {
    stubApi(ownerCapabilities, { [`GET ${base}/broker`]: { body: ok({ ...view, keys: [stored] }) } })
    renderInCompany(<ApiKeysPage />)
    expect(await screen.findByText('営業用 Gemini')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /この鍵を使う/ })).not.toBeInTheDocument()
  })

  it('without a key-encryption key on the server: says so and offers no registration', async () => {
    stubApi(ownerCapabilities, {
      [`GET ${base}/broker`]: { body: ok({ ...view, status: { enabled: false, reason: 'not-configured' } }) },
    })
    renderInCompany(<ApiKeysPage />)
    expect(await screen.findByText('API キーを預かる機能は、いまは使えません')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'API キーを登録' })).not.toBeInTheDocument()
  })
})
