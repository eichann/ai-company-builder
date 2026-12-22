/**
 * Unit Test: the inbox's mailbox permission (`gmail.modify`, the `inbox_archive` feature) is used for one
 * operation only — one message's INBOX label taken off (archive) or put back (undo) — and nothing broader
 * (google-connector.md "Archiving in Gmail", owner decision 2026-11-05). Google lets that permission read,
 * change, trash and send mail, and the access token carries every scope the member granted, so two things
 * hold it narrow, and each is checked here over every case rather than by example:
 *
 * - the one guard every Google call passes (`gmailCallAllowed`, applied by `google-client.ts` `request`):
 *   every combination of API, method, path and body below, with that permission, is refused unless it is
 *   exactly the archive or the undo;
 * - the mail role (`createGoogleMail`), the only code that names the permission: every call each of its
 *   operations makes is recorded; only the archive names `gmail.modify`, and every call any operation
 *   makes is one the guard lets through (so nothing it does relies on the guard being wider).
 *
 * The client's side (the guard is asked of the bytes that are actually sent) is in
 * `tests/integration/google-inbox-archive.test.ts`.
 */
import { approvedMail } from '../helpers/approved'
import { describe, expect, it } from 'vitest'
import { GOOGLE_SCOPE, gmailCallAllowed } from '../../../shared/core/google'
import { createGoogleMail } from '../../src/adapters/google-mail'
import { openMailToSend } from '../../src/services/approved-content'
import type { GoogleRequest, GoogleResult } from '../../src/services/google-client'

const MODIFY = GOOGLE_SCOPE.gmailModify
const ID = '18c0ffee00000001'
const ARCHIVE = { removeLabelIds: ['INBOX'] }
const UNARCHIVE = { addLabelIds: ['INBOX'] }

