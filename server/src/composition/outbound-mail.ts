/**
 * Outbound mail's wiring (outbound-mail.md): a person sends with their own permission (the role
 * メールを送る), the AI drafts only. Part of the composition root (src/composition.ts calls
 * `wireOutboundMail` once, right after `wireMeetings`; the inbox's `onReplySent` /
 * `onAwaitingReply` hooks stay bound there, next to the lanes); like composition.ts, this module
 * may import adapters.
 */
import { sha256Bytes, sha256TokenDigest } from '../adapters/system'
import { mailDailySendLimit } from '../lib/config'
import type { CompanyRepository } from '../ports/companies'
import type { MembershipRepository } from '../ports/memberships'
import type { Member } from '../services/access'
import type { MinutesService } from '../services/minutes'
import { createOutboundMailService, type OutboundMailDeps } from '../services/mail'
import type { PluginImportService } from '../services/plugins'
import type { ServiceRecordWriter } from '../services/record-engine'
import type { SourceSlots } from '../services/source-slots'
import type { TaskSettingsService } from '../services/task-settings'
import type { CoreConnectorsWiring } from './connectors'
import type { CompositionShared } from './shared'

export interface OutboundMailWiringDeps {
  shared: CompositionShared
  companies: Pick<CompanyRepository, 'allIds'>
  memberships: Pick<MembershipRepository, 'listByCompany'>
  memberOf(companyId: string, userId: string): Member | null
  sourceSlots: SourceSlots
  /** The engine's service writer (records.md "Service writer"). */
  serviceRecords: ServiceRecordWriter
  fixedPayloads: OutboundMailDeps['payloads']
  minutes: Pick<MinutesService, 'meetingAttendees' | 'attendsNow'>
  /**
   * Whether the member's own calendar permission still holds now (no await; google-client.ts `callableNow`): the
   * attendees read with it are offered only while it does (authorization review follow-up round 3).
   */
  calendarGrantNow: (companyId: string, userId: string) => boolean
  /** The same for the member's own permission to read their mail (a reply's thread recipients). */
  mailReadNow: (companyId: string, userId: string) => boolean
  pluginImport: Pick<PluginImportService, 'recordContacts' | 'contactProviders'>
  /** The core roles メールを送る / メールを読む / チャットに返す (connector-roles.md). */
  roleProviders: Pick<CoreConnectorsWiring['roleProviders'], 'mailSender' | 'mailReader' | 'chatSender'>
  taskSettings: Pick<TaskSettingsService, 'settingsOf'>
  /** 「使う機能」 受信の振り分け・返事のお願い (records.md "Features on and off"). */
  inboxOn: (companyId: string) => boolean
  /** Whether her reply would put its meeting time on her calendar (the inbox, built later: called only after construction). */
  scheduleOnCalendar: OutboundMailDeps['scheduleOnCalendar']
  /** How a plugin of the company makes a record's document (a mail's PDF of a quote). */
  documents: OutboundMailDeps['documents']
  /** 「直す」: what a set being corrected holds is not sent (prepared-press.ts). */
  corrections: OutboundMailDeps['corrections']
  /** What a message's set has before it (prepared-press.ts, built later: called only after construction). */
  openBefore: NonNullable<OutboundMailDeps['openBefore']>
  /** Files linked to a mail's case and kept outside, read with the member's own permission. */
  linked: Omit<NonNullable<OutboundMailDeps['linked']>, 'memberOf'>
  /** The one rule of concerned records (approval-access.ts): who reads an earlier send (outbound-mail.md "Who reads a sent mail"). */
  concerned: OutboundMailDeps['concerned']
  /** Whether a run's step sends one mail (its `sends:` as the plugin is installed now). */
  oneMailOfRun: OutboundMailDeps['oneMailOfRun']
  /** What an answer to a mail starts (services/plugins/step-arrivals.ts, built later: called only after construction). */
  replyBound: NonNullable<OutboundMailDeps['replyBound']>
  readsAnswers: NonNullable<OutboundMailDeps['readsAnswers']>
  /** Whether a job of the member waits for them to finish their meeting's review themselves (the jobs' own answer). */
  reviewDoneAwaited: OutboundMailDeps['reviewDoneAwaited']
  /** The plugins' steps hear that the member sent what a run drafted. */
  sentOfRun: NonNullable<OutboundMailDeps['sentOfRun']>
  onSent: NonNullable<OutboundMailDeps['onSent']>
}

