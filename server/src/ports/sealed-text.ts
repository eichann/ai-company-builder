/**
 * A short text only this server can read back unchanged: what a caller holds and hands back as it is — a cursor —
 * without seeing or changing what is inside (adapters/sealed-text.ts: AES-256-GCM under the server's secret).
 * `context` (who it was given to, for what) is bound in, not carried: opened under another context it does not open.
 */
export interface TextSealer {
  seal(plain: string, context: string): string
  /** The text sealed here for this purpose and context, or null (made up, changed, or given to another). */
  open(sealed: string, context: string): string | null
}
