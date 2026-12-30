#!/usr/bin/env node
// Runs the client's node tests (client/tests/*.test.ts and the colocated
// renderer tests client/src/**/*.test.ts) for one runner platform.
//
//   node .github/scripts/client-tests.mjs linux          # every test not in MACOS
//   node .github/scripts/client-tests.mjs macos          # only the MACOS list
//   node .github/scripts/client-tests.mjs <os> --list    # print the files
//   node .github/scripts/client-tests.mjs macos --part 1/2   # one of two parts, together all of them
//   node .github/scripts/client-tests.mjs macos --only browser-list-electron.test.ts sync/scenarios.test.ts
//                                    # these files alone (mac-tests-by-name.yml): any of client/tests/ and tests/sync/
//
// Most client tests are plain Node and run on Linux (cheap, plentiful
// runners). The files in MACOS guard behaviour that only a Mac shows, so a
// Linux run would pass without guarding it. A file listed here that no longer
// exists fails the run, so the list cannot silently empty out. Each entry
// says why it needs macOS; add a file here only with such a reason.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MACOS = {
  // The POSIX spawn wrappers (electron/host-process.ts)
  // close inherited fds with `exec N>&-` through /bin/sh: bash on macOS, dash
  // on Ubuntu, where multi-digit fds fail (a known Linux-only bug; Linux is
  // not a shipped platform). These tests spawn real children through them.
  'tests/agent-env.test.ts': 'spawns through the /bin/sh fd-closing wrapper',
  'tests/host-process.test.ts': 'the /bin/sh fd-closing wrapper itself',
  'tests/document-preview-mac.test.ts': "asks macOS's own Quick Look what it draws",
  'tests/program-start-run.test.ts': 'starts found programs of every use through the /bin/sh wrapper',
  'tests/disk-key.test.ts': 'compares diskKey with what the case-insensitive APFS volume does',
  'tests/commit-message.test.ts': 'spawns a fake CLI through claude-oneshot (the /bin/sh wrapper)',
  'tests/permission-mode.test.ts': 'spawns a /bin/sh CLI through the Claude Code wrapper',
  'tests/sandbox-claude.test.ts': 'spawns a /bin/sh CLI through the Claude Code wrapper',
  'tests/voice-helper.test.ts': 'spawns the helper through host-process.ts',
  'tests/voice-polisher.test.ts': 'spawns through the /bin/sh fd-closing wrapper',
  'tests/voice-probe.test.ts': 'spawns through host-process.ts',
  'tests/browser-operator.test.ts': 'spawns a fake Claude Code through host-process.ts (the /bin/sh wrapper)',
  'tests/browser-operator-session.test.ts': 'spawns a fake Claude Code through host-process.ts (the /bin/sh wrapper)',
  'tests/helper-model-spawn.test.ts': 'spawns a fake Claude Code through host-process.ts (the /bin/sh wrapper)',
  // What a sign-out does to the turn itself runs on Linux too (ipc-sign-out-turns.test.ts, which starts no program).
  'tests/ipc-sign-out-stops-ai.test.ts': 'spawns a fake Claude Code through host-process.ts (the /bin/sh wrapper)',
  // Recursive fs.watch is FSEvents on macOS (members' Macs); Linux's is a
  // different implementation with different event timing.
  'tests/company-watcher.test.ts': 'recursive fs.watch = FSEvents',
  // Link-escape and path guards assert the case- and normalization-insensitive
  // volume (NFC spelling reaching an NFD-named link, DOCS = docs) only on darwin.
  'tests/ipc-fs.test.ts': 'darwin-only assertions on a case/NFD-insensitive volume',
  // A folder named in NFD on disk matched by an NFC ignore line (git's
  // core.precomposeunicode, set only on a Mac).
  'tests/nested-repos.test.ts': 'NFD folder names on APFS with git precomposing them',
  // A real Electron window (「ブラウザ操作」, agent-browser.md): Linux runners have no display, so
  // the test skips itself there and would pass without guarding anything.
  'tests/browser-window-electron.test.ts': 'launches the real Electron app, which needs a display',
  'tests/browser-second-window-electron.test.ts': 'launches the real Electron app, which needs a display',
  // Watching the AI: whose keyboard it is and whose presses get in are the system's to say.
  'tests/browser-watch-electron.test.ts': 'launches the real Electron app, which needs a display',
  // The same input for each row of a table, through the app's window to the last row: same reason.
  'tests/browser-list-electron.test.ts': 'launches the real Electron app, which needs a display',
  // One row read off a page, entered into another once, and read back there: same reason.
  'tests/browser-one-row-electron.test.ts': 'launches the real Electron app, which needs a display',
  'tests/browser-reading-electron.test.ts': 'launches the real Electron app, which needs a display',
  'tests/browser-row-picture-electron.test.ts': 'launches the real Electron app, which needs a display',
  // How far one job goes from a site's list to another site, stage by stage: same reason.
  'tests/browser-sample-through-electron.test.ts': 'launches the real Electron app, which needs a display',
  // What a held window lets out (「送る前に止める」): the unit tests show the rules, only a real window shows that nothing gets past.
  'tests/browser-held-window-electron.test.ts': 'launches the real Electron app, which needs a display',
  // Whether a key or a drag reaches the app or the computer as well as the page.
  'tests/browser-hands-electron.test.ts': 'launches the real Electron app, which needs a display',
  'tests/browser-filled-picture-electron.test.ts': 'launches the real Electron app, which needs a display',
  'tests/pdf-pages-electron.test.ts': 'launches the real Electron app, which needs a display',
  // A held page write when the window's DevTools connection goes (agent-browser.md "Writes within frames, in the app"): same reason.
  'tests/browser-write-detach-electron.test.ts': 'launches the real Electron app, which needs a display',
  // What each way a site takes a file in and sends it does with the stand-in, and what the app can hold: same reason.
  'tests/browser-attach-shapes-electron.test.ts': 'launches the real Electron app, which needs a display',
  // A file a site hands out, received or refused by the window: same reason.
  'tests/browser-receive-electron.test.ts': 'launches the real Electron app, which needs a display',
  // A receipt a site opens on another site's host, opened by that site's own window and received there: same reason.
  'tests/browser-other-site-electron.test.ts': 'launches the real Electron app, which needs a display',
  // A page still loading while its form's send is held answers no question: only a real window shows it.
  'tests/browser-after-send-electron.test.ts': 'launches the real Electron app, which needs a display',
  // What the app still reads of a page whose send is held: same reason.
  'tests/browser-held-reads-electron.test.ts': 'launches the real Electron app, which needs a display',
  // What the app stops while the AI operates a page is told to it: same reason.
  'tests/browser-app-stopped-electron.test.ts': 'launches the real Electron app, which needs a display',
  // Many fields in one answer, typed into a page's own form: same reason.
  'tests/browser-fill-electron.test.ts': 'launches the real Electron app, which needs a display',
  // The page opened afresh when the AI takes the window and when it gives it back: same reason.
  'tests/browser-fresh-page-electron.test.ts': 'launches the real Electron app, which needs a display',
  // A look's window sends nothing and is never seen; which window is left over: same reason.
  'tests/browser-look-electron.test.ts': 'launches the real Electron app, which needs a display',
  // Scrolling, words and what cannot be used, as the operator AI has them: same reason.
  'tests/browser-operator-tools-electron.test.ts': 'launches the real Electron app, which needs a display',
  // Cookies encrypted on disk by the fuse the shipped build flips (agent-browser.md "Keeping a login on disk"): a copy
  // of Electron with the fuse (on a Mac an APFS clone, re-signed ad hoc).
  'tests/cookie-encryption-electron.test.ts': 'flips the fuse on a copy of Electron and launches it',
  // The HTML viewer's document frame in a real Electron (doc-frame.md): same reason.
  'tests/doc-frame-electron.test.ts': 'launches the real Electron app, which needs a display',
  // ACB's player over a document's Drive embeds in a real Electron (doc-frame.md "plan 4"): same reason.
  'tests/doc-player-electron.test.ts': 'launches the real Electron app, which needs a display',
  // Company videos played by Chromium's real media player (files-and-editor.md "Videos"): same reason.
  'tests/video-electron.test.ts': 'launches the real Electron app, which needs a display',
  // A rich reply's frame refused a navigation by main (chat-ui-and-history.md "Rich replies: the reply's closed frame"): same reason.
  'tests/reply-frame-electron.test.ts': 'launches the real Electron app, which needs a display',
  // What a plugin frame and the room prototype can send out of the computer (plugin-frame.md "What leaves the computer"): same reason.
  'tests/frame-leak-electron.test.ts': 'launches the real Electron app, which needs a display',
}

