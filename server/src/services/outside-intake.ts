/**
 * The outside intake (`.claude/rules/outside-events.md`, PR 1): a mouth an outside service sends its events to, and
 * the owner / admin side of it. Nothing runs on an event yet — it is checked, kept once, and shown to owners and
 * admins.
 *
 * This module never names a service: which events and fields a service sends, and the names of its signature
 * headers, are its connector's declaration (`events`, `signature`); the envelope and the scheme are ACB's standard
 * (`shared/core/outside-events.ts`).
 *
 * `receive`'s order (each step answers before anything after it runs; nothing is written before the signature):
 * the ids' shape (401) → the size (413) → the vault on (503: server-wide, says nothing of the company) → the intake in
 * that company only, its connector installed with the very package on the shelf, a contract-3 connector declaring the
 * scheme, still on the connection the secret was made for (else the same empty 401) → the signature with the intake's
 * own secret within the declared window (401) → the switches: the intake on, the connector on, the operator's stop
 * (503) → the envelope against the declared events (400) → after the last await, in one synchronous stretch: what was
 * decided on is read again (intake on, same secret, same install — a stop or a new secret made meanwhile wins), then
 * one transaction: a second delivery (200 duplicate), the limits (429), kept (200).
 */
import { outsideName } from './outside-words'
import {
  OUTSIDE_EVENT_MAX_BYTES, OUTSIDE_SIGNATURE_PREFIX, outsideSignatureHeadersOk, outsideSignedText, outsideTimestampFresh,
  outsideWindowSeconds, readOutsideEnvelope, type OutsideEventError,
} from '../../shared/core/outside-events'
import type { PluginManifest } from '../../shared/core/plugins'
import type { OutsideEventView, OutsideIntakeCreated, OutsideIntakeProblem, OutsideIntakeView, OutsideIntakesAnswer } from '../../shared/types/outside-intake'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { OutsideIntakeRow } from '../ports/outside-intake'
import type { SealedSecret } from '../ports/secret-cipher'
import type { PluginInstallRow } from '../ports/plugins'
import type { HmacSigner } from '../ports/slack'
import { requireFullAccess, type Member } from './access'
import type { BrokerVault, ConnectorSecretContext } from './broker-vault'
import { ok, refuse, type Outcome } from './outcome'
import type { PluginShelf } from './plugin-shelf'
import { CALL_SIGNATURE_SCHEMES } from '../../shared/core/plugin-declaration'

/** Events one intake takes in a minute. */
export const OUTSIDE_PER_MINUTE = 120
/** Events a company takes in 24 hours, all intakes together. */
export const OUTSIDE_PER_DAY = 5000
/** Events are kept this long (the duplicate check needs only the signature's window). */
export const OUTSIDE_KEEP_DAYS = 30
const RECENT_EVENTS = 50
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/
const PLUGIN_ID_MAX = 40
const RETRY_AFTER_LIMIT_SECONDS = 60
const RETRY_AFTER_STOPPED_SECONDS = 300

const FORBIDDEN = '外からの知らせの受け口は、持ち主と管理者だけが扱えます'
const NOT_FOUND = { error: 'この受け口はありません', code: 'INTAKE_NOT_FOUND' }

export type OutsideReceiveAnswer =
  | { status: 200; json: { ok: true; duplicate?: true } }
  | { status: 400 | 429 | 503; json: { error: OutsideEventError }; retryAfterSeconds?: number }
  | { status: 401 | 413 }

export interface OutsideIntakeDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  hmac: HmacSigner
  vault: Pick<BrokerVault, 'status' | 'sealConnector' | 'openConnector'>
  shelf: Pick<PluginShelf, 'find' | 'isStopped'>
  /** The server's public origin (the URL handed to the outside service). */
  publicUrl(): string
  /** Warnings: reason codes and ids only, never a body, header or secret. Default console. */
  log?: Pick<Console, 'warn'>
}

type Connector = { install: PluginInstallRow; manifest: PluginManifest & { calling: NonNullable<PluginManifest['calling']> & { signature: NonNullable<NonNullable<PluginManifest['calling']>['signature']> } } }

