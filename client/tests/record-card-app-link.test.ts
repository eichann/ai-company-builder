// A 来た連絡's app link (owner FB 2026-12-02, follow-up of #1078): main reads the member's workspace id where the
// connector's declaration says (`GET /me/slack`) — not once per card opened. Guards: a kept answer serves the next
// opens of the same company and session for APP_LINK_SPACE_TTL_MS and is read again after it; a failed read is not
// kept; another company, another session or another server never gets a kept id; a late older answer never
// replaces a newer one; a null (connector not usable) is kept like an id and leaves the web link only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { APP_LINK_SPACE_TTL_MS, createRecordViewsApi } from '../electron/features/record-views/ipc'

const DETAIL = {
  record: {
    id: 'interaction-abc123', type: 'interaction', title: '資料送付のお願い', summary: '', state: 'unsure', version: 2, path: null, folder: null,
    fields: { channel: 'chat', source_ref: 'slack:C0123ABCD:1730800000.123456' },
  },
  links: [],
}

type Space = { status: number; teamId?: string | null } | Promise<{ status: number; teamId?: string | null }>

function harness() {
  const state = { clock: 1_000_000, cookies: ['session=abc'], base: 'https://acb.test', spaces: [] as Space[] }
  const asked: string[] = []
  const api = createRecordViewsApi({
    baseUrl: () => state.base,
    cookies: () => state.cookies,
    now: () => state.clock,
    log: { warn: () => {} },
    fetch: (async (url: string) => {
      const path = new URL(url).pathname
      if (path.endsWith('/me/slack')) {
        asked.push(path)
        const s = await (state.spaces.shift() ?? { status: 200, teamId: 'T0DIV123' })
        return new Response(JSON.stringify({ data: { available: s.teamId != null, teamId: s.teamId } }), { status: s.status })
      }
      if (path.endsWith('/records/item/interaction-abc123')) return new Response(JSON.stringify({ success: true, data: DETAIL }), { status: 200 })
      if (path.endsWith('/history')) return new Response(JSON.stringify({ data: { entries: [] } }), { status: 200 })
      if (path.endsWith('/records/types')) return new Response(JSON.stringify({ data: { types: [] } }), { status: 200 })
      return new Response(JSON.stringify({ data: [] }), { status: 200 })
    }) as unknown as typeof fetch,
  })
  const appUrl = async (company = 'co1') => {
    const r = await api.card(company, 'interaction-abc123')
    assert.equal(r.success, true)
    const d = r.success ? r.card.detail : undefined
    return d?.kind === 'incoming' ? d.open?.appUrl ?? null : 'not incoming'
  }
  return { state, asked, appUrl }
}

const LINK = 'slack://channel?team=T0DIV123&id=C0123ABCD'

test('the workspace id is read once per company and session, and again after its time', async () => {
  const h = harness()
  assert.equal(await h.appUrl(), LINK)
  assert.equal(await h.appUrl(), LINK)
  assert.equal(h.asked.length, 1)
  // Another company asks its own.
  h.state.spaces.push({ status: 200, teamId: 'T0OTHER9' })
  assert.equal(await h.appUrl('co2'), 'slack://channel?team=T0OTHER9&id=C0123ABCD')
  assert.equal(h.asked.length, 2)
  // Its time over: read again (the admin turned it off meanwhile → the web link only, and that is kept too).
  h.state.clock += APP_LINK_SPACE_TTL_MS
  h.state.spaces.push({ status: 200, teamId: null })
  assert.equal(await h.appUrl(), null)
  assert.equal(await h.appUrl(), null)
  assert.equal(h.asked.length, 3)
})

test('a failed read is not kept; another session or server never gets a kept id', async () => {
  const h = harness()
  h.state.spaces.push({ status: 500 })
  assert.equal(await h.appUrl(), null)
  assert.equal(await h.appUrl(), LINK)
  assert.equal(h.asked.length, 2)
  h.state.cookies = ['session=other']
  h.state.spaces.push({ status: 200, teamId: 'T0NEWONE' })
  assert.equal(await h.appUrl(), 'slack://channel?team=T0NEWONE&id=C0123ABCD')
  h.state.base = 'https://other.test'
  h.state.spaces.push({ status: 200, teamId: null })
  assert.equal(await h.appUrl(), null)
  assert.equal(h.asked.length, 4)
})

test('a late older answer never replaces a newer one', async () => {
  const h = harness()
  let answerOld: (v: { status: number; teamId: string }) => void = () => {}
  h.state.spaces.push(new Promise(r => { answerOld = r }), { status: 200, teamId: null })
  const older = h.appUrl()
  // Let the first read reach the server before the second starts.
  while (h.asked.length < 1) await new Promise(r => setTimeout(r, 1))
  assert.equal(await h.appUrl(), null)
  answerOld({ status: 200, teamId: 'T0STALE1' })
  assert.equal(await older, 'slack://channel?team=T0STALE1&id=C0123ABCD')
  assert.equal(await h.appUrl(), null)
  assert.equal(h.asked.length, 2)
})
