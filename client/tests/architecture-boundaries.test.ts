// The app's module boundaries, checked over the whole tree (lint only sees
// the files a pull request changes). The server's equivalent is
// server/tests/unit/layering.test.ts; the reasons are in
// .claude/rules/ipc-and-main-process.md and chat-and-agents.md.
//
//   client/shared/            pure: imports only itself and the repository's
//                             shared/ (no packages, no Node, no Electron);
//                             listed folders may use one listed package
//   connectors/<site>/        a site's browser checkers and declaration
//                             (agent-browser.md "The checker"): import only
//                             themselves, client/shared/browser-runner (types)
//                             and the repository's shared/core; imported only
//                             by the composition root (electron/main.ts) and
//                             tests — the browser core knows no site
//   the shell (ELECTRON_SHELL)  the only files that import Electron; everything else
//                             is handed what it needs of it
//   electron/agents/          the agents; never import the shell, features,
//                             services or sync — the host hands them what
//                             they need (AgentHostConfig)
//   agents/claude, codex*, anthropic-api
//                             one agent's implementation: reached through
//                             agents/registry.ts, except by the composition
//                             root and that agent's own hand-off module
//   agent ids ('claude-code', 'codex', 'api-key')
//                             compared only inside the agent modules; anything
//                             else asks the registry (`agentCan`, AGENTS[id]).
//                             Known exceptions are listed with their reason and
//                             must keep occurring.
//   src/features/<name>/      renderer features (.claude/rules/renderer-structure.md):
//                             never import another feature; app/ composes them.
//                             Listed exceptions only, each with its reason.
//   src/shared/               never imports src/features or src/app
//   src/app/frames/           the frame: values from features only from workspace;
//                             features import nothing of src/app or the frame but
//                             src/shared/frame/destinations.ts; declared ids unique
//                             and every id the frame places declared
//   window.electronAPI        in the renderer only through a data layer
//                             (src/features/<name>/api.ts, src/shared/ipc/);
//                             the files that still call it directly are a
//                             list that may only shrink.
//   type names                an exported type's name is defined nowhere else in
//                             client/src, client/shared or shared (listed
//                             exceptions only)
//   exhaustive-deps           disabled in client/src at most as often as today,
//                             each time with a reason
//   useEffect                 called in client/src at most as often as today
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path, { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { importsIn, importsOfFile, withoutComments } from '../../shared/testing/module-imports'
import { slashed } from '../../shared/testing/paths'

const CLIENT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** With `/` on every computer, as the lists below write a path. */
const relative = (from: string, to: string) => slashed(path.relative(from, to))

function sourceFiles(dir: string, { tests = false } = {}): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(p, { tests })
    return /\.tsx?$/.test(name) && (tests || !/\.test\.tsx?$/.test(name)) ? [p] : []
  })
}

/** Every module specifier a file imports or re-exports (static and dynamic). */
function importsOf(file: string): string[] {
  return importsOfFile(file).map(s => s.spec)
}

/** Client-relative path of a relative or `@/` import ('electron/agents/claude'), without the extension it may be written with (`./x.js` is x.ts), or `pkg:<specifier>`. */
function target(file: string, spec: string): string {
  if (spec.startsWith('@/')) return posix.normalize(`src/${spec.slice(2)}`).replace(/\.[jt]sx?$/, '') // tsconfig / Vite alias; `..` resolved
  if (!spec.startsWith('.')) return `pkg:${spec}`
  return relative(CLIENT, resolve(dirname(file), spec)).replace(/\.[jt]sx?$/, '')
}

const rel = (file: string) => relative(CLIENT, file)

function violations(files: string[], allowed: (t: string, file: string) => boolean): string[] {
  const out: string[] = []
  for (const file of files) {
    for (const spec of importsOf(file)) {
      if (!allowed(target(file, spec), file)) out.push(`${rel(file)}: ${spec}`)
    }
  }
  return out
}

/**
 * Packages a client/shared folder may import, with the reason. Each must be
 * pure JavaScript (no Node, DOM or Electron) and keep being used.
 */
const CLIENT_SHARED_PACKAGES: Record<string, { pkg: string; reason: string }> = {
  'shared/commands/': {
    pkg: 'zod',
    reason: 'command arguments are zod objects, the schema language the app\'s AI tools already take (loopback-mcp ZodRawShape)',
  },
}

const clientSharedMayImport = (t: string, file: string) =>
  t.startsWith('shared/') || t.startsWith('../shared/')
  || Object.entries(CLIENT_SHARED_PACKAGES).some(([dir, { pkg }]) => rel(file).startsWith(dir) && t === `pkg:${pkg}`)

/** What a connector file may import: its own site's folder, the checker's types, the repository's shared/core. */
function connectorMayImport(t: string, file: string, typeOnly: boolean): boolean {
  const site = rel(file).split('/').slice(0, 2).join('/')
  if (t.startsWith(`${site}/`)) return true
  if (t.startsWith('../shared/core/')) return true
  return typeOnly && t === 'shared/browser-runner'
}

test('the browser core knows no site: a connector imports only its own folder, the checker\'s types and shared/core, and only main.ts imports a connector', () => {
  const connectors = sourceFiles(join(CLIENT, 'connectors'))
  assert.ok(connectors.length > 0)
  const out: string[] = []
  for (const file of connectors) {
    for (const { spec, typeOnly } of importsOfFile(file)) {
      if (!connectorMayImport(target(file, spec), file, typeOnly)) out.push(`${rel(file)}: ${spec}`)
    }
  }
  assert.deepEqual(out, [], 'a site\'s checker reads pages it is handed; everything else is the core\'s (agent-browser.md "The checker")')
  const app = ['electron', 'src', 'shared'].flatMap(d => sourceFiles(join(CLIENT, d)))
  const importers = app.filter(f => importsOf(f).some(spec => target(f, spec).startsWith('connectors/'))).map(rel)
  assert.deepEqual(importers.filter(f => f !== 'electron/main.ts'), [], 'hand a site\'s checkers and declaration in from the composition root')
  // Self-tests: another site's folder and a value from the core's runner are not allowed.
  assert.equal(connectorMayImport('connectors/other/x', join(CLIENT, 'connectors/lstep/a.ts'), false), false)
  assert.equal(connectorMayImport('shared/browser-runner', join(CLIENT, 'connectors/lstep/a.ts'), false), false)
})

/**
 * A site's map (`connector-maps/<site>/`, generalization PR 3) imports only its own folder, the repository's shared/core
 * and — since PR 6 — **its own site's** connector folder (`connectors/<site>/`: map 1.0.2 reads a step's templates with
 * the old path's checker unchanged, design memo §6 / §16-7 R3; that folder's fingerprint is part of the map's
 * `readersHash`). The opened lines (`browser-lines/`) only shared/core's types (they are data). Neither imports another
 * site's map or connector, or anything of the app; nothing in the app but the composition root imports them
 * (agent-browser.md "The first map and the inspection line", "The write words and the first write line").
 */
function mapMayImport(t: string, file: string, typeOnly: boolean): boolean {
  const r = rel(file)
  if (r.startsWith('browser-lines/')) return typeOnly && t.startsWith('../shared/core/')
  const site = r.split('/').slice(0, 2).join('/')
  const ownConnector = `connectors/${r.split('/')[1]}/`
  return t.startsWith(`${site}/`) || t.startsWith(ownConnector) || t.startsWith('../shared/core/')
}

