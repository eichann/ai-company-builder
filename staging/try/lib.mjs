// The trial's decisions, without side effects beyond the files named (server/tests/unit/try-kit.test.ts).
// Nothing here starts a process.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import path from 'node:path'

const guards = createRequire(import.meta.url)('./guards.cjs')
export const { trialRoot, inside, assertRoot, assertNoLinksOut } = guards

/** Beside the staging kit (14001, 14010-) and the hand-made trials, so none of them answers for another. */
export const PORTS = Object.freeze({ server: 14101, admin: 14102, hubspot: 14110, google: 14111, slack: 14112, portal: 14113 })

/**
 * One run at a time: two would switch the checkout and the data under each other. The lock is a port:
 * taking it is one step, and it is let go when the process ends however it ends (no stale file).
 */
export function takeLock(port = 14109) {
  return new Promise((resolve, reject) => {
    const held = net.createServer()
    held.once('error', () => reject(new Error(`ほかの pnpm try が動いています（lsof -nP -iTCP:${port}）`)))
    held.listen(port, '127.0.0.1', () => { held.unref(); resolve(held) })
  })
}

export const MIN_FREE_BYTES = 5 * 1024 ** 3

/** The address of the trial: the server's, or the admin console's when it runs (it passes /api on). */
export const publicUrlOf = ({ admin }) => `http://localhost:${admin ? PORTS.admin : PORTS.server}`

/** Where `pnpm try` keeps things beyond what the staging kit's kitPaths names. */
export const trialPaths = root => ({
  app: path.join(root, 'app'),
  tool: path.join(root, 'tool'),
  home: path.join(root, 'home'),
  shelf: path.join(root, 'shelf'),
  tryState: path.join(root, 'try.json'),
})

/**
 * For git on the trial's own checkout: none of the person's settings, so none of their hooks or templates
 * runs in the branch's files. (Fetching from origin stays in their repository, with their own sign-in.)
 */
export const isolatedGitEnv = env => ({ ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TEMPLATE_DIR: '', GIT_TERMINAL_PROMPT: '0' })

const BASE_PATH = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']

/** Every process of the trial gets only these: nothing the person's shell exports (keys, server addresses). */
function baseEnv(env, { home, nodeDir, extraPath = [] }) {
  return {
    HOME: home,
    PATH: [...new Set([nodeDir, ...extraPath, ...BASE_PATH])].join(':'),
    TMPDIR: env.TMPDIR ?? '/tmp',
    LANG: 'ja_JP.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
  }
}

/** The practice services (staging/fakes.ts). */
export function fakesEnv(env, { root, nodeDir, url, paths, portal }) {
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
    ACB_PUBLIC_URL: url,
  }
}

