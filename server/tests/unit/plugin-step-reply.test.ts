/**
 * How a step that starts by an answer to a mail is declared (`when: { mail_reply: { about, personal_info: not_used } }`) and
 * when such an answer is one (services/plugins/step-reply.ts). Guards (each mutation-checked):
 * - it writes words on its own record and drafts, nothing else: no state, no person, no other record or tie, no money, no
 *   notice — the one rule (`answerBreaches`), asked of the definition in force again at the write (step-reply.test.ts);
 * - only a business that says it uses no personal information of the answer may have one;
 * - an answer whose person changed, that was answered or taken up already, or that is a day old starts nothing;
 * - its run may write the drafts the step made for the record, and send nothing.
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { answerBreaches } from '../../../shared/core/record-types'
import { isArrivalStep, isReplyStep, isStateStep, isTriggeredStep, validatePluginPackage } from '../../../shared/core/plugins'
import { alsoCame, judgeReply, mailRouteAllowed, parseReplySource, replySource, type ReplyFacts } from '../../src/services/plugins/step-reply'

const DIR = join(__dirname, '../fixtures/plugins-replies/reply-entries')
const read = (...p: string[]) => readFileSync(join(DIR, ...p), 'utf8')
type Edit = [file: 'plugin' | 'entry', from: string, to: string]
function check(...edits: Edit[]) {
  const files = { plugin: read('plugin.yaml'), entry: read('types', 'entry.md') }
  for (const [file, from, to] of edits) {
    if (!files[file].includes(from)) throw new Error(`not in ${file}: ${from}`)
    files[file] = files[file].replaceAll(from, to)
  }
  return validatePluginPackage({
    manifest: files.plugin, types: { entry: files.entry }, mapping: null, ui: [],
    steps: Object.fromEntries(readdirSync(join(DIR, 'steps')).map(f => [`steps/${f}`, read('steps', f)])),
  })
}
const errors = (...edits: Edit[]) => { const r = check(...edits); return r.ok ? '' : r.errors.join('\n') }

describe('as declared', () => {
  it('is a step of its record\'s assignee: no job, no turn of a state', () => {
    const r = check()
    if (!r.ok) throw new Error(r.errors.join('\n'))
    const step = r.value.manifest.steps.answer
    expect(step.when).toEqual({ kind: 'mail_reply', about: 'entry', personalInfo: 'not_used' })
    expect([isReplyStep(step), isArrivalStep(step), isTriggeredStep(step), isStateStep(step)]).toEqual([true, true, false, false])
  })

  const WHEN = '{ mail_reply: { about: entry, personal_info: not_used } }'
  const ACTION = 'args: { missing: choice } }'
  for (const [what, edit, said] of [
    ['another shape', ['plugin', WHEN, '{ mail_reply: entry }'], 'の形で書いてください'],
    ['a word it does not know', ['plugin', 'personal_info: not_used }', 'personal_info: not_used, from: anyone }'], 'from'],
    ['any mail of theirs', ['plugin', 'mail_reply:', 'mail_from_counterpart:'], 'mail_reply'],
    ['nothing said of personal information', ['plugin', ', personal_info: not_used', ''], 'personal_info: not_used'],
    ['personal information used', ['plugin', 'not_used', 'used'], 'このきっかけは使えません'],
    ['a type that is not the plugin\'s', ['plugin', 'about: entry', 'about: task'], 'types'],
    ['`missed`', ['plugin', '    start: ai_turn', '    missed: skip\n    start: ai_turn'], 'missed は'],
    ['a record no mail is about', ['entry', 'implements: [bundle]\n', ''], 'メールをつなげる型'],
    ['nobody\'s record', ['entry', 'assignee', 'keeper'], 'だれの AI の番にもなりません'],
    ['something made', ['plugin', 'creates: []', 'creates: [entry]'], '新しい記録を作れません'],
    ['a write elsewhere', ['plugin', 'actions: [entry.note_missing]', 'actions: [task.complete]'], 'はじまりの記録（entry）だけです'],
    ['another tool', ['plugin', 'outbound_draft]', 'outbound_draft, approvals]'], 'tools は records と outbound_draft だけです'],
    ['the record moved on', ['plugin', 'entry.note_missing', 'entry.accept'], '記録の状態を動かします'],
    ['a person written', ['entry', ACTION, 'args: { missing: choice, helper: person } }'], '「helper」'],
    ['money written', ['entry', ACTION, 'args: { missing: choice, fee: number } }'], '「fee」'],
    ['whom to tell', ['entry', ACTION, 'args: { missing: choice }, notify: [assignee] }'], '欄を書くだけの操作'],
    ['a line in the history', ['entry', ACTION, 'args: { missing: choice }, history_line: true }'], '欄を書くだけの操作'],
  ] as Array<[string, Edit, string]>) it(`${what}: refused`, () => expect(errors(edit)).toContain(said))

  it('a record tied to another: refused, though it writes no field', () => {
    const linked: Edit = ['entry', 'states:', 'links:\n  related: { label: 関係, target: entry, cardinality: many }\nstates:']
    expect(errors(linked)).toBe('')
    expect(errors(linked, ['entry', ACTION, 'links: [related] }'])).toContain('つながりを変えます')
  })

  it('a key of an action this build does not know is refused', () => {
    const action = { label: 'x', from: null, to: null, who: ['ai'], notify: [], attach: [], note: 'none', historyLine: false, decision: false, approval: 'none', args: {}, handTo: null } as const
    expect([answerBreaches({ fields: {} }, { ...action } as never), answerBreaches({ fields: {} }, { ...action, sends: ['mail'] } as never)?.more]).toEqual([null, true])
  })
})

describe('what it is now', () => {
  const F: ReplyFacts = { listens: true, sent: true, open: true, assignee: 'a', sentBy: 'a', answered: false, newer: false, takenUp: false, byHand: false, started: null, late: false }
  for (const [what, more, is] of [
    ['its sender has the record', {}, 'turn'],
    ['the step is off', { listens: false }, 'STEP_OFF'],
    ['the record is over', { open: false }, 'RECORD_CHANGED'],
    ['the send no longer stands', { sent: false }, 'RECORD_CHANGED'],
    ['another has the record', { assignee: 'b' }, 'ASSIGNEE_CHANGED'],
    ['nobody has it', { assignee: null }, 'ASSIGNEE_CHANGED'],
    ['run for one who no longer has it', { started: { userId: 'b' } }, 'ASSIGNEE_CHANGED'],
    ['answered by its reader', { answered: true }, 'ANSWERED'],
    ['another mail of theirs waits', { newer: true, started: { userId: 'a' } }, 'NEWER'],
    ['taken up before it began', { takenUp: true }, 'TAKEN_UP'],
    ['its own run is at work on it', { takenUp: true, started: { userId: 'a' } }, 'turn'],
    ['a person did it themselves', { byHand: true, started: { userId: 'a' } }, 'TAKEN_UP'],
    ['a day old', { late: true }, 'TOO_LATE'],
  ] as Array<[string, Partial<ReplyFacts>, string]>) it(`${what}: ${is}`, () => { const v = judgeReply({ ...F, ...more }); expect(v.kind === 'turn' ? 'turn' : v.reason).toBe(is) })
})

describe('what else came in the exchange', () => {
  const m = (messageId: string, direction: 'in' | 'out', at: number) => ({ messageId, direction, occurredAt: `2026-12-01T0${at}:00:00.000Z` })
  const of = (...messages: ReturnType<typeof m>[]) => alsoCame(messages, 'own', m('', 'in', 2).occurredAt)
  it('what the person had read when they sent, and what we answered since, are not counted', () => {
    expect(of(m('before', 'in', 1), m('own', 'in', 3))).toEqual([])
    expect(of(m('own', 'in', 3), m('after', 'in', 4))).toEqual(['after'])
    expect(of(m('first', 'in', 3), m('own', 'in', 4))).toEqual(['first'])
    expect(of(m('first', 'in', 3), m('ours', 'out', 4), m('own', 'in', 5))).toEqual([])
  })
})

describe('what its run writes a mail by', () => {
  const made = () => ['m1']
  it('makes a draft, reads and changes one it made, and nothing else of mail', () => {
    expect([mailRouteAllowed('POST /outbound', {}, made), mailRouteAllowed('PUT /outbound/:messageId', { messageId: 'm1' }, made)]).toEqual([true, true])
    expect([mailRouteAllowed('GET /outbound/:messageId', { messageId: 'm2' }, made), mailRouteAllowed('PUT /outbound/:messageId', {}, made)]).toEqual([false, false])
    expect([mailRouteAllowed('POST /outbound/:messageId/send', { messageId: 'm1' }, made), mailRouteAllowed('POST /query', {}, made)]).toEqual([false, null])
  })
  it('the row keeps the send, the place in the mailbox and the number, and reads them back; anything else is none', () => {
    const s = { sendId: 's1', sourceRef: 'gmail:x', messageId: '<a@b.example>' }
    expect([parseReplySource(replySource(s)), parseReplySource('x'), parseReplySource('["a"]')]).toEqual([s, null, null])
  })
})
