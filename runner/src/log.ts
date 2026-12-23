/**
 * The runner's log lines: a fixed event and fields that are ids, codes or numbers. Anything else in a field (a body,
 * a token, an answer, a URL) is written as `(withheld)`, so a slip in a caller cannot put a login or a minute's text
 * into Cloudflare's logs. Never a value longer than an id.
 */
import type { RunnerLog } from './ports'

const EVENT_RE = /^[a-z][a-z0-9.-]{0,59}$/
const SAFE_RE = /^[A-Za-z0-9_.:-]{1,64}$/
/** Values that look like a login even when they fit an id's shape. */
const LOOKS_SECRET_RE = /^(?:sk-|acbrt1|eyJ|ghp_|gho_|xox)/

export function safeField(value: string | number | null | undefined): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  return SAFE_RE.test(value) && !LOOKS_SECRET_RE.test(value) ? value : '(withheld)'
}

export function createRunnerLog(sink: (line: string) => void): RunnerLog {
  return {
    line(event, fields = {}) {
      const safe: Record<string, string | number | null> = {}
      for (const [k, v] of Object.entries(fields)) if (/^[a-zA-Z]{1,30}$/.test(k)) safe[k] = safeField(v)
      sink(JSON.stringify({ event: EVENT_RE.test(event) ? event : 'runner.unknown-event', ...safe }))
    },
  }
}