/** The branch's server, from source: its data inside the trial, every outside service a practice copy. */
export function serverEnv(env, { root, nodeDir, url, paths, portal, authSecret }) {
  const at = port => `http://127.0.0.1:${port}`
  return {
    ...baseEnv(env, { home: path.join(root, 'home'), nodeDir }),
    NODE_ENV: 'development',
    PORT: String(PORTS.server),
    PUBLIC_URL: url,
    AUTH_SECRET: authSecret,
    DATA_DIR: paths.data,
    REPOS_DIR: path.join(paths.data, 'repos'),
    PLUGINS_DIR: path.join(root, 'shelf'),
    BROKER_KEK_FILE: paths.kek,
    BROKER_KEY_CHECK: 'off',
    PUSH_MIN_FREE_DISK: '2GB',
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
 * The trial app's environment. HOME stays the person's: the AI in the trial signs in with their own
 * Claude login. The preload moves the app's own notion of home and documents into the trial.
 */
export function appEnv(env, { root, home, nodeDir, url, branch, sitesOpen }) {
  const gitConfig = path.join(root, 'home', '.gitconfig')
  return {
    ...baseEnv(env, { home, nodeDir, extraPath: [path.join(home, '.local', 'bin')] }),
    USER: env.USER ?? '',
    LOGNAME: env.LOGNAME ?? env.USER ?? '',
    SHELL: env.SHELL ?? '/bin/zsh',
    GIT_CONFIG_GLOBAL: gitConfig,
    NODE_ENV: 'production',
    API_URL: url,
    ACB_TRY_ROOT: root,
    ACB_TRY_URL: url,
    ACB_TRY_PORTS: Object.values(PORTS).join(','),
    ACB_TRY_BRANCH: branch,
    ...(sitesOpen ? { ACB_TRY_SITES: 'open' } : {}),
  }
}

/** The preload first; its own data folder; never the Mac's real keychain. */
export function appArgs({ root }) {
  return [
    '-r', path.join(root, 'tool', 'staging', 'try', 'app-preload.cjs'),
    '.',
    `--user-data-dir=${path.join(root, 'userdata')}`,
    '--use-mock-keychain',
  ]
}

/**
 * Whether the practice company is made again. Data made under another shape of the database is never
 * reused (unless the person says --keep-data): the fingerprint is of the branch's schema and server
 * package, not of its name, so a fix on top of a trial keeps the login and what was typed.
 */
export function needsFreshData({ recorded, fingerprint, fresh = false, keep = false }) {
  if (fresh || !recorded) return true
  return recorded !== fingerprint && !keep
}

/**
 * Real sites open only for code that is exactly what is merged into main: the checked-out commit is the
 * one recorded and built, nothing in it was changed, and main holds it. Returns why not, or null.
 */
export function whySitesStayClosed({ state, head, dirty, merged }) {
  if (!state?.ready) return '試し場の準備ができていません'
  if (head !== state.commit || state.builtCommit !== state.commit) return '動かしている版と組み立てた版がそろっていません。もう一度 pnpm try してください'
  if (dirty) return '試し場のコードが手で変えられています'
  if (!merged) return 'main に取り込まれる前の版では、本物のサイトは開けません'
  return null
}

/** A recorded process group is signalled only while it is still the one that was started here. */
export function isOurs(record, { root, leader, members }) {
  if (leader) return leader.started === record.started && leader.command.includes(root)
  return members.some(m => m.command.includes(root) || (m.cwd ?? '').startsWith(root + path.sep))
}

const TOOL_FILES = ['staging/try/try.mjs', 'staging/try/lib.mjs', 'staging/try/guards.cjs', 'staging/try/app-preload.cjs', 'staging/try/server-preload.mjs', 'staging/lib/kit.mjs', 'plugin-kit/src/real/outside-guard.mjs']

/** Keep the tool in the trial's own folder, so the launchers outlive the worktree that made them. */
export function copyTool(repo, tool) {
  if (path.resolve(repo) === path.resolve(tool)) return
  for (const file of TOOL_FILES) {
    fs.mkdirSync(path.dirname(path.join(tool, file)), { recursive: true })
    fs.copyFileSync(path.join(repo, file), path.join(tool, file))
  }
}

export const LAUNCHERS = Object.freeze({
  '試し場を開く.command': ['open'],
  '試し場を止める.command': ['stop'],
  '試し場を最初に戻す.command': ['reset'],
  '本物のサイトも開けて開く.command': ['sites', 'open'],
  '試し場を全部消す.command': ['delete'],
})

const quoted = s => `'${s.replace(/'/g, `'\\''`)}'`

/** Double-clickable files in the trial's folder. They name node by its path: Finder's shell has no nvm. */
export function writeLaunchers(root, node) {
  const tool = path.join(root, 'tool', 'staging', 'try', 'try.mjs')
  for (const [name, args] of Object.entries(LAUNCHERS)) {
    const file = path.join(root, name)
    fs.writeFileSync(file, `#!/bin/zsh\n${quoted(node)} ${quoted(tool)} ${args.join(' ')}\necho\nread "?Enter を押すと閉じます"\n`, { mode: 0o755 })
    fs.chmodSync(file, 0o755)
  }
}
