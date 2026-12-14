/**
 * Moves everything the server keeps sealed under the key-encryption key (KEK) to a new KEK:
 * the broker's API keys, webhook signing secrets, the Google client secret, members' refresh
 * tokens (Google, Slack) and the Slack app's secrets (`vault.rewrapAll`). Only the wrapped data
 * keys change; no value is decrypted into the open, nothing is registered again.
 *
 *   node --import tsx src/cli/rotate-broker-kek.ts <previous KEK file> <new KEK file>
 *
 * With the api STOPPED (a running server holds the previous KEK only and could not open what this
 * re-wraps). Procedure: .claude/rules/key-broker.md "Rotating the KEK", docs/self-hosting/README*.md.
 * Both files are checked like the server's (owner-only, outside DATA_DIR, 32 bytes). Prints counts
 * and the KEKs' one-way ids, never a key. Exit 1 when anything could not be re-wrapped: then keep
 * the previous KEK (the server must not start on the new one), find out why, run it again — a second
 * run re-wraps only what is still under the previous KEK.
 */
import { DATA_DIR } from '../lib/config'
import { loadKekFile } from '../adapters/kek-file'
import { kekFingerprint, localSecretCipher } from '../adapters/local-secret-cipher'

async function main(argv: string[]): Promise<number> {
  if (argv.length !== 2 || argv.some(a => a.startsWith('-'))) {
    console.error('Usage: rotate-broker-kek.ts <previous KEK file> <new KEK file>')
    return 2
  }
  const previous = loadKekFile(argv[0], DATA_DIR)
  if (!previous.ok) { console.error(`The previous KEK cannot be used: ${previous.detail.replace(/BROKER_KEK_FILE/g, 'the file')}.`); return 1 }
  const next = loadKekFile(argv[1], DATA_DIR)
  if (!next.ok) { previous.kek.fill(0); console.error(`The new KEK cannot be used: ${next.detail.replace(/BROKER_KEK_FILE/g, 'the file')}.`); return 1 }
  const from = `local:${kekFingerprint(previous.kek)}`
  const to = `local:${kekFingerprint(next.kek)}`
  if (from === to) { previous.kek.fill(0); next.kek.fill(0); console.error('Refusing: both files hold the same KEK.'); return 1 }
  const { db } = await import('../db')
  const { brokerVaultOver } = await import('../composition/broker-vault')
  const vault = brokerVaultOver(db, { enabled: true, cipher: localSecretCipher(next.kek, [previous.kek]) })
  previous.kek.fill(0)
  next.kek.fill(0)
  const { rewrapped, current, failed } = await vault.rewrapAll()
  console.log(`Re-wrapped ${rewrapped} secret(s) from ${from} to ${to}; ${current} already under ${to}; ${failed} failed.`)
  if (failed > 0) {
    console.error(`Do NOT start the server on the new KEK: ${failed} secret(s) are not under it (sealed under a third KEK, or damaged). Keep ${from}, find out why, run this again.`)
    return 1
  }
  console.log(`Next: point BROKER_KEK_HOST_FILE at the new file, start the api (the log says "Key broker: on (key-encryption key ${to})"), keep the previous file's copy until you have checked it.`)
  return 0
}

main(process.argv.slice(2)).then(code => { process.exitCode = code }, () => {
  console.error('The re-wrap stopped with an error (nothing printed of any key). Keep the previous KEK and run it again.')
  process.exitCode = 1
})
