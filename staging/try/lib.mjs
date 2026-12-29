// The trial's decisions (server/tests/unit/try-kit.test.ts). Nothing here starts a process.
import { spawnSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import path from 'node:path'

const guards = createRequire(import.meta.url)('./guards.cjs')
const { PRACTICE } = createRequire(import.meta.url)('./press.cjs')
export { PRACTICE }
export const { trialRoot, inside, assertRoot, assertNoLinksOut } = guards

/** Beside the staging kit (14001, 14010-), `pnpm dev` (5173) and the hand-made trials. */
export const PORTS = Object.freeze({ server: 14101, admin: 14102, renderer: 14103, hubspot: 14110, google: 14111, slack: 14112, portal: 14113, practice: PRACTICE.port })

/** The address of the trial is the admin console's (it passes /api on), so that a login and a registered site always have one place. */
export const URL_OF_TRIAL = `http://localhost:${PORTS.admin}`

/** Where `pnpm try` keeps things beyond what the staging kit's kitPaths names. */
export const trialPaths = root => ({
  checkout: path.join(root, 'app'),
  tool: path.join(root, 'tool'),
  home: path.join(root, 'home'),
  shelf: path.join(root, 'shelf'),
  data: path.join(root, 'data'),
  electron: path.join(root, 'run', 'electron'),
  practice: path.join(root, 'run', 'practice'),
  tryState: path.join(root, 'try.json'),
})

/**
 * One run at a time: two would switch the data under each other. The lock is a port: taking it is one
 * step, and it is let go when the process ends however it ends (no stale file).
 */
export function takeLock(port = 14109) {
  return new Promise((resolve, reject) => {
    const held = net.createServer()
    held.once('error', () => reject(new Error(`ほかの pnpm try が動いています（lsof -nP -iTCP:${port}）`)))
    held.listen(port, '127.0.0.1', () => { held.unref(); resolve(held) })
  })
}

/** Whether anything answers on this computer's port: `localhost` is either loopback address. */
export async function listening(port) {
  const at = host => new Promise(resolve => {
    const sock = net.connect({ host, port })
    sock.once('connect', () => { sock.destroy(); resolve(true) })
    sock.once('error', () => resolve(false))
    sock.setTimeout(1000, () => { sock.destroy(); resolve(false) })
  })
  return (await Promise.all([at('127.0.0.1'), at('::1')])).some(Boolean)
}

// ------------------------------------------------------------------ the data

/** The shape of the database as the working folder has it now, uncommitted changes included. */
export function shapeOf(source) {
  const hash = createHash('sha256')
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = path.join(dir, e.name)
      if (e.isDirectory()) walk(at)
      else hash.update(`${path.relative(source, at)}\0`).update(fs.readFileSync(at)).update('\0')
    }
  }
  walk(path.join(source, 'server', 'src', 'db'))
  return hash.digest('hex').slice(0, 12)
}

/**
 * One data folder per shape of the database. A new shape starts from a copy of what was used last, so
 * logins and registered sites come along and the server migrates the copy; going back to an earlier shape
 * finds its own data again. Nothing is deleted here (only 「最初に戻す」 does).
 */
export function dataFor(data, shape, last) {
  const dir = path.join(data, shape)
  const seedState = path.join(data, `${shape}.seed.json`)
  if (fs.existsSync(dir)) return { dir, seedState, from: 'same' }
  fs.mkdirSync(data, { recursive: true })
  if (last && fs.existsSync(path.join(data, last))) {
    // Copied beside, then renamed: a copy cut short is never taken for the data.
    const part = `${dir}.part`
    fs.rmSync(part, { recursive: true, force: true })
    fs.cpSync(path.join(data, last), part, { recursive: true })
    const lastSeed = path.join(data, `${last}.seed.json`)
    if (fs.existsSync(lastSeed)) fs.copyFileSync(lastSeed, seedState)
    fs.renameSync(part, dir)
    return { dir, seedState, from: 'copy' }
  }
  fs.rmSync(seedState, { force: true })
  fs.mkdirSync(dir)
  return { dir, seedState, from: 'new' }
}

/** A copy the branch's server cannot open is put aside (kept), for a practice company made again. */
export function setDataAside({ dir, seedState }, stamp) {
  fs.renameSync(dir, `${dir}.kept-${stamp}`)
  if (fs.existsSync(seedState)) fs.renameSync(seedState, `${dir}.kept-${stamp}.seed.json`)
  fs.mkdirSync(dir)
}

// ------------------------------------------------------------------ environments

const BASE_PATH = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']

/** Every process of the trial gets only these: nothing the person's shell exports (keys, server addresses). */
function baseEnv(env, { home, nodeDir, extraPath = [] }) {
  return {
    HOME: home,
    PATH: [...new Set([nodeDir, ...extraPath, ...BASE_PATH])].join(':'),
    TMPDIR: env.TMPDIR ?? '/tmp',
    LANG: 'ja_JP.UTF-8',
  }
}

