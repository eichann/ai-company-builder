import { describe, expect, it } from 'vitest'
import { pressedBy } from '../../src/services/plugins/plugin-steps'
import { PRESS_NEEDS_UI_APP } from '../../../shared/types/plugin-bridge'
import type { Member } from '../../src/services/access'

const me = { companyId: 'co', userId: 'u-me', role: 'member' } as Member
const uiApp = (by: Record<string, number>) => (pluginId: string, version: string) => by[`${pluginId}@${version}`]
const row = (over: Partial<{ actorId: string; actorKind: 'human' | 'ai' | 'external'; via: { plugin: string; version: string } | null; askedBy: string | null; siteRunId: string | null }>) =>
  ({ recordId: 'r1', version: 3, actorId: 'u-me', actorKind: 'human' as const, via: null, askedBy: null, siteRunId: null, at: '2026-01-01T00:00:00.000Z', ...over })

describe('a turn counts as the member\'s own press only when the door could not have let the write through without one', () => {
  it('a plugin screen written for an app that sends the press mark: counts; an older screen (it may write on load): never', () => {
    const shelf = uiApp({ [`p@2.0.0`]: PRESS_NEEDS_UI_APP, [`p@1.0.0`]: PRESS_NEEDS_UI_APP - 1 })
    expect(pressedBy(me, row({ via: { plugin: 'p', version: '2.0.0' } }), shelf)).toBe(true)
    expect(pressedBy(me, row({ via: { plugin: 'p', version: '1.0.0' } }), shelf)).toBe(false)
    // A screen that does not say (ui.app absent) is the oldest kind; a version not on the shelf cannot be told.
    expect(pressedBy(me, row({ via: { plugin: 'p', version: '3.0.0' } }), shelf)).toBe(false)
  })

  it('never the AI\'s, another member\'s or an outside system\'s row, even through a screen that needs the press', () => {
    const shelf = uiApp({ 'p@2.0.0': PRESS_NEEDS_UI_APP })
    const via = { plugin: 'p', version: '2.0.0' }
    expect(pressedBy(me, row({ actorKind: 'ai', via }), shelf)).toBe(false)
    expect(pressedBy(me, row({ actorId: 'u-other', via }), shelf)).toBe(false)
    expect(pressedBy(me, row({ actorKind: 'external', actorId: 'acb:rules' }), shelf)).toBe(false)
    expect(pressedBy(me, undefined, shelf)).toBe(false)
  })

  it('a row the end of work on a site wrote in their name never counts; the same row without it (every row from before) does', () => {
    expect(pressedBy(me, row({}), uiApp({}))).toBe(true)
    expect(pressedBy(me, row({ siteRunId: 'run-1' }), uiApp({}))).toBe(false)
  })

  it('their AI\'s move right after their own press (a meeting they linked) counts; the AI by itself and one another member asked for do not', () => {
    const shelf = uiApp({})
    expect(pressedBy(me, row({ actorKind: 'ai', askedBy: 'u-me' }), shelf)).toBe(true)
    expect(pressedBy(me, row({ actorKind: 'ai' }), shelf)).toBe(false)
    expect(pressedBy(me, row({ actorKind: 'ai', actorId: 'u-other', askedBy: 'u-other' }), shelf)).toBe(false)
  })
})
