// The chat's mail card (milestone 4 G8, outbound-mail.md): the person's own
// actions on a draft, sent with the member's session — never the AI's record
// token — so the server records them as the person's. Sending exists only here.
//   outboundMail:get            the draft now; a PDF made from a document, or from a record, that changed since is made
//                               again first (made-pdfs.ts, record-pdfs.ts)
//   outboundMail:recipients     its verified recipients (sources, typed ones included)
//   outboundMail:update         a new version (the person's edit)
//   outboundMail:addRecipient   「あなたが入力」 an address
//   outboundMail:send           「この内容で送る」 with the hash of the version shown (+ 「返事を待つ」's day,
//                               + the files shown: outbound-mail.md "Attachments", + 「それでも送る」's
//                               reason after an earlier send on the same source: "One send per source")

//   outboundMail:resolve        送られていた／送られていなかった after an unknown send
//   outboundMail:discard        「捨てる」
//   outboundMail:openAttachment 「開いて確かめる」: the stored PDF downloaded with the session into a
//                               temporary folder and opened with the OS viewer (the bytes never reach
//                               the renderer; the session never leaves main)
//   outboundMail:attachmentPages the same bytes, checked the same way, as a picture of each page for the card
//                               (doc-frames/pdf-pages.ts): the renderer gets the pictures, never the PDF
//   outboundMail:removeAttachment 「外す」: a new version without that file
//   outboundMail:replyRecipients the people of a 連絡's thread (a reply written on its card)
//   outboundMail:createReply    that reply made as the member's own draft (sent like any draft, above)

import { createHash, randomBytes } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MAIL_LIMITS, looksLikePdf, sanitizeAttachmentName } from '../../../../shared/core/mail'
import {
  ATTACHMENT_NOT_THE_SAME, INTERACTION_ID_RE, MAIL_CONSENTS, MESSAGE_ID_RE, OUTBOUND_MAIL_OFFLINE_TEXT, SEND_RESULT_LOST, SEND_RESULT_LOST_TEXT, isAttachmentId, isAwaitReply, isContentHash, isResendReason, isShownAttachments, isShownEarlier, isShownRecipients, readAlreadySent,
  type MailAttachmentOpenResult, type MailAttachmentPagesResult, type MailAwaitReply, type MailConsent, type MailDraftEdit, type MailReplyInput, type OutboundMailResult,
} from '../../../shared/outbound-mail'
import type { MailRecipientsView, MailRecipientView, OutboundMailView } from '../../../../shared/types/outbound-mail'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { DesktopShell } from '../ports'
import type { PdfOfPage } from '../../records/mail-attachments'
import type { PagesOfPdf } from '../doc-frames/pdf-pages'
import type { DraftFiles, MadePdfs } from './made-pdfs'
import { withRecordPdfsNow } from './record-pdfs'
import { safeLog, logCode, type SafeLog, logAnswerCode } from '../../app-log'

export interface OutboundMailDeps {
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  /** Per request (default 60 s: a send re-reads the calendar and the contacts' connector, then sends). */
  timeoutMs?: number
  /** 「開いて確かめる」 hands the saved PDF to the OS viewer. */
  shell?: Pick<DesktopShell, 'openPath'>
  /** Where opened files are saved (default: `<os temp>/acb-mail-files`); older ones are cleared. */
  filesDir?: () => string
  now?: () => number
  /** The PDFs this app made from documents (made-pdfs.ts). */
  madePdfs?: Pick<MadePdfs, 'mark' | 'refresh' | 'refusal'>
  /** The PDF of a record's document (record-pdfs.ts); absent: none is made again here. */
  pagePdf?: PdfOfPage
  /** The pages of a PDF as pictures (doc-frames/pdf-pages.ts); absent: the card shows none. */
  pdfPages?: PagesOfPdf
}

/** The card's send waits for a file's pages this long at most: fetched and drawn. */
const PAGES_WAIT_MS = 25_000

