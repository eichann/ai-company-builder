/**
 * A business plugin's `works` (`outside-works.md`): names only, checked against the connector by `combineUse`, so a
 * work's read, version, write, pinned inputs and lookup always fit what the server fills in.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { combineUse, parsePluginManifest, validatePluginPackage } from '../../../shared/core/plugins'
import { PLUGIN_FIXTURES } from '../helpers/plugin-packages'

const CONNECTOR = readFileSync(join(PLUGIN_FIXTURES, 'sample-inbox', 'plugin.yaml'), 'utf8')
const BUSINESS = readFileSync(join(PLUGIN_FIXTURES, 'sample-inbox-desk', 'plugin.yaml'), 'utf8')
const TYPES = { inquiry: readFileSync(join(PLUGIN_FIXTURES, 'sample-inbox-desk', 'types', 'inquiry.md'), 'utf8') }
const STEPS = { 'steps/reply.md': readFileSync(join(PLUGIN_FIXTURES, 'sample-inbox-desk', 'steps', 'reply.md'), 'utf8') }

function combine(business = BUSINESS, connector = CONNECTOR, steps: Record<string, string> = STEPS) {
  const c = parsePluginManifest(connector)
  const b = validatePluginPackage({ manifest: business, types: TYPES, steps })
  if (!c.ok) return { ok: false as const, errors: c.errors }
  if (!b.ok) return { ok: false as const, errors: b.errors }
  return combineUse(b.value, c.value)
}
const errorsOf = (business: string, connector = CONNECTOR, steps: Record<string, string> = STEPS) => { const r = combine(business, connector, steps); return r.ok ? [] : r.errors }

describe('works', () => {
  it('the fixture combines into its kinds of work', () => {
    const r = combine()
    expect(Object.keys((r.ok && r.value.manifest.works) || {})).toEqual(['reply', 'follow_up'])
    expect(r.ok && r.value.manifest.works?.reply).toEqual({
      label: '返事の下書き', subject: 'thread_ref', read: 'read_thread', version: 'thread_version', write: 'create_draft',
      versionInput: 'based_on_version', stale: { regenerate: ['THREAD_CHANGED'], stop: ['THREAD_REPLIED', 'THREAD_CLOSED'] }, startOn: ['mail_arrived'],
      procedure: 'steps/reply.md',
    })
  })

  it('refuses a work whose parts do not fit the connector', () => {
    expect(errorsOf(BUSINESS.replace('read: read_thread', 'read: create_draft')).join()).toMatch(/read は/)
    expect(errorsOf(BUSINESS.replace('version: thread_version', 'version: status')).join()).toMatch(/version は/)
    expect(errorsOf(BUSINESS.replace('write: create_draft', 'write: read_thread')).join()).toMatch(/write は/)
    expect(errorsOf(BUSINESS.replace('subject: thread_ref', 'subject: body')).join()).toMatch(/subject は/)
    expect(errorsOf(BUSINESS.replace('version_input: based_on_version', 'version_input: thread_ref')).join()).toMatch(/version_input は/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace(/^result: .*\n/m, '')).join()).toMatch(/result/)
    // A work writes a draft only: never a write that reaches people, moves money or cannot be undone, nor a decision.
    expect(errorsOf(BUSINESS, CONNECTOR.replace('    nature: internal\n    path: /drafts', '    nature: people\n    path: /drafts')).join()).toMatch(/nature: internal/)
    expect(errorsOf(BUSINESS.replace('create_draft: { who: ["role:support", ai] }', 'create_draft: { who: ["role:support", ai], decision: true }')).join()).toMatch(/nature: internal/)
    // Every id the write takes is pinned; no {id} in its path.
    expect(errorsOf(BUSINESS, CONNECTOR.replace('      body: { kind: text, class: personal, label: 本文 }\n', '      body: { kind: text, class: personal, label: 本文 }\n      reply_to: { kind: id, class: normal, required: false }\n')).join()).toMatch(/reply_to/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace('    path: /drafts\n', '    path: "/drafts/{id}"\n')).length).toBeGreaterThan(0)
    // An input's closed values are a text's, its bounds a number's; written wrong, the package is refused.
    const CHOICES = 'reply_kind: { kind: text, class: normal, required: false, choices: [question, complaint] }'
    const BOUNDS = 'confidence: { kind: number, class: normal, required: false, min: 0, max: 1 }'
    expect(errorsOf(BUSINESS, CONNECTOR)).toEqual([])
    expect(errorsOf(BUSINESS, CONNECTOR.replace(CHOICES, 'reply_kind: { kind: number, class: normal, choices: [a] }')).join()).toMatch(/choices は kind: text/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace(CHOICES, 'reply_kind: { kind: text, class: normal, choices: [] }')).join()).toMatch(/choices は/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace(CHOICES, 'reply_kind: { kind: text, class: normal, choices: [a, a] }')).join()).toMatch(/choices は/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace(BOUNDS, 'confidence: { kind: text, class: normal, min: 0 }')).join()).toMatch(/min は kind: number/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace(BOUNDS, 'confidence: { kind: number, class: normal, min: 2, max: 1 }')).join()).toMatch(/min は max 以下/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace(BOUNDS, 'confidence: { kind: number, class: normal, max: high }')).join()).toMatch(/max は数/)
    // An event that starts a work carries its subject as a required id field.
    expect(errorsOf(BUSINESS.replace('start_on: [mail_arrived]', 'start_on: [thread_closed, nothing]')).join()).toMatch(/start_on/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace('thread_ref: { class: normal, keep: pointer, kind: id, required: true }\n      message_ref', 'thread_ref: { class: normal, keep: pointer, kind: id }\n      message_ref')).join()).toMatch(/start_on/)
    // A call the business plugin does not use is not its to pin.
    expect(errorsOf(BUSINESS.replace('  create_draft: { who: ["role:support", ai] }\n', '')).join()).toMatch(/write は/)
  })

  it('names only: no condition, a code once', () => {
    expect(errorsOf(BUSINESS.replace('stop: [THREAD_REPLIED, THREAD_CLOSED]', 'stop: [THREAD_CHANGED]')).join()).toMatch(/重ねない/)
    expect(errorsOf(BUSINESS.replace('    label: 返事の下書き\n', '    label: 返事の下書き\n    when: urgent\n')).length).toBeGreaterThan(0)
    expect(errorsOf(BUSINESS.replace('contract: 3', 'contract: 2')).join()).toMatch(/works/)
  })
})

describe("a kind of work's procedure", () => {
  it('is a steps/<name>.md the package carries; without one the work has none; an unused step file is still refused', () => {
    expect(errorsOf(BUSINESS)).toEqual([])
    // The file the procedure names must be in the package.
    expect(errorsOf(BUSINESS, CONNECTOR, {}).join()).toMatch(/仕事「reply」の手順書 steps\/reply.md が包みにありません/)
    // Only a step file's name: no other folder, no path out of it.
    expect(errorsOf(BUSINESS.replace('procedure: steps/reply.md', 'procedure: ../reply.md')).join()).toMatch(/procedure は/)
    expect(errorsOf(BUSINESS.replace('procedure: steps/reply.md', 'procedure: docs/reply.md')).join()).toMatch(/procedure は/)
    // Without the key: no procedure, and the file it named is then a step file nothing uses.
    const without = BUSINESS.replace('    procedure: steps/reply.md\n', '')
    expect(errorsOf(without, CONNECTOR, {})).toEqual([])
    expect(errorsOf(without).join()).toMatch(/steps\/reply.md はどの手順/)
    const r = combine(without, CONNECTOR, {})
    expect(r.ok && r.value.manifest.works?.reply.procedure).toBeUndefined()
  })
})
