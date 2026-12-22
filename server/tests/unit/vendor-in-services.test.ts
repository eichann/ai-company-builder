/**
 * The service layer gains no Google or Slack code (owner decision D13, 2026-11-30, applied to the two
 * services connected before it; owner approval 2026-12-23). How an outside service speaks — its hosts,
 * paths, request and answer shapes, paging — goes in one adapter behind a capability port
 * (`ports/calendar.ts`, `mail.ts`, `chat.ts`…, implemented in `adapters/`, wired in `composition/`), the
 * way `adapters/crm-hubspot.ts` does. ACB's own rules (who may use it, overwrite confirmation, stops,
 * telling only the member whose turn it is) stay in `services/`.
 *
 * Google and Slack were connected before the rule and their code still sits in `services/`
 * (`google-*.ts`, `slack-*.ts`); it moves out file by file. Until then this guard keeps it from growing.
 * In `server/src/services`, read as code (comments and members' sentences are not counted: Google and
 * Slack are the display names of built-in connections, which is why `no-service-names.test.ts` does
 * not list them):
 * - no new file named after a vendor (`KNOWN_VENDOR_FILES` only shrinks);
 * - no file gains a vendor host (`googleapis.com`, `slack.com`… in a string) or an import of a vendor
 *   module (`shared/core/google`, `ports/slack`, `./slack-client`, `@slack/web-api`, `googleapis`…);
 * - no file other than a vendor-named one gains a vendor constant (`GOOGLE_SCOPE`, `SLACK_HOST`…) or a
 *   vendor id literal (`'google'`, `` `slack` ``). A vendor-named file is not counted for these two: it is
 *   on the list as a whole and being moved, and every line of it speaks the vendor's way.
 * Each kind is counted per file against `KNOWN_VENDOR_REFS`, which only shrinks.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { sourceFilesUnder } from '../../shared/testing/service-names'

const ROOT = path.resolve(__dirname, '../../..')
const SERVICES = 'server/src/services'

const VENDOR_WORDS = new Set(['google', 'gmail', 'slack', 'googleapis'])
/** The words of a name: split at `-`, `_`, `.`, `/`, `@` and camelCase humps, lower-cased. */
const wordsOf = (name: string) => name
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  .split(/[-_./@\s]+/).filter(Boolean).map(w => w.toLowerCase())
const namesVendor = (name: string) => wordsOf(name).some(w => VENDOR_WORDS.has(w))

const VENDOR_HOST = /\b(?:[a-z0-9-]+\.)*(?:googleapis|google|gstatic|googleusercontent|slack|slack-edge)\.com\b/gi
const VENDOR_CONSTANT = /^(?:GOOGLE|GMAIL|SLACK)_[A-Z0-9_]+$/
const VENDOR_ID = /^(?:google|gmail|slack)$/

/** Whether a path under services/ is named after a vendor (`google-relay.ts`, `slackClient.ts`, `google/x.ts`). */
function isVendorNamed(relUnderServices: string): boolean {
  return namesVendor(relUnderServices.replace(/\.(ts|tsx|mjs)$/, ''))
}

type Kind = 'hosts' | 'imports' | 'constants' | 'literals'
type Refs = Record<Kind, string[]>

