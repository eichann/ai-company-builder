import { describe, expect, it } from 'vitest'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { MailListQuery } from '../../src/ports/mail'
import { createGoogleMail, googleMailInboxSource } from '../../src/adapters/google-mail'

/** Gmail that answers an empty list and records every query string it was asked. */
function gmail() {
  const asked: Array<Record<string, string>> = []
  const mail = createGoogleMail({
    companyData: {} as CompanyDataSource,
    openMailToSend: () => { throw new Error('not sending here') },
    request: async (_co, _u, req) => {
      asked.push({ ...(req.query as Record<string, string>) })
      return { ok: true, status: 200, json: { messages: [] } } as never
    },
  })
  return { asked, mail }
}

describe('Gmail list: an address filter never widens to the whole mailbox', () => {
  it('with addresses: only mail from, to or cc one of them is asked for', async () => {
    const { asked, mail } = gmail()
    await mail.listMessages('a', 'u', { afterMs: 1_000, withAddresses: ['info@acme.example'] })
    expect(asked.map(q => q.q)).toEqual(['after:1 {from:info@acme.example to:info@acme.example cc:info@acme.example}'])
  })

  it('an empty address list (no shared address) reads nothing rather than every message', async () => {
    const { asked, mail } = gmail()
    // The type refuses it; a caller that slips past the type (JSON, a cast) must still not open the whole mailbox.
    const r = await mail.listMessages('a', 'u', { afterMs: 1_000, withAddresses: [] as unknown as MailListQuery['withAddresses'] })
    expect(r).toEqual({ ok: true, value: { messages: [], nextPageToken: null } })
    expect(asked).toEqual([])
  })

  it('the inbox source given an empty list asks nothing either', async () => {
    const { asked, mail } = gmail()
    const got = await googleMailInboxSource(mail, () => 0).listSince('a', 'u', '2026-11-04T03:00:00.000Z', [] as unknown as MailListQuery['withAddresses'])
    expect(got).toEqual([])
    expect(asked).toEqual([])
  })
})
