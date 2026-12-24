/**
 * Loads the key broker's key-encryption key (KEK) from the file named by
 * BROKER_KEK_FILE, once, at startup. Refuses (broker off, reason logged — never
 * the value) when the file is missing, unreadable, not 32 bytes of base64,
 * readable by group/others, or inside DATA_DIR (a database backup would then
 * carry the key next to what it protects).
 *
 * An empty file or a character device (compose mounts /dev/null when no KEK
 * is configured) means "not configured", like an unset variable.
 *
 * `readSecretFile` holds those checks, shared with the KMS credentials file
 * (adapters/kms-key-wrapper.ts).
 */
import { closeSync, fstatSync, openSync, readSync } from 'fs'
import { relative, resolve, isAbsolute } from 'path'
import type { BrokerStatusReason } from '../ports/key-broker'

export type KekLoad = { ok: true; kek: Buffer } | { ok: false; reason: BrokerStatusReason; detail: string }

const MAX_FILE_BYTES = 4096

function inside(dir: string, path: string): boolean {
  const rel = relative(resolve(dir), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Decode the file's text: base64 (standard or url-safe) of exactly 32 bytes, surrounding whitespace ignored. */
export function decodeKek(text: string): Buffer | null {
  const value = text.trim()
  if (!/^[A-Za-z0-9+/_-]{43}=?$/.test(value)) return null
  const key = Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
  return key.length === 32 ? key : null
}

type SecretFile = { ok: true; text: string } | Extract<KekLoad, { ok: false }>

/** The text of an owner-only file outside DATA_DIR, named `setting` in the refusals; never its contents. */
export function readSecretFile(setting: string, path: string | null, dataDir: string): SecretFile {
  if (!path) return { ok: false, reason: 'not-configured', detail: `${setting} is not set` }
  if (inside(dataDir, path)) {
    return { ok: false, reason: 'kek-insecure', detail: `${setting} is inside DATA_DIR; database backups would contain it. Move it outside DATA_DIR` }
  }
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'error'
    // The container runs as an unprivileged uid (docker-compose.yml `user:`), so a
    // root-owned 0600 file is unreadable: say who must own it.
    const owner = code === 'EACCES' && process.getuid ? `; it must be owned by the server's user (uid ${process.getuid()}, ACB_UID), mode 600` : ''
    return { ok: false, reason: 'kek-unreadable', detail: `${setting} cannot be opened (${code})${owner}` }
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) {
      if (st.isCharacterDevice()) return { ok: false, reason: 'not-configured', detail: `${setting} is an empty mount (nothing configured)` }
      return { ok: false, reason: 'kek-invalid', detail: `${setting} is not a regular file` }
    }
    if (st.size === 0) return { ok: false, reason: 'not-configured', detail: `${setting} is empty (nothing configured)` }
    if ((st.mode & 0o077) !== 0) {
      return { ok: false, reason: 'kek-insecure', detail: `${setting} is readable by group or others (mode ${(st.mode & 0o777).toString(8)}); run chmod 600 on it` }
    }
    if (st.size > MAX_FILE_BYTES) return { ok: false, reason: 'kek-invalid', detail: `${setting} is not a key file (too large)` }
    const buf = Buffer.alloc(st.size)
    readSync(fd, buf, 0, st.size, 0)
    const text = buf.toString('utf8')
    buf.fill(0)
    return { ok: true, text }
  } finally {
    closeSync(fd)
  }
}

export function loadKekFile(path: string | null, dataDir: string): KekLoad {
  const file = readSecretFile('BROKER_KEK_FILE', path, dataDir)
  if (!file.ok) return file
  const kek = decodeKek(file.text)
  if (!kek) return { ok: false, reason: 'kek-invalid', detail: 'BROKER_KEK_FILE must hold 32 random bytes as base64 (see src/cli/generate-broker-kek.ts)' }
  return { ok: true, kek }
}
