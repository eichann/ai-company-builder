/**
 * The reads around an outside work (`outside-works.md` "Reads around a work"; design memo 「外から届いた仕事に相手を固定した
 * 読む道具」 第3版 §3–§5, owner-approved 2026-12-05): the declaration's `whose` / `context` / `limits` are refused unless
 * they keep whom a read reaches to the declared fields, and the pure rules the server and an FDE's tests share decide
 * whose work it is, which ids an answer adds and whether an answer is the person's.
 *
 * The connector and business plugin here are the fixtures' fictional inbox with a few made-up calls added.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  WORK_CONTEXT_LIMITS_MAX, combineUse, contextIdSeen, ownerMatches, parsePluginManifest, validatePluginPackage, workContextIds, workContextLimits, workWhose,
  type WorkUse,
} from '../../../shared/core/plugins'
import { PLUGIN_FIXTURES } from '../helpers/plugin-packages'

const BASE_CONNECTOR = readFileSync(join(PLUGIN_FIXTURES, 'sample-inbox', 'plugin.yaml'), 'utf8')
const BASE_BUSINESS = readFileSync(join(PLUGIN_FIXTURES, 'sample-inbox-desk', 'plugin.yaml'), 'utf8')
const TYPES = { inquiry: readFileSync(join(PLUGIN_FIXTURES, 'sample-inbox-desk', 'types', 'inquiry.md'), 'utf8') }
const STEPS = { 'steps/reply.md': readFileSync(join(PLUGIN_FIXTURES, 'sample-inbox-desk', 'steps', 'reply.md'), 'utf8') }

const READ_RETURNS = `      thread_ref: { class: normal, keep: pointer }\n`
const CONNECTOR = BASE_CONNECTOR
  .replace(READ_RETURNS, `${READ_RETURNS}      person_ref: { class: personal, keep: pointer }
      asked_ref: { class: normal, keep: pointer, outside: true }
      card_ref: { class: sensitive, keep: pointer }
      entries:
        each:
          entry_ref: { class: normal, keep: pointer }
          entry_note: { class: personal, keep: none, outside: true }
`)
  .replace('events:\n', `  person_profile:
    label: 本人の様子
    kind: read
    path: "/people/{id}"
    inputs:
      id: { kind: id, class: normal }
      include_notes: { kind: boolean, class: normal, required: false }
    returns:
      person_ref: { class: personal, keep: pointer }
      plan_ref: { class: normal, keep: pointer }
      name: { class: personal, keep: summary, outside: true }
      plans:
        each:
          plan_ref: { class: normal, keep: pointer }
  plan_status:
    label: 申込の状態
    kind: read
    path: "/plans/{id}"
    inputs:
      id: { kind: id, class: normal }
    returns:
      person_ref: { class: personal, keep: pointer }
      status: { class: normal, keep: summary }
      pay_link: { class: sensitive, keep: none }
      related_ref: { class: normal, keep: pointer }
  plan_search:
    label: 申込を探す
    kind: search
    path: /plans/search
    inputs:
      email: { kind: text, class: personal }
    returns:
      plan_ref: { class: normal, keep: pointer }
  help:
    label: 取説
    kind: document
    page:
      path: "/help/{id}"
      inputs:
        id: { kind: id, class: normal }
      returns:
        body: { class: normal, keep: none }
    search:
      path: /help/search
      items: hits
      inputs:
        q: { kind: text, class: normal }
      returns:
        page_ref: { class: normal, keep: pointer }
  help_index:
    label: 取説の目次
    kind: read
    path: /help-index
    inputs:
      topic: { kind: text, class: normal, required: false }
    returns:
      title: { class: normal, keep: summary }
  tag_thread:
    label: 印を付ける
    kind: act
    nature: internal
    path: /tags
    inputs:
      tag: { kind: text, class: normal }
    idempotency: { style: header }
    undo: none
events:
`)

const BUSINESS_CALLS = '  create_draft: { who: ["role:support", ai] }\n'
const CONTEXT = `    whose: person_ref
    limits: { reads: 10, chars: 50000 }
    context:
      person:
        label: 本人の様子
        call: person_profile
        id: whose
        owner: person_ref
      plan:
        label: 申込の状態
        call: plan_status
        id_from: [read.entries.entry_ref, person.plans.plan_ref, person.plan_ref]
        owner: person_ref
      plan_again:
        label: 申込の状態（本人から）
        call: plan_status
        id_from: [person.plan_ref]
        owner: person_ref
      manual_search:
        label: 取説を探す
        call: help
        part: search
      manual_page:
        label: 取説のページ
        call: help
        part: page
      manual_index:
        label: 取説の目次
        call: help_index
`
const BUSINESS = BASE_BUSINESS
  .replace(BUSINESS_CALLS, `${BUSINESS_CALLS}  person_profile: { who: ["role:support"] }
  plan_status: { who: ["role:support"] }
  plan_search: { who: ["role:support", ai] }
  help: { who: ["role:support", ai] }
  help_index: { who: ["role:support", ai] }
  tag_thread: { who: ["role:support", ai] }
`)
  .replace('    procedure: steps/reply.md\n', `    procedure: steps/reply.md\n${CONTEXT}`)

function combine(business = BUSINESS, connector = CONNECTOR) {
  const c = parsePluginManifest(connector)
  const b = validatePluginPackage({ manifest: business, types: TYPES, steps: STEPS })
  if (!c.ok) return { ok: false as const, errors: c.errors }
  if (!b.ok) return { ok: false as const, errors: b.errors }
  return combineUse(b.value, c.value)
}
const errorsOf = (business: string, connector = CONNECTOR) => { const r = combine(business, connector); return r.ok ? [] : r.errors }
/** The business plugin with one context entry's block replaced (`name:` through its last line). */
const withEntry = (name: string, block: string) => {
  const start = BUSINESS.indexOf(`      ${name}:\n`)
  const end = BUSINESS.slice(start + 1).search(/\n {6}[a-z_]+:\n|\n {2}[a-z_]+:\n|\n[a-z]/) + start + 2
  return BUSINESS.slice(0, start) + block + BUSINESS.slice(end)
}
const reply = (): WorkUse => { const r = combine(); if (!r.ok) throw new Error(r.errors.join('\n')); return r.value.manifest.works!.reply }