// The window tests run one at a time, so they decide how long a part takes: the slow ones, in seconds (GitHub's Intel
// Mac, 2026-12-25). Only for an even split; a file not here counts as 35.
const SECONDS = {
  'tests/browser-sample-through-electron.test.ts': 670,
  'tests/browser-fresh-page-electron.test.ts': 300,
  'tests/browser-window-electron.test.ts': 200,
  'tests/browser-second-window-electron.test.ts': 160,
  'tests/browser-list-electron.test.ts': 150,
  'tests/frame-leak-electron.test.ts': 130,
  'tests/browser-receive-electron.test.ts': 120,
  'tests/doc-frame-electron.test.ts': 115,
  'tests/doc-player-electron.test.ts': 100,
}

const os = process.argv[2]
if (os !== 'linux' && os !== 'macos') {
  console.error('usage: client-tests.mjs <linux|macos> [--list]')
  process.exit(2)
}

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'client')
const walk = dir => fs.readdirSync(path.join(clientDir, dir), { withFileTypes: true }).flatMap(e => {
  const rel = `${dir}/${e.name}`
  return e.isDirectory() ? walk(rel) : e.name.endsWith('.test.ts') ? [rel] : []
})
// tests/*.test.ts (not the sync/, perf/ sub-folders) + src/**/*.test.ts.
const all = [
  ...fs.readdirSync(path.join(clientDir, 'tests')).filter(f => f.endsWith('.test.ts')).map(f => `tests/${f}`),
  ...walk('src'),
].sort()
if (all.some(f => /\s/.test(f))) {
  console.error('client-tests.mjs: test file names must not contain spaces')
  process.exit(1)
}
const missing = Object.keys(MACOS).filter(f => !all.includes(f))
if (missing.length > 0) {
  console.error(`client-tests.mjs names files that do not exist: ${missing.join(', ')}`)
  process.exit(1)
}
// A window test outside the list would run on Linux, skip itself there and pass without guarding anything.
const unlisted = all.filter(f => f.endsWith('-electron.test.ts') && !(f in MACOS))
if (unlisted.length > 0) {
  console.error(`client-tests.mjs: add these window tests to MACOS: ${unlisted.join(', ')}`)
  process.exit(1)
}

