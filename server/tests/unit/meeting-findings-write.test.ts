/**
 * What `finish` (services/minutes.ts `createMeetingFindings`) holds inside the write that ends a reading: the engine awaits before it
 * writes, so what was true when Google answered is asked once more there. The engine here only calls what it is handed.
 */
import { describe, expect, it } from 'vitest'
import { createMeetingFindings, type MeetingFindingsDeps } from '../../src/services/minutes'
import { ok, refuse } from '../../src/services/outcome'

const MEMBER = { companyId: 'a', userId: 'u-reader', role: 'member' as const }
const QUOTE = '見積は150万円に改める'
const BODY = { expectedVersion: 2, args: { summary_text: '要約' }, findings: [{ text: '金額の合意', quote: QUOTE }] }

/** Runs `finish`, with `change` made after Google answered and before the engine writes. */
async function finishWith(change: (world: { meeting: Record<string, unknown> | null; caller: typeof MEMBER | null }) => void, whileGoogle = false, body: unknown = BODY, stored: unknown[] = []) {
  const world: { meeting: Record<string, unknown> | null; caller: typeof MEMBER | null } = {
    meeting: { id: 'meeting-1', state: 'reading', version: 2, assignee: 'u-reader', sourceRef: 'ref-1', attended: true, isPrivate: false }, caller: MEMBER,
  }
  const kept: unknown[] = []
  const service = createMeetingFindings({
    companyData: { forCompany: () => ({ records: { states: () => [{ version: 3 }] }, meetingFindings: { list: () => stored, add: (...a: unknown[]) => { kept.push(a) } } }) } as unknown as MeetingFindingsDeps['companyData'],
    clock: { now: () => '2026-12-21T00:00:00.000Z', nowMs: () => 0 }, ids: { newId: () => 'x', newToken: () => 'x' },
    minutes: {
      meetingFor: () => (world.meeting ? ok(world.meeting as never) : refuse('not-found', 'missing', { code: 'RECORD_NOT_FOUND' })),
      documentsFor: async () => { if (whileGoogle) change(world); return ok({ documents: [{ kind: 'notes' as const, text: `${'前置き。'.repeat(100)}${QUOTE}` }], docVersion: 'notes:1', isPrivate: false }) },
    },
    act: async (_m, _a, id, _action, _body, held) => {
      if (!whileGoogle) change(world)
      const refused = held?.check()
      if (refused) return refused
      held?.keep(id)
      return ok({ record: { id, version: 3, state: 'read' }, entry: null } as never)
    },
  })
  return { result: await service.finish(MEMBER, { kind: 'ai' }, 'meeting-1', body, () => world.caller), kept }
}

describe('what is asked again inside the write', () => {
  it('nothing changed: the findings are kept with it', async () => {
    const { result, kept } = await finishWith(() => {})
    expect(result.ok).toBe(true)
    expect(kept).toHaveLength(1)
  })

  it('the caller, the meeting, its reader, its documents or its privacy changed meanwhile: refused, nothing kept', async () => {
    const changes: Array<[string, Parameters<typeof finishWith>[0], string]> = [
      ['the token is gone', w => { w.caller = null }, 'RECORD_NOT_FOUND'],
      ['the meeting is not readable', w => { w.meeting = null }, 'RECORD_NOT_FOUND'],
      ['someone else reads it now', w => { w.meeting!.assignee = 'u-other' }, 'MEETING_NOT_READING'],
      ['its documents are others', w => { w.meeting!.sourceRef = 'ref-2' }, 'MEETING_CHANGED'],
      ['the event is private', w => { w.meeting!.isPrivate = true }, 'MEETING_CHANGED'],
    ]
    for (const [name, change, code] of changes) {
      const { result, kept } = await finishWith(change)
      expect([result.ok, (result as { body?: { code?: string } }).body?.code, kept.length], name).toEqual([false, code, 0])
    }
  })

  it('a caller gone while Google answered is not told whether the words were in the minutes', async () => {
    const guess = { ...BODY, findings: [{ text: '金額の合意', quote: '見積は180万円に改める' }] }
    for (const change of [w => { w.caller = null }, w => { w.meeting = null }] as Array<Parameters<typeof finishWith>[0]>) {
      const { result } = await finishWith(change, true, guess)
      expect((result as { body?: unknown }).body).toMatchObject({ code: 'RECORD_NOT_FOUND' })
      expect(JSON.stringify(result)).not.toContain('problems')
    }
  })

  it('what the meeting already keeps is counted against what it may keep', async () => {
    const { result, kept } = await finishWith(() => {}, false, BODY, Array.from({ length: 20 }, () => ({ quote: 'x' })))
    expect((result as { body?: unknown }).body).toMatchObject({ code: 'FINDINGS_PROBLEMS', problems: [{ index: 0, problem: 'over-limit' }] })
    expect(kept).toEqual([])
  })
})