export function wireOutboundMail(deps: OutboundMailWiringDeps) {
  const { shared, sourceSlots, serviceRecords, fixedPayloads, minutes, pluginImport, taskSettings } = deps
  const repos = { companies: deps.companies, memberships: deps.memberships }
  const access = { memberOf: deps.memberOf }
  const coreConnectors = { roleProviders: deps.roleProviders }

  // Outbound mail (milestone 4 G8, outbound-mail.md): a person sends with their own permission
  // (the role メールを送る); the AI drafts only (records-ai routes have no send).
  const outboundMail = createOutboundMailService({
    ...shared,
    slots: sourceSlots,
    concerned: deps.concerned,
    writer: serviceRecords,
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
    payloads: fixedPayloads,
    digest: text => sha256TokenDigest.digest(text),
    digestBytes: sha256Bytes,
    dailySendLimit: mailDailySendLimit(),
    members: companyId => {
      const ids = repos.memberships.listByCompany(companyId).map(m => m.user_id)
      const accounts = shared.accounts.byIds(ids)
      return ids.flatMap(userId => {
        const a = accounts.get(userId)
        return a?.email ? [{ userId, email: a.email, name: a.name }] : []
      })
    },
    // The meeting's attendees, re-read from Google now (minutes.md); unreadable → null (nothing offered).
    meetingAttendees: async (companyId, userId, meetingId) => {
      const role = access.memberOf(companyId, userId)?.role
      if (!role) return null
      const r = await minutes.meetingAttendees(companyId, userId, role, meetingId)
      // The same right, asked again later with the role as it is then (outbound-mail.ts `collect`).
      const still = () => {
        const now = access.memberOf(companyId, userId)?.role
        return !!now && minutes.attendsNow(companyId, userId, now, meetingId) && deps.calendarGrantNow(companyId, userId)
      }
      if (r.ok) return { attendees: r.value, still }
      // Turned off by the member is not a permission to ask for: allowing again would not turn it back on.
      return r.body.code === 'GOOGLE_NOT_CONNECTED' && !r.body.turnedOff ? 'not-allowed' : null
    },
    bundleContacts: (member, bundleId) => pluginImport.recordContacts(member, bundleId),
    contactSources: companyId => pluginImport.contactProviders(companyId),
    // The role メールを送る (the member's own permission at the company's mail connector).
    mail: coreConnectors.roleProviders.mailSender,
    // A reply into its 連絡's thread (outbound-mail.md "Replies"): the thread read through メールを読む; Slack's チャットに返す.
    mailReader: coreConnectors.roleProviders.mailReader,
    mailReadNow: deps.mailReadNow,
    reviewDoneAwaited: deps.reviewDoneAwaited,
    sentOfRun: deps.sentOfRun,
    onSent: deps.onSent,
    chat: coreConnectors.roleProviders.chatSender,
    companyIds: () => repos.companies.allIds(),
    // 「返事を待つ」's default day counts the company's business days (task settings).
    holidaysOf: companyId => taskSettings.settingsOf(companyId).companyHolidays.map(h => h.date),
    // 「返事を待つ」 needs the inbox to see their answer (records.md "Features on and off").
    inboxOn: deps.inboxOn,
    scheduleOnCalendar: deps.scheduleOnCalendar,
    documents: deps.documents,
    corrections: deps.corrections,
    openBefore: deps.openBefore,
    oneMailOfRun: deps.oneMailOfRun,
    replyBound: deps.replyBound,
    readsAnswers: deps.readsAnswers,
    linked: { ...deps.linked, memberOf: deps.memberOf },
  })

  return { outboundMail }
}