/** The practice services (staging/fakes.ts). */
export function fakesEnv(env, { root, nodeDir, paths, portal }) {
  return {
    ...baseEnv(env, { home: path.join(root, 'home'), nodeDir }),
    NODE_ENV: 'development',
    FAKE_HUBSPOT_PORT: String(PORTS.hubspot),
    FAKE_GOOGLE_PORT: String(PORTS.google),
    FAKE_SLACK_PORT: String(PORTS.slack),
    FAKE_PORTAL_PORT: String(PORTS.portal),
    FAKE_HUBSPOT_KEY_FILE: paths.fakeHubspotKey,
    FAKE_PORTAL_KEY_FILE: paths.fakePortalKey,
    FAKE_PORTAL_BASE_PATH: portal.basePath,
    FAKE_PORTAL_ALIASES: portal.aliases.join(','),
    ACB_PUBLIC_URL: URL_OF_TRIAL,
  }
}

/** The branch's server, from source: its data inside the trial, the practice company's services as copies. */
export function serverEnv(env, { root, nodeDir, dataDir, paths, portal, authSecret }) {
  const at = port => `http://127.0.0.1:${port}`
  return {
    ...baseEnv(env, { home: path.join(root, 'home'), nodeDir }),
    NODE_ENV: 'development',
    PORT: String(PORTS.server),
    PUBLIC_URL: URL_OF_TRIAL,
    AUTH_SECRET: authSecret,
    DATA_DIR: dataDir,
    REPOS_DIR: path.join(dataDir, 'repos'),
    PLUGINS_DIR: path.join(root, 'shelf'),
    BROKER_KEK_FILE: paths.kek,
    BROKER_KEY_CHECK: 'off',
    PUSH_MIN_FREE_DISK: '1GB',
    COMPANY_CREATION_POLICY: 'operator',
    ACB_ALLOW_FAKE_UPSTREAMS: '1',
    ACB_FAKE_HUBSPOT_URL: at(PORTS.hubspot),
    ACB_FAKE_GOOGLE_URL: at(PORTS.google),
    ACB_FAKE_SLACK_URL: at(PORTS.slack),
    ACB_FAKE_PORTAL_URL: at(PORTS.portal),
    ACB_FAKE_PORTAL_HOST: portal.host,
    ACB_FAKE_PORTAL_SERVICE: portal.service,
  }
}

export function adminEnv(env, { root, nodeDir }) {
  return {
    ...baseEnv(env, { home: path.join(root, 'home'), nodeDir }),
    API_PROXY_URL: `http://127.0.0.1:${PORTS.server}`,
    NEXT_TELEMETRY_DISABLED: '1',
  }
}

/**
 * The app's development run (Vite starts Electron and hands it this environment). HOME stays the
 * person's, as for the installed app: the AI signs in with their own Claude login and git reads their
 * settings. The preload moves the app's own notion of home and documents into the trial.
 */
export function appEnv(env, { root, home, nodeDir, branch, electronDir, version }) {
  return {
    ...baseEnv(env, { home, nodeDir, extraPath: [path.join(home, '.local', 'bin')] }),
    USER: env.USER ?? '',
    LOGNAME: env.LOGNAME ?? env.USER ?? '',
    SHELL: env.SHELL ?? '/bin/zsh',
    // The `electron` package starts what is here instead of its own binary (electronStandIn).
    ELECTRON_OVERRIDE_DIST_PATH: electronDir,
    ACB_TRY_ROOT: root,
    ACB_TRY_BRANCH: branch,
    ACB_TRY_VERSION: version,
  }
}

// ------------------------------------------------------------------ the practice site

/**
 * The practice site's own certificate, made once in the trial's folder. `spki` is what the trial app is
 * told to accept: this key and no other.
 */
export function practiceCert(dir, openssl = '/usr/bin/openssl') {
  const keyFile = path.join(dir, 'key.pem')
  const certFile = path.join(dir, 'cert.pem')
  const fresh = () => {
    try { return new X509Certificate(fs.readFileSync(certFile)).validToDate.getTime() > Date.now() + 86_400_000 && fs.existsSync(keyFile) } catch { return false }
  }
  if (!fresh()) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const config = path.join(dir, 'req.cnf')
    fs.writeFileSync(config, ['[req]', 'distinguished_name=dn', 'x509_extensions=ext', 'prompt=no', '[dn]', `CN=${PRACTICE.host}`, '[ext]', `subjectAltName=DNS:${PRACTICE.host}`, 'basicConstraints=CA:FALSE', 'extendedKeyUsage=serverAuth', ''].join('\n'))
    const made = spawnSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '365', '-config', config, '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' })
    if (made.status !== 0) throw new Error('練習用のサイトの証明書を作れませんでした')
  }
  const key = new X509Certificate(fs.readFileSync(certFile)).publicKey.export({ type: 'spki', format: 'der' })
  return { keyFile, certFile, spki: createHash('sha256').update(key).digest('base64') }
}

