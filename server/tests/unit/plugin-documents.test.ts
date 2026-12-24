/**
 * A business plugin's documents (`documents`, shared/core/plugin-documents-declaration.ts): a page can show only the
 * record's handed fields and the function's answer, values go in as text, and a page with an empty place is not made.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { validatePluginPackage } from '../../shared/core/plugins'
import { documentInput, fillDocument, type PluginDocument } from '../../shared/core/plugin-documents-declaration'

const FLOW = join(__dirname, '../fixtures/plugins/sample-flow')
const read = (p: string) => readFileSync(join(FLOW, p), 'utf8')
const base = read('plugin.yaml').replace('  bridge: 1\n', '  bridge: 4\n')
const QUOTE = `
compute:
  quote_total:
    label: 見積もりの金額
    input:
      seats: { kind: number }
      plan: { kind: text }
    output:
      total: { kind: number }
      lines: { kind: list, of: { name: text, price: number } }
    function: functions/quote.js
documents:
  quote: { label: 見積書, type: deal, template: ui/quote.html, compute: quote_total, input: { seats: amount, plan: stage } }
`
const FN = 'function compute(input) { return { total: input.seats * 1000, lines: [] } }\n'
const PAGE = `<!doctype html><html><head><title>見積書</title><style>td { color: #333 }</style></head><body>
<p class="to" data-acb-value="field.next_step"></p><p data-acb-value="field.close_date"></p><p data-acb-value="field.confidence"></p>
<table><template data-acb-each="answer.lines"><tr><td data-acb-value="item.name"></td><td class="n" data-acb-value="item.price"></td></tr></template></table>
<b data-acb-value="answer.total"></b></body></html>`

const check = (yaml = QUOTE, page: string | null = PAGE, manifest = base) => validatePluginPackage({
  manifest: manifest.replace('\nupgrade:', `${yaml}\nupgrade:`),
  types: { deal: read('types/deal.md'), customer: read('types/customer.md') },
  steps: { 'steps/proposal.md': read('steps/proposal.md'), 'steps/read-minutes.md': read('steps/read-minutes.md') },
  ui: ['ui/index.html', 'ui/deal.html', ...(page === null ? [] : ['ui/quote.html'])], functions: { 'functions/quote.js': FN }, pages: page === null ? {} : { 'ui/quote.html': page },
})
const errorsOf = (...args: Parameters<typeof check>): string => { const r = check(...args); return r.ok ? '' : r.errors.join('\n') }
const made = () => {
  const r = check()
  if (!r.ok) throw new Error(r.errors.join('\n'))
  const m = r.value.manifest
  return { page: r.value.templates!['ui/quote.html'], def: r.value.types.deal, d: m.documents!.quote as PluginDocument, c: m.compute!.quote_total }
}

describe('資料の宣言：入れられるのは記録の欄と関数の答えだけ、直す所を日本語で言う', () => {
  it('正しい宣言は通り、使うひな形だけを持つ', () => {
    expect(errorsOf()).toBe('')
    expect(made().page).toBe(PAGE)
  })
  it.each([
    ['ひな形が無い', QUOTE, null, 'template「ui/quote.html」がありません'],
    ['値を書く', QUOTE.replace('input: { seats: amount, plan: stage }', 'input: { seats: amount, plan: stage }, values: { total: 1 }'), PAGE, '値は書けません'],
    ['関数が無い', QUOTE.replace('compute: quote_total', 'compute: other'), PAGE, 'compute「other」がありません'],
    ['関数の入力が足りない', QUOTE.replace('seats: amount, plan: stage', 'seats: amount'), PAGE, '「plan」'],
    ['種類の合わない欄', QUOTE.replace('seats: amount', 'seats: next_step'), PAGE, '欄「next_step」に使えるのは number'],
    ['無い欄', QUOTE, PAGE.replace('field.next_step', 'field.nope'), '欄「nope」'],
    ['ファイルの側の欄', QUOTE, PAGE.replace('field.next_step', 'field.title'), '欄「title」'],
    ['人の欄', QUOTE, PAGE.replace('field.next_step', 'field.assignee'), '欄「assignee」に使えるのは'],
    ['無い答え', QUOTE, PAGE.replace('answer.total', 'answer.sum'), '「answer.sum」'],
    ['並びの外の item', QUOTE, PAGE.replace('answer.total', 'item.price'), '「item.price」'],
    ['中身のある要素の印', QUOTE, PAGE.replace('<b data-acb-value="answer.total"></b>', '<b data-acb-value="answer.total">0円</b>'), '印の書き方が違います'],
    ['<title> の中の印', QUOTE, PAGE.replace('<title>見積書</title>', '<title><b data-acb-value="answer.total"></b></title>'), '<title>・<style>・コメントの中には書けません'],
    ['プログラム', QUOTE, PAGE.replace('</body>', '<script>1</script></body>'), '<script は使えません'],
    ['head が無い', QUOTE, PAGE.replace('<head>', '').replace('</head>', ''), '<head> で始めて'],
    ['コメントの中の <head>（守りの行が効かない）', QUOTE, PAGE.replace('<html><head>', '<!-- <head> --><html><HEAD>'), '<head> で始めて'],
    ['外の画像', QUOTE, PAGE.replace('</body>', '<img src="https://example.com/logo.png"></body>'), '外のアドレスを読み込めません'],
    ['包みの別のファイル', QUOTE, PAGE.replace('</body>', '<img src="./logo.png"></body>'), '外のアドレスを読み込めません'],
    ['外のフォント', QUOTE, PAGE.replace('</style>', '@font-face { src: url("https://example.com/a.woff2") }</style>'), '外のアドレスを読み込めません'],
  ])('%s', (_name, yaml, page, said) => { expect(errorsOf(yaml, page)).toContain(said) })
  it('data: の画像・フォントと、押して開くリンクは使える', () => {
    expect(errorsOf(QUOTE, PAGE.replace('</style>', '@font-face { src: url("data:font/woff2;base64,AAAA") }</style>')
      .replace('</body>', '<img src="data:image/png;base64,AAAA"><a href="https://example.com/">会社のページ</a></body>'))).toBe('')
  })
  it('画面に渡していない欄は使えない', () => {
    const hands = '\nhands:\n  bridge:\n    deal: { fields: [stage, amount, close_date, confidence] }\n'
    expect(errorsOf(QUOTE + hands)).toContain('「next_step」は、画面に渡していない欄です')
  })
  it('bridge 3 までの包みでは使えない', () => { expect(errorsOf(QUOTE, PAGE, base.replace('bridge: 4', 'bridge: 3'))).toContain('bridge を 4 に') })
})

describe('資料を作る：値は文字として入り、空のままでは作らない', () => {
  const fields = { next_step: '株式会社みほん 御中', close_date: '2027-01-09', confidence: 'a', amount: 12, stage: 'quote' }
  const answer = { total: 1234000, lines: [{ name: '基本', price: 1000000 }, { name: '追加', price: 234000 }] }
  const fill = (f: Record<string, unknown> = fields, a: Record<string, unknown> = answer) => { const { page, def, c } = made(); return fillDocument(page, def, c, f, a) }

  it('欄・答え・明細が、人の読む形で入る（金額の区切り・日付・選択肢の名前）', () => {
    const r = fill()
    if (!('html' in r)) throw new Error('not made')
    expect(r.html).toContain('<p class="to">株式会社みほん 御中</p><p>2027年1月9日</p><p>A（高）</p>')
    expect(r.html).toContain('<tr><td>基本</td><td class="n">1,000,000</td></tr><tr><td>追加</td><td class="n">234,000</td></tr>')
    expect(r.html).toContain('<b>1,234,000</b>')
    expect(r.html).not.toContain('data-acb-')
    expect(r.html).toContain(`<head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`)
  })
  it('値の中のタグや印は、ただの文字になる', () => {
    const evil = '<img src=x onerror=alert(1)>"\'&$&<b data-acb-value="answer.total"></b>'
    const r = fill({ ...fields, next_step: evil }, { ...answer, lines: [{ name: evil, price: 1 }] })
    if (!('html' in r)) throw new Error('not made')
    expect(r.html).not.toContain('<img')
    expect(r.html.split('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;$&amp;&lt;b data-acb-value=&quot;answer.total&quot;&gt;&lt;/b&gt;').length).toBe(3)
  })
  it('空の欄・空の明細は作らず、名前を言う', () => {
    for (const blank of ['', ' ', '\u3000\n']) expect(fill({ ...fields, next_step: blank })).toEqual({ empty: ['次のアクション'] })
    expect(fill(fields, { ...answer, lines: [] })).toEqual({ empty: ['lines'] })
  })
  it('金額のもとの欄が空なら、計算に渡さない', () => {
    const { d, def } = made()
    expect(documentInput(d, def, { stage: 'quote' })).toEqual({ empty: ['金額'] })
    expect(documentInput(d, def, fields)).toEqual({ input: { seats: 12, plan: 'quote' } })
  })
})
