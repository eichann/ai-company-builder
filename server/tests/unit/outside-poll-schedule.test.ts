/**
 * Which declared polls the server clock runs on a tick (outside-works.md "Reading the events list"): due ones only,
 * never-run first, then the longest waiting — a tick's cap defers a poll, never starves it.
 */
import { describe, expect, it } from 'vitest'
import { pickDuePolls, type DuePoll } from '../../src/services/outside-polls'

const TICK = 5 * 60_000
const at = (ms: number) => new Date(ms).toISOString()

describe('pickDuePolls', () => {
  it('runs only what is due, the never-run and longest waiting first', () => {
    const now = Date.UTC(2026, 11, 3, 12)
    const polls: DuePoll[] = [
      { key: 'a', poll: 'a', lastPolledAt: at(now - 2 * 60_000), everyMinutes: 5 },
      { key: 'b', poll: 'b', lastPolledAt: at(now - 30 * 60_000), everyMinutes: 5 },
      { key: 'c', poll: 'c', lastPolledAt: null, everyMinutes: 60 },
      { key: 'd', poll: 'd', lastPolledAt: at(now - 10 * 60_000), everyMinutes: 5 },
    ]
    expect(pickDuePolls(polls, now, 2).map(p => p.key)).toEqual(['c', 'b'])
    expect(pickDuePolls(polls, now, 10).map(p => p.key)).toEqual(['c', 'b', 'd'])
  })

  it('a poll whose every matches the tick runs at every tick, though its last run was stamped a little after its tick began', () => {
    let now = Date.UTC(2026, 11, 3, 12)
    let last: string | null = null
    let runs = 0
    for (let tick = 0; tick < 6; tick++) {
      if (pickDuePolls([{ key: 'a', poll: 'a', lastPolledAt: last, everyMinutes: 5 }], now, 1).length > 0) { last = at(now + 150); runs++ }
      now += TICK
    }
    expect(runs).toBe(6)
  })

  it('a cap of 2 with two fast polls never starves a third: each runs within a few ticks, every time', () => {
    let now = Date.UTC(2026, 11, 3, 12)
    const last: Record<string, string | null> = { a: null, b: null, c: null }
    const every: Record<string, number> = { a: 1, b: 1, c: 15 }
    const ranAt: Record<string, number[]> = { a: [], b: [], c: [] }
    for (let tick = 0; tick < 40; tick++) {
      const polls = Object.keys(last).map(k => ({ key: k, poll: k, lastPolledAt: last[k], everyMinutes: every[k] }))
      for (const p of pickDuePolls(polls, now, 2)) { last[p.key] = at(now); ranAt[p.key].push(tick) }
      now += TICK
    }
    // The slow one runs about every 15 minutes (every 3 ticks, at most one tick late); the fast ones are not starved either.
    const gaps = (xs: number[]) => xs.slice(1).map((x, i) => x - xs[i])
    expect(Math.max(...gaps(ranAt.c))).toBeLessThanOrEqual(4)
    expect(Math.max(...gaps(ranAt.a))).toBeLessThanOrEqual(2)
    expect(Math.max(...gaps(ranAt.b))).toBeLessThanOrEqual(2)
  })
})
