/**
 * Screens written with the kit's parts (`@acb/ui`, shadcn's shapes on ACB's tokens) and blocks (`@acb/blocks`, the
 * ACB ways of showing an AI's proposal, a value edited where it stands…), in React, built into the plain files a
 * plugin's package carries.
 *
 * The source is beside the version folder, never in it (`ui-src/<version folder>/<entry>/page.tsx`); `build-ui` writes
 * `ui/<entry>.js` and `ui/<entry>.css` (one script per entry: the one-file demo inlines a page's scripts and does not
 * follow imports) and `ui/acb-ui.json`, what was built from what. The app and the core never know React was there.
 * `check` never builds: it builds again in memory and says when `ui/` is not what its source makes.
 *
 * What a source may do is narrower than a hand-written screen: it imports only React and the kit's parts and blocks,
 * reaches nothing outside (no fetch, sockets or URLs), and colours, spaces and corners come from the tokens only.
 * The built files still go through every check a hand-written screen does.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, openSync, closeSync, realpathSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { syncParts } from './parts'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(KIT, '..')
const UI_KIT = join(KIT, 'ui-kit')
const require = createRequire(import.meta.url)

/** What a screen's own source may import, besides its own files. */
export const SOURCE_IMPORTS = ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', '@acb/ui', '@acb/blocks'] as const

/**
 * The parts `acb-kit ui add` copies into a screen's source (shadcn's, on ACB's tokens: ui-kit/catalog/<name>.tsx), each
 * with the libraries it needs and the other parts it uses. Those libraries, and only those, a source may import too:
 * they are the kit's copies, run in the frame like the rest (no network, no colour written out: the source rules hold).
 */
export const CATALOG: Readonly<Record<string, { libraries: readonly string[]; parts: readonly string[] }>> = {
  tabs: { libraries: ['@radix-ui/react-tabs'], parts: [] },
  dialog: { libraries: ['@radix-ui/react-dialog'], parts: [] },
  popover: { libraries: ['@radix-ui/react-popover'], parts: [] },
  command: { libraries: ['cmdk'], parts: [] },
  calendar: { libraries: ['react-day-picker', 'react-day-picker/locale'], parts: [] },
}
const PART_LIBRARIES: readonly string[] = [...new Set(Object.values(CATALOG).flatMap(c => c.libraries))]
/** Where `ui add` puts a part in a version's source. */
export const PARTS_FOLDER = 'ui'
export const MANIFEST = 'acb-ui.json'
const ENTRY_FILE = 'page.tsx'
/** A file a build writes: an entry's script or stylesheet (an entry is a folder name, so no slash). */
const BUILT_NAME = /^[\w-]+\.(?:js|css)$/

/** `warning`: told, and built all the same; absent = nothing is built until it is put right. */
export interface UiProblem { where: string; message: string; severity?: 'warning' }
export interface UiManifest {
  /** The form of this file. */
  form: 1
  /** Every file the build wrote, with its sha256: the build owns these and nothing else in `ui/`. */
  files: Record<string, string>
  /** What the build used: the kit's parts and blocks, the tokens, the library versions. */
  from: { parts: string; tokens: string; libraries: Record<string, string> }
}

export const sourceDirOf = (versionDir: string) => join(dirname(resolve(versionDir)), 'ui-src', basename(resolve(versionDir)))
const sha = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex')

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(name => !name.startsWith('.')).sort().flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

/** The screens a version's source has: one folder with a page.tsx each. */
export function entriesOf(versionDir: string): string[] {
  const src = sourceDirOf(versionDir)
  if (!existsSync(src)) return []
  return readdirSync(src).filter(n => !n.startsWith('.') && existsSync(join(src, n, ENTRY_FILE))).sort()
}

