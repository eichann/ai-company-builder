/**
 * The operator runs' budgets and a write run's frames times agree (shared/core/browser-run-budget.ts; agent-browser.md
 * "Room for a Skill run"). Guards: only an open, approved company Skill's write run gets the larger budget (the one rule);
 * the server's lock outlives the app's operating by enough for the last write and the finish; a Skill run's preview, card
 * and work fit in its frames run's life; the log keeps every step a budget allows.
 */
import { describe, expect, it } from 'vitest'
import { BROWSER_FRAME_RUN_TIMES, BROWSER_RUN_BUDGETS, BROWSER_RUN_MIN_OPERATE_MS, BROWSER_RUN_STALE_LOOKS, browserFrameApproveMs, browserRunBudget, browserRunBudgetFor, browserRunStalled, browserRunWindow } from '../../../shared/core/browser-run-budget'
import { BROWSER_RUN_LIMITS } from '../../../shared/core/browser-run-log'
import { BROWSER_FRAME_TIMES } from '../../src/services/browser-frames'

/** What the app may still do after it stops operating: a write on its way (≤ 45 s), the window given back, the finish. */
const AFTER_OPERATING_MS = 60_000

describe('which budget a run gets', () => {
  it('only a write task\'s run naming an open company Skill\'s frames run gets `skill`; the same frames run still waiting gets `skill_preview`', () => {
    expect(browserRunBudgetFor({ write: true, frameRun: { source: 'skill', state: 'open' } })).toBe('skill')
    expect(browserRunBudgetFor({ write: true, frameRun: { source: 'skill', state: 'waiting' } })).toBe('skill_preview')
    expect(browserRunBudgetFor({ write: true, frameRun: { source: 'skill', state: 'locked' } })).toBe('standard')
    expect(browserRunBudgetFor({ write: true, frameRun: { source: 'skill', state: 'ended' } })).toBe('standard')
    expect(browserRunBudgetFor({ write: true, frameRun: { source: 'adhoc', state: 'open' } })).toBe('standard')
    expect(browserRunBudgetFor({ write: true, frameRun: { source: 'adhoc', state: 'waiting' } })).toBe('standard')
    // A draft's 送らない試し (an ad-hoc run under test from the author's draft): the work of a Skill run, so the Skill's budget.
    expect(browserRunBudgetFor({ write: true, frameRun: { source: 'adhoc', draft: true, state: 'open' } })).toBe('skill')
    expect(browserRunBudgetFor({ write: false, frameRun: { source: 'adhoc', draft: true, state: 'open' } })).toBe('standard')
    expect(browserRunBudgetFor({ write: false, frameRun: { source: 'skill', state: 'open' } })).toBe('standard')
    expect(browserRunBudgetFor({ write: false, frameRun: { source: 'skill', state: 'waiting' } })).toBe('standard')
    expect(browserRunBudgetFor({ write: true, frameRun: null })).toBe('standard')
  })

  it('an answer without a budget, or with one this app does not know, is standard', () => {
    expect(browserRunBudget(undefined)).toBe(BROWSER_RUN_BUDGETS.standard)
    expect(browserRunBudget('large')).toBe(BROWSER_RUN_BUDGETS.standard)
    expect(browserRunBudget('skill')).toBe(BROWSER_RUN_BUDGETS.skill)
    expect(browserRunBudget('skill_preview')).toBe(BROWSER_RUN_BUDGETS.skill_preview)
  })
})

describe('going on past the free part', () => {
  it('within it a screen that stands still ends nothing; past its steps or its time, only a run still getting somewhere goes on', () => {
    const b = BROWSER_RUN_BUDGETS.standard
    const at = (step: number, ranMs: number, staleLooks: number) => browserRunStalled(b, { step, ranMs, staleLooks })
    expect(at(b.free.steps, b.free.operateMs, 100)).toBe(false)
    expect(at(b.free.steps + 1, 0, BROWSER_RUN_STALE_LOOKS)).toBe(true)
    expect(at(1, b.free.operateMs + 1, BROWSER_RUN_STALE_LOOKS)).toBe(true)
    expect(at(b.free.steps + 1, b.free.operateMs + 1, BROWSER_RUN_STALE_LOOKS - 1)).toBe(false)
    for (const x of Object.values(BROWSER_RUN_BUDGETS)) expect(x.free.steps <= x.steps && x.free.operateMs <= x.operateMs).toBe(true)
  })
})

