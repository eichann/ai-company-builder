/**
 * A 任せた仕事's conversation records (クラウド実行 付録F 「計算は使い捨て、会話は続く」): the sandbox is made and destroyed for each
 * run, but the CLI's own record of the conversation is kept here, in the member's own runner, so a follow-up carries it on.
 *
 * - **Sealed**: AES-256-GCM with a key derived per runner (HKDF, its own purpose) from the root that seals the logins — ACB
 *   never holds it, and another member's runner has another key. Each 1 MB piece is sealed alone, its additional data naming
 *   the work, the try and the piece's place (`i/n`): a piece moved to another work, try or place does not open.
 * - **Bounded**: at most `rawBytes` of the CLI's files (before packing; a Worker's memory is the bound), `packedBytes` packed, two tries per work (the one ACB
 *   took and the newest), `totalBytes` for the member (the least recently used go first), and `keepMs` since last used.
 * - **Never logged**: the caller logs codes and sizes rounded to 100 KB, never a file, a path or a session id.
 *
 * Pure: WebCrypto, CompressionStream and a key-value store the host gives (the Durable Object's), so Node tests run it as is.
 */
import type { RunnerCli } from '../../shared/types/cloud-runs'
import { fromBase64, fromUtf8, utf8, type Bytes } from './bytes'
import type { WorkMemory, WorkMemoryStore } from './ports'

export const MEMORY_LIMITS = {
  // A Worker has 128 MB: the record is held a few times over while it is packed (Codex measured ~6.5x), so 8 MB raw.
  rawBytes: 8 * 1024 * 1024,
  packedBytes: 4 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024,
  keepMs: 7 * 24 * 60 * 60_000,
  pieceBytes: 1024 * 1024,
  triesPerWork: 2,
}
export type MemoryLimits = typeof MEMORY_LIMITS

/** The host's key-value storage (a Durable Object's `ctx.storage.kv`: synchronous). */
export interface MemoryKv {
  get(key: string): unknown
  put(key: string, value: unknown): void
  delete(key: string): void
}

interface IndexEntry { work: string; attempt: string; turn: number; cli: RunnerCli; savedMs: number; usedMs: number; bytes: number; pieces: number }
interface SealedPiece { iv: Bytes; data: Bytes }

const INDEX = 'memory:index'
const SALT = utf8('acb-runner-l1/work-memory')
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/
/** The paths a record may hold: the CLIs' own folders, plain names, never a step up. */
const RECORD_PATH_RE = /^\.(?:claude|codex)\/[A-Za-z0-9._/-]{1,300}$/
export const isRecordPath = (p: string): boolean => RECORD_PATH_RE.test(p) && !p.split('/').some(s => s === '' || s === '.' || s === '..')

async function keyFor(rootBase64: string, runner: string): Promise<CryptoKey> {
  const raw = fromBase64(rootBase64.trim())
  if (!raw || raw.length < 32) throw new Error('RUNNER_CREDENTIAL_ROOT must be at least 32 bytes of base64')
  const ikm = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: SALT, info: utf8(`runner:${runner}:work-memory`) }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

async function through(bytes: Bytes, stream: CompressionStream | DecompressionStream, cap: number): Promise<Bytes | null> {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > cap) { await reader.cancel().catch(() => undefined); return null }
    parts.push(value)
  }
  const out = new Uint8Array(new ArrayBuffer(size))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

/** The record as stored before sealing: JSON, gzipped. Null: larger than the limits. */
export async function packMemory(m: WorkMemory, limits: MemoryLimits = MEMORY_LIMITS): Promise<Bytes | null> {
  const raw = m.files.reduce((n, f) => n + utf8(f.text).length, 0)
  if (raw > limits.rawBytes) return null
  return through(utf8(JSON.stringify({ v: 1, ...m })), new CompressionStream('gzip'), limits.packedBytes)
}

/** The record back, checked (null: not one — a path outside the CLIs' folders refuses the whole record). */
export async function unpackMemory(packed: Bytes, limits: MemoryLimits = MEMORY_LIMITS): Promise<WorkMemory | null> {
  const json = await through(packed, new DecompressionStream('gzip'), limits.rawBytes * 2)
  if (!json) return null
  try {
    const v = JSON.parse(fromUtf8(json)) as Record<string, unknown>
    const files = v.files
    if (v.v !== 1 || typeof v.attempt !== 'string' || !Number.isInteger(v.turn) || (v.cli !== 'claude' && v.cli !== 'codex') || typeof v.session !== 'string') return null
    if (!Array.isArray(files) || !files.every(f => f && typeof f.path === 'string' && typeof f.text === 'string' && isRecordPath(f.path))) return null
    const read = v.read && typeof v.read === 'object' && !Array.isArray(v.read) ? v.read as Record<string, string> : null
    if (!read || !Object.values(read).every(h => typeof h === 'string')) return null
    return { attempt: v.attempt, turn: v.turn as number, cli: v.cli, session: v.session, files, read }
  } catch {
    return null
  }
}

/** A piece's additional data: its work, its try and its place (the member is the key's: one key per runner). */
const aad = (work: string, attempt: string, i: number, n: number) => utf8(`work-memory:${work}:${attempt}:${i}/${n}`)

/**
 * The member's records in their runner's storage. `nowMs` is read at each call. Codes (for the log only):
 * `MEMORY_MISSING`, `MEMORY_EXPIRED`, `MEMORY_UNREADABLE`, `MEMORY_TOO_LARGE`, `MEMORY_NOT_KEPT`.
 */
/**
 * `alive()`: asked right before anything is written, after the last await — false (the runner was revoked meanwhile) and
 * nothing is kept, so a revoke's forgetting is never undone by a keep that was sealing at the time.
 */