/** Opened files older than this are removed the next time a file is opened. */
const OPENED_FILE_TTL_MS = 24 * 60 * 60 * 1000

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/
const REF = /^r[0-9a-f]{24}$/
/** The connection was never made, so nothing reached the server: the only failures of a send that surely sent nothing. */
const NAME_NOT_FOUND = new Set(['ENOTFOUND', 'EAI_AGAIN'])
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'])
const neverReached = (e: unknown): boolean => {
  const cause = (e as { cause?: { code?: unknown; syscall?: unknown } } | null)?.cause
  // The same codes come from a connection already made (a route lost while the answer was awaited): only the connecting's own.
  return typeof cause?.code === 'string' && (NAME_NOT_FOUND.has(cause.code) || (NOT_CONNECTED.has(cause.code) && cause.syscall === 'connect'))
}
/** The one call that sends. */
const SEND_ROUTE = '/send'
const LOST: OutboundMailResult = { success: false, offline: true, code: SEND_RESULT_LOST, error: SEND_RESULT_LOST_TEXT }
/** 503s whose sentence is the server's own (a connector stopped), not an outage. */
const SAID_BY_SERVER = new Set(['GOOGLE_UNAVAILABLE', 'SLACK_UNAVAILABLE'])
const BAD: OutboundMailResult = { success: false, offline: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }

type Data = { draft?: OutboundMailView; outcome?: 'sent' | 'unknown'; message?: string; recipient?: MailRecipientView; page?: unknown } & Partial<MailRecipientsView>