const NETWORK = /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\b|https?:\/\//
// A colour written out (#abc, rgb(…), hsl(…)) or a Tailwind value outside the scale (p-[13px], bg-[#fff]).
const RAW_COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/
// A state variant (`data-[state=active]:`, `aria-[selected=true]:`) picks when a class applies, not a value: it may stay.
const ARBITRARY = /\b[a-z][\w-]*-\[[^\]\s]+\](?!:)|\[[a-z-]+:[^\]\s]+\](?!:)/

/** What the source itself must not say (found by reading it, before anything is built). */
export function sourceProblems(versionDir: string): UiProblem[] {
  const src = sourceDirOf(versionDir)
  const out: UiProblem[] = []
  for (const file of walk(src).filter(f => /\.(tsx?|jsx?)$/.test(f))) {
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, i) => {
      const where = `${relative(dirname(dirname(src)), file)}:${i + 1}`
      const code = /^\s*(?:\/\/|\*|\/\*)/.test(line) ? '' : line // a comment line says nothing (a // inside a line is read: it may be a URL)
      if (NETWORK.test(code)) out.push({ where, message: '画面のソースから外へはつなげません（fetch・WebSocket・URL など）。読み書きは window.acb.call の操作だけで行います' })
      if (RAW_COLOUR.test(code)) out.push({ where, message: '色を直に書いています。色はトークンの名前（bg-ai-bg・text-muted-foreground など）で書きます' })
      if (ARBITRARY.test(code)) out.push({ where, message: '決まった段に無い値（[13px] など）を書いています。余白・大きさ・色はトークンの段で書きます' })
    })
  }
  return out
}

