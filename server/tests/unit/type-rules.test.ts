/**
 * A type's `rules` (shared/core/type-rules.ts): how they are written and refused, when one speaks, and what a write is
 * told it breaks — everything missing at once, with the fields a screen can ask for.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { validatePluginPackage } from '../../shared/core/plugins'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { compareTypeDefinitions, parseTypeFile, storedTypeDefinition, type TypeDefinition } from '../../shared/core/record-types'
import { SOURCE_FIELD_NAMES } from '../../src/services/source-fields'
import { HIDDEN_FROM_SOME, RULES_NOT_SHOWN, loosenedRules, okByLabel, okNeededBy, ruleRefusal, shownRulesOnly, rulesBrokenBy, rulesUnmetBy, unmetRules } from '../../shared/core/type-rules'

const RULES = `rules:
  checked_first:
    when: { probability: { in: [p70, p80] } }
    need: { budget_known: true, next_step: { filled: true }, seats: { gte: 10, lt: 100 } }
    say: 70%以上にするには、予算・次の一歩・席数を確かめてください
  big_deal:
    when: { probability: p80, amount: { gte: 5000000 } }
    need: { quote_checked: true }
    say: 500万円以上は、見積もりを確かめてください`
const file = (rules: string) => `---
label: 案件
version: 1
storage: server
fields:
  probability:   { label: 確度, kind: choice, options: [p10, p70, p80], source: server }
  budget_known:  { label: 予算を聞いた, kind: boolean, source: server }
  quote_checked: { label: 見積もりを確かめた, kind: boolean, source: server }
  next_step:     { label: 次の一歩, kind: text, source: server }
  seats:         { label: 席数, kind: number, source: server }
  amount:        { label: 金額, kind: number, source: server, money: true }
  since:         { label: 始めた日, kind: date, source: server }
  owner:         { label: 責任者, kind: person, source: server }
  memo:          { label: メモ, kind: text, source: file }
states: [open]
${rules}
---
`
const read = (rules: string) => parseTypeFile('deal', file(rules), { rules: true })
const typeOf = (rules: string): TypeDefinition => {
  const r = read(rules)
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.definition
}
const deal = typeOf(RULES)
const MET = { probability: 'p70', budget_known: true, next_step: '見積もり', seats: 10 }
const brief = (l: ReturnType<typeof unmetRules>) => l.map(b => [b.rule, ...b.missing.map(m => `${m.field}:${m.why}`)])

describe('how rules are written', () => {
  it('is not about a field only some of the record\'s readers are shown', () => {
    expect([...HIDDEN_FROM_SOME].sort()).toEqual([...SOURCE_FIELD_NAMES].sort())
    const r = parseTypeFile('deal', file('rules:\n  r: { when: { probability: p70 }, need: { basis: { filled: true } }, say: 見本 }').replace('  memo: ', '  basis:         { label: 引用, kind: text, source: server }\n  memo: '), { rules: true })
    expect(r.ok ? [] : r.errors).toEqual([expect.stringContaining('「basis」は書けません')])
  })

  it('is refused, like any unknown key, by a reader that does not say it holds rules', () => {
    const r = parseTypeFile('deal', file(RULES))
    expect(r.ok ? [] : r.errors).toEqual(['知らない項目「rules」があります'])
  })

  it('leaves a type without rules exactly as it was, and survives being stored', () => {
    expect('rules' in typeOf('')).toBe(false)
    expect(storedTypeDefinition(JSON.stringify(deal))).toEqual(deal)
    expect(coreTypeDefinitions().some(t => t.rules)).toBe(false)
  })

  const one = (when: string, need: string, rest = 'say: 見本') => `rules:\n  r:\n    when: ${when}\n    need: ${need}\n    ${rest}`
  it.each([
    ['a field the type does not have', one('{ rank: a }', '{ budget_known: true }'), /when の「rank」は、この型の欄/],
    ['a field read from the file', one('{ probability: p80 }', '{ memo: { filled: true } }'), /need の「memo」は、この型の欄（source: server）ではありません/],
    ['a value that is no option', one('{ probability: p90 }', '{ budget_known: true }'), /「probability」の値が、欄の種類（p10 \/ p70 \/ p80）と合いません/],
    ['a value of another kind', one('{ seats: { gte: "10" } }', '{ budget_known: true }'), /「seats」の値が、欄の種類（number）と合いません/],
    ['an empty value', one('{ probability: null }', '{ budget_known: true }'), /値が、欄の種類/],
    ['a day that is none', one('{ probability: p80 }', '{ since: { gte: "2026-02-30" } }'), /「since」の値が、欄の種類（date）と合いません/],
    ['a part of a yen', one('{ amount: 0.5 }', '{ budget_known: true }'), /「amount」の値が、欄の種類/],
    ['blank text', one('{ next_step: " " }', '{ budget_known: true }'), /「next_step」の値が、欄の種類/],
    ['rules with nothing in them', 'rules: {}', /rules は「決まりの名前/],
    ['rules left empty', 'rules:', /rules は「決まりの名前/],
    ['a choice compared by size', one('{ probability: { gte: p70 } }', '{ budget_known: true }'), /大きさで比べられません/],
    ['a person compared with a value', one('{ probability: p80 }', '{ owner: suzuki }'), /値と比べられません。書けるのは \{ filled: true \}/],
    ['filled in when', one('{ seats: { filled: true } }', '{ budget_known: true }'), /when の「seats」に filled は書けません/],
    ['filled: false', one('{ probability: p80 }', '{ seats: { filled: false } }'), /\{ filled: true \} とだけ書きます/],
    ['an unknown comparison', one('{ seats: { over: 3 } }', '{ budget_known: true }'), /比べ方は eq \/ ne/],
    ['one field on both sides', one('{ probability: p80, seats: 3 }', '{ seats: 4 }'), /「seats」が when と need の両方/],
    ['no when', one('{}', '{ budget_known: true }'), /when は「欄の名前: 値」の形で、1つは/],
    ['no need', one('{ probability: p80 }', '{}'), /need は「欄の名前: 値」の形で、1つは/],
    ['no words for the person', one('{ probability: p80 }', '{ budget_known: true }', 'say: ""'), /say（どうすればよいか/],
    ['a key of another kind of rule', one('{ probability: p80 }', '{ budget_known: true }', 'say: 見本\n    then: { notify: owner }'), /知らない項目「then」/],
  ])('refuses %s, naming it', (_what, rules, message) => {
    const r = read(rules)
    expect(r.ok ? '' : r.errors.join('\n')).toMatch(message)
  })
})

describe('when a rule speaks', () => {
  it('says everything missing of every rule at once, with what each field must be', () => {
    const broken = unmetRules(deal, { probability: 'p80', amount: 6000000, seats: 100 })
    expect(brief(broken)).toEqual([
      ['checked_first', 'budget_known:need', 'next_step:need', 'seats:need'],
      ['big_deal', 'quote_checked:need'],
    ])
    expect(broken[0].say).toContain('予算・次の一歩・席数')
    expect(broken[0].missing[2]).toEqual({ field: 'seats', label: '席数', kind: 'number', why: 'need', want: [{ op: 'gte', value: 10 }, { op: 'lt', value: 100 }] })
  })

  it('is silent when met, when a field of `when` does not match, and when none of them is filled', () => {
    for (const v of [MET, { probability: 'p10' }, {}, { budget_known: false }, { probability: 'p10', amount: null }]) expect(unmetRules(deal, v)).toEqual([])
  })

  it('counts a half-filled `when` as not met, asking for the empty field', () => {
    expect(brief(unmetRules(deal, { ...MET, probability: 'p80', quote_checked: true }))).toEqual([['big_deal', 'amount:undecided']])
  })

  it('takes blank text as empty', () => {
    expect(brief(unmetRules(deal, { ...MET, next_step: ' ' }))).toEqual([['checked_first', 'next_step:need']])
  })
})

describe('what a write is refused for', () => {
  const OLD = { probability: 'p70', budget_known: false }

  it('a record being made is judged whole', () => {
    expect(brief(rulesBrokenBy(deal, null, OLD))).toEqual([['checked_first', 'budget_known:need', 'next_step:need', 'seats:need']])
  })

  it('a record of before the rule can have other fields changed, and be put right one field at a time', () => {
    expect(rulesBrokenBy(deal, OLD, { ...OLD, owner: 'suzuki' })).toEqual([])
    expect(rulesBrokenBy(deal, OLD, { ...OLD, budget_known: true })).toEqual([])
    expect(rulesBrokenBy(deal, OLD, { ...OLD, probability: 'p10' })).toEqual([])
  })

  it('a rule of three conditions, two of them empty, can be filled one at a time; the one that decides it is judged whole', () => {
    const three = typeOf('rules:\n  r: { when: { probability: p80, seats: { gte: 10 }, amount: { gte: 100 } }, need: { budget_known: true }, say: 見本 }')
    const old = { probability: 'p80' }
    expect(rulesBrokenBy(three, old, { ...old, seats: 20 })).toEqual([])
    expect(brief(rulesBrokenBy(three, { ...old, seats: 20 }, { ...old, seats: 20, amount: 200 }))).toEqual([['r', 'budget_known:need']])
    expect(brief(rulesBrokenBy(three, {}, old))).toEqual([['r', 'seats:undecided', 'amount:undecided', 'budget_known:need']])
  })

  it('a field wrong in one way is not made wrong in another', () => {
    const few = { ...MET, seats: 5 }
    expect(rulesBrokenBy(deal, few, { ...few, seats: 6 })).toEqual([])
    expect(brief(rulesBrokenBy(deal, few, { ...few, seats: 150 }))).toEqual([['checked_first', 'seats:need']])
  })

  it('moving into the rule, or undoing what met it, is refused', () => {
    expect(brief(rulesBrokenBy(deal, { probability: 'p10', budget_known: true }, { probability: 'p70', budget_known: true }))).toEqual([['checked_first', 'next_step:need', 'seats:need']])
    // Also a record that did not meet it before: its value is being chosen again now.
    expect(rulesBrokenBy(deal, { ...OLD, amount: 1 }, { ...OLD, amount: 1, probability: 'p80' }).map(b => b.rule)).toEqual(['checked_first'])
    expect(brief(rulesBrokenBy(deal, MET, { ...MET, budget_known: false }))).toEqual([['checked_first', 'budget_known:need']])
    expect(brief(rulesBrokenBy(deal, { ...MET, probability: 'p80', amount: 100 }, { ...MET, probability: 'p80', amount: 6000000 }))).toEqual([['big_deal', 'quote_checked:need']])
  })
})

describe('a rule changed by a newer definition', () => {
  const next = (from: string, to: string) => loosenedRules(deal, typeOf(RULES.replace(from, to)))

  it('is said when it may stop less', () => {
    expect(loosenedRules(deal, typeOf(''))).toEqual([{ rule: 'checked_first', gone: true }, { rule: 'big_deal', gone: true }])
    expect(next('budget_known: true, ', '')).toEqual([{ rule: 'checked_first', gone: false }])
    expect(next('in: [p70, p80]', 'in: [p80]')).toEqual([{ rule: 'checked_first', gone: false }])
    expect(next('probability: p80, amount', 'amount')).toEqual([{ rule: 'big_deal', gone: false }])
    expect(next('probability: p80, amount', 'probability: p80, seats: 3, amount')).toEqual([{ rule: 'big_deal', gone: false }])
  })

  it('is not when it stops the same or more, or says it in other words', () => {
    expect(next('probability: p80,', 'probability: { in: [p70, p80] },')).toEqual([])
    expect(next('need: { quote_checked: true }', 'need: { quote_checked: true, seats: 3 }')).toEqual([])
    expect(next('500万円以上は、', '')).toEqual([])
    expect(next('next_step: { filled: true }', 'next_step: 見積もり')).toEqual([])
    expect(next('need: { quote_checked: true }', 'need: { quote_checked: true }\n    ok_by: admin')).toEqual([])
  })

  it('is a change of the definition (a higher version), never a breaking one', () => {
    const c = compareTypeDefinitions(typeOf(''), deal)
    expect([c.breaking, c.changed, c.versionProblem !== null]).toEqual([[], true, true])
  })
})

const OK_RULE = `rules:
  high_needs_ok:
    when: { probability: p80 }
    ok_by: role:sales_manager
    say: 確度80%には、責任者の OK が要ります
  checked:
    when: { probability: p70 }
    need: { next_step: { filled: true } }
    ok_by: dept_manager
    say: 70%には次の一歩と、部署の管理役の OK が要ります`

describe('a rule that needs someone\'s OK (ok_by)', () => {
  it('is written as a role, dept_manager or admin; need may be left out then, and anything else is refused', () => {
    expect(typeOf(OK_RULE).rules!.high_needs_ok).toMatchObject({ okBy: 'role:sales_manager', need: [] })
    for (const bad of ['role:Manager', 'manager', 'self', '3', 'other:self', 'other:other:admin', 'other:']) {
      expect(read(OK_RULE.replace('role:sales_manager', bad)).ok ? [] : (read(OK_RULE.replace('role:sales_manager', bad)) as { errors: string[] }).errors).toContain(
        '決まり「high_needs_ok」の ok_by は role:<役割の名前>・dept_manager・admin のどれかで書いてください（頼んだ本人の OK を認めないときは、頭に other: を付けます）')
    }
    for (const by of ['other:role:sales_manager', 'other:dept_manager', 'other:admin']) expect(typeOf(OK_RULE.replace('role:sales_manager', by)).rules!.high_needs_ok.okBy).toBe(by)
    expect(read(OK_RULE.replace('    ok_by: role:sales_manager\n', '')).ok).toBe(false)
  })

  it('`other:` added is a tighter rule, taken away a looser one', () => {
    const [plain, other] = [typeOf(OK_RULE), typeOf(OK_RULE.replace('role:sales_manager', 'other:role:sales_manager'))]
    expect(loosenedRules(plain, other)).toEqual([])
    expect(loosenedRules(other, plain)).toEqual([{ rule: 'high_needs_ok', gone: false }])
    expect(loosenedRules(plain, typeOf(OK_RULE.replace('role:sales_manager', 'other:role:other_role')))).toHaveLength(1)
  })

  it('is needed by a write that changes a field of `when` into it; not by one that leaves it, nor by other fields', () => {
    const t = typeOf(OK_RULE)
    expect(okNeededBy(t, { probability: 'p10' }, { probability: 'p80' })).toEqual([{ rule: 'high_needs_ok', by: 'role:sales_manager' }])
    expect(okNeededBy(t, null, { probability: 'p80' })).toEqual([{ rule: 'high_needs_ok', by: 'role:sales_manager' }])
    expect(okNeededBy(t, { probability: 'p80' }, { probability: 'p80', seats: 3 })).toEqual([])
    expect(okNeededBy(t, { probability: 'p80' }, { probability: 'p10' })).toEqual([])
    expect(okNeededBy(t, { probability: null }, { probability: null })).toEqual([])
  })

  it('is refused with who must say OK by their name, together with what is missing; an OK given counts only for its rule', () => {
    const t = typeOf(OK_RULE)
    const labels = (role: string) => (role === 'sales_manager' ? '営業の責任者' : null)
    const refusal = (okGiven?: Set<string>) => ruleRefusal({ ...t, actions: {} }, rulesUnmetBy(t, { probability: 'p10' }, { probability: 'p70' }, okGiven), {
      gives: () => true, ai: true, okLabel: by => okByLabel(by, labels),
    })
    const r = refusal()
    expect(r.unmet).toEqual([expect.objectContaining({ rule: 'checked', ok: { by: 'dept_manager', label: '部署の管理役' }, missing: [expect.objectContaining({ field: 'next_step' })] })])
    expect(r.error).toBe('70%には次の一歩と、部署の管理役の OK が要ります（足りない欄: 次の一歩。部署の管理役の OK が要ります。いまはこの画面から頼めないので、部署の管理役の人に直してもらってください）\n分からない欄は推測で入れず、本人に確かめてください。\nOK は、決められた人が ACB の画面で出します。')
    expect(refusal(new Set(['checked'])).unmet).toEqual([expect.not.objectContaining({ ok: expect.anything() })])
    expect(rulesUnmetBy(t, { probability: 'p10' }, { probability: 'p80' }, new Set(['checked']))).toEqual([expect.objectContaining({ rule: 'high_needs_ok', ok: 'role:sales_manager', missing: [] })])
    expect(rulesUnmetBy(t, { probability: 'p10' }, { probability: 'p80' }, new Set(['high_needs_ok']))).toEqual([])
    expect(okByLabel('role:sales_manager', labels)).toBe('営業の責任者')
    expect(okByLabel('role:gone', labels)).toBe('担当の役割')
  })

  it('to a screen shown only some fields: an OK rule whose `when` reads a field not shown is left out for the one line; one on shown fields keeps its OK words', () => {
    const t = typeOf(OK_RULE)
    const labels = (role: string) => (role === 'sales_manager' ? '営業の責任者' : null)
    const refused = ruleRefusal({ ...t, actions: {} }, rulesUnmetBy(t, { probability: 'p10' }, { probability: 'p80' }), {
      gives: () => true, ai: false, okLabel: by => okByLabel(by, labels),
    })
    expect(refused.unmet.map(u => u.rule)).toEqual(['high_needs_ok'])
    // 確度 not shown: neither the rule nor its OK nor who gives it is said — only that there are rules on fields not shown.
    const hidden = shownRulesOnly(refused, t.rules, f => f !== 'probability')
    expect(hidden).toMatchObject({ unmet: [], error: RULES_NOT_SHOWN })
    expect(JSON.stringify(hidden)).not.toMatch(/営業の責任者|sales_manager|OK/)
    // Every field of both rules shown: the refusal as the engine said it, its OK words too.
    const shown = shownRulesOnly(refused, t.rules, f => ['probability', 'next_step'].includes(f))
    expect(shown).toEqual(refused)
    expect(shown.error).toBe('確度80%には、責任者の OK が要ります（営業の責任者の OK が要ります。いまはこの画面から頼めないので、営業の責任者の人に直してもらってください）')
  })

  it('taking ok_by away, or naming another, may stop less', () => {
    expect(loosenedRules(typeOf(OK_RULE), typeOf(OK_RULE.replace('    ok_by: role:sales_manager\n', '    need: { seats: { gte: 1 } }\n')))).toEqual([{ rule: 'high_needs_ok', gone: false }])
    expect(loosenedRules(typeOf(OK_RULE), typeOf(OK_RULE.replace('role:sales_manager', 'dept_manager')))).toEqual([{ rule: 'high_needs_ok', gone: false }])
    expect(loosenedRules(typeOf(OK_RULE), typeOf(OK_RULE))).toEqual([])
  })
})

describe('a package whose rule names who must say OK', () => {
  it('names a role the plugin declares', () => {
    const FLOW = join(__dirname, '../fixtures/plugins/sample-flow')
    const deal = readFileSync(join(FLOW, 'types/deal.md'), 'utf8').replace(/\nfinal: \[won, lost\]\n---/, '\nfinal: [won, lost]\nrules:\n  big:\n    when: { stage: final }\n    ok_by: role:ROLE\n    say: 最終には責任者の OK が要ります\n---')
    const pkg = (role: string) => validatePluginPackage({
      manifest: readFileSync(join(FLOW, 'plugin.yaml'), 'utf8'), typeRules: true,
      types: { deal: deal.replace('ROLE', role), customer: readFileSync(join(FLOW, 'types/customer.md'), 'utf8') },
      steps: { 'steps/proposal.md': readFileSync(join(FLOW, 'steps/proposal.md'), 'utf8'), 'steps/read-minutes.md': readFileSync(join(FLOW, 'steps/read-minutes.md'), 'utf8') },
      ui: ['ui/index.html', 'ui/deal.html'],
    })
    expect(pkg('sales_manager').ok).toBe(true)
    expect(pkg('nobody')).toMatchObject({ ok: false, errors: expect.arrayContaining(['型「deal」の決まり「big」の ok_by「role:nobody」は、このプラグインの roles にない役割です']) })
  })
})