describe('the declaration of reads around a work', () => {
  it('combines into the three kinds, the limits and whose; a kind without them is as before', () => {
    expect(errorsOf(BUSINESS)).toEqual([])
    const w = reply()
    expect(w.whose).toBe('person_ref')
    expect(w.limits).toEqual({ reads: 10, chars: 50000 })
    expect(w.context).toEqual({
      person: { kind: 'whose', label: '本人の様子', call: 'person_profile', owner: 'person_ref' },
      plan: {
        kind: 'from', label: '申込の状態', call: 'plan_status', owner: 'person_ref',
        idFrom: [{ from: 'read', list: 'entries', field: 'entry_ref' }, { from: 'person', list: 'plans', field: 'plan_ref' }, { from: 'person', list: null, field: 'plan_ref' }],
      },
      plan_again: { kind: 'from', label: '申込の状態（本人から）', call: 'plan_status', owner: 'person_ref', idFrom: [{ from: 'person', list: null, field: 'plan_ref' }] },
      manual_search: { kind: 'free', label: '取説を探す', call: 'help', part: 'search' },
      manual_page: { kind: 'free', label: '取説のページ', call: 'help', part: 'page' },
      manual_index: { kind: 'free', label: '取説の目次', call: 'help_index', part: null },
    })
    const r = combine()
    const followUp = r.ok ? r.value.manifest.works!.follow_up : null
    expect(followUp && ('whose' in followUp || 'context' in followUp || 'limits' in followUp)).toBe(false)
  })

  it('an id comes from one hop only: the work\'s read or a whose read, never a from read or a read about nobody', () => {
    const plan = (idFrom: string) => withEntry('plan', `      plan:\n        label: 申込\n        call: plan_status\n        id_from: [${idFrom}]\n        owner: person_ref\n`)
    expect(errorsOf(plan('read.entries.entry_ref'))).toEqual([])
    // A search's words are the AI's: an id it turned up is nobody's in particular.
    expect(errorsOf(plan('manual_search.hits.page_ref')).join()).toMatch(/id_from「manual_search.hits.page_ref」: 出どころは/)
    // A second hop's answer is never a source: there is no third hop.
    expect(errorsOf(plan('plan_again.related_ref')).join()).toMatch(/id_from「plan_again.related_ref」: 出どころは/)
    expect(errorsOf(plan('nothing.plan_ref')).join()).toMatch(/出どころは/)
    expect(errorsOf(plan('read.a.b.c')).join()).toMatch(/出どころは/)
    expect(errorsOf(plan('read')).join()).toMatch(/出どころは/)
    expect(errorsOf(plan('read.entries.entry_ref, read.entries.entry_ref')).join()).toMatch(/重ねずに/)
    expect(errorsOf(withEntry('plan', `      plan:\n        label: 申込\n        call: plan_status\n        id_from: []\n        owner: person_ref\n`)).join()).toMatch(/id_from は/)
    const sources = Array.from({ length: 21 }, (_, i) => `read.f${i}`).join(', ')
    expect(errorsOf(plan(sources)).join()).toMatch(/20 個まで/)
  })

  it('a person\'s read names its owner and needs the work\'s whose; a read about nobody names neither', () => {
    expect(errorsOf(withEntry('person', `      person:\n        label: 本人\n        call: person_profile\n        id: whose\n`)).join()).toMatch(/owner（答えのどの項目/)
    expect(errorsOf(withEntry('plan', `      plan:\n        label: 申込\n        call: plan_status\n        id_from: [read.entries.entry_ref]\n`)).join()).toMatch(/owner（答えのどの項目/)
    expect(errorsOf(BUSINESS.replace('    whose: person_ref\n', '')).join()).toMatch(/whose（だれのことか）が要ります/)
    expect(errorsOf(BUSINESS.replace('    whose: person_ref\n', '    whose: person.ref\n')).join()).toMatch(/whose は、仕事の read が返す項目名/)
    expect(errorsOf(BUSINESS.replace(CONTEXT, `    whose: person_ref\n    context: {}\n`)).join()).toMatch(/context は/)
    expect(errorsOf(withEntry('manual_index', `      manual_index:\n        label: 目次\n        call: help_index\n        owner: person_ref\n`)).join()).toMatch(/owner は、本人につながる読み/)
    // The person's id is the server's to fill: `id` names nothing else, and does not go with id_from.
    expect(errorsOf(withEntry('person', `      person:\n        label: 本人\n        call: person_profile\n        id: person_ref\n        owner: person_ref\n`)).join()).toMatch(/id は whose だけ/)
    expect(errorsOf(withEntry('plan', `      plan:\n        label: 申込\n        call: plan_status\n        id: whose\n        id_from: [read.entries.entry_ref]\n        owner: person_ref\n`)).join()).toMatch(/一緒に書けません/)
    expect(errorsOf(withEntry('person', `      person:\n        label: 本人\n        call: person_profile\n        id: whose\n        part: page\n        owner: person_ref\n`)).join()).toMatch(/part は書けません/)
  })

  it('names, labels and closed keys only', () => {
    const entry = (name: string) => withEntry('manual_index', `      ${name}:\n        label: 目次\n        call: help_index\n`)
    expect(errorsOf(entry('read')).join()).toMatch(/read \/ whose は使えません/)
    expect(errorsOf(entry('whose')).join()).toMatch(/read \/ whose は使えません/)
    expect(errorsOf(entry('Index')).join()).toMatch(/名前は英小文字/)
    expect(errorsOf(entry('1index')).join()).toMatch(/名前は英小文字/)
    expect(errorsOf(withEntry('manual_index', `      manual_index:\n        label: 目次\n        call: help_index\n        when: urgent\n`)).join()).toMatch(/条件は書けません/)
    expect(errorsOf(withEntry('manual_index', `      manual_index:\n        label: "目次\\nもう1行"\n        call: help_index\n`)).join()).toMatch(/label は1行/)
    expect(errorsOf(withEntry('manual_index', `      manual_index:\n        label: 目次\n        call: help_index\n        part: chapter\n`)).join()).toMatch(/part は page/)
    const many = Array.from({ length: 21 }, (_, i) => `      m${i}:\n        label: 目次\n        call: help_index\n`).join('')
    expect(errorsOf(BUSINESS.replace(CONTEXT, `    context:\n${many}`)).join()).toMatch(/20 個まで/)
    expect(errorsOf(BUSINESS.replace(CONTEXT, `    context:\n${many.split('      m20:')[0]}`))).toEqual([])
  })

  it('limits stay within the core\'s maxima: above is refused, never clamped; left out is the maximum', () => {
    expect(errorsOf(BUSINESS.replace('limits: { reads: 10, chars: 50000 }', 'limits: 10')).join()).toMatch(/limits は \{ reads, chars \}/)
    const limits = (v: string) => errorsOf(BUSINESS.replace('limits: { reads: 10, chars: 50000 }', `limits: ${v}`)).join()
    expect(limits(`{ reads: ${WORK_CONTEXT_LIMITS_MAX.reads}, chars: ${WORK_CONTEXT_LIMITS_MAX.chars} }`)).toBe('')
    expect(limits(`{ reads: ${WORK_CONTEXT_LIMITS_MAX.reads + 1} }`)).toMatch(/reads は 1〜25/)
    expect(limits(`{ chars: ${WORK_CONTEXT_LIMITS_MAX.chars + 1} }`)).toMatch(/chars は 1〜200000/)
    expect(limits('{ reads: 0 }')).toMatch(/reads は/)
    expect(limits('{ reads: 1.5 }')).toMatch(/reads は/)
    expect(limits('{ reads: many }')).toMatch(/reads は/)
    expect(limits('{ reads: 3, per_minute: 9 }')).toMatch(/per_minute/)
    expect(workContextLimits({})).toEqual(WORK_CONTEXT_LIMITS_MAX)
    const r = combine(BUSINESS.replace('limits: { reads: 10, chars: 50000 }', 'limits: { reads: 3 }'))
    expect(r.ok && workContextLimits(r.value.manifest.works!.reply)).toEqual({ reads: 3, chars: WORK_CONTEXT_LIMITS_MAX.chars })
  })
})

