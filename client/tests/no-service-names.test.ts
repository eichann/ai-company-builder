// The app names no outside service (owner decision D13, 2026-11-30; plugins.md "The outside system's
// name"): its features, shared modules and screens never write `hubspot`, `lstep`, `newtm`,
// `salesforce`, `kintone`… A site's own code lives in its site folders, handed in by the composition
// root (agent-browser.md "The checker"). The rule and the matching are shared/testing/service-names.ts;
// the server's half is server/tests/unit/no-service-names.test.ts. Tests are not scanned (their
// fixtures name the services they stand in for).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serviceNameProblems, sourceFilesUnder } from '../../shared/testing/service-names'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** Places that name a service by what they are, each with its reason. */
const ALLOWED: Record<string, string> = {
  // A site's folders: its checkers and declaration, its map and readers, its opened lines (agent-browser.md).
  'client/connectors/': 'a site\'s browser checkers and declaration',
  'client/connector-maps/': 'a site\'s map and its readers',
  'client/browser-lines/': 'a site\'s opened lines (data)',
  // The composition root hands each site's folder to the browser core (which knows no site).
  'client/electron/main.ts': 'the composition root',
  // Test fixtures written by a script, for the plugin trust tests.
  'client/scripts/plugin-trust-fixtures.ts': 'test fixtures',
}

/**
 * Mentions from before the rule (2026-12-01), per file: this list only shrinks. A file whose count
 * went down must be lowered here, so it cannot grow back.
 */
const KNOWN: Record<string, number> = {
  // 「会議のあと」 (4b-4, removable): the stored write target `hubspot` (更新案.json, result.json and the card's mark on
  // members' PCs: a stored value, so it stays) and the card's one display name, both in one place
  // (`SET_WATCH_OUTSIDE_TARGET`, `SET_WATCH_OUTSIDE_LABEL`); the screen is not told the connector's label yet.
  'client/shared/ai-turn-steps/set-watch.ts': 2,
  // The AI's tool descriptions and messages giving the first connector as an example: changing them changes what the AI is told.
  'client/electron/records/tools.ts': 3,
  // Member-facing sentences naming the first connector as an example (「外のシステム（HubSpot など）」) or where to check;
  // these screens are not told the connector's label: changing them is a wording change for the owner.
  'client/src/features/chat/components/MinutesBundleChoiceCard.tsx': 1,
  'client/src/features/notifications/api.ts': 1,
  'client/src/features/tasks/components/BundleChooser.tsx': 1,
  // A script writing a site's opened lines (agent-browser.md).
  'client/scripts/browser-opened.ts': 1,
}

const isTest = (rel: string) => rel.startsWith('client/tests/') || /\.(test|spec)\.tsx?$/.test(rel)

test('the app names no outside service (beyond its site folders, the composition root and the known list)', () => {
  const files = sourceFilesUnder(path.join(ROOT, 'client'))
    .filter(f => !isTest(path.relative(ROOT, f).split(path.sep).join('/')))
  assert.ok(files.length > 300)
  assert.deepEqual(serviceNameProblems(ROOT, files, ALLOWED, KNOWN), [])
})
