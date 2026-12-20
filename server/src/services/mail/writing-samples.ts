/**
 * 「返事の下書きを、わたしの書き方に合わせる」 on the server (owner decision 2026-11-28; shared/core/writing-style.ts).
 * The server keeps nothing: it hands a member their own newest sent messages, read now through the connector that
 * serves a role with the optional capability `sent_samples` (ports/sent-samples.ts), so their PC can make the
 * summary; and it tells which summary fits a thread (connector id × 身内 / よそ). It never names a tool: a
 * connector registers its reader under its id, the role resolver says which one serves the company now.
 *
 *   sources(member)            the connectors that could hand samples, and whether the member's permission reads now
 *   samples(member, connector) that connector's samples (only one serving a role now, only while readable)
 *   history(member, connector, after, page)  one page of the member's own messages of the last months (a connector with
 *                              the optional `history`, its permission on)
 *   setHistory(member, on)     the member's history permission of every serving connector on / off (their account)
 *   keyForThread(member, …)    the summary key for a reply into a thread of a role (null: none fits)
 */
import { hasRoleCapability, type ConnectorRole } from '../../../shared/core/connector-roles'
import { isWritingConnectorId, WRITING_SAMPLES_MAX, type WritingAudience } from '../../../shared/core/writing-style'
import type { WritingHistoryPage, WritingSamplesView, WritingSourcesView } from '../../../shared/types/writing-style'
import type { SentSamplesReader, ThreadParty } from '../../ports/sent-samples'
import type { ConnectorRoles } from '../connector-roles'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'

/** The roles whose connector may carry the capability, in the order the sources are listed. */
const ROLES_WITH_SAMPLES: readonly ConnectorRole[] = ['mail', 'chat']
const READ_OPERATION: Record<string, string> = { mail: 'read', chat: 'receive' }

export const WRITING_SOURCE_NOT_FOUND = { error: 'この書き方の読み先は使えません。', code: 'WRITING_SOURCE_NOT_FOUND' }
export const WRITING_SOURCE_NOT_READABLE = { error: '送ったメッセージを読む許可がないか、オフになっています。', code: 'WRITING_SOURCE_NOT_READABLE' }
export const WRITING_SOURCE_UNAVAILABLE = { error: 'いまは送ったメッセージを読めません。少し待ってからもう一度試してください。', code: 'WRITING_SOURCE_UNAVAILABLE' }
export const WRITING_HISTORY_OFF = { error: '過去のメッセージを探す許可がないか、オフになっています。', code: 'WRITING_HISTORY_OFF' }
export const WRITING_SOURCE_BUSY = { error: 'いまは混み合っています。少し待ってからもう一度試してください。', code: 'WRITING_SOURCE_BUSY' }
export const WRITING_HISTORY_BAD = { error: '日付かページの形が正しくありません。', code: 'WRITING_HISTORY_BAD' }

export interface WritingSamplesDeps {
  roles: Pick<ConnectorRoles, 'resolve'>
  /** The connector's name as people know it (its declaration's label), else the id. */
  labelOf(connectorId: string): string
}

