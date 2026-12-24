/**
 * Moves everything the server keeps sealed under a key-encryption key (KEK) to the one BROKER_KEK_SOURCE names: from
 * the file to AWS KMS, or back (set it to `file` again). It reads the server's own settings, so run it inside the
 * running api container, once that runs with BOTH configured:
 *
 *   docker compose exec api node --import tsx src/cli/rewrap-broker-secrets.ts --check   # counts only
 *   docker compose exec api node --import tsx src/cli/rewrap-broker-secrets.ts           # moves, then counts
 *
 * The api keeps running: it opens secrets under either KEK and wraps new ones under the current one. Only the
 * wrapped data keys change, one row per write, and only while the row is as it was read; so it can be stopped,
 * repeated, or run twice at once, and a key replaced meanwhile is never overwritten.
 *
 * Prints counts and the KEK's id, never a key. Exit 0 only when every stored secret was opened under the current KEK:
 * until then both KEKs stay configured. A sign-in to a service started in the last 10 minutes is not counted: wait
 * that long after the restart before taking the other KEK out of the settings.
 *
 * What decides that the other KEK can be destroyed is `--check` once more AFTER the api was restarted without it: a
 * request under way during the move may have read a secret before it moved and stored that copy after it was counted
 * (a webhook secret being renewed keeps the one before). After that restart no such request is left. If that check
 * fails, configure the other KEK again and run this.
 * For file to file, use rotate-broker-kek.ts.
 */
// Must be the first import: .env names DATA_DIR for a server run outside Docker.
import '../env'
import { existsSync } from 'fs'
import { APP_DB_PATH } from '../lib/config'
import { brokerCipherFromEnv } from '../composition/broker-cipher'
import { KekUnavailableError } from '../ports/secret-cipher'

async function main(argv: string[]): Promise<number> {
  const checkOnly = argv[0] === '--check'
  if (argv.length > (checkOnly ? 1 : 0)) {
    console.error('Usage: rewrap-broker-secrets.ts [--check]')
    return 2
  }
  const state = brokerCipherFromEnv()
  if (!state.enabled) { console.error(`The key broker is off: ${state.detail}.`); return 1 }
  // Opening the database module would create an empty one: refuse instead (a wrong DATA_DIR would report success).
  if (!existsSync(APP_DB_PATH)) { console.error(`No database at ${APP_DB_PATH}: is DATA_DIR the server's?`); return 1 }
  const { db } = await import('../db')
  const { brokerVaultOver } = await import('../composition/broker-vault')
  const vault = brokerVaultOver(db, state)
  const kek = state.cipher.kekId

  await vault.probe()
  if (!checkOnly) {
    const { rewrapped, current, failed } = await vault.rewrapAll()
    console.log(`Re-wrapped ${rewrapped} secret(s) to ${kek}; ${current} already under it; ${failed} failed.`)
  }
  const { current, other, unopened } = await vault.checkAll()
  console.log(`Opened under ${kek}: ${current}. Still under the other key-encryption key: ${other}. Not opened: ${unopened}.`)
  if (other > 0 || unopened > 0) {
    console.error('Keep both key-encryption keys configured. Run this again without --check to move the rest; a secret that never opens is sealed under a key-encryption key that is not configured, or damaged.')
    return 1
  }
  console.log(`Every stored secret is under ${kek}.`)
  console.log('Before destroying the other key-encryption key: restart the api without it, and run this with --check once more.')
  return 0
}

main(process.argv.slice(2)).then(code => { process.exitCode = code }, (err: unknown) => {
  console.error(err instanceof KekUnavailableError
    ? `The current key-encryption key cannot be used (${err.code}). Nothing more was moved; every secret is as it was.`
    : 'Stopped with an error (nothing printed of any key). Every secret is under one key-encryption key or the other: keep both configured and run it again.')
  process.exitCode = 1
})