export function createOutboundMailApi(deps: OutboundMailDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  const marked = (companyId: string, draft: OutboundMailView) => deps.madePdfs?.mark(companyId, draft) ?? draft

  const refused = { success: false as const, offline: false, error: 'ファイルを開けませんでした。' }

  /**
   * The one way a mail's file is read, to open it and to show it: the bytes the server will send, fetched with the session
   * (the server gives them to the draft's author alone), and only when they are a PDF whose sha256 is the one asked for —
   * the one the draft lists and the send carries. The bytes stay in main.
   */
  async function readAttachment(companyId: string, messageId: string, sha256: string, timeoutMs = deps.timeoutMs ?? 60_000): Promise<{ success: true; bytes: Uint8Array; name: string } | Extract<MailAttachmentOpenResult, { success: false }>> {
    if (!COMPANY.test(companyId) || !MESSAGE_ID_RE.test(messageId) || !isAttachmentId(sha256)) return refused
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return { success: false, offline: true, error: OUTBOUND_MAIL_OFFLINE_TEXT }
    let res: Response
    try {
      res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/outbound/${messageId}/attachments/${sha256}`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { Cookie: cookies.join('; ') },
      })
    } catch {
      log.warn('[outbound-mail] attachment: the server could not be reached')
      return { success: false, offline: true, error: OUTBOUND_MAIL_OFFLINE_TEXT }
    }
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null
      log.warn('[outbound-mail] attachment: answered', { status: res.status, code: logAnswerCode(typeof json?.code === 'string' ? json.code : null) })
      return {
        success: false, offline: res.status >= 500, error: typeof json?.error === 'string' && res.status < 500 ? json.error : refused.error,
        // ATTACHMENT_GONE: the card reads the draft again (its list then says which file to attach again).
        ...(json?.code === 'ATTACHMENT_GONE' ? { code: 'ATTACHMENT_GONE' } : {}),
      }
    }
    const whole = await res.arrayBuffer().catch(() => null)
    // Cut off on the way is not another file: said as offline.
    if (!whole) { log.warn('[outbound-mail] attachment: the answer was cut off'); return { success: false, offline: true, error: OUTBOUND_MAIL_OFFLINE_TEXT } }
    const bytes = new Uint8Array(whole)
    if (!looksLikePdf(bytes) || createHash('sha256').update(bytes).digest('hex') !== sha256) return { ...refused, code: ATTACHMENT_NOT_THE_SAME }
    return { success: true, bytes, name: sanitizeAttachmentName(nameFromDisposition(res.headers.get('content-disposition'))) ?? 'file.pdf' }
  }

  /** 「開いて確かめる」: saved under a fresh folder of the temp directory and opened with the OS viewer. */
  async function openAttachment(companyId: string, messageId: string, sha256: string): Promise<MailAttachmentOpenResult> {
    if (!deps.shell) return refused
    const file = await readAttachment(companyId, messageId, sha256)
    if (!file.success) return file
    try {
      const root = deps.filesDir?.() ?? path.join(os.tmpdir(), 'acb-mail-files')
      clearOld(root)
      const dir = path.join(root, randomBytes(8).toString('hex'))
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const saved = path.join(dir, file.name)
      fs.writeFileSync(saved, file.bytes, { mode: 0o600 })
      const problem = await deps.shell.openPath(saved)
      if (problem) { log.warn('[outbound-mail] attachment: the viewer did not open'); return refused }
      return { success: true }
    } catch {
      log.warn('[outbound-mail] attachment: could not be saved')
      return refused
    }
  }

  /** The file's pages as pictures; `pages: null`: it is the file, and its pages cannot be shown (too long, locked, broken). */
  async function attachmentPages(companyId: string, messageId: string, sha256: string): Promise<MailAttachmentPagesResult> {
    // One time for both, as the send waits for it: a file that comes late leaves the drawing only what is left.
    const ms = Math.min(deps.timeoutMs ?? PAGES_WAIT_MS, PAGES_WAIT_MS)
    const until = Date.now() + ms
    const file = await readAttachment(companyId, messageId, sha256, ms)
    return file.success ? { success: true, pages: await deps.pdfPages?.(file.bytes, until) ?? null } : file
  }

  /** Folders of files opened more than a day ago (best effort). */
  function clearOld(root: string) {
    const now = deps.now?.() ?? Date.now()
    let entries: string[] = []
    try { entries = fs.readdirSync(root) } catch { return }
    for (const e of entries) {
      try {
        const p = path.join(root, e)
        if (now - fs.statSync(p).mtimeMs > OPENED_FILE_TTL_MS) fs.rmSync(p, { recursive: true, force: true })
      } catch { /* in use: next time */ }
    }
  }

  async function request(companyId: string, messageId: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', suffix: string, body?: unknown, needsDraft = true): Promise<OutboundMailResult> {
    if (!COMPANY.test(companyId) || !MESSAGE_ID_RE.test(messageId)) return BAD
    return call(companyId, `/outbound/${messageId}${suffix}`, method, suffix || 'draft', body, needsDraft)
  }

  /** `path` below the company, built here from checked ids only; `label` names it in the log (no id, no content). `take`: main's own look at the answer, for what never goes to the renderer. */
  async function call(companyId: string, path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', label: string, body?: unknown, needsDraft = true, take?: (data: Data) => void): Promise<OutboundMailResult> {
    if (!COMPANY.test(companyId)) return BAD
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return { success: false, offline: true, code: null, error: OUTBOUND_MAIL_OFFLINE_TEXT }
    const sends = label === SEND_ROUTE
    let res: Response
    try {
      res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 60_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
    } catch (e) {
      log.warn('[outbound-mail] the server could not be reached', { method: logCode(method), op: logCode(label.replace(/^\//, '').replace(/\s+/g, '_')) })
      // A send whose answer is lost is not known to have failed: the card says so and asks the server again.
      return sends && !neverReached(e) ? LOST : { success: false, offline: true, code: null, error: OUTBOUND_MAIL_OFFLINE_TEXT }
    }
    const json = (await res.json().catch(() => null)) as { data?: Data; error?: unknown; code?: unknown; needsGoogleConsent?: unknown; draft?: OutboundMailView; alreadySent?: unknown } | null
    const data = json?.data
    if (res.ok && data && (data.draft || !needsDraft)) {
      take?.(data)
      return {
        success: true, draft: data.draft ? marked(companyId, data.draft) : data.draft as unknown as OutboundMailView,
        ...(data.outcome ? { outcome: data.outcome } : {}), ...(data.message ? { message: data.message } : {}),
        ...(data.recipient ? { recipient: data.recipient } : {}),
        ...(Array.isArray(data.recipients) ? { recipients: { recipients: data.recipients, unreadable: data.unreadable ?? [] } } : {}),
      }
    }
    const code = typeof json?.code === 'string' ? json.code : null
    log.warn('[outbound-mail] answered', { method: logCode(method), op: logCode(label.replace(/^\//, '').replace(/\s+/g, '_')), status: res.status, code: logAnswerCode(code) })
    // Taken but not answered: an error of the server or of what stands before it, or an answer cut off on the way.
    if (sends && (res.ok || (res.status >= 500 && !SAID_BY_SERVER.has(code ?? '')))) return LOST
    return {
      success: false, offline: res.status >= 500 && !SAID_BY_SERVER.has(code ?? ''), code,
      error: typeof json?.error === 'string' && (res.status < 500 || SAID_BY_SERVER.has(code ?? '')) ? json.error : `サーバーでエラーが起きました（HTTP ${res.status}）。`,
      ...(MAIL_CONSENTS.some(c => c === json?.needsGoogleConsent) ? { needsGoogleConsent: json!.needsGoogleConsent as MailConsent } : {}),
      ...(json?.draft ? { draft: marked(companyId, json.draft) } : {}),
      ...(code === 'ALREADY_SENT_FOR_SOURCE' ? { alreadySent: readAlreadySent(json?.alreadySent) ?? undefined } : {}),
    }
  }

  /** A record's document now (record-pdfs.ts); null when the server gave none. */
  async function recordDocument(companyId: string, messageId: string, ask: { recordId: string; plugin: string; document: string }): Promise<unknown> {
    let page: unknown = null
    await call(companyId, `/outbound/${messageId}/attachments`, 'POST', 'record document', { ask }, true, data => { page = data.page })
    return page
  }

  const refs = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= 20 && v.every(r => typeof r === 'string' && REF.test(r)))

  return {
    async get(companyId: string, messageId: string): Promise<OutboundMailResult> {
      const read = () => request(companyId, messageId, 'GET', '')
      const now = await read()
      if (!now.success) return now
      const files: DraftFiles = {
        read, attach: input => request(companyId, messageId, 'POST', '/attachments', input),
        remove: (sha256, version) => this.removeAttachment(companyId, messageId, sha256, version),
      }
      let draft = await deps.madePdfs?.refresh(companyId, now.draft, files) ?? now.draft
      if (deps.pagePdf) draft = await withRecordPdfsNow(draft, { files, pagePdf: deps.pagePdf, documentNow: ask => recordDocument(companyId, messageId, ask) })
      return { ...now, draft: marked(companyId, draft) }
    },
    recipients: (companyId: string, messageId: string) => request(companyId, messageId, 'GET', '/recipients', undefined, false),
    update(companyId: string, messageId: string, edit: MailDraftEdit, conversationId?: string) {
      if (!edit || typeof edit !== 'object' || !Number.isInteger(edit.expectedVersion) || !refs(edit.toRefs) || !refs(edit.ccRefs)) return Promise.resolve(BAD)
      if ((edit.subject !== undefined && typeof edit.subject !== 'string') || (edit.body !== undefined && typeof edit.body !== 'string')) return Promise.resolve(BAD)
      const body = {
        expectedVersion: edit.expectedVersion, ...(edit.toRefs ? { toRefs: edit.toRefs } : {}), ...(edit.ccRefs ? { ccRefs: edit.ccRefs } : {}),
        ...(edit.subject !== undefined ? { subject: edit.subject } : {}), ...(edit.body !== undefined ? { body: edit.body } : {}),
        ...(typeof conversationId === 'string' && conversationId.length > 0 && conversationId.length <= 200 ? { conversationId } : {}),
      }
      return request(companyId, messageId, 'PUT', '', body)
    },
    addRecipient(companyId: string, messageId: string, email: string, name?: string) {
      if (typeof email !== 'string' || email.length > 254 || (name !== undefined && (typeof name !== 'string' || name.length > 100))) return Promise.resolve(BAD)
      return request(companyId, messageId, 'POST', '/recipients', { email, ...(name ? { name } : {}) })
    },
    async send(companyId: string, messageId: string, hash: string, awaitReply?: MailAwaitReply | null, attachmentsShown?: string[] | null, resendReason?: string | null, leaveUnfilled?: boolean, asOfShown?: string[] | null, recipientsShown?: string[] | null, earlierShown?: string | null): Promise<OutboundMailResult> {
      if (!isContentHash(hash)) return Promise.resolve(BAD)
      // 「返事を待つ」: a day only (the server checks it is today … 180 days ahead); anything else never leaves.
      if (awaitReply !== undefined && awaitReply !== null && !isAwaitReply(awaitReply)) return Promise.resolve(BAD)
      // The files the card showed: their sha256 only (the server sends a version with files only when it gets them).
      if (attachmentsShown !== undefined && attachmentsShown !== null && !isShownAttachments(attachmentsShown)) return Promise.resolve(BAD)
      // 「それでも送る」: one line of the person's own words (the server checks it again).
      if (resendReason !== undefined && resendReason !== null && !isResendReason(resendReason)) return Promise.resolve(BAD)
      if (recipientsShown !== undefined && recipientsShown !== null && !isShownRecipients(recipientsShown)) return BAD
      if (earlierShown !== undefined && !isShownEarlier(earlierShown)) return BAD
      // Nothing is made here: the card reads the draft again (`get`), which makes the new PDF, and shows it before another press.
      // `asOfShown`: the files this very card says are as of their time (another card may not have said so).
      if (asOfShown !== undefined && asOfShown !== null && !isShownAttachments(asOfShown)) return BAD
      // A document changed since, or still marked 「要確認」 (the text's own marks are the server's to refuse).
      const held = attachmentsShown ? await deps.madePdfs?.refusal(companyId, attachmentsShown, { asOfShown: asOfShown ?? [], leaveUnfilled: leaveUnfilled === true }) : null
      if (held) return { success: false, offline: false, ...held }
      return request(companyId, messageId, 'POST', SEND_ROUTE, {
        hash, ...(awaitReply ? { awaitReply: { until: awaitReply.until } } : {}), ...(attachmentsShown && attachmentsShown.length > 0 ? { attachmentsShown: [...attachmentsShown] } : {}),
        ...(resendReason ? { resendReason } : {}),
        ...(recipientsShown ? { recipientsShown: [...recipientsShown] } : {}),
        // null says 「none was shown」: only an app that knows no earlier message leaves it out.
        ...(earlierShown !== undefined ? { earlierShown } : {}),
        // The second yes for a place left unfilled: exactly `true`, or it is not said.
        ...(leaveUnfilled === true ? { leaveUnfilled } : {}),
      })
    },
    removeAttachment(companyId: string, messageId: string, sha256: string, expectedVersion: number) {
      if (!isAttachmentId(sha256) || !Number.isInteger(expectedVersion) || expectedVersion < 1) return Promise.resolve(BAD)
      return request(companyId, messageId, 'DELETE', `/attachments/${sha256}?expectedVersion=${expectedVersion}`)
    },
    openAttachment,
    attachmentPages,
    resolve(companyId: string, messageId: string, sent: boolean) {
      if (typeof sent !== 'boolean') return Promise.resolve(BAD)
      return request(companyId, messageId, 'POST', '/resolve', { sent })
    },
    discard: (companyId: string, messageId: string) => request(companyId, messageId, 'POST', '/discard', {}),
    /** The people of a 連絡's thread (source `thread`), read now by the server with the member's own mailbox. */
    replyRecipients(companyId: string, interactionId: string) {
      if (typeof interactionId !== 'string' || !INTERACTION_ID_RE.test(interactionId)) return Promise.resolve(BAD)
      return call(companyId, '/outbound-recipients', 'POST', 'reply recipients', { interactionId }, false)
    },
    /**
     * A reply the member wrote on the 連絡's card, made as their own draft (`POST /outbound { interactionId }`, the route
     * the AI's drafts take too): only the reply's body, the thread's refs and a subject leave — never an address, a
     * meeting, a まとまり, a task or 「返事を待つ」. The text goes exactly as typed (the server checks it again).
     */
    createReply(companyId: string, interactionId: string, reply: MailReplyInput) {
      if (typeof interactionId !== 'string' || !INTERACTION_ID_RE.test(interactionId) || !reply || typeof reply !== 'object') return Promise.resolve(BAD)
      if (typeof reply.body !== 'string' || reply.body.length === 0 || reply.body.length > MAIL_LIMITS.body || !refs(reply.toRefs)) return Promise.resolve(BAD)
      if (reply.subject !== undefined && (typeof reply.subject !== 'string' || reply.subject.length > MAIL_LIMITS.subject)) return Promise.resolve(BAD)
      return call(companyId, '/outbound', 'POST', 'reply', {
        interactionId, body: reply.body, ...(reply.toRefs && reply.toRefs.length > 0 ? { toRefs: [...reply.toRefs] } : {}),
        ...(reply.subject !== undefined ? { subject: reply.subject } : {}),
      })
    },
  }
}

/** The file name of `Content-Disposition: attachment; filename*=UTF-8''…` (then made plain again by the caller). */
function nameFromDisposition(header: string | null): string | null {
  const m = header ? /filename\*=UTF-8''([^;\s]+)/i.exec(header) : null
  if (!m) return null
  try { return decodeURIComponent(m[1]) } catch { return null }
}

export function registerOutboundMailIpc(ipc: IpcRegistrar, deps: OutboundMailDeps) {
  const api = createOutboundMailApi(deps)
  ipc.handle('outboundMail:get', (_event, companyId, messageId) => api.get(companyId, messageId))
  ipc.handle('outboundMail:recipients', (_event, companyId, messageId) => api.recipients(companyId, messageId))
  ipc.handle('outboundMail:update', (_event, companyId, messageId, edit, conversationId) => api.update(companyId, messageId, edit, conversationId))
  ipc.handle('outboundMail:addRecipient', (_event, companyId, messageId, email, name) => api.addRecipient(companyId, messageId, email, name))
  ipc.handle('outboundMail:send', (_event, companyId, messageId, hash, awaitReply, attachmentsShown, resendReason, leaveUnfilled, asOfShown, recipientsShown, earlierShown) => api.send(companyId, messageId, hash, awaitReply, attachmentsShown, resendReason, leaveUnfilled, asOfShown, recipientsShown, earlierShown))

  ipc.handle('outboundMail:openAttachment', (_event, companyId, messageId, sha256) => api.openAttachment(companyId, messageId, sha256))
  ipc.handle('outboundMail:attachmentPages', (_event, companyId, messageId, sha256) => api.attachmentPages(companyId, messageId, sha256))
  ipc.handle('outboundMail:removeAttachment', (_event, companyId, messageId, sha256, expectedVersion) => api.removeAttachment(companyId, messageId, sha256, expectedVersion))
  ipc.handle('outboundMail:resolve', (_event, companyId, messageId, sent) => api.resolve(companyId, messageId, sent))
  ipc.handle('outboundMail:discard', (_event, companyId, messageId) => api.discard(companyId, messageId))
  ipc.handle('outboundMail:replyRecipients', (_event, companyId, interactionId) => api.replyRecipients(companyId, interactionId))
  ipc.handle('outboundMail:createReply', (_event, companyId, interactionId, reply) => api.createReply(companyId, interactionId, reply))
}
