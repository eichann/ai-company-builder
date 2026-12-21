/**
 * The two processes of a test company: the core's real server (`server/src/index.ts`, unchanged, run with tsx like
 * `pnpm dev:server`) and the practice copy of the outside service (the sink: the core's fake HubSpot,
 * `server/tests/fakes/hubspot/serve.ts`). Both are started as separate processes from the core checkout the kit
 * lives in; the kit imports neither (tests/boundary.test.ts).
 *
 * The server is started with `outside-guard.mjs` loaded first: it can reach this machine only. Its outside service
 * is redirected to the sink by the core's own staging switch (`ACB_ALLOW_FAKE_UPSTREAMS`, local PUBLIC_URL only).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lateWords, waitMs } from './start-wait'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const CORE = resolve(KIT, '..')
/** A core checkout's server; its packages must be installed there (the kit never installs any). */
function serverDirOf(core: string): string {
  const dir = join(core, 'server')
  if (!existsSync(join(dir, 'src', 'index.ts'))) throw new Error(`${core} は本体のチェックアウトではありません`)
  if (!existsSync(join(dir, 'node_modules'))) throw new Error(`${core} の部品が入っていません。そこで pnpm install --frozen-lockfile をしてからもう一度`)
  return dir
}
const GUARD = join(KIT, 'src', 'real', 'outside-guard.mjs')

export async function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer()
    s.once('error', fail)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => ok(port))
    })
  })
}

export interface Running {
  child: ChildProcess
  /** Lines the process wrote (stdout and stderr), kept for a failure's report. */
  log: string[]
  stop(): Promise<void>
}

/** The processes running now: killed when this one exits, whatever ended it (a test company never outlives its command). */
const live = new Set<ChildProcess>()
process.on('exit', () => { for (const child of live) child.kill('SIGKILL') })

function run(args: string[], env: NodeJS.ProcessEnv, cwd: string): Running {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  live.add(child)
  const log: string[] = []
  // Whole lines only: a chunk may end inside one (a refusal line must never be read in halves).
  const reader = () => {
    let rest = ''
    return {
      take: (b: Buffer) => {
        const parts = (rest + b.toString('utf8')).split('\n')
        rest = parts.pop() ?? ''
        for (const line of parts) if (line) log.push(line)
      },
      end: () => { if (rest) log.push(rest); rest = '' },
    }
  }
  const out = reader()
  const err = reader()
  child.stdout?.on('data', out.take)
  child.stderr?.on('data', err.take)
  // 'close': the process is gone and its output read to the end.
  const exited = new Promise<void>(r => child.once('close', () => { live.delete(child); out.end(); err.end(); r() }))
  return {
    child,
    log,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) { await exited; return }
      child.kill('SIGTERM')
      const t = setTimeout(() => child.kill('SIGKILL'), 5000)
      await exited
      clearTimeout(t)
    },
  }
}

export async function waitFor(what: string, p: Running, ready: () => Promise<boolean>, ms = waitMs()): Promise<void> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    // Stopped, by itself or by a signal (this PC out of memory): never waited for.
    if (p.child.exitCode !== null || p.child.signalCode !== null) throw new Error(`${what}が止まりました:\n${p.log.slice(-20).join('\n')}`)
    if (await ready().catch(() => false)) return
    await new Promise(r => setTimeout(r, 100))
  }
  await p.stop()
  throw new Error(`${what}が ${ms / 1000} 秒で起動しませんでした。\n${lateWords(ms, p.log)}`)
}

/** Only what the server needs; never the caller's whole environment (a real key or a production setting). */
function baseEnv(): NodeJS.ProcessEnv {
  const keep = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'SystemRoot']
  return Object.fromEntries(keep.filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]))
}

export interface ServerSettings {
  /** The core checkout whose server runs. */
  core: string
  port: number
  dataDir: string
  shelfDir: string
  kekFile: string
  authSecret: string
  /** The practice outside service; null for a plugin in ACB only (no outside address at all). */
  sinkUrl: string | null
  /** The practice Google, only while the sample's meetings are made (meetings.ts). */
  googleUrl: string | null
}

export async function startServer(s: ServerSettings): Promise<Running> {
  const base = `http://127.0.0.1:${s.port}`
  const p = run(['--import', GUARD, '--import', 'tsx', 'src/index.ts'], {
    ...baseEnv(),
    NODE_ENV: 'development',
    PORT: String(s.port),
    PUBLIC_URL: base,
    AUTH_SECRET: s.authSecret,
    DATA_DIR: s.dataDir,
    REPOS_DIR: join(s.dataDir, 'repos'),
    PLUGINS_DIR: s.shelfDir,
    BROKER_KEK_FILE: s.kekFile,
    BROKER_KEY_CHECK: 'off',
    PUSH_MIN_FREE_DISK: '1MB',
    ...(s.sinkUrl || s.googleUrl ? { ACB_ALLOW_FAKE_UPSTREAMS: '1' } : {}),
    ...(s.sinkUrl ? { ACB_FAKE_HUBSPOT_URL: s.sinkUrl } : {}),
    ...(s.googleUrl ? { ACB_FAKE_GOOGLE_URL: s.googleUrl } : {}),
  }, serverDirOf(s.core))
  // Ready when it answers (never by its log's wording, which is the server's to change). The plugin shelf is read
  // after it starts listening: world.ts waits for the shelf through the API (shelfReady).
  await waitFor('テスト会社のサーバー', p, async () => (await fetch(`${base}/api/config`, { signal: AbortSignal.timeout(5000) })).ok)
  return p
}

export const startSink = (core: string, seedFile: string, key: string) =>
  startFake('練習用の受け皿', core, 'tests/fakes/hubspot/serve.ts', { FAKE_HUBSPOT_PORT: '0', FAKE_HUBSPOT_KEY: key, FAKE_HUBSPOT_SEED_FILE: seedFile })

/** The kit's own core's, whichever core the company runs: an older one's cannot start from a file. */
export const startGoogle = (seedFile: string, env: Record<string, string>) =>
  startFake('練習用の Google', CORE, 'tests/fakes/google/serve.ts', { ...env, FAKE_GOOGLE_PORT: '0', FAKE_GOOGLE_SEED_FILE: seedFile })

async function startFake(what: string, core: string, file: string, env: Record<string, string>): Promise<Running & { url: string }> {
  const p = run(['--import', 'tsx', file], { ...baseEnv(), NODE_ENV: 'development', ...env }, serverDirOf(core))
  let url = ''
  await waitFor(what, p, async () => {
    const m = p.log.map(l => /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(l)).find(Boolean)
    if (m) url = m[1]
    return url !== ''
  })
  return Object.assign(p, { url })
}