/** Chromium's own switches for the trial app: the practice name leads to this computer, its key is accepted. */
const practiceArgs = spki => [`--host-resolver-rules=MAP ${PRACTICE.host} 127.0.0.1:${PRACTICE.port}`, `--ignore-certificate-errors-spki-list=${spki}`]

// ------------------------------------------------------------------ the Electron stand-in

const quoted = s => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * What the development run starts as "Electron": the real one with the preload, the trial's data folder
 * and a mock keychain, and without `--no-sandbox` (the Vite plugin adds it; the installed app runs its
 * pages sandboxed). `exec` keeps the process the plugin restarts and stops.
 *
 * A restart after a change does not wait for the old app to end, and a new one that finds the data folder
 * still held quits at once, taking the development run with it: so it waits, then ends a holder that stays.
 */
export function electronStandIn({ root, electronDir, real, spki }) {
  const file = path.join(electronDir, 'Electron.app', 'Contents', 'MacOS', 'Electron')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, [
    '#!/bin/zsh',
    `lock=${quoted(path.join(root, 'userdata', 'SingletonLock'))}`,
    `data=${quoted(`--user-data-dir=${path.join(root, 'userdata')}`)}`,
    '# The pid holding the data folder, only while it is this trial\'s app.',
    'holder() { local at=$(readlink $lock 2>/dev/null); local pid=${at##*-}; [[ -n $pid && $(ps -p $pid -o command= 2>/dev/null) == *"$data"* ]] && print $pid }',
    'for i in {1..30}; do [[ -z $(holder) ]] && break; sleep 0.1; done',
    'old=$(holder); [[ -n $old ]] && kill -9 $old',
    'args=()',
    'for a in "$@"; do [[ $a == --no-sandbox ]] || args+=("$a"); done',
    `exec ${quoted(real)} -r ${quoted(path.join(root, 'tool', 'staging', 'try', 'app-preload.cjs'))} "\${args[@]}" "$data" --use-mock-keychain${spki ? practiceArgs(spki).map(a => ` ${quoted(a)}`).join('') : ''}`,
    '',
  ].join('\n'), { mode: 0o755 })
  fs.chmodSync(file, 0o755)
  return file
}

/** The trial's own checkout takes none of the person's git hooks or settings. */
export const isolatedGitEnv = env => ({ ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TEMPLATE_DIR: '', GIT_TERMINAL_PROMPT: '0' })

/** A recorded process group is signalled only while it is still the one that was started here. */
export function isOurs(record, { root, leader, members }) {
  if (leader) return leader.started === record.started
  return members.some(m => m.command.includes(root) || (record.cwd && (m.cwd ?? '').startsWith(record.cwd)))
}

const TOOL_FILES = ['staging/try/try.mjs', 'staging/try/lib.mjs', 'staging/try/guards.cjs', 'staging/try/control.cjs', 'staging/try/app-preload.cjs', 'staging/try/server-preload.mjs', 'staging/try/press.cjs', 'staging/try/practice.mjs', 'staging/try/register.mjs', 'staging/lib/kit.mjs']

/** Keep the tool in the trial's own folder, so the launchers outlive the worktree that made them. */
export function copyTool(repo, tool) {
  if (path.resolve(repo) === path.resolve(tool)) return
  for (const file of TOOL_FILES) {
    fs.mkdirSync(path.dirname(path.join(tool, file)), { recursive: true })
    fs.copyFileSync(path.join(repo, file), path.join(tool, file))
  }
}

export const LAUNCHERS = Object.freeze({
  '試し場を開く.command': ['open', '--front'],
  '試し場を止める.command': ['stop'],
  '試し場を最初に戻す.command': ['reset'],
  '試し場を全部消す.command': ['delete'],
})

/** Double-clickable files in the trial's folder. They name node by its path: Finder's shell has no nvm. */
export function writeLaunchers(root, node) {
  const tool = path.join(root, 'tool', 'staging', 'try', 'try.mjs')
  fs.rmSync(path.join(root, '本物のサイトも開けて開く.command'), { force: true })
  for (const [name, args] of Object.entries(LAUNCHERS)) {
    const file = path.join(root, name)
    fs.writeFileSync(file, `#!/bin/zsh\n${quoted(node)} ${quoted(tool)} ${args.join(' ')}\necho\nread "?Enter を押すと閉じます"\n`, { mode: 0o755 })
    fs.chmodSync(file, 0o755)
  }
}
