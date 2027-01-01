import { vi } from 'vitest'

/**
 * Reads as of `nowMs`, for a test whose rows are written on its own fixed clock while the reader asks the real one: the
 * bell drops notices by their age, so on the real clock they would one day be too old to be listed.
 */
export function readAt<T>(nowMs: number, read: () => T): T {
  vi.useFakeTimers({ toFake: ['Date'], now: nowMs })
  try {
    return read()
  } finally {
    vi.useRealTimers()
  }
}