const isWindowed = f => f.endsWith('-electron.test.ts')
/** The files of part `n` of `of`: each window test goes to the part with the least time so far, the others to part 1. */
function partOf(files, n, of) {
  const parts = Array.from({ length: of }, () => ({ seconds: 0, files: [] }))
  const seconds = f => SECONDS[f] ?? 35
  parts[0].files.push(...files.filter(f => !isWindowed(f)))
  for (const f of files.filter(isWindowed).sort((a, b) => seconds(b) - seconds(a))) {
    const least = parts.reduce((a, b) => (b.seconds < a.seconds ? b : a))
    least.seconds += seconds(f)
    least.files.push(f)
  }
  return parts[n - 1].files.sort()
}
/** The files named by hand after `--only`: every name must be a test, and there must be one, so a typo is never green. */
function named(names) {
  const known = [...all, ...walk('tests/sync')]
  const files = names.map(n => n.replace(/^client\//, '')).map(n => known.find(f => f === n || f === `tests/${n}`) ?? { unknown: n })
  const unknown = files.filter(f => f.unknown !== undefined).map(f => f.unknown)
  if (os !== 'macos' || files.length === 0 || unknown.length > 0) {
    console.error(`client-tests.mjs: macos --only takes test files of client/tests/${unknown.length > 0 ? ` (no such test: ${unknown.join(', ')})` : ''}`)
    process.exit(2)
  }
  return [...new Set(files)].sort()
}
const onlyArg = process.argv.indexOf('--only')
const only = onlyArg < 0 ? null : named(process.argv.slice(onlyArg + 1).filter(a => a !== '--list'))
const wanted = only ?? (os === 'macos' ? Object.keys(MACOS).sort() : all.filter(f => !(f in MACOS)))
const partArg = process.argv.indexOf('--part')
const [, n, of] = partArg < 0 ? [null, 1, 1] : /^([1-9])\/([1-9])$/.exec(process.argv[partArg + 1] ?? '') ?? []
if (!n || Number(n) > Number(of)) {
  console.error('client-tests.mjs: --part takes <n>/<of>, such as 1/2')
  process.exit(2)
}
const files = partOf(wanted, Number(n), Number(of))
console.log(`Client node tests (${os}): ${files.length} files`)
if (process.argv.includes('--list')) {
  console.log(files.join('\n'))
  process.exit(0)
}
// The tests that launch the real Electron app (`*-electron.test.ts`) run one file at a time, after the
// others: run side by side, their windows take the system's focus from each other, and the keyboard and
// focus checks (doc-frame-electron, doc-player-electron) failed in turns on the shared macOS runners once
// the player test (#881) added its windows (2026-11-27). The rest keep node's parallel run.
const windowed = files.filter(isWindowed)
const rest = files.filter(f => !windowed.includes(f))
const starts = path.join(fs.mkdtempSync(path.join(tmpdir(), 'acb-client-tests-')), 'starts')
const env = { ...process.env, REAL_ELECTRON_STARTS: starts }
const runs = [
  rest.length > 0 ? spawnSync('npx', ['tsx', '--test', ...rest], { cwd: clientDir, stdio: 'inherit' }) : null,
  windowed.length > 0 ? spawnSync('npx', ['tsx', '--test', '--test-concurrency=1', ...windowed], { cwd: clientDir, stdio: 'inherit', env }) : null,
]
// A skipped test passes: each window test must have asked for Electron (tests/real-electron.ts notes it), or CI
// would be green with no window ever opened. By hand, without ACB_REAL_WINDOWS=1, they are skipped and may be.
const started = fs.existsSync(starts) ? fs.readFileSync(starts, 'utf-8').split('\n') : []
const skipped = windowed.filter(f => !started.includes(path.basename(f)))
if (skipped.length > 0) {
  console.error(`client-tests.mjs: ${skipped.length} of ${windowed.length} window tests started no Electron: ${skipped.join(', ')}`)
  if (process.env.CI) process.exit(1)
}
process.exit(runs.every(r => r === null || r.status === 0) ? 0 : 1)
