/**
 * The limits on what the server receives from a member's sync (owner decision 2026-12-14, audit 2026-12-05 中4;
 * push-check.md "Limits on receiving"). Two refusals, both before anything lands, the repository unchanged:
 *
 * - **too large**: one push's data over the server's limit (`PUSH_MAX_SIZE`, default 20 GB). git itself counts it
 *   (`receive.maxInputSize`, set by git-http on every receive-pack), chunked uploads included, and stops reading
 *   there; the member's git prints git's own sentence, `PUSH_TOO_LARGE_GIT_TEXT`.
 * - **server disk low**: the server's free disk under its floor (`PUSH_MIN_FREE_DISK`, default 10 GB). git-http
 *   answers HTTP `SERVER_DISK_LOW_STATUS` before git runs; the member's git prints the status
 *   (`… returned error: 507`, `RPC failed; HTTP 507`).
 *
 * The server and the app read them here, so both recognise a refusal the same way. Pure: no imports.
 */

/** HTTP 507 Insufficient Storage: git-http's answer to a push while the server's disk is low. */
export const SERVER_DISK_LOW_STATUS = 507

/**
 * git's own words when a push's pack is over `receive.maxInputSize` (index-pack / unpack-objects die with
 * 「pack exceeds maximum allowed size」, the same in every git since 2.11; printed as `remote: fatal: …`). With
 * `fatal: ` in front and matched only at a line's start (`pushRefusalOf`). git-http runs
 * git under `LC_ALL=C`, so the words are never translated.
 */
export const PUSH_TOO_LARGE_GIT_TEXT = 'fatal: pack exceeds maximum allowed size'

const TOO_LARGE_LINE = new RegExp(`(?:^|[\\n\\r\\x02])(?:remote: )?${PUSH_TOO_LARGE_GIT_TEXT}`)

export type PushRefusal = 'push_too_large' | 'server_disk_low'

/** Which limit refused a push, from what git printed (the app) or receive-pack answered (the server); null: neither. */
export function pushRefusalOf(text: string): PushRefusal | null {
  // git's own line: at a line's start, after the member's `remote: ` or the server's side-band byte (\x02) — never
  // the words inside another line (a path another refusal lists).
  if (TOO_LARGE_LINE.test(text)) return 'push_too_large'
  // curl's 「The requested URL returned error: 507」 (the advertisement) and git's 「RPC failed; HTTP 507」 (the upload).
  if (/(?:returned error: |HTTP )507\b/.test(text)) return 'server_disk_low'
  return null
}

/** The body of git-http's 507 (git shows it as `remote: …` on the advertisement): plain words, no Git terms. */
export const SERVER_DISK_LOW_TEXT = 'サーバーの空き容量が足りないため、いまは変更を受け取れません。しばらくしても続くときは、管理者に相談してください。'

/** A limit as people read it: `20 GB`, `500 MB`, `100 KB`, `512 B` (1024-based, one decimal at most). */
export function sizeText(bytes: number): string {
  const units: Array<[number, string]> = [[1024 ** 4, 'TB'], [1024 ** 3, 'GB'], [1024 ** 2, 'MB'], [1024, 'KB']]
  for (const [size, unit] of units) if (bytes >= size) return `${Math.round((bytes / size) * 10) / 10} ${unit}`
  return `${bytes} B`
}
