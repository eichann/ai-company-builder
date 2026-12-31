// Registers the practice site in the trial's practice company (`pnpm try practice`), through the API as its
// owner would in the admin console: the site added at 「変えてよい」, and every member given that level on it.
// The other registered sites and the members' levels on them are sent back as they were.

const OWNER = 'a-owner@example.invalid'
const COMPANY = '検証A社'

export async function registerPractice({ base, host, accounts, fetchImpl = fetch }) {
  // Only the trial's own server on this computer.
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(base)) throw new Error(`この宛先には登録しません: ${base}`)
  const password = accounts.get(OWNER)?.password
  if (!password) throw new Error('練習用の会社のオーナーのログインがありません（pnpm try で作り直してください）')
  let cookie = ''
  const call = async (method, path, body) => {
    const res = await fetchImpl(base + path, {
      method,
      headers: { origin: base, ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const json = await res.json().catch(() => null)
    if (!res.ok) throw new Error(`登録できませんでした（${method} ${path}: HTTP ${res.status}）`)
    if (!cookie) cookie = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    return json?.data ?? json
  }
  await call('POST', '/api/auth/sign-in/email', { email: OWNER, password })
  const company = (await call('GET', '/api/companies')).find(c => c.name === COMPANY)
  if (!company) throw new Error(`練習用の会社（${COMPANY}）がありません`)
  const api = `/api/companies/${encodeURIComponent(company.id)}`
  const { settings } = await call('GET', `${api}/agent-browser`)
  const sites = [...settings.sites.filter(s => s.host !== host), { host, level: 'write', assetHosts: [] }]
  await call('PUT', `${api}/agent-browser`, { mode: 'on', sites })
  for (const member of await call('GET', `${api}/members`)) {
    await call('PUT', `${api}/browser-site-grants/${encodeURIComponent(member.userId ?? member.user_id)}`, { host, level: 'write' })
  }
}