describe('the mailbox permission (gmail.modify) is used for one message\'s INBOX label only', () => {
  it('the guard: of every API, method, path and body, only POST messages/<id>/modify with INBOX off or on passes', () => {
    const apis = ['gmail', 'calendar', 'drive', 'meet', 'docs', 'sheets']
    const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
    const paths = [
      `/gmail/v1/users/me/messages/${ID}/modify`,
      // Never a whole conversation (a reply ACB has not read would leave the inbox with it), never many at once.
      `/gmail/v1/users/me/threads/${ID}/modify`,
      '/gmail/v1/users/me/messages/batchModify',
      '/gmail/v1/users/me/messages/batchDelete',
      // Never trash, delete, import, insert, a draft or a send.
      `/gmail/v1/users/me/messages/${ID}/trash`,
      `/gmail/v1/users/me/messages/${ID}/untrash`,
      `/gmail/v1/users/me/threads/${ID}/trash`,
      `/gmail/v1/users/me/messages/${ID}`,
      `/gmail/v1/users/me/threads/${ID}`,
      '/gmail/v1/users/me/messages',
      '/gmail/v1/users/me/messages/import',
      '/gmail/v1/users/me/drafts',
      '/gmail/v1/users/me/drafts/send',
      '/gmail/v1/users/me/messages/send',
      '/upload/gmail/v1/users/me/messages/send',
      '/upload/gmail/v1/users/me/messages/import',
      // Never the mailbox's settings: labels, filters, forwarding.
      '/gmail/v1/users/me/labels',
      '/gmail/v1/users/me/settings/filters',
      '/gmail/v1/users/me/settings/forwardingAddresses',
      '/gmail/v1/users/me/settings/autoForwarding',
      '/gmail/v1/users/me/watch',
      // Never another mailbox, or the same route spelled otherwise.
      `/gmail/v1/users/someone@div.example/messages/${ID}/modify`,
      `/gmail/v1/users/me/messages/${ID}/modify/`,
      `/gmail/v1/users/me/messages/${ID}%2Fmodify`,
      `/gmail/v1/users/me/messages/../threads/${ID}/modify`,
      `/batch/gmail/v1`,
      `/gmail/v1/users/me/messages/${ID}/modify?x=1`,
    ]
    const bodies: Array<[string, unknown]> = [
      ['archive', ARCHIVE],
      ['undo', UNARCHIVE],
      ['none', undefined],
      ['empty', {}],
      ['INBOX and UNREAD off', { removeLabelIds: ['INBOX', 'UNREAD'] }],
      ['another label off', { removeLabelIds: ['UNREAD'] }],
      ['TRASH on', { addLabelIds: ['TRASH'] }],
      ['SPAM on', { addLabelIds: ['SPAM'] }],
      ['archive and TRASH on', { removeLabelIds: ['INBOX'], addLabelIds: ['TRASH'] }],
      ['undo and TRASH off', { addLabelIds: ['INBOX'], removeLabelIds: ['TRASH'] }],
      ['archive with an extra field', { removeLabelIds: ['INBOX'], ids: [ID] }],
      ['INBOX as a string', { removeLabelIds: 'INBOX' }],
      ['INBOX twice', { removeLabelIds: ['INBOX', 'INBOX'] }],
      ['lower case', { removeLabelIds: ['inbox'] }],
      ['an array', [ARCHIVE]],
      ['a raw message', { raw: 'eA' }],
    ]
    const allowed: string[] = []
    let asked = 0
    for (const api of apis) for (const method of methods) for (const path of paths) for (const [name, body] of bodies) {
      asked++
      if (gmailCallAllowed({ api, method, path, scope: MODIFY, ...(body === undefined ? {} : { body }) })) allowed.push(`${api} ${method} ${path} ${name}`)
    }
    expect(asked).toBeGreaterThan(4000)
    expect(allowed).toEqual([
      `gmail POST /gmail/v1/users/me/messages/${ID}/modify archive`,
      `gmail POST /gmail/v1/users/me/messages/${ID}/modify undo`,
    ])
    // A body that is not JSON is no label change either (the client hands no JSON body to the guard then).
    expect(gmailCallAllowed({ api: 'gmail', method: 'POST', path: `/gmail/v1/users/me/messages/${ID}/modify`, scope: MODIFY, rawContentType: 'application/json' })).toBe(false)
    expect(gmailCallAllowed({ api: 'gmail', method: 'POST', path: '/upload/gmail/v1/users/me/messages/send', scope: MODIFY, query: { uploadType: 'media' }, rawContentType: 'message/rfc822' })).toBe(false)
  })

  it('the mail role: only the archive names the permission, and every call of every operation is one the guard lets through', async () => {
    const calls: Array<{ operation: string; req: GoogleRequest }> = []
    let current = ''
    // Answers shaped like Gmail's, so each operation goes through all the calls it makes.
    const request = async (_co: string, _user: string, req: GoogleRequest): Promise<GoogleResult> => {
      calls.push({ operation: current, req })
      const message = { id: ID, threadId: ID, labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: 'a@a-corp.example' }, { name: 'Subject', value: 's' }], mimeType: 'text/plain', body: { data: 'eA' } }, internalDate: '1700000000000' }
      const json = req.path.endsWith('/messages') ? { messages: [{ id: ID }] }
        : req.path.endsWith('/profile') ? { historyId: '100' }
          : req.path.endsWith('/history') ? { history: [], historyId: '101' }
            : req.path.includes('/threads/') ? { id: ID, messages: [message] }
              : message
      return { ok: true, status: 200, json, text: null }
    }
    const companyData = { forCompany: () => ({ connectors: { grant: () => ({ status: 'active', scopes: [GOOGLE_SCOPE.gmailSend], featuresOff: [], accountEmail: 'sato@div.example' }) } }) }
    const mail = createGoogleMail({ request, companyData: companyData as never, openMailToSend })
    // Every operation of the role, each called the ways it is used. A new one fails here until it is listed.
    const operations: Record<string, () => Promise<unknown>> = {
      listMessages: async () => {
        await mail.listMessages('co', 'u', { afterMs: 0 })
        await mail.listMessages('co', 'u', { afterMs: 0, label: 'sent', pageToken: 'p1', withAddresses: ['a@a-corp.example'] })
      },
      getMessage: () => mail.getMessage('co', 'u', ID),
      getThread: () => mail.getThread('co', 'u', ID),
      inboxCursor: () => mail.inboxCursor('co', 'u'),
      inboxRemovalsSince: () => mail.inboxRemovalsSince('co', 'u', '99'),
      messageInInbox: () => mail.messageInInbox('co', 'u', ID),
      threadInInbox: () => mail.threadInInbox('co', 'u', ID),
      archiveMessage: async () => {
        await mail.archiveMessage('co', 'u', ID, false)
        await mail.archiveMessage('co', 'u', ID, true)
      },
      senderAccount: () => mail.senderAccount('co', 'u'),
      send: async () => {
        await mail.send('co', 'u', approvedMail(), {})
        await mail.send('co', 'u', approvedMail({ threadId: ID }), {})
        await mail.send('co', 'u', approvedMail({ upload: true }), {})
      },
    }
    expect(Object.keys(mail).sort()).toEqual(Object.keys(operations).sort())
    for (const [name, run] of Object.entries(operations)) {
      current = name
      await run()
    }
    const unguarded = calls.filter(({ req }) => !gmailCallAllowed({
      api: req.api, method: req.method, path: req.path, scope: req.scope,
      body: req.rawBody ? undefined : req.body, query: req.query, rawContentType: req.rawBody?.contentType,
    }))
    expect(unguarded).toEqual([])
    const withModify = calls.filter(c => c.req.scope === MODIFY)
    expect(withModify.map(c => ({ operation: c.operation, method: c.req.method, path: c.req.path, body: c.req.body, query: c.req.query ?? null }))).toEqual([
      { operation: 'archiveMessage', method: 'POST', path: `/gmail/v1/users/me/messages/${ID}/modify`, body: ARCHIVE, query: null },
      { operation: 'archiveMessage', method: 'POST', path: `/gmail/v1/users/me/messages/${ID}/modify`, body: UNARCHIVE, query: null },
    ])
    // The archive names nothing else: no other scope, no other call.
    expect(calls.filter(c => c.operation === 'archiveMessage').length).toBe(2)
    // An id that is not one of Gmail's (a path, another mailbox's route) is never sent with it.
    const before = calls.length
    for (const bad of ['../threads/x', `${ID}/trash`, 'x?y', '', 'a'.repeat(201)]) {
      expect(await mail.archiveMessage('co', 'u', bad, false)).toEqual({ ok: false, reason: 'not-found' })
    }
    expect(calls.length).toBe(before)
  })
})
