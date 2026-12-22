/**
 * The server's scope of a built-in 「AI の番」 step's record token (shared/core/ai-turn-routes.ts,
 * ai-turns.md). Guards:
 * - every route a record token reaches is in `AI_ROUTES`, and every listed route exists: a new AI
 *   route fails here until it is listed (and so decided for each step);
 * - a step's grants: its routes and the turn start's, a condition on an action's record type and
 *   name, nothing else; a step not in the table (a business plugin's) is not scoped (whatever build
 *   the caller says it is: plugin-run-gate.test.ts);
 * - the person's press of a browser write (`confirm: person`) is a member's-session door only, never an AI route.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import { AI_ROUTES, AI_TURN_STEP_ROUTES, aiTurnRouteAllowed, matchAiRoute } from '../../../shared/core/ai-turn-routes'
import { CORE_STEP_CREATE_TYPES } from '../../../shared/core/ai-runs'

describe('the AI routes', () => {
  it('every route a record token reaches is listed, and every listed route exists', async () => {
    (await import('../../src/db')).initDatabase()
    const { app } = await import('../../src/app')
    const { guardKind } = await import('../../src/routes/guards')
    const served = new Set<string>()
    for (const r of app.routes) {
      if (guardKind(r.handler) !== 'record-token') continue
      expect(r.path.startsWith('/api/records-ai/'), r.path).toBe(true)
      served.add(`${r.method} ${r.path.replace(/^\/api\/records-ai/, '')}`)
    }
    expect(served.size).toBeGreaterThan(30)
    expect([...served].filter(r => !(AI_ROUTES as readonly string[]).includes(r))).toEqual([])
    expect(AI_ROUTES.filter(r => !served.has(r))).toEqual([])
  })

  it("the person's ［申請する］ (a browser write's press) is reached only with the member's session, never with a record token", async () => {
    (await import('../../src/db')).initDatabase()
    const { app } = await import('../../src/app')
    const { guardKind } = await import('../../src/routes/guards')
    const pressRoutes = app.routes.filter(r => /\/presses(\/|$)/.test(r.path) && r.path.includes('/browser-frame-runs/'))
    // Both doors (register, press), each behind the company member's guard on every handler layer that has a guard.
    expect(new Set(pressRoutes.map(r => `${r.method} ${r.path.replace(/^.*\/browser-frame-runs/, '')}`))).toEqual(new Set(['POST /:runId/presses', 'POST /:runId/presses/:press/press']))
    for (const r of pressRoutes) {
      const kind = guardKind(r.handler)
      expect(kind === null || kind === 'company', `${r.path}: ${kind}`).toBe(true)
      expect(r.path.startsWith('/api/companies/:companyId/'), r.path).toBe(true)
    }
    expect(pressRoutes.some(r => guardKind(r.handler) === 'company')).toBe(true)
    expect(app.routes.filter(r => r.path.startsWith('/api/records-ai/') && /browser-frame|press/.test(r.path)).map(r => r.path)).toEqual([])
  })

  it('every built-in step is scoped, and each grant names a listed route', () => {
    expect(Object.keys(AI_TURN_STEP_ROUTES).sort()).toEqual(Object.keys(CORE_STEP_CREATE_TYPES).sort())
    for (const grants of Object.values(AI_TURN_STEP_ROUTES)) {
      for (const g of grants) expect(AI_ROUTES).toContain(typeof g === 'string' ? g : g.route)
    }
  })
})

describe('a step\'s routes', () => {
  it('its own and the turn start\'s; nothing else', () => {
    expect(aiTurnRouteAllowed('inbox-triage', 'GET /threads/:recordId')).toBe(true)
    expect(aiTurnRouteAllowed('inbox-triage', 'GET /types')).toBe(true)
    expect(aiTurnRouteAllowed('inbox-triage', 'POST /query')).toBe(false)
    expect(aiTurnRouteAllowed('inbox-triage', 'POST /plugins/:pluginId/calls/:call')).toBe(false)
    expect(aiTurnRouteAllowed('reply-check', 'POST /outbound')).toBe(false)
    expect(aiTurnRouteAllowed('minutes-reading', 'GET /item/:recordId/history')).toBe(false)
    // Not a built-in step (a business plugin's has its C4 gate): not scoped here.
    expect(aiTurnRouteAllowed('sample-sales__work', 'POST /query')).toBe(true)
  })

  it('an action only of the step\'s own record type and name (a legacy minutes- id is a meeting)', () => {
    const action = (step: string, path: string) => {
      const m = matchAiRoute('POST', path)!
      return aiTurnRouteAllowed(step, m.route, m.params)
    }
    expect(action('inbox-triage', '/item/reply_request-abcdef12/actions/finish_prep')).toBe(true)
    expect(action('inbox-triage', '/item/task-abcdef12/actions/finish_prep')).toBe(false)
    expect(action('inbox-triage', '/item/reply_request-abcdef12/actions/ai_close')).toBe(false)
    expect(action('minutes-reading', '/item/minutes-abcdef12/actions/finish_reading')).toBe(true)
    expect(action('minutes-reading', '/item/meeting-abcdef12/actions/skip')).toBe(false)
  })

  it('返事の下調べは、その番の記録についてだけ（ほかの記録の id を渡しても断る）— a run looks up only its own record', () => {
    const lookUp = (step: string, id: string, runRecord: string | null) => {
      const m = matchAiRoute('GET', `/inbox/reply-context/${id}`)!
      return aiTurnRouteAllowed(step, m.route, m.params, runRecord)
    }
    for (const [step, own] of [['inbox-triage', 'interaction-abcdef12'], ['follow-up', 'reply_request-abcdef12'], ['task-wait-over', 'task-abcdef12'], ['minutes-reading', 'meeting-abcdef12']] as const) {
      expect(lookUp(step, own, own), step).toBe(true)
      expect(lookUp(step, 'interaction-other001', own), step).toBe(false)
      expect(lookUp(step, own, null), step).toBe(false)
    }
    // A step that drafts nothing has no look-up.
    expect(lookUp('reply-check', 'interaction-abcdef12', 'interaction-abcdef12')).toBe(false)
  })

  it('a reading run finishes, with what it found, only its own meeting; no other step does', () => {
    const m = matchAiRoute('POST', '/minutes/meeting-abcdef12/finish')!
    expect(aiTurnRouteAllowed('minutes-reading', m.route, m.params, 'meeting-abcdef12')).toBe(true)
    expect(aiTurnRouteAllowed('minutes-reading', m.route, m.params, 'meeting-other001')).toBe(false)
    expect(aiTurnRouteAllowed('follow-up', m.route, m.params, 'meeting-abcdef12')).toBe(false)
  })
})
