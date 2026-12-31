/**
 * The core names no outside service (owner decision D13, 2026-11-30; plugins.md "The outside system's
 * name"): no `hubspot`, `lstep`, `newtm`, `salesforce`, `kintone`… in `server/src/services`, `routes`,
 * `ports`, `lib`, `shared/core` or `shared/types` — not in a condition, a sentence for members or a comment. How a service speaks
 * goes in its declaration or one adapter behind a port (`adapters/`, which only the composition root
 * imports); a member reads its display name (`services/outside-words.ts`); a feature asks a capability.
 * The rule, the scanned folders and the matching are `shared/testing/service-names.ts`; the app's half is
 * `client/tests/no-service-names.test.ts`.
 */
import { describe, expect, it } from 'vitest'
import { resolve } from 'path'
import {
  SERVER_SCOPE, scopeFiles, serviceNameMentions, serviceNameProblems, vendorBaseline, vendorCounts, vendorMentions, vendorProblems,
} from '../../shared/testing/service-names'

const ROOT = resolve(__dirname, '../../..')
/**
 * Mentions from before the rule (2026-12-01), per file: this list only shrinks. A file whose count
 * went down must be lowered here, so it cannot grow back.
 */
const KNOWN: Record<string, number> = {
  // Staging's practice redirect per built-in service (ACB_FAKE_HUBSPOT_URL), beside Google's and Slack's.
  'server/src/lib/config.ts': 6,
  // API contracts' comments giving the first connector as an example.
  'shared/types/approvals.ts': 1,
  'shared/types/key-broker.ts': 1,
  'shared/types/outbound-mail.ts': 1,
  'shared/types/plugins.ts': 4,
  // The browser connector's facts schemas and declaration examples (agent-browser.md, generalization in progress).
  'shared/core/browser-plans.ts': 14,
  'shared/core/plugin-browser-declaration.ts': 1,
  // The recipient source's stored wire value and its label (refs are hashes over it; released apps read it).
  'shared/core/mail.ts': 4,
  // Comments giving the first connector as an example.
  'shared/core/agent-sandbox.ts': 1,
  'shared/core/approvals.ts': 1,
  'shared/core/features.ts': 1,
  'shared/core/minutes.ts': 1,
  'shared/core/notification-senders.ts': 1,
  'shared/core/plugin-business-declaration.ts': 1,
  'shared/core/plugin-connector-declaration.ts': 2,
  'shared/core/plugin-declaration-rules.ts': 1,
  'shared/core/plugin-declaration.ts': 4,
  'shared/core/plugin-mapping.ts': 3,
  'shared/core/plugin-policies.ts': 1,
  'shared/core/plugin-values.ts': 1,
  'shared/core/plugins.ts': 3,
  'shared/core/record-ledger.ts': 1,
}

describe('the core names no outside service', () => {
  it('finds a name as a word of its own, in any case or naming style, and not inside another word', () => {
    expect(serviceNameMentions(`if (service === 'hubspot') return 'HubSpot'`)).toEqual(['hubspot', 'HubSpot'])
    expect(serviceNameMentions('ACB_FAKE_HUBSPOT_URL undoHubspotWrite lstepConnector LSTEP_LINES kintone-app newtm/x SalesforceSync')).toHaveLength(7)
    expect(serviceNameMentions('approvalStepRefusal BrowserSkillSteps skillsteps')).toEqual([])
  })

  it('server/src/services, routes, ports, lib, shared/core and shared/types name none (beyond the allowed and the known list)', () => {
    const files = scopeFiles(ROOT, SERVER_SCOPE)
    expect(files.length).toBeGreaterThan(100)
    expect(serviceNameProblems(ROOT, files, SERVER_SCOPE.allowed, KNOWN)).toEqual([])
  })

  it('finds Google, Gmail, Slack and Microsoft in any naming style, and Teams only where it is not the ordinary word', () => {
    const found = vendorMentions([
      `'https://www.googleapis.com/x' GOOGLE_SCOPE GmailClient postToSlack`,
      `Microsoft OneDrive sharePointSite OUTLOOK_HOST msTeams ms-teams MS_TEAMS Teams TeamsChat TEAMS_HOST 'teams'`,
      `other teams; const teams = [teamId]; const slackness = googled`,
    ].join('\n'))
    expect(found.google).toEqual(['googleapis', 'GOOGLE'])
    expect(found.gmail).toEqual(['Gmail'])
    expect(found.slack).toEqual(['Slack'])
    expect(found.microsoft).toEqual(['Microsoft', 'OneDrive', 'sharePoint', 'OUTLOOK', 'msTeams', 'ms-teams', 'MS_TEAMS', 'Teams', 'Teams', 'TEAMS', 'teams'])
  })

  it('fails on a new mention, on a mention swapped for another service, and until a removed one leaves the baseline', () => {
    const base = { 'a.ts': { google: 2 } }
    expect(vendorProblems({ 'a.ts': { google: 2 } }, base)).toEqual([])
    expect(vendorProblems({ 'a.ts': { google: 3 } }, base)).toHaveLength(1)
    expect(vendorProblems({ 'a.ts': { google: 2 }, 'new.ts': { microsoft: 1 } }, base)).toHaveLength(1)
    expect(vendorProblems({ 'a.ts': { google: 1, slack: 1 } }, base)).toHaveLength(2)
    expect(vendorProblems({ 'a.ts': { google: 1 } }, base)).toHaveLength(1)
    expect(vendorProblems({}, base)).toHaveLength(1)
  })

  it('the same places name Google, Slack and Microsoft only as often as the baseline, which only shrinks', () => {
    expect(vendorProblems(vendorCounts(ROOT, SERVER_SCOPE), vendorBaseline(ROOT, SERVER_SCOPE))).toEqual([])
  })
})
