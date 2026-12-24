// Must be the first import: loads .env before lib/auth checks AUTH_SECRET
import './env'
import { serve } from '@hono/node-server'
import { authDb } from './lib/auth'
import { initDatabase } from './db'
import { configureAllBareRepos } from './routes/git'
import { scheduleAgentEventRetention } from './lib/agent-event-retention'
import { scheduleMailBodyRetention } from './lib/mail-body-retention'
import { scheduleAccessLogRetention } from './lib/plugin-access-log-retention'
import { scheduleServerClock } from './lib/server-clock-schedule'
import { scheduleRunnerRemovals, scheduleWorkHandover } from './lib/work-handover-schedule'
import { startLoadLog } from './lib/load-log'
import { services } from './composition'
import { CLOCK_INTERVAL_MS } from './services/server-clock'
import { minAppVersion, PRACTICE_UPSTREAMS, pushLimits } from './lib/config'
import { app } from './app'
import { logAmount, logCode, logError, logId, logInfo, logWarn, type LogSafe } from './lib/error-log'

// The minimum app version (server.md "The minimum app version"): a value that is not major.minor.patch stops the start
// here, never at the first request.
{
  const minimum = minAppVersion()
  if (minimum) logInfo('startup', 'minimum app version (older apps are asked to update)', { minimum: logId(minimum) })
  else logInfo('startup', 'minimum app version: off')
}

// The limits on receiving a push (push-check.md "Limits on receiving"): a mistyped size stops the start here, never
// leaves pushes unlimited.
{
  const { maxPushBytes, minFreeDiskBytes } = pushLimits()
  logInfo('startup', 'push limits: per push, and refused below this free disk', { perPush: logAmount(maxPushBytes / 1024 ** 2, 'MB', 1), minFreeDisk: logAmount(minFreeDiskBytes / 1024 ** 2, 'MB', 1) })
}

// Initialize database
initDatabase()

// Bring existing company repos up to the current standard configuration
// (force-push protection, HTTP push, latest pre-receive hook)
{
  const { total, failed } = configureAllBareRepos()
  logInfo('startup', 'bare repositories configured', { configured: total - failed, total, failed: failed || null })
}

// The key broker (API keys): on only with a usable key-encryption key.
{
  const broker = services.brokerVault.status()
  // Off: the reason code (not the detail, which names a file path); key-broker.md says what each means.
  // The words "Key broker: on" / "Key broker: off" are what the Docker smoke test and the self-hosting guide look for.
  if (broker.enabled) {
    logInfo('startup', 'Key broker: on (key-encryption key)', { kek: logId(broker.kekId) })
    // A KMS may refuse or not answer: said here, not at the first member's request. The broker stays on (it may come back).
    services.brokerVault.probe().catch((err: unknown) => logError('startup', 'Key broker: the key-encryption key cannot be used now', err))
  } else logWarn('startup', 'Key broker: off', { reason: logCode(broker.reason) })
  // Staging only (lib/config.ts): say loudly where HubSpot / Google go, or why the setting was not used.
  if (PRACTICE_UPSTREAMS.state === 'on') {
    for (const u of PRACTICE_UPSTREAMS.upstreams) {
      logWarn('startup', 'key broker: 練習用のつなぎ先につながっています (practice upstream)', {
        service: logId(u.service), host: logId(u.host), target: logId(u.target.hostname), port: u.target.port, tls: u.target.protocol === 'https:',
      })
    }
  } else if (PRACTICE_UPSTREAMS.state === 'ignored') {
    logWarn('startup', 'key broker: practice upstream setting ignored (ACB_ALLOW_FAKE_UPSTREAMS, ACB_FAKE_* and PUBLIC_URL: lib/config.ts practiceUpstreams)')
  }
}