describe('the times agree', () => {
  it('the server holds the lock past the app\'s operating, by enough for the last write and the finish', () => {
    for (const b of Object.values(BROWSER_RUN_BUDGETS)) expect(b.runMs - b.operateMs).toBeGreaterThanOrEqual(AFTER_OPERATING_MS)
  })

  it('a run never outlives the frames run it names, and operates until the same margin before its end; too little left: none', () => {
    const b = BROWSER_RUN_BUDGETS.skill
    const margin = b.runMs - b.operateMs
    expect(browserRunWindow(b, 0, null)).toEqual({ endsAt: b.runMs, operateMs: b.operateMs })
    expect(browserRunWindow(b, 0, 10 * b.runMs)).toEqual({ endsAt: b.runMs, operateMs: b.operateMs })
    expect(browserRunWindow(b, 0, 600_000)).toEqual({ endsAt: 600_000, operateMs: 600_000 - margin })
    expect(browserRunWindow(b, 0, margin + BROWSER_RUN_MIN_OPERATE_MS)).toEqual({ endsAt: margin + BROWSER_RUN_MIN_OPERATE_MS, operateMs: BROWSER_RUN_MIN_OPERATE_MS })
    expect(browserRunWindow(b, 0, margin + BROWSER_RUN_MIN_OPERATE_MS - 1)).toBeNull()
    expect(browserRunWindow(BROWSER_RUN_BUDGETS.standard, 0, 0)).toBeNull()
  })

  it('a Skill run whose work starts right after an approval at the card\'s last moment still has its whole budget before the frames run ends', () => {
    expect(browserFrameApproveMs('skill') + BROWSER_RUN_BUDGETS.skill.runMs + AFTER_OPERATING_MS).toBeLessThanOrEqual(BROWSER_FRAME_RUN_TIMES.run)
    expect(browserFrameApproveMs('adhoc') + BROWSER_RUN_BUDGETS.skill.runMs + AFTER_OPERATING_MS).toBeLessThanOrEqual(BROWSER_FRAME_RUN_TIMES.run)
    // The server's frames service uses these very times.
    expect([BROWSER_FRAME_TIMES.approve, BROWSER_FRAME_TIMES.approveSkill, BROWSER_FRAME_TIMES.run])
      .toEqual([BROWSER_FRAME_RUN_TIMES.approve, BROWSER_FRAME_RUN_TIMES.approveSkill, BROWSER_FRAME_RUN_TIMES.run])
  })

  it('a Skill\'s frames run (made before its preview) waits for its whole preview budget and then still gives the card the ad-hoc card\'s time', () => {
    // The preview's run is capped at the waiting frames run's end: a preview started at once keeps its whole budget…
    expect(browserRunWindow(BROWSER_RUN_BUDGETS.skill_preview, 0, browserFrameApproveMs('skill')))
      .toEqual({ endsAt: BROWSER_RUN_BUDGETS.skill_preview.runMs, operateMs: BROWSER_RUN_BUDGETS.skill_preview.operateMs })
    // …and the card still has at least what an ad-hoc plan's card has after it.
    expect(browserFrameApproveMs('skill') - BROWSER_RUN_BUDGETS.skill_preview.runMs).toBeGreaterThanOrEqual(BROWSER_FRAME_RUN_TIMES.approve)
    // An ad-hoc plan's frames run is made after its (standard) preview: its wait is the card's alone.
    expect(browserFrameApproveMs('adhoc')).toBe(BROWSER_FRAME_RUN_TIMES.approve)
  })

  it('the run log keeps every step a budget allows, and on this server room for six pages of 40 fields filled at once', () => {
    for (const b of Object.values(BROWSER_RUN_BUDGETS)) expect(b.steps).toBeLessThanOrEqual(BROWSER_RUN_LIMITS.steps)
    const most = Math.max(...Object.values(BROWSER_RUN_BUDGETS).map(b => b.steps))
    expect(BROWSER_RUN_LIMITS.stepsKept).toBeGreaterThanOrEqual(most - 6 + 6 * 40)
  })

  it('what an app sends without being told more stays 60: servers already running refuse a longer log whole', () => {
    expect(BROWSER_RUN_LIMITS.steps).toBe(60)
  })

  it('today\'s numbers (stated in the PR): standard 60 steps / 12 min / 13 min (20 / 5 min whatever the screen does), skill 60 / 15 / 17, skill_preview 60 / 10 / 11 (40 / 10), frames 10 (a Skill\'s 21) / 40 min', () => {
    expect(BROWSER_RUN_BUDGETS).toEqual({
      standard: { steps: 60, operateMs: 720_000, runMs: 780_000, free: { steps: 20, operateMs: 300_000 } },
      skill: { steps: 60, operateMs: 900_000, runMs: 1_020_000, free: { steps: 60, operateMs: 900_000 } },
      skill_preview: { steps: 60, operateMs: 600_000, runMs: 660_000, free: { steps: 40, operateMs: 600_000 } },
    })
    expect(BROWSER_FRAME_RUN_TIMES).toEqual({ approve: 600_000, approveSkill: 1_260_000, run: 2_400_000 })
  })
})