describe('the reads around a work against the connector', () => {
  const entry = (name: string, lines: string) => withEntry(name, `      ${name}:\n        label: 読む\n${lines}`)

  it('only a read the plugin uses, never an act, a search, or a work\'s own read or write', () => {
    expect(errorsOf(entry('manual_index', '        call: other_call\n')).join()).toMatch(/calls で使う呼び出しではありません/)
    expect(errorsOf(entry('manual_index', '        call: read_thread\n')).join()).toMatch(/仕事の read \/ write/)
    expect(errorsOf(entry('manual_index', '        call: create_draft\n')).join()).toMatch(/仕事の read \/ write/)
    expect(errorsOf(entry('manual_index', '        call: tag_thread\n')).join()).toMatch(/読む呼び出し（read か document）だけ/)
    // A search takes personal data in its body: it is how someone is found, never a read around a work.
    expect(errorsOf(entry('manual_index', '        call: plan_search\n')).join()).toMatch(/読む呼び出し（read か document）だけ/)
    expect(errorsOf(entry('person', '        call: plan_search\n        id: whose\n        owner: person_ref\n')).join()).toMatch(/読む呼び出し（read か document）だけ/)
  })

  it('a person\'s read is a plain read with {id} the only required input and a real owner field', () => {
    // A document's page builds its link from the raw answer: never a person's read.
    expect(errorsOf(entry('person', '        call: help\n        id: whose\n        owner: person_ref\n')).join()).toMatch(/read の呼び出しだけです（document/)
    expect(errorsOf(entry('person', '        call: help_index\n        id: whose\n        owner: title\n')).join()).toMatch(/道に \{id\} のある/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace('      include_notes: { kind: boolean, class: normal, required: false }', '      include_notes: { kind: boolean, class: normal }')).join()).toMatch(/ほかの必須の入力（include_notes）/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace('      include_notes: { kind: boolean, class: normal, required: false }', '      include_notes: { kind: boolean, class: normal, required: false }\n      as_ref: { kind: id, class: normal, required: false }')).join()).toMatch(/ほかの番号の入力（as_ref）/)
    expect(errorsOf(entry('person', '        call: person_profile\n        id: whose\n        owner: nothing\n')).join()).toMatch(/owner「nothing」/)
    expect(errorsOf(entry('person', '        call: person_profile\n        id: whose\n        owner: plans\n')).join()).toMatch(/owner「plans」/)
    expect(errorsOf(entry('person', '        call: person_profile\n        id: whose\n        owner: name\n')).join()).toMatch(/owner「name」/)
    expect(errorsOf(entry('plan', '        call: plan_status\n        id_from: [person.plan_ref]\n        owner: pay_link\n')).join()).toMatch(/owner「pay_link」/)
  })

  it('send_whose names an id input of the call the server fills with the person too; nothing else may name a person', () => {
    // The outside's own owner check (2026-12-05): an optional id input on both person reads.
    const asRef = (required: string) => CONNECTOR
      .replace('      include_notes: { kind: boolean, class: normal, required: false }', `      include_notes: { kind: boolean, class: normal, required: false }\n      as_ref: { kind: id, class: normal${required} }`)
      .replace('    path: "/plans/{id}"\n    inputs:\n      id: { kind: id, class: normal }\n', `    path: "/plans/{id}"\n    inputs:\n      id: { kind: id, class: normal }\n      as_ref: { kind: id, class: normal${required} }\n`)
    const sends = BUSINESS
      .replace('        id: whose\n        owner: person_ref\n', '        id: whose\n        owner: person_ref\n        send_whose: as_ref\n')
      .replace('        id_from: [read.entries.entry_ref, person.plans.plan_ref, person.plan_ref]\n        owner: person_ref\n', '        id_from: [read.entries.entry_ref, person.plans.plan_ref, person.plan_ref]\n        owner: person_ref\n        send_whose: as_ref\n')
      .replace('        id_from: [person.plan_ref]\n        owner: person_ref\n', '        id_from: [person.plan_ref]\n        owner: person_ref\n        send_whose: as_ref\n')
    expect(errorsOf(sends, asRef(', required: false'))).toEqual([])
    const r = combine(sends, asRef(', required: false'))
    expect(r.ok && r.value.manifest.works!.reply.context!.person).toMatchObject({ kind: 'whose', sendWhose: 'as_ref' })
    expect(r.ok && r.value.manifest.works!.reply.context!.plan).toMatchObject({ kind: 'from', sendWhose: 'as_ref' })
    // A required one too: the server fills it.
    expect(errorsOf(sends, asRef(''))).toEqual([])
    // Not named: an id input the server does not fill stays refused, required or not.
    expect(errorsOf(BUSINESS, asRef(', required: false')).join()).toMatch(/ほかの番号の入力（as_ref）/)
    expect(errorsOf(BUSINESS, asRef('')).join()).toMatch(/ほかの必須の入力（as_ref）/)
    // Only an id input the call has; never `{id}` (already the server's), never a read about nobody.
    expect(errorsOf(sends, CONNECTOR).join()).toMatch(/send_whose「as_ref」は、この呼び出しの番号の入力/)
    const personSends = (v: string) => withEntry('person', `      person:\n        label: 本人\n        call: person_profile\n        id: whose\n        owner: person_ref\n        send_whose: ${v}\n`)
    expect(errorsOf(personSends('include_notes')).join()).toMatch(/send_whose「include_notes」は、この呼び出しの番号の入力/)
    expect(errorsOf(personSends('id')).join()).toMatch(/send_whose は、本人の番号をサーバーが入れる/)
    expect(errorsOf(personSends('as.ref')).join()).toMatch(/send_whose は、本人の番号をサーバーが入れる/)
    expect(errorsOf(withEntry('manual_index', '      manual_index:\n        label: 目次\n        call: help_index\n        send_whose: topic\n')).join()).toMatch(/send_whose は、本人につながる読み/)
  })

  it('whose is a plain id field at the top of the work\'s read answer, never outside text or sensitive', () => {
    const whose = (f: string) => errorsOf(BUSINESS.replace('    whose: person_ref\n', `    whose: ${f}\n`)).join()
    expect(whose('thread_ref')).toBe('')
    expect(whose('nothing')).toMatch(/whose「nothing」/)
    expect(whose('asked_ref')).toMatch(/whose「asked_ref」/) // the inquirer's own writing
    expect(whose('card_ref')).toMatch(/whose「card_ref」/)
    expect(whose('entries')).toMatch(/whose「entries」/)
    expect(whose('status')).toMatch(/whose「status」/) // keep: summary
  })

  it('an id comes only from a declared id field of its source', () => {
    const plan = (src: string) => errorsOf(entry('plan', `        call: plan_status\n        id_from: [${src}]\n        owner: person_ref\n`)).join()
    expect(plan('read.thread_ref')).toBe('')
    expect(plan('read.nothing')).toMatch(/id_from「read.nothing」/)
    expect(plan('read.card_ref')).toMatch(/id_from「read.card_ref」/)
    expect(plan('read.asked_ref')).toMatch(/id_from「read.asked_ref」/)
    expect(plan('read.entries.entry_note')).toMatch(/id_from「read.entries.entry_note」/)
    expect(plan('read.entries')).toMatch(/id_from「read.entries」/)
    expect(plan('read.thread_ref.entry_ref')).toMatch(/id_from「read.thread_ref.entry_ref」/)
    expect(plan('person.name')).toMatch(/id_from「person.name」/)
  })

  it('a read about nobody takes no person\'s id, carries nothing personal or sensitive, and the AI is already among its who', () => {
    expect(errorsOf(entry('manual_index', '        call: plan_status\n')).join()).toMatch(/道に \{id\} のある呼び出しは、本人につながる読み/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace('      topic: { kind: text, class: normal, required: false }', '      topic: { kind: id, class: normal, required: false }')).join()).toMatch(/番号の入力（topic）/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace('      title: { class: normal, keep: summary }', '      title: { class: personal, keep: summary }')).join()).toMatch(/personal \/ sensitive の項目を返す/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace('        body: { class: normal, keep: none }', '        body: { class: sensitive, keep: none }')).join()).toMatch(/personal \/ sensitive の項目を返す/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace('        page_ref: { class: normal, keep: pointer }', '        page_ref: { class: normal, keep: pointer }\n        hits:\n          each:\n            who_ref: { class: personal, keep: pointer }')).join()).toMatch(/personal \/ sensitive の項目を返す/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace('        q: { kind: text, class: normal }', '        q: { kind: text, class: personal }')).join()).toMatch(/personal \/ sensitive の入力/)
    expect(errorsOf(BUSINESS, CONNECTOR.replace('        q: { kind: text, class: normal }', '        q: { kind: text, class: normal }\n        person: { kind: id, class: normal }')).join()).toMatch(/番号の入力（person）/)
    expect(errorsOf(BUSINESS.replace('  help_index: { who: ["role:support", ai] }', '  help_index: { who: ["role:support"] }')).join()).toMatch(/who に ai がある/)
    // A page's own {id} is a page number; any other part with an {id} takes an id the AI chooses.
    expect(errorsOf(BUSINESS, CONNECTOR.replace('      path: /help/search\n', '      path: "/help/{id}/search"\n').replace('        q: { kind: text, class: normal }', '        id: { kind: id, class: normal }\n        q: { kind: text, class: normal }')).join()).toMatch(/番号の入力（id）/)
    expect(errorsOf(entry('manual_index', '        call: help\n')).join()).toMatch(/part（page \/ list \/ search）/)
    expect(errorsOf(entry('manual_index', '        call: help\n        part: list\n')).join()).toMatch(/list はありません/)
    expect(errorsOf(entry('manual_index', '        call: help_index\n        part: page\n')).join()).toMatch(/part は document/)
  })
})

