/**
 * The core names no outside service (owner decision D13, 2026-11-30; plugins.md "The outside system's
 * name"): no `hubspot`, `lstep`, `newtm`, `salesforce`, `kintone`… in `server/src/services`, `routes`,
 * `ports`, `lib`, `shared/core` or `shared/types` — not in a condition, a sentence for members or a comment. How a service speaks
 * goes in its declaration or one adapter behind a port (`adapters/`, which only the composition root
 * imports); a member reads its display name (`services/outside-words.ts`); a feature asks a capability.
 * The rule and the matching are `shared/testing/service-names.ts`; the app's half is
 * `client/tests/no-service-names.test.ts`.
 */
import { describe, expect, it } from 'vitest'
import { resolve } from 'path'
import { serviceNameMentions, serviceNameProblems, sourceFilesUnder } from '../../shared/testing/service-names'

const ROOT = resolve(__dirname, '../../..')
const SCANNED = ['server/src/services', 'server/src/routes', 'server/src/ports', 'server/src/lib', 'shared/core', 'shared/types']

/** Places that name services by what they are, each with its reason. */
const ALLOWED: Record<string, string> = {
  // The key broker's built-in services: the one list of services ACB knows how to send a key to
  // (their label is the display name the rest of the core reads).
  'shared/core/key-broker.ts': 'the built-in key-broker services',
}

/**
 * Mentions from before the rule (2026-12-01), per file: this list only shrinks. A file whose count
 * went down must be lowered here, so it cannot grow back.
 */
const KNOWN: Record<string, number> = {
  // A sentence for members naming examples of work a restore may have left done (with Gmail, Drive).
  'server/src/services/notifications.ts': 1,
  'server/src/services/restore-pause.ts': 1,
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
    const files = SCANNED.flatMap(d => sourceFilesUnder(resolve(ROOT, d)))
    expect(files.length).toBeGreaterThan(100)
    expect(serviceNameProblems(ROOT, files, ALLOWED, KNOWN)).toEqual([])
  })
})