// The plugin shelf (PLUGINS_DIR): packages that do not pass the rules are not used (the folder `<id>@<version>` only).
const packageIds = (dir: string): { plugin: LogSafe; version: LogSafe | null } => {
  const at = dir.lastIndexOf('@')
  return at > 0 ? { plugin: logId(dir.slice(0, at)), version: logId(dir.slice(at + 1)) } : { plugin: logId(dir), version: null }
}
void services.pluginShelf.load().then(({ loaded, refused }) => {
  if (loaded.length === 0) logInfo('plugin-shelf', 'no packages')
  for (const name of loaded) logInfo('plugin-shelf', 'package loaded', packageIds(name))
  // The folder name only: the rules' sentence quotes the package's own text.
  for (const r of refused) logWarn('plugin-shelf', 'a package is not used (it does not pass the package rules)', packageIds(r.dir))
}, (error: unknown) => logError('plugin-shelf', 'could not be read', error))

// A type's `unique` keys made again (an older server may have run meanwhile): never stops the start.
services.uniqueKeysAtStart()

// Clean up expired sessions on startup (lib/auth.ts's one connection, kept open)

// Ensure Better Auth tables exist (created here so a fresh install boots without
// a manual migration step — mirrors initDatabase() for app.sqlite).
authDb.exec(`
  CREATE TABLE IF NOT EXISTS user (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    emailVerified INTEGER NOT NULL DEFAULT 0,
    image TEXT,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS session (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    expiresAt TEXT NOT NULL,
    ipAddress TEXT,
    userAgent TEXT,
    userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS account (
    id TEXT PRIMARY KEY,
    accountId TEXT NOT NULL,
    providerId TEXT NOT NULL,
    userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    accessToken TEXT,
    refreshToken TEXT,
    idToken TEXT,
    accessTokenExpiresAt TEXT,
    refreshTokenExpiresAt TEXT,
    scope TEXT,
    password TEXT,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS verification (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    value TEXT NOT NULL,
    expiresAt TEXT NOT NULL,
    createdAt TEXT NOT NULL DEFAULT (datetime('now')),
    updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
  );
`)

const deleted = authDb.prepare('DELETE FROM session WHERE expiresAt < ?').run(new Date().toISOString())
if (deleted.changes > 0) {
  logInfo('startup', 'expired sessions cleaned up', { sessions: deleted.changes })
}

// Start server
const port = Number(process.env.PORT) || 3001

logInfo('startup', 'server starting', { port })

const server = serve({
  fetch: app.fetch,
  port,
})

// Git pushes/clones send the whole pack as one long request. Node's default
// requestTimeout (300s) severs uploads that take longer than 5 minutes on
// slow links, so raise the cap to 1 hour.
;(server as import('node:http').Server).requestTimeout = 60 * 60 * 1000

logInfo('startup', 'server is running', { port })

// The AI action log: delete events past each company's retention (shortly
// after start, then daily).
scheduleAgentEventRetention(() => services.agentEvents.prune())
// Outbound mail's bodies, 30 days after sent / discarded (outbound-mail.md): one run per server, per company handle.
scheduleMailBodyRetention(() => services.outboundMail.cleanupBodies())
// The access log of a connector's reads, a year after each read (plugins.md "Contract 3"): one run per server, per company handle.
scheduleAccessLogRetention(() => services.pluginCalls.cleanupAccessLog())
// Companies without the shared folder never push: their core record types follow this build now.
void services.indexCompaniesWithoutFolder()
// The server clock (notifications.md "The server clock"): one per server process; it never runs the AI.
scheduleServerClock(() => services.serverClock.runOnce(), { intervalMs: CLOCK_INTERVAL_MS })
// 任せた仕事's hand-over (services/works): a lapsed PC hold waits again; the cloud is offered what it may take (never run here).
scheduleWorkHandover(() => services.worksSweep())
// The runner records of members who left: asked for again until the runner confirms.
scheduleRunnerRemovals(() => services.cloudRunnerConnection.removeLeft())
// One `[load]` line a minute: event-loop delay, CPU, requests, memory, db / git / ext time
// (lib/load-log.ts, server.md "Request log"). Its timer is unref'd.
startLoadLog()
