/** The demo's pieces built from the core's sources (the kit's own checkout): Vite and esbuild, kept by the sources' state. */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { PIECE_FILES, readPieces, type DemoPieces } from './pieces'
import { DemoRefused } from './refused'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..', '..')
const CLIENT = join(REPO, 'client')
/** Where the built host is kept, one folder per source state. */
const HOST_CACHE = join(REPO, 'plugin-kit', '.acb-kit', 'demo-host')
/** What the host is built from: a change in any of these builds it again. */
const HOST_SOURCES = ['client/src', 'client/shared', 'client/electron/features/plugins', 'client/tests/plugin-demo', 'client/tests/ui/fixtures', 'client/package.json', 'client/tailwind.config.js', 'client/postcss.config.js', 'pnpm-lock.yaml', 'shared/core', 'shared/types', 'shared/design-tokens', 'plugin-kit/src']

/** The source state's key: the files as committed, plus what is changed and not yet committed. */
function hostKey(): string {
  const git = (args: string[]) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const h = createHash('sha256')
  h.update(git(['ls-files', '-s', '--', ...HOST_SOURCES]))
  h.update(git(['diff', 'HEAD', '--', ...HOST_SOURCES]))
  // Files not yet committed: by their content (their names alone would keep a stale build).
  for (const f of git(['ls-files', '--others', '--exclude-standard', '--', ...HOST_SOURCES]).split('\n').filter(Boolean)) h.update(f).update(readFileSync(join(REPO, f)))
  return h.digest('hex').slice(0, 16)
}

/** One small script of the site sample as the page carries it: whole, and never closing its own tag. */
const siteScript = (file: string): string => buildSync({
  entryPoints: [join(HERE, 'site', file)], bundle: true, write: false, format: 'iife', target: 'es2022', charset: 'utf8', legalComments: 'none',
}).outputFiles[0].text.replace(/<\/script/gi, '<\\/script')

/** The folder of the pieces of this source state, built (or taken from the cache). */
export function piecesFolder(): string {
  const dir = join(HOST_CACHE, hostKey())
  if (!existsSync(join(dir, PIECE_FILES.siteWindow))) {
    mkdirSync(HOST_CACHE, { recursive: true })
    // Builds of other source states are ~8 MB each: dropped once no export can still be reading them.
    for (const old of readdirSync(HOST_CACHE)) {
      const p = join(HOST_CACHE, old)
      if (p !== dir && Date.now() - statSync(p).mtimeMs > 60 * 60 * 1000) rmSync(p, { recursive: true, force: true })
    }
    // Built beside its place and moved there when whole: two exports at once never read each other's half-written build.
    const making = `${dir}.${process.pid}`
    const r = spawnSync('npx', ['vite', 'build', '-c', 'tests/plugin-demo/vite.config.ts'], { cwd: CLIENT, env: { ...process.env, ACB_DEMO_OUT: making }, encoding: 'utf8' })
    if (r.status !== 0 || !existsSync(join(making, 'demo.js'))) {
      rmSync(making, { recursive: true, force: true })
      throw new DemoRefused([`本体の画面（デモの土台）を組み立てられませんでした。本体の client の準備（pnpm install）を確かめてください。\n${(r.stderr || r.stdout || '').slice(-2000)}`])
    }
    writeFileSync(join(making, PIECE_FILES.siteFrame), siteScript('frame.ts'))
    writeFileSync(join(making, PIECE_FILES.siteWindow), siteScript('window.ts'))
    try { renameSync(making, dir) } catch (e) {
      // Another export finished the same build first: its copy is the same.
      rmSync(making, { recursive: true, force: true })
      if (!existsSync(join(dir, PIECE_FILES.siteWindow))) throw e
    }
  }
  return dir
}

export const demoPieces = (): DemoPieces => readPieces(piecesFolder())