const sealContext = (companyId: string, intakeId: string): ConnectorSecretContext => ({ purpose: 'acb-outside-intake', companyId, id: intakeId })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function createOutsideIntake(deps: OutsideIntakeDeps) {
  const { companyData, clock, ids, hmac, vault, shelf } = deps
  const log = deps.log ?? console

  /** The connector the intake reads, as installed now: its declaration, whatever its switches say. */
  function connectorOf(companyId: string, pluginId: string, boundTo: string | null): { ok: true; c: Connector } | { ok: false; problem: OutsideIntakeProblem } {
    const install = companyData.forCompany(companyId).plugins.install(pluginId)
    if (!install) return { ok: false, problem: 'connector-missing' }
    const found = shelf.find(companyId, pluginId, install.version)
    if (!found || found.pkg.manifest.role !== 'connector') return { ok: false, problem: 'connector-missing' }
    if (found.fingerprint !== install.fingerprint) return { ok: false, problem: 'package-changed' }
    const manifest = found.pkg.manifest
    const signature = manifest.calling?.signature
    // The one scheme this build verifies; a scheme added later is verified only by code written for it.
    if (!signature || signature.scheme !== CALL_SIGNATURE_SCHEMES[0] || outsideWindowSeconds(signature.maxAge) === null) return { ok: false, problem: 'no-signature' }
    // The secret was made for one outside account: after a new connection it authenticates nothing until renewed.
    if (boundTo !== null && install.connectionId !== boundTo) return { ok: false, problem: 'connection-changed' }
    return { ok: true, c: { install, manifest: manifest as Connector['manifest'] } }
  }

  /** The switches, after the signature: the intake, the connector's own, the operator's stop file. */
  async function stopped(row: OutsideIntakeRow, c: Connector): Promise<OutsideIntakeProblem | null> {
    if (!row.enabled) return 'off'
    if (!c.install.enabled) return 'connector-off'
    if (await shelf.isStopped(c.install.pluginId, c.install.version)) return 'connector-stopped'
    return null
  }

  async function problemOf(companyId: string, row: OutsideIntakeRow): Promise<OutsideIntakeProblem | null> {
    if (!vault.status().enabled) return 'vault-off'
    const c = connectorOf(companyId, row.pluginId, row.connectionId)
    if (!c.ok) return c.problem
    if (await openSecret(companyId, row.id) === null) return 'secret-unreadable'
    return stopped(row, c.c)
  }

  /** The intake's sealed secret as stored now; null when missing or unreadable. */
  function sealedOf(companyId: string, intakeId: string): SealedSecret | null {
    try {
      return companyData.forCompany(companyId).outsideIntake.sealedSecret(intakeId)
    } catch {
      return null
    }
  }

  /** The intake's secret, opened from the vault; null when the row or its seal is unreadable. Never logged. */
  async function openSecret(companyId: string, intakeId: string, sealed = sealedOf(companyId, intakeId)): Promise<string | null> {
    try {
      return sealed ? await vault.openConnector(sealContext(companyId, intakeId), sealed) : null
    } catch {
      return null
    }
  }

  const urlOf = (companyId: string, intakeId: string) =>
    `${deps.publicUrl().replace(/\/+$/, '')}/api/outside-events/${encodeURIComponent(companyId)}/${encodeURIComponent(intakeId)}`

  async function viewOf(companyId: string, row: OutsideIntakeRow): Promise<OutsideIntakeView> {
    const install = companyData.forCompany(companyId).plugins.install(row.pluginId)
    const manifest = install ? shelf.find(companyId, row.pluginId, install.version)?.pkg.manifest : undefined
    return {
      id: row.id, pluginId: row.pluginId, label: manifest ? outsideName(manifest) : row.pluginId, url: urlOf(companyId, row.id),
      enabled: row.enabled, problem: await problemOf(companyId, row), eventTypes: Object.keys(manifest?.events ?? {}),
      createdAt: row.createdAt, createdBy: row.createdBy, secretSetAt: row.secretSetAt, secretSetBy: row.secretSetBy,
      updatedAt: row.updatedAt, updatedBy: row.updatedBy,
    }
  }

  const stop = (): OutsideReceiveAnswer => ({ status: 503, json: { error: 'STOPPED' }, retryAfterSeconds: RETRY_AFTER_STOPPED_SECONDS })

  return {
    /**
     * One delivery from outside. `header` reads a request header by name (any case); `rawBody` is the body exactly
     * as received (the signature covers it). Never logs or keeps the body, a header or the secret.
     */
    async receive(companyId: string, intakeId: string, header: (name: string) => string | undefined, rawBody: string): Promise<OutsideReceiveAnswer> {
      if (!ID_RE.test(companyId) || !ID_RE.test(intakeId)) return { status: 401 }
      if (Buffer.byteLength(rawBody, 'utf8') > OUTSIDE_EVENT_MAX_BYTES) return { status: 413 }
      // Server-wide: without the vault no secret opens, for any company.
      if (!vault.status().enabled) return stop()

      const store = companyData.forCompany(companyId).outsideIntake
      const row = store.intake(intakeId)
      if (!row) return { status: 401 }
      // Not logged: an unsigned caller could fill the log. The admin's list shows the problem.
      const found = connectorOf(companyId, row.pluginId, row.connectionId)
      if (!found.ok) return { status: 401 }
      const { c } = found
      const signature = c.manifest.calling.signature
      const timestamp = header(signature.timestampHeader)
      const given = header(signature.header)
      const windowSeconds = outsideWindowSeconds(signature.maxAge) as number
      if (!outsideSignatureHeadersOk(timestamp, given) || !outsideTimestampFresh(timestamp as string, clock.nowMs(), windowSeconds)) return { status: 401 }
      const sealedSeen = sealedOf(companyId, row.id)
      const secret = await openSecret(companyId, row.id, sealedSeen)
      if (secret === null || sealedSeen === null) return { status: 401 }
      const expected = `${OUTSIDE_SIGNATURE_PREFIX}${hmac.sha256Hex(secret, outsideSignedText(timestamp as string, rawBody))}`
      if (!hmac.same(expected, given as string)) return { status: 401 }

      // Signed by the intake's own secret: from here the answers may say why.
      const off = await stopped(row, c)
      if (off) return stop()

      let parsed: unknown
      try { parsed = JSON.parse(rawBody) } catch { return { status: 400, json: { error: 'BAD_ENVELOPE' } } }
      const declared: Record<string, string[]> = {}
      for (const [name, e] of Object.entries(c.manifest.events ?? {})) declared[name] = Object.keys(e.fields)
      const read = readOutsideEnvelope(parsed, declared)
      if (!read.ok) return { status: 400, json: { error: read.error } }

      // After the last await: read again what was decided on, in the same synchronous stretch as the write, so a stop
      // or a new secret made while this delivery waited wins (server.md: a stop always wins).
      const rowNow = store.intake(row.id)
      if (!rowNow || sealedOf(companyId, row.id)?.ciphertext !== sealedSeen.ciphertext || rowNow.connectionId !== row.connectionId) return { status: 401 }
      const installNow = companyData.forCompany(companyId).plugins.install(c.install.pluginId)
      if (!rowNow.enabled || !installNow || !installNow.enabled || installNow.version !== c.install.version
        || installNow.fingerprint !== c.install.fingerprint || installNow.connectionId !== row.connectionId) return stop()

      const nowMs = clock.nowMs()
      const iso = (ms: number) => new Date(ms).toISOString()
      const taken = store.take({
        id: ids.newId(), pluginId: c.install.pluginId, connectionId: row.connectionId, intakeId: row.id,
        externalId: read.event.externalId, type: read.event.type, occurredAt: read.event.occurredAt, receivedAt: iso(nowMs),
        fields: JSON.stringify(read.event.fields),
      }, {
        minuteFrom: iso(nowMs - 60_000), perMinute: OUTSIDE_PER_MINUTE,
        dayFrom: iso(nowMs - 24 * 3_600_000), perDay: OUTSIDE_PER_DAY,
        keepFrom: iso(nowMs - OUTSIDE_KEEP_DAYS * 24 * 3_600_000),
      })
      if (taken === 'over-limit') {
        log.warn(`[outside-intake] over the limit company=${companyId} intake=${row.id}`)
        return { status: 429, json: { error: 'OVER_LIMIT' }, retryAfterSeconds: RETRY_AFTER_LIMIT_SECONDS }
      }
      return taken === 'duplicate' ? { status: 200, json: { ok: true, duplicate: true } } : { status: 200, json: { ok: true } }
    },

    /** The company's intakes and its newest events (owners and admins). */
    async list(member: Member): Promise<Outcome<OutsideIntakesAnswer>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      const store = companyData.forCompany(member.companyId).outsideIntake
      const intakes = await Promise.all(store.intakes().map(r => viewOf(member.companyId, r)))
      const events: OutsideEventView[] = store.recentEvents(RECENT_EVENTS).map(e => ({
        id: e.id, pluginId: e.pluginId, intakeId: e.intakeId, externalId: e.externalId, type: e.type,
        occurredAt: e.occurredAt, receivedAt: e.receivedAt, fields: JSON.parse(e.fields) as OutsideEventView['fields'],
      }))
      return ok({ intakes, events })
    },

    /** A new intake for a connector whose declaration has a signature; its secret is answered this once. */
    async create(member: Member, body: unknown): Promise<Outcome<OutsideIntakeCreated>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      if (!isObj(body) || typeof body.pluginId !== 'string' || body.pluginId.length === 0 || body.pluginId.length > PLUGIN_ID_MAX) {
        return refuse('bad-request', 'Body: { pluginId }')
      }
      const pluginId = body.pluginId
      if (!vault.status().enabled) return refuse('unavailable', '鍵の金庫が使えないため、受け口を作れません', { code: 'BROKER_OFF' })
      const c = connectorOf(member.companyId, pluginId, null)
      if (!c.ok) return refuse('conflict', 'このつなぎ先は、外からの知らせを受け取れません（署名のやり方が宣言されていません）', { code: 'INTAKE_NOT_POSSIBLE', problem: c.problem })
      const store = companyData.forCompany(member.companyId).outsideIntake
      if (store.byPlugin(pluginId)) return refuse('conflict', 'このつなぎ先の受け口は、もうあります', { code: 'INTAKE_EXISTS' })
      const at = clock.now()
      const row: OutsideIntakeRow = {
        id: ids.newId(), pluginId, connectionId: c.c.install.connectionId, enabled: true, createdAt: at, createdBy: member.userId,
        secretSetAt: at, secretSetBy: member.userId, updatedAt: at, updatedBy: member.userId,
      }
      const secret = ids.newToken()
      const sealed = await vault.sealConnector(sealContext(member.companyId, row.id), secret)
      if (!store.add(row, sealed)) return refuse('conflict', 'このつなぎ先の受け口は、もうあります', { code: 'INTAKE_EXISTS' })
      return ok({ intake: await viewOf(member.companyId, row), secret })
    },

    /** A new secret for the intake, answered this once; the old one stops at once. */
    async rotateSecret(member: Member, intakeId: string): Promise<Outcome<OutsideIntakeCreated>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      const store = companyData.forCompany(member.companyId).outsideIntake
      const row = ID_RE.test(intakeId) ? store.intake(intakeId) : null
      if (!row) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      if (!vault.status().enabled) return refuse('unavailable', '鍵の金庫が使えないため、秘密を作り直せません', { code: 'BROKER_OFF' })
      const secret = ids.newToken()
      const sealed = await vault.sealConnector(sealContext(member.companyId, row.id), secret)
      const at = clock.now()
      // The new secret is for the connector's connection of now (after a new connection, the explicit renewal).
      const connectionId = companyData.forCompany(member.companyId).plugins.install(row.pluginId)?.connectionId ?? row.connectionId
      if (!store.replaceSecret(row.id, sealed, connectionId, at, member.userId)) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      return ok({ intake: await viewOf(member.companyId, store.intake(row.id) as OutsideIntakeRow), secret })
    },

    /** The intake's own switch: off, nothing more is taken from the next delivery on. */
    async setEnabled(member: Member, intakeId: string, body: unknown): Promise<Outcome<OutsideIntakeView>> {
      const who = requireFullAccess(member, FORBIDDEN)
      if (!who.ok) return who
      if (!isObj(body) || typeof body.enabled !== 'boolean') return refuse('bad-request', 'Body: { enabled: boolean }')
      const store = companyData.forCompany(member.companyId).outsideIntake
      if (!ID_RE.test(intakeId) || !store.setEnabled(intakeId, body.enabled, clock.now(), member.userId)) {
        return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      }
      return ok(await viewOf(member.companyId, store.intake(intakeId) as OutsideIntakeRow))
    },
  }
}

export type OutsideIntake = ReturnType<typeof createOutsideIntake>