export function createMemoryStore(opts: { kv: MemoryKv; root: string; runner: string; nowMs(): number; limits?: MemoryLimits; alive?: () => boolean }): WorkMemoryStore & {
  /** Drops what expired; answers when the next record expires (null: none kept). */
  sweep(): number | null
  /** Every record of the member (the runner revoked). */
  forgetAll(): void
} {
  const { kv, runner } = opts
  const limits = opts.limits ?? MEMORY_LIMITS
  const index = (): IndexEntry[] => (kv.get(INDEX) as IndexEntry[] | undefined) ?? []
  const pieceKey = (e: Pick<IndexEntry, 'work' | 'attempt'>, i: number) => `memory:${e.work}:${e.attempt}:${i}`
  function drop(entries: IndexEntry[], gone: (e: IndexEntry) => boolean): IndexEntry[] {
    const kept: IndexEntry[] = []
    for (const e of entries) {
      if (!gone(e)) { kept.push(e); continue }
      for (let i = 0; i < e.pieces; i++) kv.delete(pieceKey(e, i))
    }
    kv.put(INDEX, kept)
    return kept
  }
  const expired = (e: IndexEntry, nowMs: number) => e.usedMs + limits.keepMs <= nowMs
  const valid = (work: string, attempt: string) => ID_RE.test(work) && ID_RE.test(attempt)

  return {
    async load(work, attempt) {
      if (!valid(work, attempt)) return { ok: false, code: 'MEMORY_MISSING' }
      const nowMs = opts.nowMs()
      const e = index().find(x => x.work === work && x.attempt === attempt)
      if (!e) return { ok: false, code: 'MEMORY_MISSING' }
      if (expired(e, nowMs)) { drop(index(), x => x.work === work && x.attempt === attempt); return { ok: false, code: 'MEMORY_EXPIRED' } }
      const unreadable = () => { drop(index(), x => x.work === work && x.attempt === attempt); return { ok: false as const, code: 'MEMORY_UNREADABLE' } }
      try {
        const key = await keyFor(opts.root, runner)
        const packed = new Uint8Array(new ArrayBuffer(e.bytes))
        let at = 0
        for (let i = 0; i < e.pieces; i++) {
          const p = kv.get(pieceKey(e, i)) as SealedPiece | undefined
          if (!p) return unreadable()
          const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: p.iv, additionalData: aad(work, attempt, i, e.pieces) }, key, p.data))
          if (at + plain.length > packed.length) return unreadable()
          packed.set(plain, at)
          at += plain.length
        }
        if (at !== packed.length) return unreadable()
        const memory = await unpackMemory(packed, limits)
        // The record must be the one asked for (its own words, sealed with it).
        if (!memory || memory.attempt !== attempt) return unreadable()
        kv.put(INDEX, index().map(x => (x.work === work && x.attempt === attempt ? { ...x, usedMs: nowMs } : x)))
        return { ok: true, memory }
      } catch {
        return unreadable()
      }
    },

    async keep(work, memory) {
      if (!valid(work, memory.attempt) || !memory.files.every(f => isRecordPath(f.path))) return 'MEMORY_NOT_KEPT'
      const packed = await packMemory(memory, limits)
      if (!packed) return 'MEMORY_TOO_LARGE'
      const key = await keyFor(opts.root, runner)
      const n = Math.max(1, Math.ceil(packed.length / limits.pieceBytes))
      const pieces: SealedPiece[] = []
      for (let i = 0; i < n; i++) {
        const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)))
        const part = packed.slice(i * limits.pieceBytes, (i + 1) * limits.pieceBytes)
        pieces.push({ iv, data: new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(work, memory.attempt, i, n) }, key, part)) })
      }
      if (opts.alive && !opts.alive()) return 'MEMORY_NOT_KEPT'
      const nowMs = opts.nowMs()
      // The same try again replaces itself; then the work's oldest tries beyond the limit, then the member's least used.
      let entries = drop(index(), e => (e.work === work && e.attempt === memory.attempt) || expired(e, nowMs))
      pieces.forEach((p, i) => kv.put(pieceKey({ work, attempt: memory.attempt }, i), p))
      const made: IndexEntry = { work, attempt: memory.attempt, turn: memory.turn, cli: memory.cli, savedMs: nowMs, usedMs: nowMs, bytes: packed.length, pieces: n }
      entries = [...entries, made]
      const ofWork = entries.filter(e => e.work === work).sort((a, b) => b.savedMs - a.savedMs)
      const surplus = new Set(ofWork.slice(limits.triesPerWork))
      entries = drop(entries, e => surplus.has(e))
      const byUse = [...entries].filter(e => e !== made).sort((a, b) => a.usedMs - b.usedMs)
      let total = entries.reduce((s, e) => s + e.bytes, 0)
      const evicted = new Set<IndexEntry>()
      for (const e of byUse) {
        if (total <= limits.totalBytes) break
        evicted.add(e)
        total -= e.bytes
      }
      entries = drop(entries, e => evicted.has(e))
      if (total > limits.totalBytes) { drop(entries, e => e === made); return 'MEMORY_TOO_LARGE' }
      return 'KEPT'
    },

    async forgetOthers(work, attempt) {
      drop(index(), e => e.work === work && e.attempt !== attempt)
    },

    sweep() {
      const nowMs = opts.nowMs()
      const kept = drop(index(), e => expired(e, nowMs))
      return kept.length === 0 ? null : Math.min(...kept.map(e => e.usedMs + limits.keepMs))
    },

    forgetAll() {
      drop(index(), () => true)
      kv.delete(INDEX)
    },
  }
}