export function createWritingSamples(deps: WritingSamplesDeps) {
  const readers = new Map<string, SentSamplesReader>()

  /** The connector serving `role` now in the company, when it declares `sent_samples` and registered a reader. */
  async function servingFor(companyId: string, role: ConnectorRole): Promise<{ connectorId: string; reader: SentSamplesReader } | null> {
    const resolved = await deps.roles.resolve(companyId, role, READ_OPERATION[role])
    if (!resolved.ok || !hasRoleCapability(resolved, 'sent_samples')) return null
    const reader = readers.get(resolved.connectorId)
    return reader ? { connectorId: resolved.connectorId, reader } : null
  }

  /** The reader of `connectorId` when it serves one of the roles in this company now (never another one registered). */
  async function servingReader(member: Member, connectorId: string): Promise<SentSamplesReader | null> {
    for (const role of ROLES_WITH_SAMPLES) {
      const s = await servingFor(member.companyId, role)
      if (s && s.connectorId === connectorId) return s.reader
    }
    return null
  }

  return {
    /** A connector registers its reader once at start-up (composition). */
    register(connectorId: string, reader: SentSamplesReader): void {
      if (!isWritingConnectorId(connectorId)) throw new Error(`Bad connector id for sent samples: ${connectorId}`)
      if (readers.has(connectorId)) throw new Error(`Sent samples registered twice: ${connectorId}`)
      readers.set(connectorId, reader)
    },

    async sources(member: Member): Promise<Outcome<WritingSourcesView>> {
      const seen = new Set<string>()
      const sources: WritingSourcesView['sources'] = []
      for (const role of ROLES_WITH_SAMPLES) {
        const s = await servingFor(member.companyId, role)
        if (!s || seen.has(s.connectorId)) continue
        seen.add(s.connectorId)
        let readable = false
        try { readable = await s.reader.readable(member.companyId, member.userId) } catch { readable = false }
        let history: Awaited<ReturnType<NonNullable<SentSamplesReader['historyState']>>> = null
        if (readable && s.reader.history && s.reader.historyState) {
          try { history = await s.reader.historyState(member.companyId, member.userId) } catch { history = null }
        }
        sources.push({ connectorId: s.connectorId, label: deps.labelOf(s.connectorId), readable, ...(history ? { history } : {}) })
      }
      return ok({ sources })
    },

    async samples(member: Member, connectorId: unknown): Promise<Outcome<WritingSamplesView>> {
      if (!isWritingConnectorId(connectorId)) return refuse('not-found', WRITING_SOURCE_NOT_FOUND.error, { code: WRITING_SOURCE_NOT_FOUND.code })
      const serving = await servingReader(member, connectorId)
      if (!serving) return refuse('not-found', WRITING_SOURCE_NOT_FOUND.error, { code: WRITING_SOURCE_NOT_FOUND.code })
      let readable = false
      try { readable = await serving.readable(member.companyId, member.userId) } catch { readable = false }
      if (!readable) return refuse('conflict', WRITING_SOURCE_NOT_READABLE.error, { code: WRITING_SOURCE_NOT_READABLE.code })
      const r = await serving.recentSent(member.companyId, member.userId, WRITING_SAMPLES_MAX).catch(() => ({ ok: false as const, reason: 'unavailable' as const }))
      if (!r.ok) {
        return r.reason === 'not-allowed'
          ? refuse('conflict', WRITING_SOURCE_NOT_READABLE.error, { code: WRITING_SOURCE_NOT_READABLE.code })
          : refuse('unavailable', WRITING_SOURCE_UNAVAILABLE.error, { code: WRITING_SOURCE_UNAVAILABLE.code })
      }
      return ok({ connectorId, samples: r.samples.slice(0, WRITING_SAMPLES_MAX) })
    },

    /**
     * One page of the member's own messages of the last months: the same checks as `samples` (serving now, readable),
     * then the connector's own history read (its permission on). Distinct answers: not readable at all (409
     * WRITING_SOURCE_NOT_READABLE: the PC drops that connector's summaries) vs only the history's permission missing or
     * off (409 WRITING_HISTORY_OFF: the PC reads the newest as before).
     */
    async history(member: Member, connectorId: unknown, after: unknown, page: unknown): Promise<Outcome<WritingHistoryPage>> {
      if (!isWritingConnectorId(connectorId)) return refuse('not-found', WRITING_SOURCE_NOT_FOUND.error, { code: WRITING_SOURCE_NOT_FOUND.code })
      const serving = await servingReader(member, connectorId)
      if (!serving) return refuse('not-found', WRITING_SOURCE_NOT_FOUND.error, { code: WRITING_SOURCE_NOT_FOUND.code })
      if (typeof after !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(after) || typeof page !== 'string' || !/^[1-9]\d?$/.test(page)) {
        return refuse('bad-request', WRITING_HISTORY_BAD.error, { code: WRITING_HISTORY_BAD.code })
      }
      let readable = false
      try { readable = await serving.readable(member.companyId, member.userId) } catch { readable = false }
      if (!readable) return refuse('conflict', WRITING_SOURCE_NOT_READABLE.error, { code: WRITING_SOURCE_NOT_READABLE.code })
      if (!serving.history) return refuse('conflict', WRITING_HISTORY_OFF.error, { code: WRITING_HISTORY_OFF.code })
      const r = await serving.history(member.companyId, member.userId, { afterDay: after, page: Number(page) })
        .catch(() => ({ ok: false as const, reason: 'unavailable' as const }))
      if (r.ok) return ok({ connectorId, samples: r.samples, next: r.next, total: r.total })
      if (r.reason === 'not-allowed') return refuse('conflict', WRITING_SOURCE_NOT_READABLE.error, { code: WRITING_SOURCE_NOT_READABLE.code })
      if (r.reason === 'history-off') return refuse('conflict', WRITING_HISTORY_OFF.error, { code: WRITING_HISTORY_OFF.code })
      if (r.reason === 'busy') return refuse('rate-limited', WRITING_SOURCE_BUSY.error, { code: WRITING_SOURCE_BUSY.code, retryAfterSeconds: Math.max(1, Math.ceil(r.retryAfterSeconds ?? 60)) })
      return refuse('unavailable', WRITING_SOURCE_UNAVAILABLE.error, { code: WRITING_SOURCE_UNAVAILABLE.code })
    },

    /** PUT /me/writing-history { on }: the member's own history permission of every serving connector (their account, D7). */
    async setHistory(member: Member, body: unknown): Promise<Outcome<WritingSourcesView>> {
      const on = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).on : undefined
      if (typeof on !== 'boolean') return refuse('bad-request', 'on must be true or false', { code: 'WRITING_HISTORY_BAD' })
      // Off reaches every registered connector, also one not serving now (an administrator turned it off meanwhile: it
      // must not search again when turned back on); on only the ones serving now.
      const targets = new Map<string, SentSamplesReader>()
      if (on) {
        for (const role of ROLES_WITH_SAMPLES) {
          const s = await servingFor(member.companyId, role)
          if (s) targets.set(s.connectorId, s.reader)
        }
      } else {
        for (const [id, reader] of readers) targets.set(id, reader)
      }
      for (const reader of targets.values()) {
        if (!reader.setHistory) continue
        try { await reader.setHistory(member.companyId, member.userId, on) } catch { /* the next sources read says how it is */ }
      }
      return this.sources(member)
    },

    /**
     * Which summary fits a reply into a thread the member just read through `role`: the connector serving the
     * role now (with the capability) and its judgement of the other side. Null when none (no capability, no
     * reader, it cannot tell): the AI then drafts as before.
     */
    async keyForThread(member: Member, role: ConnectorRole, thread: readonly ThreadParty[]): Promise<{ connectorId: string; audience: WritingAudience } | null> {
      const s = await servingFor(member.companyId, role).catch(() => null)
      if (!s) return null
      let audience: WritingAudience | null = null
      try { audience = s.reader.audienceOf(member.companyId, member.userId, thread) } catch { audience = null }
      return audience ? { connectorId: s.connectorId, audience } : null
    },
  }
}

export type WritingSamples = ReturnType<typeof createWritingSamples>
