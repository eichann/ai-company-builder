// A write's receipt (12/23 run-through, gap 20): the one site value the app may hand to the consultation AI and the record —
// found in the site's answer by the approved declaration's shape alone, so nothing else of the page passes.
import { describe, expect, it } from 'vitest'
import { browserReceiptIn, browserSkillDeclarationFrom, browserSkillWriteLine, isBrowserSkillReceipt, type BrowserSkillReceipt } from '../../../shared/core/browser-skill'

const write = (receipt: unknown, extra: Record<string, unknown> = { body: ['title'], bind: { title: '件名' }, confirm: 'person' }) =>
  browserSkillDeclarationFrom({ domain: 'ringi.example.test', writes: [{ method: 'POST', path: '/requests/submit', max: 1, ...extra, receipt }] })

describe('a receipt in a Skill declaration', () => {
  it('is a heading and a shape of literal letters, digits, _ and - with {n} / {x}; anything else is refused', () => {
    const ok = write({ label: '受付番号', number: 'R-{n}' })
    expect(ok.ok && ok.declaration.writes[0].receipt).toEqual({ label: '受付番号', number: 'R-{n}' })
    for (const bad of [
      { label: '受付番号', number: 'R-0001' }, // no placeholder: nothing would be read
      { label: '受付番号', number: '(.*)' },
      { label: '受付番号', number: 'R {n}' },
      { label: '受付番号', number: `R-${'{n}'.repeat(14)}` },
      { label: '受付番号', number: '{n}{n}' }, // where one ends would be a guess (and slow to find)
      { label: '受付番号', number: 'R-{n}A' },
      { label: '', number: '{n}' },
      { label: '受付番号', number: '{n}', extra: 1 },
      '受付番号',
    ]) expect(write(bad)).toEqual({ ok: false, problem: 'bad-receipt' })
    // Kept with the write's promise: only on a write that declares body.
    expect(write({ label: '受付番号', number: 'R-{n}' }, {})).toEqual({ ok: false, problem: 'bad-receipt' })
  })

  it('is said on the approval screen', () => {
    const ok = write({ label: '受付番号', number: 'R-{n}' })
    expect(ok.ok && browserSkillWriteLine(ok.declaration.writes[0])).toMatch(/「受付番号」（R-\{n\} の形）だけを、AI と記録に渡します/)
  })
})

describe('finding the receipt in the site\'s answer', () => {
  const R: BrowserSkillReceipt = { label: '受付番号', number: 'R-{n}' }
  it('finds the first number of the shape standing on its own, in an HTML answer', () => {
    expect(browserReceiptIn(R, '<h1>申請しました</h1><p>番号：R-0001</p><a href="/requests/R-0001">見る</a>')).toBe('R-0001')
    expect(browserReceiptIn({ label: '番号', number: 'ORD{x}' }, '{"id":"ORDab12"}')).toBe('ORDab12')
  })
  it('two different numbers of the shape are no receipt (never the first by guess); the same one twice is', () => {
    expect(browserReceiptIn(R, '<p>前回の申請：R-0007</p><p>番号：R-0042</p>')).toBeNull()
    expect(browserReceiptIn(R, '<p>番号：R-0042</p><a href="/requests/R-0042">見る</a>')).toBe('R-0042')
    expect(browserReceiptIn({ label: '取れた日', number: '{n}-{n}-{n}' }, '{"today":"2026-12-24","day":"2027-01-15"}')).toBeNull()
  })
  it('never more than the shape: a longer word, a different prefix or none is no receipt', () => {
    expect(browserReceiptIn(R, 'XR-0001 R-0001A R-abc')).toBeNull()
    expect(browserReceiptIn(R, '申請しました')).toBeNull()
    expect(browserReceiptIn(R, `R-${'9'.repeat(13)}`)).toBeNull()
  })
  it('a long answer of digits is read in linear time (an allowed shape cannot backtrack)', () => {
    const many: BrowserSkillReceipt = { label: '番号', number: '{n}-{n}-{n}-{n}-{n}-{n}-{n}' }
    expect(isBrowserSkillReceipt(many)).toBe(true)
    const started = Date.now()
    expect(browserReceiptIn(many, '1'.repeat(200_000))).toBeNull()
    expect(browserReceiptIn({ label: '番号', number: '{x}' }, 'a'.repeat(200_000))).toBeNull()
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(browserReceiptIn({ label: '番号', number: 'R-{n}-{x}' }, '番号 R-12-ab9')).toBe('R-12-ab9')
  })
  it('only a well-formed receipt is ever used to read', () => {
    expect(isBrowserSkillReceipt({ label: '番号', number: '.*' })).toBe(false)
    expect(browserReceiptIn({ label: '番号', number: '.*' }, 'anything')).toBeNull()
  })
})
