/**
 * A business plugin's 業務の関数 (`compute`, shared/core/plugin-compute-declaration.ts): how the declaration is read and
 * checked with the package (in Japanese, saying what to fix), how a table answers, and what an answer may hold — the
 * one copy the server's door, the kit's checker, its fake bridge and the demo all use.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { validatePluginPackage } from '../../shared/core/plugins'
import { isPluginPackagePath } from '../../shared/core/plugin-package-paths'
import {
  computeAnswerProblem, computeInputOf, computeInputProblem, functionSourceProblems, runTable, type PluginCompute,
} from '../../shared/core/plugin-compute-declaration'

const FLOW = join(__dirname, '../fixtures/plugins/sample-flow')
const types = { deal: readFileSync(join(FLOW, 'types/deal.md'), 'utf8'), customer: readFileSync(join(FLOW, 'types/customer.md'), 'utf8') }
const steps = { 'steps/proposal.md': readFileSync(join(FLOW, 'steps/proposal.md'), 'utf8'), 'steps/read-minutes.md': readFileSync(join(FLOW, 'steps/read-minutes.md'), 'utf8') }
const ui = ['ui/index.html', 'ui/deal.html']
const base = readFileSync(join(FLOW, 'plugin.yaml'), 'utf8').replace('  bridge: 1\n', '  bridge: 3\n')

const DISCOUNT = `
compute:
  discount_approval:
    label: 値引きの承認の要否
    input:
      discount_rate: { kind: number, label: 値引き率（%） }
      amount: { kind: number }
      customer_rank: { kind: text }
    output:
      needs_approval: { kind: boolean }
      approver: { kind: text }
    table:
      rows:
        - when: { discount_rate: { gt: 15 } }
          then: { needs_approval: true, approver: 部長 }
        - when: { discount_rate: { gt: 10, lte: 15 }, amount: { gte: 1000000 } }
          then: { needs_approval: true, approver: 課長 }
        - when: { customer_rank: { in: [new, trial] }, discount_rate: { gt: 5 } }
          then: { needs_approval: true, approver: 課長 }
      otherwise: { needs_approval: false, approver: "" }
`
const MENTOR = `
  mentor_candidates:
    label: メンターの候補
    input:
      skill: { kind: text }
    reads: [deal]
    output:
      candidates: { kind: list, of: { deal: record, score: number, reason: text } }
    function: functions/candidates.js
`
const PURE = `// 候補を点数の高い順に（Date や fetch の文字は、文字列の中なら書けます）
function compute(input, rows) {
  const list = rows.deal.map(r => ({ deal: r.id, score: r.fields.stage === 'proposal' ? 2 : 1, reason: "Date: " + input.skill }))
  return { candidates: list.sort((a, b) => b.score - a.score || (a.deal < b.deal ? -1 : 1)) }
}
`

const pkg = (compute: string, functions: Record<string, string> = {}) =>
  validatePluginPackage({ manifest: base.replace('\nupgrade:', `${compute}\nupgrade:`), types, steps, ui, functions })
const errorsOf = (compute: string, functions: Record<string, string> = {}): string[] => { const r = pkg(compute, functions); return r.ok ? [] : r.errors }
const computeOf = (compute: string, functions: Record<string, string> = {}): Record<string, PluginCompute> => {
  const r = pkg(compute, functions)
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.value.manifest.compute ?? {}
}

describe('業務の関数の宣言：表と関数を書け、直す所を日本語で言う', () => {
  it('表と関数（functions/ のファイルつき）を書いた包みは通る', () => {
    const c = computeOf(DISCOUNT + MENTOR, { 'functions/candidates.js': PURE })
    expect(Object.keys(c)).toEqual(['discount_approval', 'mentor_candidates'])
    expect(c.mentor_candidates.rule).toEqual({ kind: 'function', file: 'functions/candidates.js' })
    expect(c.mentor_candidates.reads).toEqual(['deal'])
  })

  it('答えの見出し（label）は、人が見る名前としてそのまま残る。文字でなければ断る', () => {
    const c = computeOf(DISCOUNT.replace('approver: { kind: text }', 'approver: { kind: text, label: 承認する人 }'))
    expect(c.discount_approval.output).toEqual({ needs_approval: { kind: 'boolean' }, approver: { kind: 'text', label: '承認する人' } })
    expect(errorsOf(DISCOUNT.replace('approver: { kind: text }', 'approver: { kind: text, label: 3 }')).join()).toMatch(/approver」の label は文字で/)
  })

  it('functions/<名前>.js は包みに置けるファイル（アプリと棚が同じ決まりで読む）', () => {
    expect(isPluginPackagePath('functions/candidates.js')).toBe(true)
    for (const p of ['functions/a/b.js', 'functions/x.mjs', 'functions/Up.js', 'functions/../x.js', 'scripts/x.js']) expect(isPluginPackagePath(p), p).toBe(false)
  })

  it('表は otherwise が要り、output を全部・決めた種類で答え、input にない名前では比べない', () => {
    expect(errorsOf(DISCOUNT.replace('      otherwise: { needs_approval: false, approver: "" }\n', ''))).toContain(
      '業務の関数「discount_approval」の table の otherwise（どの行にも当たらない時の答え）は「答えの名前: 値」の形で書いてください')
    expect(errorsOf(DISCOUNT.replace('then: { needs_approval: true, approver: 部長 }', 'then: { needs_approval: はい, approver: 部長 }'))).toContain(
      '業務の関数「discount_approval」の table の 1 行目の then の「needs_approval」ははい／いいえ（true / false）で書いてください')
    expect(errorsOf(DISCOUNT.replace('then: { needs_approval: true, approver: 部長 }', 'then: { needs_approval: true }'))).toContain(
      '業務の関数「discount_approval」の table の 1 行目の then に答え「approver」がありません（どの行も output を全部書きます）')
    expect(errorsOf(DISCOUNT.replace('{ discount_rate: { gt: 15 } }', '{ discount: { gt: 15 } }'))).toContain(
      '業務の関数「discount_approval」の table の 1 行目の when の「discount」は input にありません（input に書いた名前だけで比べます）')
    expect(errorsOf(DISCOUNT.replace('customer_rank: { in: [new, trial] }', 'customer_rank: { gt: new }'))).toContain(
      '業務の関数「discount_approval」の table の 3 行目の when の「customer_rank」: 文字は大きい・小さいで比べられません（eq / ne / in を使います）')
    expect(errorsOf(DISCOUNT.replace('{ discount_rate: { gt: 15 } }', '{ discount_rate: { between: [1, 2] } }'))).toContain(
      '業務の関数「discount_approval」の table の 1 行目の when の「discount_rate」の比べ方は eq / ne / gt / gte / lt / lte / in です（範囲なら { gt: 10, lte: 15 } のように並べます）')
  })

  it('表か関数のどちらか1つ。表は記録を読まず、並びを答えない', () => {
    expect(errorsOf(DISCOUNT.replace('    table:\n', '    function: functions/x.js\n    table:\n'), { 'functions/x.js': PURE })).toContain(
      '業務の関数「discount_approval」には table（表）か function（関数のファイル）のどちらか1つを書いてください')
    expect(errorsOf(DISCOUNT.replace('    table:\n', '    reads: [deal]\n    table:\n'))).toContain(
      '業務の関数「discount_approval」: 表は記録を読みません（reads は関数だけに書けます）。表は input の値だけで答えます')
  })

  it('関数のファイルは宣言どおりにあり、使わないファイルは置かない', () => {
    expect(errorsOf(DISCOUNT + MENTOR)).toContain('業務の関数「mentor_candidates」の function「functions/candidates.js」がありません')
    expect(errorsOf(DISCOUNT, { 'functions/candidates.js': PURE })).toContain('functions/candidates.js: compute のどの関数からも使われていません（使わないなら消してください）')
  })

  it('reads は自分の型、画面を絞っているなら画面に渡している型だけ', () => {
    expect(errorsOf(DISCOUNT + MENTOR.replace('reads: [deal]', 'reads: [meeting]'), { 'functions/candidates.js': PURE })).toContain(
      '業務の関数「mentor_candidates」の reads「meeting」は、このプラグインの types にありません（読めるのは自分の型だけです）')
    const narrowed = DISCOUNT + MENTOR + '\nhands:\n  bridge:\n    customer: {}\n'
    expect(errorsOf(narrowed, { 'functions/candidates.js': PURE })).toContain(
      '業務の関数「mentor_candidates」の reads「deal」は、画面に渡していない型です（hands の bridge に足してください）')
  })

  it('関数は外・時刻・乱数・他のファイルを使えない（文字列とコメントの中は数えない）', () => {
    expect(functionSourceProblems('functions/a.js', PURE)).toEqual([])
    expect(functionSourceProblems('functions/a.js', 'function compute() { return { r: "Date // Time" } }\n')).toEqual([])
    const bad = (code: string) => functionSourceProblems('functions/a.js', `function compute(input, rows) {\n${code}\n}\n`)
    expect(bad('return { at: Date.now() }')).toEqual(['functions/a.js: 「Date」: 時刻は使えません。日付が要るなら input（kind: date）で受け取ります'])
    expect(bad('return { n: Math.random() }')).toEqual(['functions/a.js: 「Math.random」: 乱数は使えません。同じ値からはいつも同じ答えを返します'])
    expect(bad('fetch("https://example.com"); return {}')[0]).toContain('外とつながれません')
    expect(bad('const x = require("fs"); return {}')[0]).toContain('他のファイルを読み込めません')
    expect(bad('return globalThis.process')[0]).toContain('使えない言葉です')
    expect(bad('return Promise.resolve({})')[0]).toContain('待つ処理は使えません')
    expect(functionSourceProblems('functions/a.js', 'export default function (x) { return x }\n')).toEqual([
      'functions/a.js: function compute(input, rows) { … } を書いてください（答えを return します）',
      'functions/a.js: 「export」: 他のファイルを読み込めません（import / export は使えません。1つのファイルに書きます）',
    ])
    expect(functionSourceProblems('functions/a.js', `function compute() { return {} }\n// ${'x'.repeat(64 * 1024)}`)[0]).toBe('functions/a.js: 関数のファイルは 64 KB までです')
  })

  it('業務の関数を使う包みは橋の3版の画面（読めない古いアプリには出さない）', () => {
    const r = validatePluginPackage({ manifest: base.replace('  bridge: 3\n', '  bridge: 2\n').replace('\nupgrade:', `${DISCOUNT}\nupgrade:`), types, steps, ui })
    expect(r.ok ? [] : r.errors).toEqual(['業務の関数（compute）を使う包みは、ui の bridge を 3 にしてください（読めない古いアプリには出さないためです）'])
    // An empty `compute` is still a key an older app cannot read.
    const empty = validatePluginPackage({ manifest: base.replace('  bridge: 3\n', '  bridge: 2\n').replace('\nupgrade:', '\ncompute: {}\nupgrade:'), types, steps, ui })
    expect(empty.ok).toBe(false)
    // No screen at all: what to put there until one is made.
    const none = validatePluginPackage({ manifest: base.replace(/^ui:\n(?: .*\n)+/m, '').replace('\nupgrade:', `${DISCOUNT}\nupgrade:`), types, steps, ui: {} })
    expect(none.ok ? [] : none.errors.filter(e => e.includes('compute'))).toEqual([expect.stringContaining('見出し1つだけの仮の画面')])
  })

  it('表の答えは1行でも大きすぎてはいけない', () => {
    const extra = Array.from({ length: 12 }, (_, i) => `a${i}`)
    const big = DISCOUNT
      .replace('      approver: { kind: text }\n', '      approver: { kind: text }\n' + extra.map(a => `      ${a}: { kind: text }\n`).join(''))
      .replace('then: { needs_approval: true, approver: 部長 }', `then: { needs_approval: true, approver: 部長${extra.map(a => `, ${a}: "${'長'.repeat(2000)}"`).join('')} }`)
      .replace('then: { needs_approval: true, approver: 課長 }', `then: { needs_approval: true, approver: 課長${extra.map(a => `, ${a}: ""`).join('')} }`)
      .replace('then: { needs_approval: true, approver: 課長 }', `then: { needs_approval: true, approver: 課長${extra.map(a => `, ${a}: ""`).join('')} }`)
      .replace('otherwise: { needs_approval: false, approver: "" }', `otherwise: { needs_approval: false, approver: ""${extra.map(a => `, ${a}: ""`).join('')} }`)
    expect(errorsOf(big)).toEqual(['業務の関数「discount_approval」の table の 1 行目の then の答えが大きすぎます（16 KB まで）'])
  })

  it('contract: 1 や、つなぎ先の包みには書けない', () => {
    const v1 = validatePluginPackage({ manifest: 'id: x\nlabel: x\nversion: 0.1.0\ncontract: 1\ntypes: []\n' + DISCOUNT, types: {} })
    expect(v1.ok ? [] : v1.errors).toContain('「compute」: 「compute」は contract: 2 の包みだけに書けます')
  })
})

describe('表の答え：上から最初に当たる行、どれにも当たらなければ otherwise', () => {
  const c = computeOf(DISCOUNT).discount_approval
  const rule = c.rule as Extract<PluginCompute['rule'], { kind: 'table' }>
  const answer = (input: Record<string, unknown>) => runTable(rule, computeInputOf(c, input))

  it('割引15%超は部長、10%超15%以下で100万円以上は課長、それ以外は承認なし', () => {
    expect(answer({ discount_rate: 16, amount: 100 })).toEqual({ needs_approval: true, approver: '部長' })
    expect(answer({ discount_rate: 15, amount: 1_000_000 })).toEqual({ needs_approval: true, approver: '課長' })
    expect(answer({ discount_rate: 15, amount: 999_999 })).toEqual({ needs_approval: false, approver: '' })
    expect(answer({ discount_rate: 6, customer_rank: 'trial' })).toEqual({ needs_approval: true, approver: '課長' })
    expect(answer({ discount_rate: 6, customer_rank: 'regular' })).toEqual({ needs_approval: false, approver: '' })
  })

  it('空の値（渡さない・null）はどの比べ方にも当たらない（ne にも）', () => {
    expect(answer({})).toEqual({ needs_approval: false, approver: '' })
    const ne = computeOf(DISCOUNT.replace('customer_rank: { in: [new, trial] }', 'customer_rank: { ne: regular }')).discount_approval
    const neRule = ne.rule as Extract<PluginCompute['rule'], { kind: 'table' }>
    expect(runTable(neRule, computeInputOf(ne, { discount_rate: 6, customer_rank: 'trial' }))).toEqual({ needs_approval: true, approver: '課長' })
    expect(runTable(neRule, computeInputOf(ne, { discount_rate: 6 }))).toEqual({ needs_approval: false, approver: '' })
    expect(answer({ discount_rate: null, amount: 5_000_000 })).toEqual({ needs_approval: false, approver: '' })
  })

  it('答えは毎回の写し（呼んだ側が変えても表は変わらない）', () => {
    const a = answer({ discount_rate: 16 })
    a.approver = '社長'
    expect(answer({ discount_rate: 16 }).approver).toBe('部長')
  })

  it('渡す値は宣言した input だけ、決めた種類だけ', () => {
    expect(computeInputProblem(c, { discount_rate: 16 })).toBeNull()
    expect(computeInputProblem(c, { discount_rate: '16' })).toBe('「discount_rate」は数で渡してください')
    expect(computeInputProblem(c, { discount: 16 })).toBe('「discount」はこの関数の input にありません')
    expect(computeInputProblem(c, { discount_rate: Number.NaN })).toBe('「discount_rate」は数で渡してください')
    expect(computeInputProblem(c, { customer_rank: 'x'.repeat(2001) })).toBe('「customer_rank」は文字で渡してください')
    const dated = computeOf(DISCOUNT.replace('customer_rank: { kind: text }', 'customer_rank: { kind: text }\n      due: { kind: date }')).discount_approval
    expect(computeInputProblem(dated, { due: '2026-02-28' })).toBeNull()
    expect(computeInputProblem(dated, { due: '2026-02-31' })).toBe('「due」は日付（2026-12-21 の形）で渡してください')
    expect(computeInputProblem(c, [16])).toBe('input は「名前: 値」の形で渡してください')
    expect(computeInputProblem(c, { constructor: 1 })).toBe('「constructor」はこの関数の input にありません')
  })
})

describe('関数の答え：決めた output そのもの、記録は渡した物だけ', () => {
  const c = computeOf(DISCOUNT + MENTOR, { 'functions/candidates.js': PURE }).mentor_candidates
  const given = new Set(['deal-1', 'deal-2'])
  it('決めた形の答えは通り、形が違えば何が違うかを言う', () => {
    expect(computeAnswerProblem(c, { candidates: [{ deal: 'deal-1', score: 2, reason: 'a' }] }, given)).toBeNull()
    expect(computeAnswerProblem(c, { candidates: [] , extra: 1 }, given)).toBe('答えの「extra」は output にありません')
    expect(computeAnswerProblem(c, {}, given)).toBe('答えに「candidates」がありません')
    expect(computeAnswerProblem(c, { candidates: [{ deal: 'deal-9', score: 2, reason: 'a' }] }, given)).toBe('答えの「candidates」の 1 個目の「deal」は、渡された記録の id ではありません')
    expect(computeAnswerProblem(c, { candidates: [{ deal: 'deal-1', score: '2', reason: 'a' }] }, given)).toBe('答えの「candidates」の 1 個目の「score」は数です')
    expect(computeAnswerProblem(c, { candidates: Array.from({ length: 201 }, () => ({ deal: 'deal-1', score: 1, reason: '' })) }, given)).toBe('答えの「candidates」は 200 個までです')
    expect(computeAnswerProblem(c, null, given)).toBe('答えは「名前: 値」の形で返してください')
  })
})