/** A source text's references to a vendor, by kind, read as code (an import counted once per module). */
function vendorRefs(text: string): Refs {
  const refs: Refs = { hosts: [], imports: [], constants: [], literals: [] }
  const modules = new Set<string>()
  const source = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      modules.add(node.moduleSpecifier.text)
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      modules.add(node.argument.literal.text)
    } else if (ts.isExternalModuleReference(node) && ts.isStringLiteral(node.expression)) {
      modules.add(node.expression.text)
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])) {
      modules.add(node.arguments[0].text)
      return
    } else if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const parent = node.parent
      const isSpecifier = ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)
        || (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent))
      if (!isSpecifier) {
        refs.hosts.push(...(node.text.match(VENDOR_HOST) ?? []))
        if (ts.isStringLiteralLike(node) && VENDOR_ID.test(node.text)) refs.literals.push(node.text)
      }
    } else if (ts.isIdentifier(node) && VENDOR_CONSTANT.test(node.text)) {
      refs.constants.push(node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  refs.imports = [...modules].filter(namesVendor).sort()
  return refs
}

/** The kinds counted in a file: all four, or only hosts and imports in a vendor-named file. */
const kindsFor = (rel: string): Kind[] => isVendorNamed(rel) ? ['hosts', 'imports'] : ['hosts', 'imports', 'constants', 'literals']

type Known = Record<string, Partial<Record<Kind, number>>>

/** What differs from the known lists: new vendor-named files, counts that grew, and lists that must shrink. */
function vendorProblems(files: Array<{ rel: string; text: string }>, knownFiles: readonly string[], known: Known): string[] {
  const problems: string[] = []
  const named = files.map(f => f.rel).filter(isVendorNamed)
  for (const rel of named) if (!knownFiles.includes(rel)) problems.push(`${SERVICES}/${rel}: a new vendor-named service file. Put the vendor's way of speaking in an adapter behind a capability port (adapters/, wired in composition/)`)
  for (const rel of knownFiles) if (!named.includes(rel)) problems.push(`${SERVICES}/${rel}: moved out — remove it from KNOWN_VENDOR_FILES`)
  const seen = new Set<string>()
  for (const { rel, text } of files) {
    const refs = vendorRefs(text)
    for (const kind of kindsFor(rel)) {
      const count = refs[kind].length
      const limit = known[rel]?.[kind] ?? 0
      if (count === 0 && limit === 0) continue
      seen.add(rel)
      if (count > limit) problems.push(`${SERVICES}/${rel}: ${count} vendor ${kind} (allowed ${limit}): ${refs[kind].join(', ')}. Ask a capability port; the vendor's way of speaking goes in its adapter`)
      else if (count < limit) problems.push(`${SERVICES}/${rel}: ${count} vendor ${kind}, fewer than its known ${limit} — lower it in KNOWN_VENDOR_REFS`)
    }
  }
  for (const rel of Object.keys(known)) if (!seen.has(rel)) problems.push(`${SERVICES}/${rel}: in KNOWN_VENDOR_REFS but not found any more — remove it`)
  return problems
}

/** The vendor-named files of 2026-12-23, each moving to a port + adapter (or renamed, its rule kept). Only shrinks. */
const KNOWN_VENDOR_FILES: readonly string[] = [
  'google-calendar.ts', // → adapter behind ports/calendar.ts
  'google-client.ts', // the HTTP / token half → adapter; the permission re-checks stay a service
  'google-connector.ts', // connection management stays; OAuth specifics → declaration / adapter
  'google-docs-text.ts', // Docs JSON parsing → adapter helper
  'google-drive-view.ts', // viewing quota stays; range reads → adapter
  'google-drive.ts', // picks, overwrite confirmation stay; Drive calls → adapter
  'google-mail.ts', // → adapter behind ports/mail.ts
  'google-meetings.ts', // → adapter behind ports/meeting-records.ts
  'google-relay.ts', // owner checks, stops, limits, audit stay; the calls → adapter
  'google-writing.ts', // the member's own words: a rule over ports/mail.ts, renamed
  'slack-chat.ts', // → adapter behind ports/chat.ts
  'slack-client.ts', // as google-client.ts
  'slack-connector.ts', // as google-connector.ts
  'slack-events.ts', // event shapes → adapter; who is told stays
  'slack-names.ts', // people lookup → adapter
  'slack-notices.ts', // "tell only the member whose turn it is" stays; sending → a port
  'slack-writing.ts', // as google-writing.ts
]

/** Vendor references in the service layer on 2026-12-23, per file and kind. Only shrinks. */
const KNOWN_VENDOR_REFS: Known = {
  // Vendor-named files (hosts and imports only): each moves out with its file.
  'google-calendar.ts': { hosts: 1, imports: 3 },
  'google-client.ts': { imports: 2 },
  'google-connector.ts': { imports: 4 },
  'google-drive-view.ts': { imports: 4 },
  'google-drive.ts': { imports: 6 },
  'google-mail.ts': { imports: 3 },
  'google-meetings.ts': { imports: 3 },
  'google-relay.ts': { hosts: 1, imports: 4 },
  'slack-chat.ts': { imports: 3 },
  'slack-client.ts': { imports: 2 },
  'slack-connector.ts': { imports: 5 },
  'slack-events.ts': { imports: 3 },
  'slack-names.ts': { imports: 1 },
  'slack-notices.ts': { imports: 1 },
  'slack-writing.ts': { imports: 4 },
  // Other files.
  // The setup step for the company's Google connection.
  'admin-home.ts': { literals: 2 },
  // Slack's app secret types for the key vault.
  'broker-vault.ts': { imports: 1 },
  // A sent reply's stored channel 'slack' (released data).
  'mail/acb-sends.ts': { literals: 1 },
  'mail/inbox-triage.ts': { literals: 1 },
  // The Slack send's refusals by reason, and the stored channel 'slack'.
  'mail/outbound-mail.ts': { constants: 10, literals: 8 },
  // A thread pointer's Gmail / Slack id shapes, and the stored channel 'slack'.
  'mail/threads.ts': { constants: 6, literals: 3 },
  // Minutes read through the members' Google connections: their refusals, actor and grants.
  'minutes.ts': { constants: 13, literals: 3 },
  // A plugin call that needs the member's Google grant.
  'plugins/plugin-calls.ts': { literals: 1 },
}

function scan() {
  const base = path.join(ROOT, SERVICES)
  return sourceFilesUnder(base).map(file => ({
    rel: path.relative(base, file).split(path.sep).join('/'),
    text: fs.readFileSync(file, 'utf8'),
  }))
}

describe('the service layer gains no Google or Slack code', () => {
  it('finds vendor file names in any naming style, and not inside other words', () => {
    expect(['google-relay.ts', 'mail/slack.ts', 'gmail_threads.ts', 'google/x.ts', 'slackClient.ts', 'GoogleDrive.ts'].map(isVendorNamed)).toEqual([true, true, true, true, true, true])
    expect(['googled.ts', 'slackness.ts', 'mail/threads.ts', 'outside-works.ts'].map(isVendorNamed)).toEqual([false, false, false, false])
  })

  it('reads vendor hosts, modules, constants and id literals as code, not in comments or sentences', () => {
    const refs = vendorRefs([
      `import { GOOGLE_SCOPE } from '../../shared/core/google'`,
      `import type { X } from '../ports/slack'`,
      `import { WebClient } from '@slack/web-api'`,
      `import { google } from 'googleapis'`,
      `export { Y } from './google-client'`,
      `type Z = import('./googleDrive').Z`,
      `const m = await import('./slack-names'); const r = require('./slack-events')`,
      `import './google-side-effect'`,
      `import slack = require('@slack/bolt'); import def from 'slack'; type Q = import('slack').Q`,
      `import { a } from './outside-words'`,
      `const url = 'https://www.googleapis.com/drive/v3/files'; const t = \`https://\${h}.slack.com/x\``,
      `if (service === 'google' || channel === \`slack\`) use(SLACK_HOST, GMAIL_ID_RE)`,
      `// see https://api.slack.com/methods; a \`google\` relay; was called 'slack'; GOOGLE_SCOPE`,
      `const s = 'Choose google here'; const googleish = 'googled'; const n = 'slack-names'; const not = myGOOGLE_SCOPE`,
    ].join('\n'))
    expect(refs.imports).toEqual(['../../shared/core/google', '../ports/slack', './google-client', './google-side-effect', './googleDrive', './slack-events', './slack-names', '@slack/bolt', '@slack/web-api', 'googleapis', 'slack'])
    expect(refs.hosts).toEqual(['www.googleapis.com', 'slack.com'])
    expect(refs.constants).toEqual(['GOOGLE_SCOPE', 'SLACK_HOST', 'GMAIL_ID_RE'])
    expect(refs.literals).toEqual(['google', 'slack'])
  })

  it('fails on growth of each kind, and asks for the known lists to shrink', () => {
    const files = [
      { rel: 'calendar.ts', text: `const u = 'https://www.googleapis.com/x'; const c = 'slack'` },
      { rel: 'google-mail.ts', text: `import { A } from './google-client'; const k = GOOGLE_SCOPE; const s = 'google'` },
      { rel: 'notes.ts', text: `const k = SLACK_HOST` },
    ]
    const known: Known = { 'calendar.ts': { hosts: 1, literals: 1 }, 'google-mail.ts': { imports: 1 }, 'notes.ts': { constants: 1 } }
    expect(vendorProblems(files, ['google-mail.ts'], known)).toEqual([])
    // a new vendor-named file, a host instead of a literal, a new import in a vendor-named file
    expect(vendorProblems([...files, { rel: 'slackClient.ts', text: '' }], ['google-mail.ts'], known)).toHaveLength(1)
    expect(vendorProblems([{ ...files[0], text: `const u = 'https://www.googleapis.com/x'; const v = 'https://slack.com/y'` }, files[1], files[2]], ['google-mail.ts'], known)).toHaveLength(2)
    expect(vendorProblems([files[0], { ...files[1], text: `${files[1].text}; import { B } from '../../shared/core/google'` }, files[2]], ['google-mail.ts'], known)).toHaveLength(1)
    // fewer than known, a known file gone, a listed vendor file gone
    expect(vendorProblems([files[0], files[1], { rel: 'notes.ts', text: '' }], ['google-mail.ts'], known)).toHaveLength(1)
    expect(vendorProblems([files[0], files[1]], ['google-mail.ts'], known)).toHaveLength(1)
    expect(vendorProblems(files, ['google-mail.ts', 'slack-chat.ts'], known)).toHaveLength(1)
  })

  it('server/src/services matches the known lists: no new vendor file, host, module, constant or id literal', () => {
    const files = scan()
    expect(files.length).toBeGreaterThan(100)
    expect(vendorProblems(files, KNOWN_VENDOR_FILES, KNOWN_VENDOR_REFS)).toEqual([])
  })
})
