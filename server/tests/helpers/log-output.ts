/**
 * What reached the shared log while a test ran: every console method and raw writes to stdout / stderr, captured (and
 * kept off the test's own output). For the tests that drive a real failure and check the lines carry no member's text
 * (#1278: mail bodies, titles, approval reasons, folder names and secrets reached the shared server log).
 */
import { vi } from 'vitest'
import type { LogLine } from '../../src/lib/error-log'

export interface LogOutput {
  /** Everything printed since the start (or the last `clear`), one entry per call. */
  readonly lines: string[]
  text(): string
  clear(): void
  stop(): void
}

export function captureLogOutput(): LogOutput {
  const lines: string[] = []
  const spies = [
    ...(['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map(m =>
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })),
    ...([process.stdout, process.stderr] as const).map(stream =>
      vi.spyOn(stream, 'write').mockImplementation(((chunk: unknown) => { lines.push(String(chunk)); return true }) as never)),
  ]
  return {
    lines,
    text: () => lines.join('\n'),
    clear: () => { lines.length = 0 },
    stop: () => { for (const s of spies) s.mockRestore() },
  }
}

/** A `log` dep for a service under test that keeps each line as the logger would print it (`[tag] what key=value …`). */
export function collectLines(into: string[]): LogLine {
  return ((tag: string, what: string, fields: Record<string, unknown> = {}) => {
    into.push([`[${tag}] ${what}`, ...Object.entries(fields).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `${k}=${String(v)}`)].join(' '))
  }) as LogLine
}
