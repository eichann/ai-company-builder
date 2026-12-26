/**
 * The self-hosting guides' own commands (「バックアップと復元」 / "Backup & Restore"), run as written on a made-up company: the
 * backup script, a day's changes, then the restore. Only `docker` is a stand-in: it writes down what it was asked, and runs
 * the one command the guide runs in the api container here, on the same `data/`.
 *
 * Guards: nothing lands inside what was there (`repos/repos`), no leftover of the newer database is read, the held files come
 * back, every company's automatic work is stopped before the server starts, and a wrong path stops before anything moves.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { initDatabase } from '../../src/db'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const run = promisify(execFile)
const SERVER = join(__dirname, '..', '..')
const GUIDES = ['README.md', 'README.ja.md'].map(name => join(SERVER, '..', 'docs', 'self-hosting', name))
const TS = '2026-12-01T00:00:00.000Z'

/** The one ```bash block of the guide that holds `words`. */
function block(guide: string, words: string): string {
  const found = [...readFileSync(guide, 'utf8').matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map(m => m[1]).filter(b => b.includes(words))
  expect(found, `${guide}: one block with ${words}`).toHaveLength(1)
  return found[0]
}

let home: string, checkout: string
beforeEach(() => {
  home = makeTempDir('acb-restore-')
  checkout = join(home, 'ai-company-builder')
  mkdirSync(join(home, 'bin'), { recursive: true })
  mkdirSync(join(checkout, 'data', 'repos', 'co-1.git'), { recursive: true })
  writeFileSync(join(checkout, '.env'), 'AUTH_SECRET=made-up\n')
  writeFileSync(join(home, 'bin', 'docker'), `#!/bin/bash
echo "$*" >> "$HOME/docker.log"
if [[ "$*" == *" run --rm --no-deps api "* ]]; then
  while [ "$1" != api ]; do shift; done
  shift
  export DATA_DIR="$PWD/data"
  cd "$SERVER_DIR" && exec "$@"
fi
`)
  chmodSync(join(home, 'bin', 'docker'), 0o755)
})
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

const sh = (script: string) => run('bash', ['-c', script], {
  cwd: home, timeout: 60_000,
  env: { ...process.env, HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}`, SERVER_DIR: SERVER, AUTH_SECRET: 'made-up-secret-of-the-restore-test-000', DATA_DIR: '', REPOS_DIR: '', HOLDING_DIR: '', PLUGINS_DIR: '' },
})
/** The server's data on some day: two companies, one repository file, one held file. */
function dataSays(word: string) {
  const data = join(checkout, 'data')
  const app = new Database(join(data, 'app.sqlite'))
  app.pragma('journal_mode = WAL') // as the server opens it
  initDatabase(app)
  for (const id of ['co-1', 'co-2']) {
    app.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name').run(id, `${id} ${word}`, id, 'u-1', TS, TS)
  }
  const auth = new Database(join(data, 'auth.sqlite'))
  auth.exec(`CREATE TABLE IF NOT EXISTS seen (word TEXT); DELETE FROM seen; INSERT INTO seen VALUES ('${word}')`)
  mkdirSync(join(data, 'holding', 'co-1'), { recursive: true })
  writeFileSync(join(data, 'repos', 'co-1.git', 'HEAD'), word)
  writeFileSync(join(data, 'holding', 'co-1', 'held'), word)
  return { app, auth }
}
const close = (dbs: ReturnType<typeof dataSays>) => { dbs.app.close(); dbs.auth.close() }

for (const guide of GUIDES) {
  describe(guide.split('/').at(-1)!, () => {
    const backup = () => sh(block(guide, '# backup.sh').replaceAll('/home/deploy', home))
    const restore = (from: string) => sh(block(guide, 'pause-after-restore').replace('/path/to/backup', from))
    const only = (dir: string) => { const all = readdirSync(dir); expect(all).toHaveLength(1); return join(dir, all[0]) }

    it('the backup, restored: everything of that day, nothing nested, and the automatic work stopped before the start', async () => {
      close(dataSays('first day'))
      await backup()
      const from = only(join(home, 'backups'))

      // A later day; the server ended without tidying up, so its write-ahead log is still beside the database.
      const later = dataSays('second day')
      writeFileSync(join(checkout, 'data', 'repos', 'co-1.git', 'new'), 'x')
      expect(existsSync(join(checkout, 'data', 'app.sqlite-wal'))).toBe(true)
      try { await restore(from) } finally { close(later) }

      const data = join(checkout, 'data')
      expect(readFileSync(join(data, 'repos', 'co-1.git', 'HEAD'), 'utf8')).toBe('first day')
      expect(readFileSync(join(data, 'holding', 'co-1', 'held'), 'utf8')).toBe('first day')
      expect([existsSync(join(data, 'repos', 'repos')), existsSync(join(data, 'repos', 'co-1.git', 'new')), existsSync(join(data, '.env'))]).toEqual([false, false, false])
      const app = new Database(join(data, 'app.sqlite')), auth = new Database(join(data, 'auth.sqlite'))
      try {
        expect(app.pragma('integrity_check', { simple: true })).toBe('ok')
        expect(app.prepare('SELECT name FROM companies ORDER BY id').pluck().all()).toEqual(['co-1 first day', 'co-2 first day'])
        expect(auth.prepare('SELECT word FROM seen').pluck().get()).toBe('first day')
        expect(app.prepare('SELECT company_id FROM ai_job_settings WHERE stopped = 1 ORDER BY company_id').pluck().all()).toEqual(['co-1', 'co-2'])
        expect(app.prepare('SELECT company_id FROM agent_stops WHERE released_at IS NULL ORDER BY company_id').pluck().all()).toEqual(['co-1', 'co-2'])
      } finally { app.close(); auth.close() }
      // The later day is still there, under its own name.
      const aside = readdirSync(checkout).filter(n => n.startsWith('data.before-restore-'))
      expect(aside).toHaveLength(1)
      expect(readFileSync(join(checkout, aside[0], 'repos', 'co-1.git', 'HEAD'), 'utf8')).toBe('second day')
      expect(readFileSync(join(home, 'docker.log'), 'utf8').trim().split('\n').map(l => / (down|run|up) /.exec(`${l} `)?.[1])).toEqual(['down', 'run', 'up'])
    }, 90_000)

    it('a wrong backup path: stopped before anything is touched', async () => {
      close(dataSays('first day'))
      await expect(restore(join(home, 'not-there'))).rejects.toThrow()
      expect(existsSync(join(home, 'docker.log'))).toBe(false)
      expect(readFileSync(join(checkout, 'data', 'repos', 'co-1.git', 'HEAD'), 'utf8')).toBe('first day')
    })

    it('a backup that fails halfway says so, and removes no older one', async () => {
      const old = join(home, 'backups', '2026-01-01_030000')
      mkdirSync(old, { recursive: true })
      await run('touch', ['-t', '202601010300', old])
      // No databases to back up.
      rmSync(join(checkout, 'data'), { recursive: true })
      await expect(backup()).rejects.toThrow()
      expect(existsSync(old)).toBe(true)
    })
  })
}
