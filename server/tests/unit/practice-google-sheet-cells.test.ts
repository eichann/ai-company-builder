/**
 * The core's sheet calls (adapters/google-sheet-cells.ts) on the practice Google (tests/fakes/google): staging and the
 * plugin kit's trials choose a company spreadsheet and copy records into ACB's own tab there, so every call the
 * adapter makes — who opens the file, add the tab with its own id, write typed cells, read them back by the tab's id —
 * must be answered as Google answers it. If the fake lags behind the adapter, the sheet choice fails on practice Google
 * only (「この表を開ける人を確かめられませんでした」) and nobody can try the copy before production.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'crypto'
import { createGoogleSheetCells, type GoogleCoreCall } from '../../src/adapters/google-sheet-cells'
import { createFakeGoogle, GOOGLE_SCOPES, type FakeGoogle } from '../fakes/google/fake-google'
import { defaultGoogleSeed, GOOGLE_SEED as S } from '../fakes/google/seed'

const REDIRECT = 'http://localhost:3001/api/oauth/google/callback'
const VERIFIER = 'v'.repeat(20) + '-verifier-0123456789abcdefghij'
const SHEET = 'fakesheet-company-keisu-00000000000000000009'

let fake: FakeGoogle
afterEach(() => fake?.close())

/** A token of the sheets feature (spreadsheets + drive.metadata.readonly), as a member's grant holds it. */
async function sheetsToken(email: string): Promise<string> {
  const client = fake.addClient({ redirectUris: [REDIRECT] })
  fake.signIn({ email })
  const q = new URLSearchParams({
    client_id: client.clientId, redirect_uri: REDIRECT, response_type: 'code', scope: `openid email ${GOOGLE_SCOPES.spreadsheets} ${GOOGLE_SCOPES.driveMetadataReadonly}`,
    state: 's', code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'), code_challenge_method: 'S256',
  })
  const code = new URL((await fake.app.request(`/o/oauth2/v2/auth?${q}`)).headers.get('location')!).searchParams.get('code')!
  const res = await fake.app.request('/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.clientId, client_secret: client.clientSecret, code_verifier: VERIFIER }).toString(),
  })
  return (await res.json() as { access_token: string }).access_token
}

/** The adapter wired to the fake as the relay would send its calls (path and query as built, the member's token). */
function cellsAs(token: string) {
  return createGoogleSheetCells({
    domainOf: () => S.internalDomain,
    async call(req: GoogleCoreCall) {
      if (req.beforeSend && !req.beforeSend()) return { ok: false, kind: 'not-sent', reason: 'stopped' }
      const query = req.query ? `?${new URLSearchParams(req.query)}` : ''
      const res = await fake.app.request(`${req.path}${query}`, {
        method: req.method, headers: { authorization: `Bearer ${token}`, ...(req.body ? { 'content-type': 'application/json' } : {}) },
        ...(req.body ? { body: JSON.stringify(req.body) } : {}),
      })
      const json = await res.json() as { error?: { status: string; errors?: Array<{ reason: string }> } }
      // The short code the Google client gives for a refusal (services/google-client.ts).
      return res.ok ? { ok: true, json } : { ok: false, kind: 'refused', reason: json.error?.errors?.[0]?.reason ?? json.error?.status ?? 'none' }
    },
  })
}

describe('the core\'s sheet calls on the practice Google', () => {
  it('a company spreadsheet is chosen, ACB\'s tab added with its own id, typed rows written and read back by that id', async () => {
    const seed = defaultGoogleSeed()
    seed.spreadsheets = [...(seed.spreadsheets ?? []), {
      id: SHEET, title: '会社の係数表', owner: S.member, editors: [S.member], readers: [S.colleague], sheets: [{ sheetId: 0, title: '係数表', rows: [['案件', '確度']] }],
      permissions: [{ type: 'user', role: 'owner', emailAddress: S.member }, { type: 'domain', role: 'writer', domain: S.internalDomain }],
    }]
    fake = createFakeGoogle({ seed })
    const who = { companyId: 'c1', userId: 'u1', ai: false }
    const cells = cellsAs(await sheetsToken(S.member))

    expect(await cells.audience(who, SHEET, [])).toMatchObject({ ok: true, verdict: 'company', groups: [] })
    const tabId = 812_345_678
    expect(await cells.readCells(who, SHEET, tabId, 4)).toEqual({ ok: true, rows: null })
    expect(await cells.addTab(who, SHEET, tabId, ['ACB：係数表'], () => true)).toEqual({ ok: true })
    expect((await cells.addTab(who, SHEET, tabId, ['ACB：係数表'], () => true)).ok).toBe(false)
    expect(await cells.writeCells(who, SHEET, tabId, [
      { at: 0, cells: [{ text: 'ACB の番号' }, { text: '名前' }, { text: '確度' }, { text: '金額' }] },
      { at: 'append', cells: [{ text: 'r-1' }, { text: '研修導入' }, { text: '高' }, { number: 1800000 }] },
    ], () => true)).toEqual({ ok: true })
    expect(await cells.writeCells(who, SHEET, tabId, [{ at: 'append', cells: [{ text: 'r-2' }, { text: '新人研修' }, { text: '中' }, { number: 600000 }] }], () => true)).toEqual({ ok: true })
    expect(await cells.writeCells(who, SHEET, tabId, [{ at: 1, cells: [{ text: 'r-1' }, { text: '研修導入' }, { text: '中' }, { number: 1200000 }] }], () => true)).toEqual({ ok: true })
    expect(await cells.readCells(who, SHEET, tabId, 4)).toEqual({ ok: true, rows: [
      ['ACB の番号', '名前', '確度', '金額'], ['r-1', '研修導入', '中', 1200000], ['r-2', '新人研修', '中', 600000],
    ] })
    // A write with one bad request in it changes nothing (batchUpdate is all or nothing), and a second tab of the name is refused.
    expect((await cells.addTab(who, SHEET, tabId + 1, ['ACB：係数表'], () => true)).ok).toBe(false)
    expect(fake.spreadsheet(SHEET)!.sheets.map(sh => [sh.title, sh.rows.length])).toEqual([['係数表', 1], ['ACB：係数表', 3]])
    // A name the file already uses is passed over; the tab is found by its id all the same.
    expect(await cells.addTab(who, SHEET, tabId + 1, ['ACB：係数表', 'ACB：係数表（2）'], () => true)).toEqual({ ok: true })
    expect(await cells.readCells(who, SHEET, tabId + 1, 4)).toEqual({ ok: true, rows: [] })
    // A reader reads the tab (a POST that only reads) but cannot write it, nor read who opens the file.
    const reader = cellsAs(await sheetsToken(S.colleague))
    expect((await reader.readCells({ ...who, userId: 'u2' }, SHEET, tabId, 4)).ok).toBe(true)
    expect((await reader.writeCells({ ...who, userId: 'u2' }, SHEET, tabId, [{ at: 'append', cells: [{ text: 'x' }] }], () => true)).ok).toBe(false)
    expect(await reader.audience({ ...who, userId: 'u2' }, SHEET, [])).toEqual({ ok: false, kind: 'refused', reason: 'insufficientFilePermissions' })
  })
})