const tokensCss = () => ['primitives.css', 'theme.css'].map(f => readFileSync(join(REPO, 'shared', 'design-tokens', f), 'utf8')).join('\n')
/** A class that takes a colour (`text-` and `border-` a size too), with its variants, as a word of a string. */
const COLOUR_CLASS = /(?<=^|[\s"'`])(?:[a-z][\w-]*(?:\[[^\]\s]*\])?:)*(?:bg|text|border|ring|fill|stroke|divide|outline|decoration)-[a-z][\w.-]*(?:\/\d+)?(?=$|[\s"'`])/g
/** Attributes that carry a name, never a class (`id="text-search"`). */
const NAME_ATTRIBUTE = /(?<=\s)(?:id|name|key|value|type|role|htmlFor|href|(?:aria|data)-[\w-]+)=(["'])[^"']*\1/g
const TOKEN_USE = /var\(\s*(--[\w-]+)\s*\)/g
const literal = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Names the source uses and nothing defines: a class the build made no rule for, a `var(--…)` no token has. Tailwind
 * drops an unknown class without a word, so the screen only shows no colour there. Asked of the stylesheet just built,
 * so there is no list of names here to keep. A name put together while running (`bg-${tone}`) is not seen.
 */
function undefinedNames(versionDir: string, style: string): UiProblem[] {
  const src = sourceDirOf(versionDir)
  const files = walk(src).filter(f => /\.(tsx?|jsx?)$/.test(f)).map(f => ({ file: f, text: readFileSync(f, 'utf8') }))
  const rules = style.replace(/\\/g, '')
  const tokens = [tokensCss(), style, ...files.map(f => f.text)].join('\n')
  const madeClass = (name: string) => new RegExp(`\\.${literal(name)}(?![\\w-])`).test(rules)
  // Given a value anywhere: `--x: …` in a stylesheet, `'--x': …` or setProperty('--x', …) in the source.
  const givenToken = (name: string) => new RegExp(`(?<![\\w-])${name}['"\`]?\\]?\\s*:|setProperty\\(\\s*['"\`]${name}['"\`]`).test(tokens)
  return files.flatMap(({ file, text }) => text.split('\n').flatMap((line, i): UiProblem[] => {
    if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) return []
    const unknown = new Set([
      ...[...line.replace(NAME_ATTRIBUTE, '').matchAll(COLOUR_CLASS)].map(m => m[0]).filter(n => !madeClass(n)),
      ...[...line.matchAll(TOKEN_USE)].map(m => m[1]).filter(n => !givenToken(n)),
    ])
    return unknown.size === 0 ? [] : [{
      severity: 'warning', where: `${relative(dirname(dirname(src)), file)}:${i + 1}`,
      message: `「${[...unknown].join('」「')}」という名前はありません。書いても、画面では色も大きさも付きません。使える名前は plugin-kit/ui-kit/tailwind.config.cjs と shared/design-tokens/ の theme.css・tailwind-bridge.app.cjs にあります`,
    }]
  }))
}

/** Only what a screen's source may import: React, the kit's parts and blocks, and its own files. */
function importGuard(src: string, refused: UiProblem[]): esbuild.Plugin {
  const inSource = (p: string) => p.startsWith(src + sep)
  const where = (importer: string) => relative(dirname(dirname(src)), importer)
  return {
    name: 'acb-imports',
    setup(b) {
      b.onResolve({ filter: /^@acb\/(ui|blocks)$/ }, a => ({ path: join(UI_KIT, a.path === '@acb/ui' ? 'ui/index.ts' : 'blocks/index.tsx') }))
      b.onResolve({ filter: /.*/ }, a => {
        if (a.kind === 'entry-point' || !inSource(a.importer)) return undefined
        if (a.path.startsWith('.')) {
          // Followed to the real file: a link inside ui-src that points out is outside.
          const to = resolve(dirname(a.importer), a.path)
          const found = ['', '.tsx', '.ts', '/index.tsx', '/index.ts'].map(e => to + e).find(f => existsSync(f) && statSync(f).isFile())
          const real = found ? realpathSync(found) : null
          if (real && inSource(real) && /\.tsx?$/.test(real)) return { path: real }
          refused.push({ where: where(a.importer), message: real
            ? `「${a.path}」は、この版の ui-src の外のファイルか、.ts・.tsx でないファイルです。読めるのは自分の .ts・.tsx とキットの部品だけです`
            : `「${a.path}」が見つかりません` })
          return { path: a.path, external: true }
        }
        // React is always the kit's own copy, wherever the plugin repository keeps others.
        if ((SOURCE_IMPORTS as readonly string[]).includes(a.path) || PART_LIBRARIES.includes(a.path)) return { path: realpathSync(require.resolve(a.path)) }
        refused.push({ where: where(a.importer), message: `「${a.path}」は読めません。読めるのは ${SOURCE_IMPORTS.join('・')}、acb-kit ui add で足す部品のライブラリ（${PART_LIBRARIES.join('・')}）と自分のファイルだけです` })
        return { path: a.path, external: true }
      })
    },
  }
}

async function css(sources: string[]): Promise<string> {
  const postcss = require('postcss') as typeof import('postcss').default
  const tailwind = require('tailwindcss') as (config: object) => import('postcss').AcceptedPlugin
  const bridge = require(join(REPO, 'shared', 'design-tokens', 'tailwind-bridge.app.cjs'))
  const config = require(join(UI_KIT, 'tailwind.config.cjs'))
  const content = [...sources, ...walk(UI_KIT).filter(f => f.endsWith('.tsx') || f.endsWith('.ts'))].map(f => ({ raw: readFileSync(f, 'utf8'), extension: 'tsx' }))
  const result = await postcss([tailwind({ ...config, presets: [bridge], content })]).process('@tailwind base;\n@tailwind components;\n@tailwind utilities;\n', { from: undefined })
  return result.css
}

function libraries(): Record<string, string> {
  const out: Record<string, string> = {}
  const packageOf = (l: string) => l.split('/').slice(0, l.startsWith('@') ? 2 : 1).join('/')
  // Read beside the resolved entry (a package's `exports` may not list its package.json).
  const versionOf = (name: string): string => {
    let at = dirname(require.resolve(name))
    while (!existsSync(join(at, 'package.json')) || (JSON.parse(readFileSync(join(at, 'package.json'), 'utf8')) as { name?: string }).name !== name) {
      if (dirname(at) === at) return ''
      at = dirname(at)
    }
    return (JSON.parse(readFileSync(join(at, 'package.json'), 'utf8')) as { version: string }).version
  }
  for (const name of new Set(['react', 'react-dom', 'tailwindcss', 'esbuild', ...PART_LIBRARIES.map(packageOf)])) out[name] = versionOf(name)
  return out
}

export interface Built { files: Map<string, string>; manifest: UiManifest; problems: UiProblem[]; notices: UiProblem[] }

/** Every entry built in memory; nothing is written. Problems (an import that is refused) leave `files` empty. */
export async function buildUi(versionDir: string): Promise<Built> {
  const at = sourceDirOf(versionDir)
  // esbuild names importers by their real path (a temporary folder may be reached through a link).
  const src = existsSync(at) ? realpathSync(at) : at
  const files = new Map<string, string>()
  const problems = sourceProblems(versionDir)
  const entries = entriesOf(versionDir)
  const empty: Built = { files, manifest: { form: 1, files: {}, from: { parts: '', tokens: '', libraries: {} } }, problems, notices: [] }
  if (entries.length === 0 || problems.length) return empty
  const sources = walk(src).filter(f => /\.(tsx?|jsx?)$/.test(f))
  for (const entry of entries) {
    const refused: UiProblem[] = []
    let out: esbuild.BuildResult
    try {
      out = await esbuild.build({
        entryPoints: [join(src, entry, ENTRY_FILE)], bundle: true, write: false, format: 'iife', minify: true, target: 'es2020',
        jsx: 'automatic', legalComments: 'none', charset: 'utf8', logLevel: 'silent', nodePaths: [join(KIT, 'node_modules')],
        define: { 'process.env.NODE_ENV': '"production"' }, tsconfigRaw: '{}', plugins: [importGuard(src, refused)],
      })
    } catch (err) {
      const errors = (err as esbuild.BuildFailure).errors ?? []
      problems.push(...(errors.length ? errors : [{ text: String(err) }]).map(e => ({
        where: 'location' in e && e.location ? `${relative(dirname(dirname(src)), resolve(e.location.file))}:${e.location.line}` : `ui-src/${basename(src)}/${entry}`,
        message: `組み立てられません: ${e.text}`,
      })))
      continue
    }
    problems.push(...refused)
    files.set(`${entry}.js`, out.outputFiles![0].text)
  }
  if (problems.length) return { ...empty, problems }
  const style = await css(sources)
  for (const entry of entries) files.set(`${entry}.css`, style)
  const kitFiles = walk(UI_KIT).filter(f => !f.includes(`${sep}node_modules${sep}`))
  const manifest: UiManifest = {
    form: 1,
    files: Object.fromEntries([...files].map(([name, text]) => [name, sha(text)])),
    from: {
      parts: sha(kitFiles.map(f => `${relative(UI_KIT, f).split(sep).join('/')}\n${readFileSync(f, 'utf8').replace(/\r\n/g, '\n')}`).join('\n')),
      tokens: sha(['primitives.css', 'theme.css', 'tailwind-bridge.app.cjs'].map(f => readFileSync(join(REPO, 'shared', 'design-tokens', f), 'utf8').replace(/\r\n/g, '\n')).join('\n')),
      libraries: libraries(),
    },
  }
  files.set(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`)
  return { files, manifest, problems, notices: undefinedNames(versionDir, style) }
}

/** The kit's files every built page loads (`page`); `writeUi` places them when the package has none. */
const PAGE_PARTS = ['acb-tokens.css', 'acb-bridge.js']
const page = (entry: string) => `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>${entry}</title>
<link rel="stylesheet" href="./acb-tokens.css">
<link rel="stylesheet" href="./${entry}.css">
<script src="./acb-bridge.js"></script>
</head>
<body>
<div id="app"></div>
<script src="./${entry}.js"></script>
</body>
</html>
`

/**
 * `build-ui`: built in a place of its own beside the source, then each file moved into `ui/` (a build stopped half way
 * leaves whole files, some new and some earlier; the next build or `check` sets it right). It writes only the files
 * its manifest names and never one the writer made, removes those an earlier build wrote and this one does not, and
 * writes a page's HTML only when there is none (that file is the writer's). Two builds of one version at once: the
 * later one is refused.
 */
export async function writeUi(versionDir: string): Promise<{ written: string[]; problems: UiProblem[]; notices?: UiProblem[] }> {
  const ui = join(resolve(versionDir), 'ui')
  const rel = (p: string) => relative(dirname(resolve(versionDir)), p)
  const lock = join(sourceDirOf(versionDir), '.building')
  if (!existsSync(sourceDirOf(versionDir))) return { written: [], problems: [{ where: rel(sourceDirOf(versionDir)), message: '画面のソースのフォルダがありません' }] }
  // The lock says whose build it is; one left by a build that is no longer running is taken over.
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }
  let fd: number
  try { fd = openSync(lock, 'wx') } catch {
    const pid = Number(readFileSync(lock, 'utf8').trim())
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) {
      return { written: [], problems: [{ where: rel(lock), message: 'この版の組み立てが、ほかでも動いています。終わってからもう一度' }] }
    }
    rmSync(lock, { force: true })
    try { fd = openSync(lock, 'wx') } catch { return { written: [], problems: [{ where: rel(lock), message: 'この版の組み立てが、ほかでも動いています。終わってからもう一度' }] } }
  }
  writeFileSync(fd, String(process.pid))
  try {
    const built = await buildUi(versionDir)
    if (built.problems.length || built.files.size === 0) return { written: [], problems: built.problems.length ? built.problems : [{ where: rel(sourceDirOf(versionDir)), message: `組み立てる画面がありません（<画面の名前>/${ENTRY_FILE} を置きます）` }] }
    mkdirSync(ui, { recursive: true })
    let before: UiManifest | null = null
    try { before = existsSync(join(ui, MANIFEST)) ? JSON.parse(readFileSync(join(ui, MANIFEST), 'utf8')) : null } catch { before = null }
    // A file the writer made by hand (an entry named like a hand-written screen) is never written over.
    const owned = new Set(Object.keys(before?.files ?? {}).concat(MANIFEST))
    const taken = [...built.files.keys()].filter(name => existsSync(join(ui, name)) && !owned.has(name))
    if (taken.length) return { written: [], problems: taken.map(name => ({ where: rel(join(ui, name)), message: `ui/${name} は手で書いた物なので、組み立てでは書き換えません。画面のソースのフォルダの名前を変えてください` })) }
    // Written beside the source (outside the package), then each file moved into ui/: a build stopped half way leaves
    // nothing in the package but files that are whole.
    const temp = mkdtempSync(join(sourceDirOf(versionDir), '.acb-ui-'))
    try {
      for (const [name, text] of built.files) writeFileSync(join(temp, name), text)
      // First a manifest that owns both the earlier build's files and this one's: stopped at any point after, the next
      // build still knows every file a build made (and never takes one for the writer's).
      const both: UiManifest = { ...built.manifest, files: { ...(before?.files ?? {}), ...built.manifest.files } }
      writeFileSync(join(temp, `${MANIFEST}.both`), `${JSON.stringify(both, null, 2)}\n`)
      renameSync(join(temp, `${MANIFEST}.both`), join(ui, MANIFEST))
      for (const name of built.files.keys()) if (name !== MANIFEST) renameSync(join(temp, name), join(ui, name))
      // Only a name the build itself could have written (an entry's .js or .css), whatever an edited manifest says.
      for (const name of Object.keys(before?.files ?? {})) if (!built.files.has(name) && BUILT_NAME.test(name)) rmSync(join(ui, name), { force: true })
      renameSync(join(temp, MANIFEST), join(ui, MANIFEST))
    } finally { rmSync(temp, { recursive: true, force: true }) }
    const written = [...built.files.keys()]
    for (const entry of entriesOf(versionDir)) {
      if (!existsSync(join(ui, `${entry}.html`))) { writeFileSync(join(ui, `${entry}.html`), page(entry)); written.push(`${entry}.html`) }
    }
    // The page loads the kit's bridge and tokens: a package made without `create` has none, and the screen would stay blank.
    if (PAGE_PARTS.some(name => !existsSync(join(ui, name)))) {
      // `rest`: a part the writer changed stays as it is; the missing ones are added around it.
      const parts = syncParts(resolve(versionDir), { rest: true })
      if (parts.problems.length) return { written, problems: parts.problems.map(message => ({ where: rel(ui), message })) }
      written.push(...parts.written.map(f => f.replace(/^ui\//, '')))
    }
    return { written, problems: [], notices: built.notices }
  } finally {
    closeSync(fd)
    rmSync(lock, { force: true })
  }
}

/** For `check`: what the source says, and whether `ui/` is what the source builds into now. */
export async function uiBuildFindings(versionDir: string): Promise<UiProblem[]> {
  if (entriesOf(versionDir).length === 0) {
    // Built screens whose source is gone (deleted, or not in this checkout) cannot be checked: said, not passed.
    return existsSync(join(resolve(versionDir), 'ui', MANIFEST))
      ? [{ where: `${basename(resolve(versionDir))}/ui/${MANIFEST}`, message: `組み立てた画面がありますが、画面のソース（ui-src/${basename(resolve(versionDir))}/）がありません。ソースを戻すか、組み立てた画面をやめるなら ui/${MANIFEST} と組み立てた物を消してください` }]
      : []
  }
  const built = await buildUi(versionDir)
  if (built.problems.length) return built.problems
  const ui = join(resolve(versionDir), 'ui')
  const where = `${basename(resolve(versionDir))}/ui`
  const stale = [...built.files.keys()].filter(name => !existsSync(join(ui, name)) || readFileSync(join(ui, name), 'utf8') !== built.files.get(name))
  return [...built.notices, ...(stale.length
    ? [{ where, message: `${stale.join('・')} が、画面のソース（ui-src）から組み立てた物と違います。手で直さず、acb-kit build-ui で組み立て直してください` }]
    : [])]
}

/**
 * `acb-kit ui add <version> <part…>`: copy the kit's part (and the parts it uses) into the version's source, as shadcn does:
 * from then on the copy is the writer's, so one already there is never written over.
 */
export function addParts(versionDir: string, names: string[]): { written: string[]; problems: UiProblem[] } {
  const unknown = names.filter(n => !Object.prototype.hasOwnProperty.call(CATALOG, n))
  if (unknown.length || names.length === 0) {
    return { written: [], problems: [{ where: 'ui add', message: `${unknown.length ? `「${unknown.join('」「')}」という部品はキットにありません。` : ''}足せるのは ${Object.keys(CATALOG).join(' / ')} です。無い部品は、ui-src の自分の .tsx に @acb/ui とトークンで作ります` }] }
  }
  const wanted = new Set<string>()
  const take = (n: string) => { if (wanted.has(n)) return; wanted.add(n); for (const p of CATALOG[n].parts) take(p) }
  names.forEach(take)
  const to = join(sourceDirOf(versionDir), PARTS_FOLDER)
  mkdirSync(to, { recursive: true })
  const written: string[] = []
  for (const n of wanted) {
    const target = join(to, `${n}.tsx`)
    if (existsSync(target)) continue
    writeFileSync(target, readFileSync(join(UI_KIT, 'catalog', `${n}.tsx`), 'utf8'))
    written.push(relative(dirname(dirname(sourceDirOf(versionDir))), target).split(sep).join('/'))
  }
  return { written, problems: [] }
}