test('a site\'s map imports only its own folder and shared/core, the opened lines only core types, and only main.ts imports either', () => {
  const files = [...sourceFiles(join(CLIENT, 'connector-maps')), ...sourceFiles(join(CLIENT, 'browser-lines'))]
  assert.ok(files.length > 0)
  const out: string[] = []
  for (const file of files) {
    for (const { spec, typeOnly } of importsOfFile(file)) {
      if (!mapMayImport(target(file, spec), file, typeOnly)) out.push(`${rel(file)}: ${spec}`)
    }
  }
  assert.deepEqual(out, [], 'a map and its lines are a site\'s data and reviewed readers; everything else is the core\'s')
  const app = ['electron', 'src', 'shared', 'connectors'].flatMap(d => sourceFiles(join(CLIENT, d)))
  const importers = app.filter(f => importsOf(f).some(spec => /^(connector-maps|browser-lines)\//.test(target(f, spec)))).map(rel)
  assert.deepEqual(importers.filter(f => f !== 'electron/main.ts'), [], 'hand a site\'s map in from the composition root')
  // Self-tests: another site's map, a connector and the app's runner are not allowed.
  assert.equal(mapMayImport('connector-maps/other/x', join(CLIENT, 'connector-maps/lstep/a.ts'), false), false)
  assert.equal(mapMayImport('connectors/other/x', join(CLIENT, 'connector-maps/lstep/a.ts'), false), false)
  assert.equal(mapMayImport('connectors/lstep/x', join(CLIENT, 'connector-maps/lstep/a.ts'), false), true)
  assert.equal(mapMayImport('connectors/lstep/x', join(CLIENT, 'browser-lines/lstep.ts'), true), false)
  assert.equal(mapMayImport('shared/browser-runner', join(CLIENT, 'connector-maps/lstep/a.ts'), true), false)
  assert.equal(mapMayImport('../shared/core/browser-opened', join(CLIENT, 'browser-lines/lstep.ts'), false), false)
})

/**
 * とまり's modules (`shared/tomari-*.ts`, `electron/features/tomari/`): the main process's general parts — the agent
 * connection, the chat server, the record tools, the consultations, every other feature — and `client/shared`'s other
 * rules never import them, types included, so a later special conversation reuses the general narrowing without とまり,
 * and とまり can be taken out without touching them. The dependency points from とまり to the general parts only; the
 * composition root hands とまり in (とまり structure check 2026-11-30, finding 6). Not checked here, by their own rules:
 * the shell's preload and the IPC contract, which carry every feature's channels and payload types
 * (ipc-and-main-process.md "Lane markers"), and the renderer (renderer-structure.md), whose settings screen shows
 * とまり's setting.
 */
const TOMARI_MODULE = /(^|\/)tomari(-[^/]*|\/.*)?$/
const IPC_SURFACE = new Set(['electron/main.ts', 'electron/preload.ts', 'shared/ipc-contract.ts'])
const mayImportTomari = (file: string) => TOMARI_MODULE.test(rel(file).replace(/\.tsx?$/, '')) || IPC_SURFACE.has(rel(file))

test('only とまり\'s own modules and the composition root import とまり\'s modules in the main process and client/shared (types too)', () => {
  const app = ['electron', 'shared'].flatMap(d => sourceFiles(join(CLIENT, d)))
  const out = app.filter(f => !mayImportTomari(f)).flatMap(f => importsOf(f).filter(spec => TOMARI_MODULE.test(target(f, spec))).map(spec => `${rel(f)}: ${spec}`))
  assert.deepEqual(out, [], 'a general module must not know とまり: take a port it is handed (features/chat/narrowed-turn.ts TurnNarrowing)')
  // Self-tests: what counts as とまり's.
  assert.ok(TOMARI_MODULE.test('shared/tomari-tools') && TOMARI_MODULE.test('electron/features/tomari/store') && TOMARI_MODULE.test('src/features/tomari/Panel'))
  assert.ok(!TOMARI_MODULE.test('shared/turn-tools') && !TOMARI_MODULE.test('electron/features/chat/narrowed-turn'))
  assert.ok(mayImportTomari(join(CLIENT, 'electron/main.ts')) && !mayImportTomari(join(CLIENT, 'electron/records/tool-providers.ts')))
})

/**
 * The app's cards (client/shared/app-card.ts; とまり structure check 2, finding 3). A kind is declared in its own module,
 * listed once in `shared/app-card-kinds.ts` and drawn from one list in `src/features/chat/appCardViews.tsx`. The general
 * modules that carry every kind — the chat server and its config, the narrowed turn, the stored history, its conversion,
 * the chat panel's parts and とまり's count of cards not answered — import no kind's module (types included), so a new
 * kind touches none of them. The kinds' modules are read from the list's own imports.
 */
const CARD_CARRIERS = [
  'electron/chat-server.ts', 'electron/features/chat/server-config.ts', 'electron/features/chat/narrowed-turn.ts',
  'shared/chat-history.ts', 'src/features/chat/chatSessionMessages.ts', 'src/features/chat/components/MessageParts.tsx',
  'electron/features/tomari/asked.ts',
]
/** A carrier that still makes one kind's card itself, with the reason. Only shrinks. */
const CARD_CARRIER_EXCEPTIONS: Record<string, string> = {
  'electron/chat-server.ts -> shared/browser-plans': 'the 「ブラウザ操作」 factories hand the chat server a plan id and it makes the card; moving it into them changes their ports and tests (follow-up)',
  'electron/chat-server.ts -> shared/browser-inspection': 'the same, for the inspection card',
}
const KINDS_LIST = join(CLIENT, 'shared/app-card-kinds.ts')
const cardKindModules = () => new Map(importsOfFile(KINDS_LIST)
  .map(s => [target(KINDS_LIST, s.spec), s.spec] as const).filter(([t]) => t !== 'shared/app-card'))

test('the general modules that carry the app\'s cards import no card kind\'s module, so a new kind touches none of them', () => {
  const kinds = cardKindModules()
  assert.ok(kinds.size >= 12 && kinds.has('shared/settle-proposals') && kinds.has('shared/relay-card'), 'the list names the kinds (self-test)')
  const found: string[] = []
  for (const file of CARD_CARRIERS) {
    const abs = join(CLIENT, file)
    assert.ok(existsSync(abs), `${file} moved: update CARD_CARRIERS`)
    for (const spec of importsOf(abs)) if (kinds.has(target(abs, spec))) found.push(`${file} -> ${target(abs, spec)}`)
  }
  assert.deepEqual(found.filter(f => !(f in CARD_CARRIER_EXCEPTIONS)), [],
    'a general module must not name a kind of card: hand it on as an AppCardPart (app-card.ts), drawn from appCardViews.tsx')
  assert.deepEqual(Object.keys(CARD_CARRIER_EXCEPTIONS).filter(e => !found.includes(e)), [], 'an exception no longer occurs: remove it')
})

test('every kind of card is listed once and drawn: each appCardKind(...) is in app-card-kinds.ts and in appCardViews.tsx', () => {
  const kinds = cardKindModules()
  // The list itself, not the whole file: an imported kind left out of the list must fail (Codex review).
  const listed = /export const APP_CARD_KINDS = \[([\s\S]*?)\] as const/.exec(withoutComments(readFileSync(KINDS_LIST, 'utf8'), KINDS_LIST))?.[1] ?? ''
  assert.ok(/\bSETTLE_PROPOSAL_CARD\b/.test(listed), 'the list is found (self-test)')
  const views = readFileSync(join(CLIENT, 'src/features/chat/appCardViews.tsx'), 'utf8')
  const declared = sourceFiles(join(CLIENT, 'shared')).flatMap(f => [...withoutComments(readFileSync(f, 'utf8'), f)
    .matchAll(/export const (\w+)\s*(?::[^=]+)?=\s*appCardKind\s*\(/g)].map(m => ({ module: rel(f).replace(/\.tsx?$/, ''), name: m[1] })))
  assert.ok(declared.length >= 12, 'the declarations are found (self-test)')
  assert.deepEqual(declared.filter(d => !kinds.has(d.module) || !new RegExp(`\\b${d.name}\\b`).test(listed)).map(d => d.name), [],
    'a kind is declared but not listed in shared/app-card-kinds.ts: it would be neither stored nor counted')
  assert.deepEqual(declared.filter(d => !new RegExp(`\\bview\\(${d.name},`).test(views)).map(d => d.name), [],
    'a kind has no view in src/features/chat/appCardViews.tsx: it would be stored but never drawn')
})

test('client/shared imports only itself and the repository shared/', () => {
  const files = sourceFiles(join(CLIENT, 'shared'))
  assert.ok(files.length > 0)
  assert.deepEqual(violations(files, clientSharedMayImport), [])
  const stale = Object.entries(CLIENT_SHARED_PACKAGES).filter(([dir, { pkg }]) =>
    !files.some(f => rel(f).startsWith(dir) && importsOf(f).includes(pkg)))
  assert.deepEqual(stale.map(([dir]) => dir), [], 'remove package exceptions that no longer occur')
  assert.equal(clientSharedMayImport('pkg:zod', join(CLIENT, 'shared/agent.ts')), false, 'the exception is per folder (self-test)')
})

/**
 * The browser operator's loop (features/browser/page-operation.ts) and all it may import, types too: how a page is read
 * and pressed, the operator's answers and trail, the run log's words. What may be written and sent (frame-writes.ts), the
 * cards, the run (work.ts), the server and Electron reach it only through the ports it is handed.
 */
const PAGE_OPERATION_MAY_IMPORT = [
  'shared/browser-browse', 'shared/browser-frame-writes', 'shared/browser-work-outcome', 'shared/browser-operator-trail', 'shared/browser-operator-answer', '../shared/core/browser-run-log',
]

test('the browser operator\'s loop knows no permission, card, server or window shell: it imports only the page\'s and the answers\' rules', () => {
  const loop = join(CLIENT, 'electron/features/browser/page-operation.ts')
  assert.deepEqual(violations([loop], t => PAGE_OPERATION_MAY_IMPORT.includes(t)), [], 'hand it what it needs through a port of `PageOperation`')
})

/** The shell: the only files that name Electron, so another desktop shell replaces these alone. */
const ELECTRON_SHELL = ['browser-window-guards', 'browser-window', 'doc-view', 'electron-adapter', 'main', 'preload', 'voice-input'].map(f => `electron/${f}.ts`)

test('only the shell layer imports Electron (types too)', () => {
  const files = ['electron', 'src', 'shared', 'connectors', 'connector-maps', 'browser-lines'].flatMap(d => sourceFiles(join(CLIENT, d)))
  const importers = files.filter(f => importsOf(f).some(spec => /^electron(\/|$)/.test(spec))).map(rel).sort()
  assert.deepEqual(importers, ELECTRON_SHELL, 'take what you need of Electron through a port (electron/features/ports.ts) that main.ts hands in')
})

/**
 * Who may start another program, and with what. How a program starts and stops on a Mac and on Windows is one file's
 * (electron/host-process.ts); git's own runners and the API-key mode's commands are other tools with their own needs.
 */
const STARTS_PROGRAMS: Record<string, string> = {
  'electron/host-process.ts': 'the one place for the AI agents\' CLIs and the voice helper',
  'electron/chat-tools.ts': 'the API-key mode\'s shell command',
  'electron/electron-adapter.ts': 'a plugin\'s program: the app\'s own program-child.js in a utility process with an empty environment (asserted below)',
  'electron/git-search.ts': 'git grep, streamed',
  'electron/services/app-git.ts': 'the app\'s git runner',
  'electron/sync/live-git.ts': 'sync\'s git runner',
  'electron/sync/open-files.ts': 'asks the system which files are open',
}
/** Whose environment each caller of `startHostProcess` hands over: a new caller chooses one for its use, on purpose. */
const HOST_PROCESS_CALLERS: Record<string, string> = {
  'electron/agents/process.ts': 'agentEnv: a consultation\'s allowlist',
  'electron/claude-oneshot.ts': 'agentEnv',
  'electron/agents/claude-web-reader.ts': 'agentEnv',
  'electron/agents/claude-second-opinion.ts': 'agentEnv',
  'electron/agents/claude-browser-operator.ts': 'browserOperatorEnv: built from nothing',
  'electron/features/document-preview/quick-look.ts': 'macOS\'s own tools: where they are, HOME and TMPDIR',
  'electron/voice-probe.ts': 'VOICE_HELPER_ENV: the few names the app\'s own helper reads',
}

test('a program is started only by host-process.ts and the listed git and command runners, and each caller of it is listed with its environment', () => {
  const files = ['electron', 'src', 'shared', 'connectors', 'connector-maps', 'browser-lines'].flatMap(d => sourceFiles(join(CLIENT, d)))
  const code = new Map(files.map(f => [rel(f), withoutComments(readFileSync(f, 'utf8'), f)]))
  // The module's name in any spelling (import, require, getBuiltinModule), and Electron's own way to start one.
  const starters = [...code].filter(([, text]) => /child_process|\butilityProcess\b/.test(text)).map(([f]) => f).sort()
  assert.deepEqual(starters, Object.keys(STARTS_PROGRAMS).sort(), 'start it with startHostProcess (electron/host-process.ts)')
  const callers = [...code].filter(([f, text]) => f !== 'electron/host-process.ts' && /\bstartHostProcess\b/.test(text)).map(([f]) => f).sort()
  assert.deepEqual(callers, Object.keys(HOST_PROCESS_CALLERS).sort(), 'say whose environment it hands over: a consultation\'s must not reach another AI')
  // The shell's one start: the app's own entry, nothing of the app's environment, and no other way of starting there.
  const shell = code.get('electron/electron-adapter.ts')!
  assert.equal(shell.match(/utilityProcess\s*\.\s*\w+\(/g)?.length, 1)
  assert.ok(/utilityProcess\.fork\(entry, \[\], \{ env: \{\},/.test(shell) && !/child_process/.test(shell))
  const operator = code.get('electron/agents/claude-browser-operator.ts')!
  assert.ok(!/agent-env|process\.env/.test(operator) && !/process\.env(?!\.SystemRoot\b)/.test(code.get('electron/host-process.ts')!), 'neither the operator nor the starter takes the app\'s environment')
})

/**
 * Who may look at which system this is. "Can this computer do X?" is asked of electron/os-abilities.ts; a file here does
 * one thing its own way on each system, or hands the name on. The list only shrinks. Not counted: a second look inside a listed file.
 */
const READS_THE_SYSTEM: Record<string, string> = {
  'electron/os-abilities.ts': 'the one answer to what this computer can do',
  // How a program is found, started and stopped.
  'electron/host-process.ts': 'starts and stops programs',
  'electron/agents/process.ts': 'a log line of a Windows start',
  'electron/agents/claude-browser-operator.ts': 'the names of the operator\'s environment',
  'electron/agents/codex-rpc.ts': 'the program\'s file name',
  'electron/services/claude-cli.ts': 'the program\'s file name and places',
  'electron/services/shell-env.ts': 'where the member\'s PATH comes from',
  'electron/features/chat/server-config.ts': 'the separator of PATH',
  // Files and git.
  'electron/services/app-git.ts': 'the askpass file and its access',
  'electron/features/company-setup/ipc.ts': 'git\'s long path setting',
  'electron/features/sync/wire.ts': 'hands the name to sync',
  'electron/sync/live-git.ts': 'which programs list the running ones',
  'electron/agents/claude-managed-settings.ts': 'where the settings lie',
  // The shell.
  'electron/main.ts': 'the last window closed; hands the name to `sandboxPlatform`',
  'electron/electron-adapter.ts': 'Linux\'s key store',
  'electron/voice-input.ts': 'the Mac\'s question for the microphone',
  'electron/doc-view.ts': '⌘ or Ctrl',
  'electron/client-identity.ts': 'tells the server',
  // The renderer: ⌘ or Ctrl, and the keys\' names.
  'src/app/AppShell.tsx': '⌘ or Ctrl',
  'src/features/editor/components/InPlaceMarkdownEditor.tsx': '⌘ or Ctrl',
  'src/features/settings/components/TomariSettingsCard.tsx': 'the keys\' names',
  'src/features/tomari/hooks/useTomariTalk.tsx': 'the keys\' names',
  'src/features/voice/voiceShortcut.ts': 'the keys\' names',
  'src/i18n/keyHints.ts': 'the keys\' names',
}
/** The system's name in any spelling: a property of process, os or navigator, taken apart or by a quoted name, or imported. */
function readsTheSystem(text: string): boolean {
  const name = '(?:platform|userAgent|userAgentData)'
  return new RegExp(`\\b(?:process|navigator)\\b(?:\\s+as\\s+[^()]*\\))?(?:['"\`]\\s*\\])?\\s*(?:\\?\\.|!?\\.)?\\s*(?:\\[\\s*['"\`])?${name}\\b`).test(text)
    || new RegExp(`\\{[^{}]*\\b${name}\\b[^{}]*\\}\\s*=\\s*(?:\\w+\\.)?(?:process|navigator|os)\\b`).test(text)
    || /\bos\s*\??\.\s*(?:platform|type|release|version|machine|EOL|devNull)\b/.test(text)
    || /\{[^{}]*\b(?:platform|type|release|version|machine|EOL|devNull)\b[^{}]*\}\s*from\s*['"](?:node:)?(?:os|process)['"]/.test(text)
    || /\bpath\s*\.\s*(?:sep|delimiter)\s*[!=]==?/.test(text)
}

test('which system this is, is looked at only by os-abilities.ts and the listed files that do one thing its own way', () => {
  const files = ['electron', 'src', 'shared', 'connectors', 'connector-maps', 'browser-lines'].flatMap(d => sourceFiles(join(CLIENT, d)))
  const readers = files.filter(f => readsTheSystem(withoutComments(readFileSync(f, 'utf8'), f))).map(rel).sort()
  assert.deepEqual(readers, Object.keys(READS_THE_SYSTEM).sort(), 'ask osAbilities() (electron/os-abilities.ts) whether it can be done here')
})

test('the check of who looks at the system sees other spellings, and not a value merely called platform (self-test)', () => {
  for (const text of [
    "process.platform === 'win32'", "process['platform']", 'process?.platform', '(process as any).platform', "globalThis['process'].platform", 'const { platform } = process', 'const { arch, platform: p } = globalThis.process',
    "os.platform() === 'win32'", "os.type()", "import { platform } from 'node:os'", "import { platform } from 'process'", 'navigator.platform', 'navigator.userAgent', "path.sep === '\\\\'",
  ]) assert.ok(readsTheSystem(text), text)
  for (const text of ['deps.platform', 'osAbilities(platform).runsCodex', 'path.join(a, b)', 'const { platform } = options', 'process.env']) assert.ok(!readsTheSystem(text), text)
})

const SHELL_AND_HOST = [
  /^pkg:electron(\/|$)/,
  /^electron\/(main|preload|electron-adapter|voice-input|browser-window(-[a-z]+)*|doc-view|chat-server)$/,
  /^electron\/(features|services|ipc|sync)\//,
]

test('agents never import the shell, the chat server, features, services or sync', () => {
  const files = sourceFiles(join(CLIENT, 'electron', 'agents'))
  assert.ok(files.length > 0)
  assert.deepEqual(violations(files, t => !SHELL_AND_HOST.some(re => re.test(t))), [])
})

/** One agent's implementation modules → the hand-off module that may use them directly. */
const AGENT_IMPLEMENTATION = /^electron\/agents\/(claude|codex|codex-[a-z-]+|anthropic-api)$/
const OWN_HANDOFF: Record<string, RegExp> = {
  'electron/handoff/codex.ts': /^electron\/agents\/codex(-[a-z-]+)?$/,
  'electron/handoff/claude.ts': /^electron\/agents\/claude$/,
}

test('an agent implementation is reached through the registry', () => {
  const files = sourceFiles(join(CLIENT, 'electron')).concat(sourceFiles(join(CLIENT, 'src')))
    .filter(f => !rel(f).startsWith('electron/agents/'))
  assert.deepEqual(violations(files, (t, file) => {
    if (!AGENT_IMPLEMENTATION.test(t)) return true
    const r = rel(file)
    if (r === 'electron/main.ts') return true // composition root (codex:status)
    return OWN_HANDOFF[r]?.test(t) ?? false
  }), [])
})

/**
 * Files outside the agent modules that compare an agent id on purpose.
 * Per-agent UI is the one place an added agent brings its own controls
 * (chat-ui-and-history.md); the rest are named here with the reason.
 */
const AGENT_ID_EXCEPTIONS: Record<string, string> = {
  'src/features/chat/components/ChatAuthSettings.tsx': 'per-agent sign-in cards',
  'src/features/chat/components/ModelMenu.tsx': 'per-agent model pickers (the switch beside the input)',
  'src/features/chat/hooks/useAgentAuth.ts': 'restores the saved sign-in per agent',
  'shared/rate-limits.ts': 'each agent reports its usage windows in its own shape',
  'electron/chat-server.ts': 'the legacy claudeSessionId history field',
  'electron/features/chat/server-config.ts': 'the legacy claudeSessionId history field',
}

const AGENT_ID_COMPARISON = /[=!]==?\s*['"](claude-code|codex|api-key)['"]|['"](claude-code|codex|api-key)['"]\s*[=!]==?|\bcase\s+['"](claude-code|codex|api-key)['"]/

test('agent ids are compared only inside the agent modules', () => {
  const files = [...sourceFiles(join(CLIENT, 'electron')), ...sourceFiles(join(CLIENT, 'src')), ...sourceFiles(join(CLIENT, 'shared'))]
    .filter(f => !/^(electron\/agents|shared\/agents)\//.test(rel(f)))
  const found = new Set<string>()
  const unexpected: string[] = []
  for (const file of files) {
    const lines = withoutComments(readFileSync(file, 'utf8'), file).split('\n')
    lines.forEach((line, i) => {
      if (!AGENT_ID_COMPARISON.test(line)) return
      if (rel(file) in AGENT_ID_EXCEPTIONS) found.add(rel(file))
      else unexpected.push(`${rel(file)}:${i + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(unexpected, [], 'ask the registry (shared/agents/registry.ts: agentCan / AGENTS[id]) instead, or add a capability')
  const stale = Object.keys(AGENT_ID_EXCEPTIONS).filter(f => !found.has(f))
  assert.deepEqual(stale, [], 'remove exceptions that no longer occur')
})

test('the checks see real imports (self-test)', () => {
  const chatServer = join(CLIENT, 'electron', 'chat-server.ts')
  assert.ok(importsOf(chatServer).some(s => target(chatServer, s) === 'electron/agents/registry'))
  assert.equal(target(chatServer, './main.js'), 'electron/main', 'an import written with an extension is the same module')
})

/** The client modules `start` reaches through imports, followed to the end (themselves included). */
function reachableFrom(start: string[]): Set<string> {
  const seen = new Set<string>()
  const queue = [...start]
  while (queue.length > 0) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const spec of importsOf(join(CLIENT, file))) {
      const t = target(join(CLIENT, file), spec)
      if (t.startsWith('pkg:') || t.startsWith('../')) continue
      const found = [`${t}.ts`, `${t}.tsx`, `${t}/index.ts`].find(c => existsSync(join(CLIENT, c)))
      if (found) queue.push(found)
    }
  }
  return seen
}

// Only a person, in the 「新しいフォルダ…」 dialog, creates a private folder
// (private-folders.md): nothing the chat or an agent loads may import the API
// that creates one, however many modules lie in between.
test('the chat and the agents never reach the private-folder API, directly or through other modules', () => {
  const start = ['electron/chat-server.ts', 'electron/chat-tools.ts', ...sourceFiles(join(CLIENT, 'electron', 'agents')).map(rel)]
  const reached = reachableFrom(start)
  assert.ok(reached.has('electron/agents/registry.ts'), 'the walk follows imports (self-test)')
  assert.deepEqual([...reached].filter(f => /^electron\/private-folders-api\.ts$|^electron\/features\/private-folders\//.test(f)), [])
})

// ---- Renderer (client/src) — .claude/rules/renderer-structure.md ----

/** 'editor' for anything under src/features/editor/ (or the root given), else null. */
const featureOf = (clientPath: string, root = 'src/features/'): string | null =>
  clientPath.startsWith(root) ? /^([^/]+)\//.exec(clientPath.slice(root.length))?.[1] ?? null : null

/**
 * Feature → feature imports allowed on purpose, one entry per imported FILE,
 * as 'from -> to/<file inside that feature>': reason. Any other file of that
 * feature still fails, so an exception never opens a whole feature. Each must
 * keep occurring. Add one only with a reason the owner would accept, and say
 * in the PR why app/ cannot compose the two through props or a slot
 * (renderer-structure.md, principle 2).
 */
const FEATURE_IMPORT_EXCEPTIONS: Record<string, string> = {
  // The review's parts and state reach the editor through its slots (app/editorReviewFrame.ts, app/editorSelection.ts).
  'editor -> doc-review/model.ts':
    'pure functions and types only: the open document\'s review marked seen (markReviewSeen), a quote found in the Markdown (findTextInMarkdown), the review\'s shapes the slots are typed with (Review, CommentSeverity, DocumentReading)',
  'files -> doc-review/model.ts':
    'the tree hides review sidecars and marks documents with reviews (pure functions: isReviewSidecarFile, detectReviewStatus, hasUnseenReviews)',
  'settings -> voice/components/VoicePromptSettings.tsx': 'the settings panel shows the voice input\'s prompt settings, owned by the voice feature',
  'settings -> voice/components/VoiceShortcutSettings.tsx': 'the settings panel shows the voice input\'s key, owned by the voice feature',
  'settings -> voice/voiceShortcut.ts': 'the key that calls とまり is refused when it is the member\'s voice key (TomariSettingsCard)',
  'tasks -> records/components/RecordRows.tsx': 'the task card\'s 「つながっているもの」 follows records and files with the record card\'s own rows (one look, record.open / file.open)',
  'tasks -> records/components/linkRows.tsx': 'the task card\'s 「つながっているもの」 rows are the record card\'s own (a record opens with record.open, a file with file.open; one look)',
  'settings -> absences/components/AbsenceSection.tsx': 'the settings panel shows 「不在と代わりの人」, owned by the absences feature (like the voice settings)',
  'settings -> jobs/components/JobsSection.tsx': 'the settings panel shows 「自動の仕事」, owned by the jobs feature (like 「不在と代わりの人」)',
  'tomari -> chat/components/AskProposalCard.tsx': 'the review\'s 「人に見てもらう…」 (とまり design N19, piece U5) draws the same 「頼む案」 card as the chat, carrying the document: one card, one press (records.md "Asking someone else from a card")',
  'chat -> voice/components/VoiceShortcutSettings.tsx': 'the chat\'s agent settings show the voice key with the other input settings',
  'chat -> voice/api.ts': 'the composer\'s microphone button (VoiceInputControl) records and transcribes through the voice ports',
  'chat -> voice/microphoneSelection.ts': 'the composer\'s microphone button lists and picks the microphone',
  'chat -> voice/voiceAvailability.ts': 'the composer\'s microphone button says whether voice input can be used',
  'chat -> voice/voiceShortcut.ts': 'the composer shows and catches the member\'s voice key (VoiceInputControl, useVoiceShortcut)',
  'chat -> browser-plans/components/BrowserInspectionCard.tsx': 'a reply that ran a 「ブラウザ操作」 inspection shows its card (what main read, held in memory), owned by browser-plans beside the plan card: both are the browser operation\'s cards (agent-browser.md "The inspection in the chat")',
  'chat -> browser-show/ShowExampleCard.tsx': 'a reply whose AI asked the member to show the work draws 「やって見せてください」, owned by the browser show module (one place for the 見本→手順 flow, deletable as one)',
  'chat -> settings/components/BrowserPcCard.tsx': 'a reply whose AI was asked for 「ブラウザ操作」 on a PC not registered yet draws ［この PC を登録する］, owned by settings beside 「この PC」: one registration, the same hook and words',
  'chat -> browser-access/BrowserAccessAskCard.tsx': 'a reply whose AI needs a site the company has not registered draws 「サイトを使えるようにするお願い」, owned by browser-access beside the card the 受け箱 decides on (one place, deletable as one)',
  'browser-show -> settings/components/BrowserRecordingSection.tsx': 'the consultation\'s 「やって見せてください」 shows the recording\'s lines for checking before ［送る］ with the same Review Settings uses (one screen for one recording)',
  'chat -> browser-show/CompanySkillCard.tsx': 'a reply whose AI turned a shown example into a Skill draws 「手順ができました」 with ［会社で使えるようにする］, owned by the browser show module (one place for the 見本→手順 flow, deletable as one)',
  'chat -> browser-plans/components/OperatorReply.tsx': 'the question of the AI at work on a site stands where the consultation\'s input is, and its reply box is not that input (design 「操作するAIと直接話す」 stage 2); owned by browser-plans beside the stopped card\'s answer',
  'chat -> browser-plans/hooks/useOperatorQuestion.ts': 'whether such a question waits decides which of the two inputs the consultation shows',
  'chat -> browser-plans/components/BrowserPlanCard.tsx':'a reply that made a 「ブラウザ操作」 plan shows its approval card, owned by browser-plans because the inbox opens the same card by plan id (agent-browser.md)',
  'inbox -> notifications/api.ts': 'since I2 the inbox is the only screen of the notices: it marks them seen, undoes them (the two undos with their refusal words) and switches their kinds through the notices port, which stays in notifications beside useNotices (AppShell reads it); folding notifications into inbox is a move-only PR of its own (renderer-structure.md "How to move code")',
}

/** The imported module as a file of the tree ('src/features/doc-review/model' → '….ts'). */
const withExtension = (path: string): string =>
  [`${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find(candidate => existsSync(join(CLIENT, candidate))) ?? path

/** Feature → feature edges, as 'from -> to/<file inside that feature>' (see FEATURE_IMPORT_EXCEPTIONS). */
function crossFeatureImports(edges: Array<[file: string, imported: string]>, resolveFile = withExtension, root = 'src/features/'): Array<[entry: string, where: string]> {
  const out: Array<[string, string]> = []
  for (const [file, imported] of edges) {
    const from = featureOf(file, root)
    const to = featureOf(imported, root)
    if (from && to && from !== to) {
      const inside = resolveFile(imported).slice(`${root}${to}/`.length)
      out.push([`${from} -> ${to}/${inside}`, `${file}: ${imported}`])
    }
  }
  return out
}

test('a renderer feature never imports another feature, beyond the files registered with a reason', () => {
  const files = sourceFiles(join(CLIENT, 'src', 'features'), { tests: true })
  const edges = files.flatMap(f => importsOf(f).map(s => [rel(f), target(f, s)] as [string, string]))
  const found = new Set<string>()
  const unexpected: string[] = []
  for (const [entry, where] of crossFeatureImports(edges)) {
    if (entry in FEATURE_IMPORT_EXCEPTIONS) found.add(entry)
    else unexpected.push(`${entry} (${where})`)
  }
  assert.deepEqual(unexpected, [], 'compose the two features in src/app/ instead, move the shared part to src/shared/, or register that file with a reason')
  const stale = Object.keys(FEATURE_IMPORT_EXCEPTIONS).filter(entry => !found.has(entry))
  assert.deepEqual(stale, [], 'remove exceptions that no longer occur')
})

/**
 * Features the screen skeleton reaches through one slot file only (renderer-structure.md
 * "Planned shape of the screen"): what the feature puts on the main screen is that file's,
 * so AppShell knows nothing else of it. Other app/ files may still compose its parts.
 */
const APP_SHELL_SLOTS: Record<string, string> = {
  minutes: 'src/features/minutes/hooks/useMinutesSlots',
  inbox: 'src/features/inbox/hooks/useInboxSlot',
  insights: 'src/features/insights/hooks/useInsightsSlot',
  tomari: 'src/features/tomari/hooks/useTomariSlot',
  decide: 'src/features/decide/hooks/useDecideSlot',
}

/** AppShell's imports of a slot feature other than its slot file. */
function shellSlotViolations(imported: readonly string[]): string[] {
  return imported.filter(t => {
    const feature = featureOf(t)
    return feature !== null && feature in APP_SHELL_SLOTS && t !== APP_SHELL_SLOTS[feature]
  })
}

test('AppShell reaches the minutes feature only through its slot (useMinutesSlots)', () => {
  const shell = join(CLIENT, 'src', 'app', 'AppShell.tsx')
  const imported = importsOf(shell).map(s => target(shell, s))
  assert.deepEqual(shellSlotViolations(imported), [], 'put what the screen needs of the feature into its slot instead of importing its parts into AppShell')
  for (const slot of Object.values(APP_SHELL_SLOTS)) assert.ok(imported.includes(slot), `AppShell no longer uses ${slot}: update APP_SHELL_SLOTS`)
  assert.deepEqual(shellSlotViolations(['src/features/minutes/api', 'src/features/minutes/hooks/useMinutesSlots', 'src/features/tasks/api']),
    ['src/features/minutes/api'], 'the check sees a minutes import beside the slot (self-test)')
})

/**
 * The new 受け箱 (features/decide, notifications.md "The new 受け箱") sits beside today's screens behind one switch and must
 * come off in one piece: it may use today's parts (handed in by AppShell), never the other way. Only src/app/ reaches it —
 * no feature, no src/shared/ file, no store, nothing of main.
 */
const reachesDecide = (file: string, imported: string) => imported.startsWith('src/features/decide/') && !file.startsWith('src/features/decide/') && !file.startsWith('src/app/')

test('only src/app/ imports the new 受け箱 (features/decide): today\'s screens never depend on it', () => {
  const files = [...sourceFiles(join(CLIENT, 'src'), { tests: true }), ...sourceFiles(join(CLIENT, 'electron'), { tests: true }), ...sourceFiles(join(CLIENT, 'shared'), { tests: true })]
  const found = files.flatMap(f => importsOf(f).map(s => [rel(f), target(f, s)] as const)).filter(([f, t]) => reachesDecide(f, t)).map(([f, t]) => `${f}: ${t}`)
  assert.deepEqual(found, [], 'hand what the new 受け箱 needs from AppShell instead of importing it')
  assert.equal(reachesDecide('src/features/inbox/hooks/useInboxSlot.tsx', 'src/features/decide/hooks/useDecideSlot'), true, 'self-test: an existing feature importing it is caught')
  assert.equal(reachesDecide('src/app/AppShell.tsx', 'src/features/decide/hooks/useDecideSlot'), false)
})

// ---- The frame and the destinations (renderer-structure.md "Destinations") ----
// A feature only declares its destinations (features/<f>/destinations.ts, the type in
// src/shared/frame/destinations.ts); the frame (src/app/frames/) owns order and placement.
// Features never reach features/workspace/'s frame parts either: the feature → feature rule above.

/** What a feature may import of the frame: nothing of src/app/, and of src/shared/frame/ only the declaration type. */
const featureMayImportFrame = (t: string) =>
  !/^src\/app(\/|$)/.test(t) && (!/^src\/shared\/frame(\/|$)/.test(t) || t === 'src/shared/frame/destinations')

test('a feature never imports the frame: nothing of src/app/, of src/shared/frame/ only destinations.ts', () => {
  const files = sourceFiles(join(CLIENT, 'src', 'features'), { tests: true })
  assert.deepEqual(violations(files, featureMayImportFrame), [], 'declare a destination and let src/app/ place it, instead of importing the frame')
})

/** A frame's value imports from features: only features/workspace/ (everything else comes through its props). */
function frameImportViolations(file: string, source: string): string[] {
  return importsIn(source, file)
    .filter(s => !s.typeOnly && /^src\/features\//.test(target(file, s.spec)) && !/^src\/features\/workspace\//.test(target(file, s.spec)))
    .map(s => `${rel(file)}: ${s.spec}`)
}

test('a frame (src/app/frames/) imports values from features only from features/workspace/', () => {
  const files = sourceFiles(join(CLIENT, 'src', 'app', 'frames'), { tests: true })
  assert.ok(files.length > 0, 'the frames folder moved: update this test')
  assert.deepEqual(files.flatMap(f => frameImportViolations(f, readFileSync(f, 'utf8'))), [],
    'hand the part to the frame through FrameParts (AppShell renders it) instead of importing it')
})

interface DeclaredDestination { id: string }
const isDestination = (value: unknown): value is DeclaredDestination =>
  typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'string' && 'kind' in value && 'title' in value

/** Ids declared twice, an id the frame orders that nobody declares, a destinations.ts that declares nothing. */
function destinationProblems(declared: Array<[file: string, ids: string[]]>, order: readonly string[]): string[] {
  const where = new Map<string, string[]>()
  for (const [file, ids] of declared) for (const id of ids) where.set(id, [...(where.get(id) ?? []), file])
  return [
    ...declared.filter(([, ids]) => ids.length === 0).map(([file]) => `${file} declares no destination`),
    ...[...where].filter(([, files]) => files.length > 1).map(([id, files]) => `'${id}' is declared ${files.length} times (${files.join(', ')})`),
    ...order.filter(id => !where.has(id)).map(id => `'${id}' is placed by the frame but declared by no feature`),
  ]
}

test('every destination id is declared once, and every id the frame places is declared', async () => {
  const featuresDir = join(CLIENT, 'src', 'features')
  const files = readdirSync(featuresDir).map(name => join(featuresDir, name, 'destinations.ts')).filter(f => existsSync(f))
  assert.ok(files.length > 0, 'no feature declares a destination: update this test')
  const declared: Array<[string, string[]]> = []
  for (const file of files) {
    const module: Record<string, unknown> = await import(pathToFileURL(file).href)
    declared.push([rel(file), Object.values(module).filter(isDestination).map(d => d.id)])
  }
  const { DESTINATION_ORDER } = await import(pathToFileURL(join(CLIENT, 'src', 'app', 'frames', 'destinationOrder.ts')).href)
  assert.deepEqual(destinationProblems(declared, DESTINATION_ORDER), [])
})

test('the frame and destination checks catch violations (self-test)', () => {
  const feature = join(CLIENT, 'src/features/tasks/components/X.tsx')
  assert.equal(featureMayImportFrame(target(feature, '../../../app/frames/DestinationFrame')), false)
  assert.equal(featureMayImportFrame(target(feature, '../../../app/AppShell')), false)
  assert.equal(featureMayImportFrame(target(feature, '@/shared/frame/layout')), false)
  assert.equal(featureMayImportFrame(target(feature, '../../../shared/frame/destinations')), true)
  assert.equal(featureMayImportFrame(target(feature, '@/shared/../app/AppShell')), false, 'an alias with .. is resolved')
  assert.equal(featureMayImportFrame(target(feature, '../../../shared/ui/primitives')), true)
  const frame = join(CLIENT, 'src/app/frames/NewFrame.tsx')
  assert.deepEqual(frameImportViolations(frame, [
    "import { SplitView } from '../../features/workspace/components/SplitView'",
    "import type { Task } from '../../features/tasks/model'",
    "import { type Skill } from '../../features/skills/model'",
    "import { InboxList } from '../../features/inbox/components/InboxList'",
    "const Lazy = import('../../features/chat/components/ChatPanel')",
    "import { X } from '@/shared/../features/tasks/model'",
  ].join('\n')), [
    'src/app/frames/NewFrame.tsx: ../../features/inbox/components/InboxList',
    'src/app/frames/NewFrame.tsx: ../../features/chat/components/ChatPanel',
    'src/app/frames/NewFrame.tsx: @/shared/../features/tasks/model',
  ])
  assert.deepEqual(destinationProblems([['a.ts', ['files', 'inbox']], ['b.ts', ['inbox']], ['c.ts', []]], ['files', 'search']), [
    'c.ts declares no destination',
    "'inbox' is declared 2 times (a.ts, b.ts)",
    "'search' is placed by the frame but declared by no feature",
  ])
  assert.ok(isDestination({ id: 'files', title: () => 'ファイル', icon: null, kind: 'list', mount: 'always' }))
  assert.ok(!isDestination(() => null) && !isDestination('files'))
})

const sharedMayImport = (t: string) => !/^src\/(features|app)(\/|$)/.test(t)

// The folders by kind were emptied into features/ and shared/ (refactor 5-6); new code goes there.
test('the renderer has no folders by kind (components/, hooks/, lib/, utils/) again', () => {
  assert.deepEqual(['components', 'hooks', 'lib', 'utils'].filter(name => existsSync(join(CLIENT, 'src', name))), [])
})

test('renderer src/shared never imports src/features or src/app', () => {
  const files = sourceFiles(join(CLIENT, 'src', 'shared'), { tests: true })
  assert.deepEqual(violations(files, sharedMayImport), [])
})

/** The renderer's data layer: the only places allowed to reach window.electronAPI. */
const isDataLayer = (clientPath: string) =>
  /^src\/features\/[^/]+\/api(\.tsx?$|\/)/.test(clientPath) || /^src\/shared\/ipc\//.test(clientPath)

/** window.electronAPI, window['electronAPI'], or `const { electronAPI } = window`. */
const ELECTRON_API_USE = /\bwindow\s*(?:\?\.|\.)\s*electronAPI\b|\bwindow\s*\[\s*['"]electronAPI['"]\s*\]|\{[^}]*\belectronAPI\b[^}]*\}\s*=\s*window\b/

/**
 * No exceptions: the older direct callers (44 files on 2026-10-29) all moved
 * behind ports by 2026-10-30. A screen, hook or store reaches IPC only
 * through a feature's api.ts or src/shared/ipc/ (renderer-structure.md).
 */
test('window.electronAPI only in the data layer', () => {
  const files = sourceFiles(join(CLIENT, 'src'))
  assert.ok(files.length > 0)
  const using = files.map(rel).filter(f => ELECTRON_API_USE.test(withoutComments(readFileSync(join(CLIENT, f), 'utf8'), join(CLIENT, f))))
  assert.ok(using.some(isDataLayer), 'the check must see the data layer\'s own calls')
  const unexpected = using.filter(f => !isDataLayer(f))
  assert.deepEqual(unexpected, [], 'call IPC from the feature\'s api.ts (or src/shared/ipc/) instead (renderer-structure.md)')
})

test('the renderer checks catch violations (self-test)', () => {
  assert.deepEqual(crossFeatureImports([
    ['src/features/editor/TabbedEditor.tsx', 'src/features/doc-review/model'],
    ['src/features/editor/hooks/useX.ts', 'src/features/editor/model'],
    ['src/app/AppShell.tsx', 'src/features/editor/TabbedEditor'],
  ]).map(([entry]) => entry), ['editor -> doc-review/model.ts'])
  // An exception names files: another file of an excepted feature is not covered.
  const [[filesToReviewApi]] = crossFeatureImports([['src/features/files/components/X.tsx', 'src/features/doc-review/api']])
  assert.equal(filesToReviewApi, 'files -> doc-review/api.ts')
  assert.equal(filesToReviewApi in FEATURE_IMPORT_EXCEPTIONS, false, 'files may use doc-review/model.ts only')
  assert.equal('files -> doc-review/model.ts' in FEATURE_IMPORT_EXCEPTIONS, true)
  assert.equal(target(join(CLIENT, 'src/shared/lib/x.ts'), '@/features/chat/api'), 'src/features/chat/api')
  assert.equal(sharedMayImport(target(join(CLIENT, 'src/shared/lib/x.ts'), '../../features/chat/api')), false)
  assert.equal(sharedMayImport(target(join(CLIENT, 'src/shared/lib/x.ts'), '../../app/AppShell')), false)
  assert.equal(sharedMayImport(target(join(CLIENT, 'src/shared/lib/x.ts'), '../../stores/appStore')), true)
  for (const use of ['window.electronAPI.readFile(p)', 'window?.electronAPI', "window['electronAPI']", 'const { electronAPI } = window']) {
    assert.ok(ELECTRON_API_USE.test(use), use)
  }
  assert.ok(isDataLayer('src/features/doc-review/api.ts') && isDataLayer('src/shared/ipc/client.ts'))
  assert.ok(!isDataLayer('src/features/doc-review/hooks/useApi.ts'))
})

/**
 * Type names defined more than once on purpose (an exported definition plus
 * another of the same name anywhere in client/src, client/shared or shared),
 * as name: reason. Each must keep occurring.
 */
const TYPE_NAME_EXCEPTIONS: Record<string, string> = {
}

/** `interface X` / `type X =`, exported or not; re-exports (`export type { X } from …`) and import lists are not definitions. */
const TYPE_DEFINITION = /^[ \t]*(export[ \t]+)?(?:declare[ \t]+)?(?:interface[ \t]+([A-Za-z_$][\w$]*)|type[ \t]+([A-Za-z_$][\w$]*)[ \t]*(?:<[^\n]*?>)?[ \t]*=)/gm

/** Names defined in more than one file where at least one of the definitions is exported: name → files. */
function duplicateTypeNames(files: Array<[file: string, source: string]>): Record<string, string[]> {
  const byName = new Map<string, Map<string, boolean>>()
  for (const [file, source] of files) {
    for (const m of withoutComments(source, file).matchAll(TYPE_DEFINITION)) {
      const name = m[2] ?? m[3]
      const where = byName.get(name) ?? new Map<string, boolean>()
      where.set(file, (where.get(file) ?? false) || !!m[1])
      byName.set(name, where)
    }
  }
  return Object.fromEntries([...byName]
    .filter(([, where]) => where.size > 1 && [...where.values()].some(Boolean))
    .map(([name, where]) => [name, [...where.keys()].sort()]))
}

const REPO = join(CLIENT, '..')

test('an exported type name is defined in one place only (client/src, client/shared, shared)', () => {
  const files = [join(CLIENT, 'src'), join(CLIENT, 'shared'), join(REPO, 'shared')]
    .flatMap(dir => sourceFiles(dir))
    .map(f => [relative(REPO, f), readFileSync(f, 'utf8')] as [string, string])
  assert.ok(files.length > 100)
  const duplicates = duplicateTypeNames(files)
  const unexpected = Object.entries(duplicates)
    .filter(([name]) => !(name in TYPE_NAME_EXCEPTIONS))
    .map(([name, where]) => `${name}: ${where.join(', ')}`)
  assert.deepEqual(unexpected, [], 'import the one definition (contract types: shared/types, client/shared/ipc-contract.ts), or name the other after its role (renderer-structure.md "Where types go")')
  const stale = Object.keys(TYPE_NAME_EXCEPTIONS).filter(name => !(name in duplicates))
  assert.deepEqual(stale, [], 'remove exceptions that no longer occur')
})

/**
 * Turning off react-hooks/exhaustive-deps hides a stale value from the linter,
 * so the count may only go down (lower this when one goes), and each says why:
 * `-- reason` on the directive, or a comment on the line above it.
 */
const MAX_EXHAUSTIVE_DEPS_DISABLES = 8

const EXHAUSTIVE_DEPS_DISABLE = /eslint-disable(?:-next-line|-line)?\s+[^\n]*react-hooks\/exhaustive-deps/

/** Disables of exhaustive-deps in one file: where, and whether a reason is given. */
function exhaustiveDepsDisables(file: string, source: string): Array<{ where: string; reasoned: boolean }> {
  const lines = source.split('\n')
  return lines.flatMap((line, i) => {
    if (!EXHAUSTIVE_DEPS_DISABLE.test(line)) return []
    const reasoned = /exhaustive-deps\s+--\s*\S/.test(line) || /^\s*\/\/(?!\s*eslint-)\s*\S/.test(lines[i - 1] ?? '')
    return [{ where: `${file}:${i + 1}`, reasoned }]
  })
}

test('exhaustive-deps is turned off no more often than today, and each time with a reason', () => {
  const disables = sourceFiles(join(CLIENT, 'src'), { tests: true })
    .flatMap(f => exhaustiveDepsDisables(rel(f), readFileSync(f, 'utf8')))
  assert.ok(disables.length <= MAX_EXHAUSTIVE_DEPS_DISABLES,
    `${disables.length} disables (at most ${MAX_EXHAUSTIVE_DEPS_DISABLES}): list the dependency, or move the value into a ref or the effect`)
  assert.deepEqual(disables.filter(d => !d.reasoned).map(d => d.where), [],
    'say why after `--` on the directive, or in a comment on the line above')
  assert.deepEqual(exhaustiveDepsDisables('x.ts', [
    'a', '  // eslint-disable-next-line react-hooks/exhaustive-deps', '}, [a])',
    '  // keeps the first value', '  // eslint-disable-next-line react-hooks/exhaustive-deps', '}, [])',
    '  // eslint-disable-next-line react-hooks/exhaustive-deps -- only on mount', '}, [])',
  ].join('\n')), [{ where: 'x.ts:2', reasoned: false }, { where: 'x.ts:5', reasoned: true }, { where: 'x.ts:7', reasoned: true }], 'self-test')
})

/**
 * An effect is for syncing with something outside React (IPC events, DOM
 * listeners, timers, observers, third-party widgets); derived state, chains
 * that react to state, data loading and resets on a prop change have other
 * homes (renderer-structure.md "Effects"). The count may only go down: lower
 * this when you remove effects, never raise it.
 */
const MAX_USE_EFFECTS = 110

/** `useEffect(` calls in one file's code (comments do not count). */
function useEffectCalls(source: string, file?: string): number {
  return withoutComments(source, file).match(/\buseEffect\s*\(/g)?.length ?? 0
}

test('useEffect is called no more often than today in client/src', () => {
  const perFile = sourceFiles(join(CLIENT, 'src'))
    .map(f => [rel(f), useEffectCalls(readFileSync(f, 'utf8'), f)] as const)
    .filter(([, n]) => n > 0)
  const total = perFile.reduce((sum, [, n]) => sum + n, 0)
  assert.ok(total <= MAX_USE_EFFECTS,
    `${total} useEffect calls (at most ${MAX_USE_EFFECTS}): compute derived values during render, act in the event handler, load data through the feature's data hook, reset with \`key\`; keep effects for syncing with the outside world, preferably through the shared hooks (renderer-structure.md "Effects")`)
  if (total < MAX_USE_EFFECTS) {
    console.log(`[useEffect ratchet] ${total} calls, ceiling ${MAX_USE_EFFECTS}: lower MAX_USE_EFFECTS to ${total}`)
  }
  assert.equal(useEffectCalls([
    'useEffect(() => {}, [])', 'React.useEffect (() => {})', '// useEffect(() => {})',
    '/* useEffect( */ useLayoutEffect(() => {})', 'const myuseEffect = 1',
  ].join('\n')), 2, 'self-test')
})

test('the duplicate type name check sees definitions, not re-exports or imports (self-test)', () => {
  assert.deepEqual(duplicateTypeNames([
    ['a.ts', 'export interface Company { id: string }\nexport type Pair<T> = [T, T]\ninterface Props { a: string }'],
    ['b.ts', "type Company = { id: number }\nexport type { Pair } from './a'\nimport { type Pair as P } from './a'\ninterface Props { b: string }"],
    ['c.ts', 'export type Pair<T extends string = string> = T[]\n// interface Company {}'],
  ]), { Company: ['a.ts', 'b.ts'], Pair: ['a.ts', 'c.ts'] })
})

// ---- Main-process features (client/electron/features) — ipc-and-main-process.md ----

/**
 * Main-process feature → feature imports allowed on purpose, one entry per
 * imported FILE, as 'from -> to/<file inside that feature>': reason (the
 * renderer's FEATURE_IMPORT_EXCEPTIONS style). Each must keep occurring.
 * Normally main.ts wires features together by injecting what one needs from
 * another; add one only with a reason the owner would accept.
 *
 * Type-only imports (`import type`, `import { type A }`) are not listed: they
 * are erased when the app is built, and they are how injection is written —
 * a feature names the type of what main.ts hands it, and that type has one
 * definition, in the feature that provides it (a copy would fail the
 * duplicate type name check above). An import that names a value is checked.
 */
const MAIN_FEATURE_IMPORT_EXCEPTIONS: Record<string, string> = {
  'agent-control -> plugins/fetch.ts': 'the AI policy the server sends lists the company\'s business plugins; wireAgentControl fetches their packages with each policy answer (plan C2)',
  'agent-control -> plugins/store.ts': 'the AI policy the server sends lists the company\'s business plugins; wireAgentControl keeps their verified packages in step with each policy answer (plan C2)',
  'fs -> backups/keep-current.ts': 'editor:backupBeforeOverwrite keeps the version on disk in .backups/ through the one keep-current helper, owned by backups',
  'plugins -> backups/keep-current.ts': '［この段落を書き換える］ keeps the made file\'s version in .backups/ first, through the same keep-current helper (paragraph_rewrite)',
  'git-history -> backups/keep-current.ts': 'git:revertFile keeps the current version in .backups/ first, through the same keep-current helper (before_revert)',
  'sync -> git-history/ipc.ts': 'wireSync registers the history views with the same app git and AI commit messages the sync button uses',
}

/** Main-process feature → feature imports that name a value (type-only ones are left out, see above). */
function mainFeatureImports(): Array<[entry: string, where: string]> {
  const files = sourceFiles(join(CLIENT, 'electron', 'features'), { tests: true })
  const edges = files.flatMap(f => importsOfFile(f)
    .filter(s => !s.typeOnly)
    .map(s => [rel(f), target(f, s.spec)] as [string, string]))
  return crossFeatureImports(edges, withExtension, 'electron/features/')
}

test('a main-process feature imports another feature only through the files registered with a reason', () => {
  const found = new Set<string>()
  const unexpected: string[] = []
  for (const [entry, where] of mainFeatureImports()) {
    if (entry in MAIN_FEATURE_IMPORT_EXCEPTIONS) found.add(entry)
    else unexpected.push(`${entry} (${where})`)
  }
  assert.deepEqual(unexpected, [], 'inject what the feature needs from main.ts (or a wire module), move the shared part out of features/ (electron/ or services/), or register that file with a reason')
  const stale = Object.keys(MAIN_FEATURE_IMPORT_EXCEPTIONS).filter(entry => !found.has(entry))
  assert.deepEqual(stale, [], 'remove exceptions that no longer occur')
})

test('the main-process feature check sees value imports, not type-only ones (self-test)', () => {
  const kinds = importsIn([
    "import type { A } from './a'",
    "import { type B, type C } from './b'",
    "import { type D, e } from './d'",
    "export type { F } from './f'",
    "import typed from './g'",
    "export * from './h'",
    "const i = await import('./i')",
  ].join('\n')).map(s => `${s.spec}:${s.typeOnly}`)
  assert.deepEqual(kinds, ['./a:true', './b:true', './d:false', './f:true', './g:false', './h:false', './i:false'])
  assert.deepEqual(crossFeatureImports([
    ['electron/features/fs/ipc.ts', 'electron/features/backups/keep-current'],
    ['electron/features/fs/ipc.ts', 'electron/features/ports'],
    ['electron/features/fs/ipc.ts', 'electron/file-guards'],
  ], p => `${p}.ts`, 'electron/features/').map(([entry]) => entry), ['fs -> backups/keep-current.ts'])
})

// ---- Folder-level import cycles (client) ----

/**
 * The folder a client file counts under for the cycle check: features/<name>
 * (electron/ and src/), else the first folder under electron/, src/ or
 * shared/ (electron/agents, src/stores); a file directly in one of those three
 * is a unit of its own (electron/main.ts is not "the electron folder").
 */
function folderOf(clientPath: string): string {
  const parts = clientPath.replace(/\.tsx?$/, '').split('/')
  if (parts.length <= 2) return parts.join('/')
  return parts.slice(0, parts[1] === 'features' && parts.length > 3 ? 3 : 2).join('/')
}

/** Strongly connected groups of more than one node (Tarjan), each sorted, as 'a ⇄ b ⇄ c'. */
function cyclesIn(edges: Array<[from: string, to: string]>): string[] {
  const next = new Map<string, Set<string>>()
  for (const [a, b] of edges) if (a !== b) next.set(a, (next.get(a) ?? new Set()).add(b))
  let counter = 0
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const out: string[] = []
  const visit = (v: string) => {
    index.set(v, counter); low.set(v, counter); counter++
    stack.push(v); onStack.add(v)
    for (const w of next.get(v) ?? []) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)) }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!))
    }
    if (low.get(v) !== index.get(v)) return
    const group: string[] = []
    let w: string
    do { w = stack.pop()!; onStack.delete(w); group.push(w) } while (w !== v)
    if (group.length > 1) out.push(group.sort().join(' ⇄ '))
  }
  for (const v of next.keys()) if (!index.has(v)) visit(v)
  return out.sort()
}

/**
 * Folder-level cycles that exist today (2026-11-09 assessment), as the sorted
 * folders joined by ' ⇄ ': why it exists, and how to untangle it later. Only
 * imports that name a value count (type-only ones are erased at build). No new
 * cycle may appear (a folder joining a listed one is a new cycle too); when a
 * listed one disappears or shrinks, update this list, so it only gets shorter.
 */
const KNOWN_FOLDER_CYCLES: Record<string, string> = {
  [['electron/agents', 'electron/app-commands', 'electron/claude-oneshot', 'electron/company-files', 'electron/consultations',
    'electron/features/ai-turns', 'electron/features/google', 'electron/features/inbox', 'electron/handoff', 'electron/records',
    'electron/review', 'electron/web-research'].join(' ⇄ ')]:
    'agents/claude.ts and codex.ts import the six ACB tool modules themselves (records, consultations, company-files, review, '
    + 'app-commands, web-research), which build on agents/loopback-mcp.ts; agents/registry.ts reaches handoff/ and '
    + 'claude-oneshot.ts, which use agents/ again; records/tool-providers.ts pulls in features/ai-turns, google and inbox, which '
    + 'use records/api.ts. To untangle later: the host hands the agents a tool list through AgentHostConfig (assessment proposal 2).',
  'src/features/auth ⇄ src/shared ⇄ src/stores':
    'stores/authStore.ts calls features/auth/api.ts while the login screen reads authStore; stores/appStore.ts uses src/shared '
    + '(ipc, lib) while shared hooks and the code editor read appStore. To untangle later: authStore moves into features/auth, and '
    + 'what src/shared reads from appStore is handed in.',
}

/** Value imports between app files (electron/, src/, shared/), as [importing file, imported file], client-relative. */
function appFileEdges(): Array<[from: string, to: string]> {
  const files = ['electron', 'src', 'shared'].flatMap(r => sourceFiles(join(CLIENT, r)))
  const inTree = new Set(files.map(rel))
  const edges: Array<[string, string]> = []
  for (const f of files) {
    for (const s of importsOfFile(f)) {
      if (s.typeOnly) continue
      const t = withExtension(target(f, s.spec))
      if (inTree.has(t)) edges.push([rel(f), t])
    }
  }
  return edges
}

test('no new folder-level import cycles in the app (listed ones only shrink)', () => {
  const edges = appFileEdges().map(([a, b]) => [folderOf(a), folderOf(b)] as [string, string])
  assert.ok(edges.length > 1000, 'the check sees the imports (self-test)')
  const cycles = cyclesIn(edges)
  assert.deepEqual(cycles.filter(c => !(c in KNOWN_FOLDER_CYCLES)), [],
    'a folder now imports, directly or through others, a folder that imports it: point the dependency one way (inject it, or move the shared part to a folder both may use)')
  assert.deepEqual(Object.keys(KNOWN_FOLDER_CYCLES).filter(c => !cycles.includes(c)), [],
    'a listed cycle is gone or changed: remove it from KNOWN_FOLDER_CYCLES (or list the smaller one that is left)')
})

// The folder check cannot see a cycle inside one folder or one listed folder cycle (the agents'
// 12 folders are one entry). Between files there is none today (2026-11-11): keep it so. A cycle
// lets a module be read half-initialised, depending on which file is loaded first.
test('no import cycle between app files (value imports)', () => {
  const edges = appFileEdges()
  assert.ok(edges.length > 1000, 'the check sees the imports (self-test)')
  assert.deepEqual(cyclesIn(edges), [],
    'these files import each other, directly or through others: inject the function, or move the shared piece to a module both may import')
})

test('the folder cycle check finds cycles through several folders (self-test)', () => {
  assert.equal(folderOf('electron/features/fs/ipc.ts'), 'electron/features/fs')
  assert.equal(folderOf('electron/features/ports.ts'), 'electron/features')
  assert.equal(folderOf('electron/main.ts'), 'electron/main')
  assert.equal(folderOf('src/shared/ui/CodeEditor.tsx'), 'src/shared')
  assert.deepEqual(cyclesIn([['a', 'b'], ['b', 'c'], ['c', 'a'], ['c', 'd'], ['d', 'd'], ['e', 'f'], ['f', 'e']]), ['a ⇄ b ⇄ c', 'e ⇄ f'])
  assert.deepEqual(cyclesIn([['a', 'b'], ['b', 'c'], ['a', 'c']]), [])
})