describe('the pure rules of the reads around a work', () => {
  const W = 'pABC'
  it('whose work it is: the plain id in the declared field, never outside text or anything else', () => {
    const w = reply()
    expect(workWhose(w, { person_ref: W, asked_ref: 'pOTHER' })).toBe(W)
    expect(workWhose(w, { asked_ref: 'pOTHER' })).toBeNull()
    expect(workWhose(w, { person_ref: { outsideText: W, instructionLike: [] } })).toBeNull()
    expect(workWhose(w, { person_ref: 'a b' })).toBeNull()
    expect(workWhose(w, null)).toBeNull()
    expect(workWhose({}, { person_ref: W })).toBeNull()
  })

  it('an answer is the person\'s only when its owner field is exactly the person', () => {
    const c = reply().context!
    expect(ownerMatches(c.person, { person_ref: W }, W)).toBe(true)
    expect(ownerMatches(c.plan, { person_ref: W }, W)).toBe(true)
    expect(ownerMatches(c.person, { person_ref: 'pOTHER' }, W)).toBe(false)
    expect(ownerMatches(c.person, {}, W)).toBe(false)
    expect(ownerMatches(c.person, { person_ref: { outsideText: W, instructionLike: [] } }, W)).toBe(false)
    expect(ownerMatches(c.person, { person_ref: W }, null)).toBe(false)
    expect(ownerMatches(c.person, {}, null)).toBe(false)
    expect(ownerMatches(c.manual_index, { person_ref: W }, W)).toBe(false)
  })

  it('an answer adds only the declared fields\' plain ids, only with a person, only from a whose read that is theirs', () => {
    const w = reply()
    const read = { thread_ref: 't1', person_ref: W, entries: [{ entry_ref: 'e1', entry_note: { outsideText: 'e9', instructionLike: [] } }, { entry_ref: 'e1' }, { entry_ref: 'e 2' }, { entry_ref: 'e3' }] }
    expect(workContextIds(w, 'read', read, W)).toEqual([{ source: 'read', field: 'entries.entry_ref', value: 'e1' }, { source: 'read', field: 'entries.entry_ref', value: 'e3' }])
    // No person: nothing is remembered (memo §5-3).
    expect(workContextIds(w, 'read', read, null)).toEqual([])
    // A read answer naming another person (or none) adds nothing under the person fixed before.
    expect(workContextIds(w, 'read', { ...read, person_ref: 'pOTHER' }, W)).toEqual([])
    expect(workContextIds(w, 'read', { entries: read.entries }, W)).toEqual([])
    const person = { person_ref: W, plan_ref: 'p1', plans: [{ plan_ref: 'p2' }], name: { outsideText: 'p3', instructionLike: [] } }
    expect(workContextIds(w, 'person', person, W)).toEqual([
      { source: 'person', field: 'plans.plan_ref', value: 'p2' }, { source: 'person', field: 'plan_ref', value: 'p1' },
    ])
    // Someone else's answer adds nothing.
    expect(workContextIds(w, 'person', { ...person, person_ref: 'pOTHER' }, W)).toEqual([])
    expect(workContextIds(w, 'person', { plan_ref: 'p1' }, W)).toEqual([])
    // A second hop's or a search's answer is never a source, whatever it holds.
    expect(workContextIds(w, 'plan', { person_ref: W, related_ref: 'r1', plan_ref: 'p9' }, W)).toEqual([])
    expect(workContextIds(w, 'manual_search', { page_ref: 'x1', plan_ref: 'p9' }, W)).toEqual([])
    // Even a hand-made declaration naming a from read as a source (the parser refuses it) adds nothing: one hop.
    const deep: WorkUse = { ...w, context: { ...w.context!, deeper: { kind: 'from', label: 'x', call: 'plan_status', owner: 'person_ref', idFrom: [{ from: 'plan', list: null, field: 'related_ref' }] } } }
    expect(workContextIds(deep, 'plan', { person_ref: W, related_ref: 'r1' }, W)).toEqual([])
  })

  it('an id may be read through a from read only when seen in that read\'s own sources', () => {
    const w = reply()
    const seen = [...workContextIds(w, 'read', { person_ref: W, entries: [{ entry_ref: 'e1' }] }, W), ...workContextIds(w, 'person', { person_ref: W, plan_ref: 'p1' }, W)]
    expect(contextIdSeen(w, 'plan', 'e1', seen)).toBe(true)
    expect(contextIdSeen(w, 'plan', 'p1', seen)).toBe(true)
    expect(contextIdSeen(w, 'plan_again', 'p1', seen)).toBe(true)
    // `plan_again` names only person.plan_ref: an id seen in the read's entries is not its to take.
    expect(contextIdSeen(w, 'plan_again', 'e1', seen)).toBe(false)
    expect(contextIdSeen(w, 'plan', 'e2', seen)).toBe(false)
    // The same value under another field or source does not count.
    expect(contextIdSeen(w, 'plan', 'x1', [{ source: 'read', field: 'thread_ref', value: 'x1' }, { source: 'manual_search', field: 'entries.entry_ref', value: 'x1' }])).toBe(false)
    expect(contextIdSeen(w, 'person', 'e1', seen)).toBe(false)
    expect(contextIdSeen(w, 'manual_index', 'e1', seen)).toBe(false)
    expect(contextIdSeen(w, 'nothing', 'e1', seen)).toBe(false)
    // Only a plain id is ever an id to read, whatever a row holds.
    expect(contextIdSeen(w, 'plan', 'e 1', [{ source: 'read', field: 'entries.entry_ref', value: 'e 1' }])).toBe(false)
  })
})
