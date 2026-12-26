/**
 * The kit's screen parts (ui-parts/acb/) in Chromium, alone on a page: what a person is in the middle of stays when a
 * screen is drawn again, and the table with thousands of rows. Run by the kit's `test:ui`.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test as base, type Page } from '@playwright/test'
import { WINDOW_NAMES } from '../../src/ui-names'

const PARTS = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui-parts')
const TOKENS = resolve(PARTS, '..', '..', 'shared', 'design-tokens')
const css = (...files: string[]) => files.map(f => `<style>${readFileSync(f, 'utf8')}</style>`).join('')
const js = (file: string) => `<script>${readFileSync(join(PARTS, file), 'utf8')}</script>`

/** A small company for `batch`: its records, and what comes of the call for each (`fate`; nothing = it is done). */
interface Company { records: Record<string, { version: number; amount: number | null; due: string | null }>; fate: Record<string, string>; propose: Record<string, { amount: number | null; due: string | null }> }

/** What the page's own scripts see. */
interface Ui { el(tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]): HTMLElement; draw(root: Element, ...children: unknown[]): void; table(o: Record<string, unknown>): { el: HTMLElement; set(rows: unknown[]): void; rows: { id: string }[] }; ask(options: Record<string, unknown>, ...content: unknown[]): Promise<boolean>; edit: ((o: Record<string, unknown>) => HTMLElement) & { read(kind: string, words: string, o?: Record<string, unknown>): { value?: unknown; error?: string } }; batch(o: Record<string, unknown>): { el: HTMLElement; busy: boolean; set(list: unknown[]): void }; copy(source: unknown, o?: Record<string, unknown>): HTMLElement; money(yen: unknown, unit?: string): string; number(n: unknown): string; date(d: unknown): string }
declare global { interface Window { acbUi: Ui; t: ReturnType<Ui['table']>; app: HTMLElement; again: (more?: Record<string, unknown>) => void; pressed: string[]; answer: (next: unknown) => unknown; now: Record<string, unknown>; company: Company; plan: ReturnType<Ui['batch']> } }

const test = base.extend<{ errors: string[]; sheet: Page }>({
  errors: async ({ page }, use) => {
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await use(errors)
    expect(errors).toEqual([])
  },
  sheet: async ({ page, errors }, use) => {
    expect(errors).toEqual([])
    await page.setViewportSize({ width: 900, height: 700 })
    await page.setContent(`<!doctype html><html lang="ja"><head>${css(join(TOKENS, 'primitives.css'), join(TOKENS, 'theme.css'), join(PARTS, 'acb-parts.css'), join(PARTS, 'acb', 'parts.css'), join(PARTS, 'acb-look.css'))}</head><body><main id="app"></main>${js('acb/base.js')}${js('acb/table.js')}${js('acb/ask.js')}${js('acb/edit.js')}${js('acb/batch.js')}${js('acb/copy.js')}</body></html>`)
    await page.evaluate(() => { window.app = document.getElementById('app')!; window.pressed = [] })
    await use(page)
  },
})

/** A table of `count` 案件 with twelve months, an input in one column, and the screen drawn from nothing each time. */
async function bigTable(page: Page, count: number, more: Record<string, unknown> = {}): Promise<void> {
  await page.evaluate(({ count, more }) => {
    const { el, draw, table } = window.acbUi
    const months = Array.from({ length: 12 }, (_, i) => i)
    const rows = Array.from({ length: count }, (_, i) => ({ id: `d${i}`, title: `案件 ${i}`, memo: '', amount: i % 7 === 0 ? null : (i * 7919) % 9973, version: 1 }))
    window.t = table({
      label: '案件と月の表', pin: 1,
      columns: [
        { key: 'title', label: '案件', value: (r: { title: string }) => r.title },
        { key: 'memo', label: 'メモ', cell: (r: { memo: string; title: string }) => el('input', { 'aria-label': `${r.title}のメモ`, value: r.memo }) },
        { key: 'amount', label: '金額', kind: 'number', value: (r: { amount: number | null }) => r.amount },
        { key: 'go', label: '次', cell: (r: { id: string; version: number }) => el('button', { onclick: () => { window.pressed.push(`${r.id} v${r.version}`) } }, '進める') },
        ...months.map(m => ({ key: `m${m}`, label: `${m + 1}月`, kind: 'number', width: 'month', value: () => m * 100 })),
      ],
      ...more,
    })
    window.again = () => draw(window.app, el('h1', {}, '見込み'), el('section', {}, el('p', {}, `いま ${window.t.rows.length} 件`), window.t.el))
    window.t.set(rows)
    window.again()
  }, { count, more })
}
const box = (page: Page) => page.locator('.acb-ui-table')
const drawnRows = (page: Page) => page.locator('.acb-ui-table tbody tr[data-record]')
const frames = (page: Page) => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

test('描き直しても、開いた所・打ちかけの文字・焦点・巻いた位置はそのまま。押すと新しい記録で動く', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw } = window.acbUi
    let version = 0
    window.again = () => {
      version++
      const now = version
      draw(window.app, version > 1 ? el('p', {}, '知らせ') : null,
        el('details', {}, el('summary', {}, 'くわしく'), '中身'),
        el('input', { 'aria-label': '理由', value: '' }),
        el('div', { class: 'long', style: 'height:80px;overflow:auto' }, Array.from({ length: 40 }, (_, i) => el('p', { key: i }, `行 ${i}`))),
        el('button', { onclick: () => { window.pressed.push(`v${now}`) } }, '決める'))
    }
    window.again()
  })
  await sheet.getByText('くわしく').click()
  await sheet.getByLabel('理由').pressSequentially('値引きの相談')
  await sheet.getByLabel('理由').evaluate((n: HTMLInputElement) => n.setSelectionRange(2, 3))
  await sheet.locator('.long').evaluate(n => { n.scrollTop = 300 })
  await sheet.evaluate(() => { window.again(); window.again() })
  await expect(sheet.locator('details')).toHaveAttribute('open')
  await expect(sheet.getByLabel('理由')).toBeFocused()
  await expect(sheet.getByLabel('理由')).toHaveValue('値引きの相談')
  expect(await sheet.getByLabel('理由').evaluate((n: HTMLInputElement) => [n.selectionStart, n.selectionEnd])).toEqual([2, 3])
  expect(await sheet.locator('.long').evaluate(n => n.scrollTop)).toBe(300)
  await expect(sheet.getByText('知らせ')).toBeVisible()
  await sheet.getByRole('button', { name: '決める' }).click()
  expect(await sheet.evaluate(() => window.pressed)).toEqual(['v3'])
})

test('渡した値が変われば出し直し、打ちかけは残す。選んだらすぐ送る欄は、断られたら元の値に戻る', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw } = window.acbUi
    window.again = more => draw(window.app,
      el('input', { 'aria-label': '件名', value: more?.title }), el('input', { 'aria-label': '次', value: more?.next }),
      el('select', { 'aria-label': '確度', onchange: () => window.again(more) }, ['30%', '50%'].map(v => el('option', { value: v, selected: v === '30%' }, v))),
      el('input', { type: 'checkbox', 'aria-label': '下書き', checked: false }))
    window.again({ title: 'A', next: '電話' })
  })
  await sheet.getByLabel('次').fill('見積もり')
  await sheet.getByLabel('下書き').check()
  await sheet.evaluate(() => window.again({ title: 'B', next: '訪問' }))
  await expect(sheet.getByLabel('件名')).toHaveValue('B')
  await expect(sheet.getByLabel('次')).toHaveValue('見積もり')
  await expect(sheet.getByLabel('下書き')).toBeChecked()
  await sheet.getByLabel('確度').selectOption('50%')
  await expect(sheet.getByLabel('確度')).toHaveValue('30%')
})

test('消えた物は消え、null は出ず、記録の文字は HTML にならない', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw } = window.acbUi
    draw(window.app, el('ul', {}, ['a', 'b', 'c'].map(k => el('li', { key: k }, k))))
    draw(window.app, null, false, '', el('ul', {}, ['c', 'a'].map(k => el('li', { key: k }, k)), el('li', {}, '<b>太字</b>', null)))
  })
  await expect(sheet.locator('#app')).toHaveText('ca<b>太字</b>')
  await expect(sheet.locator('b')).toHaveCount(0)
})

test('4000行でも見える所だけを描き、画面を作り直しても表の位置・焦点・並びはそのまま', async ({ sheet }) => {
  await bigTable(sheet, 4000)
  await frames(sheet)
  expect(await drawnRows(sheet).count()).toBeLessThan(60)
  await expect(sheet.getByRole('grid')).toHaveAttribute('aria-rowcount', '4001')
  await box(sheet).evaluate(n => { n.scrollTop = 60_000; n.scrollLeft = 200 })
  await frames(sheet)
  const before = await box(sheet).evaluate(n => [n.scrollTop, n.scrollLeft])
  expect(before[0]).toBeGreaterThan(50_000)
  await expect.poll(() => drawnRows(sheet).count()).toBeGreaterThan(10)
  const seen = await drawnRows(sheet).nth(12).getAttribute('data-record')
  await drawnRows(sheet).nth(12).getByRole('button').focus()
  await sheet.evaluate(() => { window.again(); window.t.set(window.t.rows); window.again() })
  await frames(sheet)
  expect(await box(sheet).evaluate(n => [n.scrollTop, n.scrollLeft])).toEqual(before)
  await expect(sheet.locator(`tr[data-record="${seen}"] button`)).toBeFocused()
  await box(sheet).evaluate(n => { n.scrollTop = n.scrollHeight })
  await expect(sheet.getByRole('rowheader', { name: '案件 3999', exact: true })).toBeInViewport()
})

test('打ちかけの行は、見えない所へ巻いても、並べ替えても、一覧から外れても消えない', async ({ sheet }) => {
  await bigTable(sheet, 4000)
  const memo = sheet.getByLabel('案件 3のメモ')
  await memo.click()
  await memo.pressSequentially('あとで')
  await box(sheet).evaluate(n => { n.scrollTop = 90_000 })
  await frames(sheet)
  await expect(memo).toBeFocused()
  await expect(memo).toHaveValue('あとで')
  await sheet.evaluate(() => window.t.set(window.t.rows.filter(r => r.id !== 'd3')))
  await expect(memo).toHaveValue('あとで')
  await expect(sheet.getByText('いまの一覧にない行')).toHaveCount(1)
  // Emptied again and left: nothing is half-typed, so the row goes.
  await memo.fill('')
  await frames(sheet)
  await expect(memo).toHaveCount(1)
  await memo.blur()
  await expect(memo).toHaveCount(0)
  await expect(sheet.getByText('いまの一覧にない行')).toHaveCount(0)
})

test('打ちかけのまま離れた行も、巻いて戻るとそのまま', async ({ sheet }) => {
  await bigTable(sheet, 4000)
  const memo = sheet.getByLabel('案件 3のメモ')
  await memo.fill('あとで')
  await memo.blur()
  await box(sheet).evaluate(n => { n.scrollTop = 90_000 })
  await frames(sheet)
  await box(sheet).evaluate(n => { n.scrollTop = 0 })
  await frames(sheet)
  await expect(memo).toHaveValue('あとで')
})

test('並びが変わっても焦点は同じ物に残り、部品や手元の要素は、隣の物と取り違えられない', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw, table } = window.acbUi
    const inputs = (keys: string[]) => keys.map(k => el('input', { key: k, 'aria-label': k, value: '' }))
    draw(window.app, inputs(['a', 'b', 'c']))
    document.querySelector<HTMLElement>('[aria-label="c"]')!.focus()
    draw(window.app, inputs(['c', 'a', 'b']))
    window.pressed.push(document.activeElement!.getAttribute('aria-label')!)
    // The screen's own element among its like, and a table put away for other words and shown again.
    const [one, two] = [el('div', {}, '一'), el('div', {}, '二')]
    draw(window.app, one, two)
    draw(window.app, two)
    window.pressed.push(`${two.isConnected} ${two.textContent}`)
    window.t = table({ label: '表', columns: [{ key: 'a', label: 'A', value: (x: { id: string }) => x.id }] })
    window.t.set([{ id: 'x1' }])
    draw(window.app, window.t.el)
    draw(window.app, el('div', {}, '表のかわり'))
    draw(window.app, window.t.el)
  })
  expect(await sheet.evaluate(() => window.pressed)).toEqual(['c', 'true 二'])
  await expect(sheet.getByRole('rowheader', { name: 'x1' })).toBeVisible()
})

test('見出しと左の列は、縦にも横にも巻いても見えたまま。合計の行は下に残る', async ({ sheet }) => {
  await bigTable(sheet, 500)
  await sheet.evaluate(() => {
    const { table, draw } = window.acbUi
    const rows = window.t.rows
    window.t = table({ label: '合計つき', pin: 2, columns: [{ key: 'title', label: '案件', value: (r: { title: string }) => r.title }, { key: 'id', label: '番号', value: (r: { id: string }) => r.id }, ...Array.from({ length: 14 }, (_, m) => ({ key: `m${m}`, label: `${m + 1}番目の月`, kind: 'number', value: () => m }))], foot: (all: unknown[]) => [{ key: 'sum', cells: { title: '合計', m0: `${all.length}件` } }] })
    window.t.set(rows)
    draw(window.app, window.t.el)
  })
  await box(sheet).evaluate(n => { n.scrollTop = 4_000; n.scrollLeft = 500 })
  await frames(sheet)
  const [area, head, left, second, sum] = await Promise.all([box(sheet), sheet.locator('thead th').nth(8), drawnRows(sheet).nth(14).locator('th'), drawnRows(sheet).nth(14).locator('td').first(), sheet.locator('tfoot th')].map(l => l.boundingBox()))
  expect(Math.abs(head!.y - area!.y)).toBeLessThan(3)
  expect(Math.abs(left!.x - area!.x)).toBeLessThan(3)
  expect(Math.abs(second!.x - (left!.x + left!.width))).toBeLessThan(2)
  expect(sum!.y + sum!.height).toBeLessThanOrEqual(area!.y + area!.height + 1)
  await expect(sheet.locator('tfoot')).toContainText('500件')
})

test('見出しを押すと並べ替え、空はいつも最後、3回目で渡した順に戻る', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { table, draw } = window.acbUi
    window.t = table({ label: '表', columns: [{ key: 'name', label: '名前', value: (r: { name: string }) => r.name }, { key: 'yen', label: '金額', kind: 'money', unit: '万円', value: (r: { yen: number | null }) => r.yen }] })
    window.t.set([{ id: 1, name: '案件 10', yen: null }, { id: 2, name: '案件 9', yen: 12_345_678 }, { id: 3, name: '案件 100', yen: 900_000 }])
    draw(window.app, window.t.el)
  })
  const order = () => sheet.evaluate(() => window.t.rows.map(r => r.id))
  const head = (name: string) => sheet.getByRole('columnheader', { name })
  await expect(sheet.getByRole('gridcell', { name: '1,234.6' })).toBeVisible()
  await head('金額').getByRole('button').click()
  expect(await order()).toEqual([3, 2, 1])
  await expect(head('金額')).toHaveAttribute('aria-sort', 'ascending')
  await head('金額').getByRole('button').click()
  expect(await order()).toEqual([2, 3, 1])
  await head('金額').getByRole('button').click()
  expect(await order()).toEqual([1, 2, 3])
  await head('名前').getByRole('button').click()
  expect(await order()).toEqual([2, 1, 3])
})

test('Tab で入るのは1か所。矢印で動き、Enter で中に入り、Esc で戻る', async ({ sheet }) => {
  await bigTable(sheet, 4000)
  await sheet.keyboard.press('Tab')
  await expect(sheet.getByRole('columnheader', { name: '案件' }).getByRole('button')).toBeFocused()
  await sheet.keyboard.press('ArrowDown')
  await expect(sheet.getByRole('rowheader', { name: '案件 0', exact: true })).toBeFocused()
  await sheet.keyboard.press('Control+End')
  await expect(sheet.locator('tr[data-record="d3999"] [data-cell="m11"]')).toBeFocused()
  await expect(sheet.locator('tr[data-record="d3999"] [data-cell="m11"]')).toBeInViewport({ ratio: 0.9 })
  await sheet.keyboard.press('Home')
  await sheet.keyboard.press('ArrowRight')
  await sheet.keyboard.press('Enter')
  await expect(sheet.getByLabel('案件 3999のメモ')).toBeFocused()
  await sheet.keyboard.type('x')
  await sheet.keyboard.press('ArrowLeft')
  await expect(sheet.getByLabel('案件 3999のメモ')).toBeFocused()
  await sheet.keyboard.press('Escape')
  await expect(sheet.locator('tr[data-record="d3999"] [data-cell="memo"]')).toBeFocused()
  await sheet.keyboard.press('ArrowRight')
  await sheet.keyboard.press('ArrowRight')
  await sheet.keyboard.press('Enter')
  expect(await sheet.evaluate(() => window.pressed)).toEqual(['d3999 v1'])
  expect(await sheet.locator('.acb-ui-table [tabindex="0"]').count()).toBe(1)
})

test('右の端から Home で固定の列へ戻ると、横の位置も左へ戻る。固定の列を上下に動くだけなら、横は動かない', async ({ sheet }) => {
  await sheet.setViewportSize({ width: 600, height: 700 })
  await bigTable(sheet, 100)
  const left = () => box(sheet).evaluate(n => n.scrollLeft)
  await sheet.keyboard.press('Tab')
  await sheet.keyboard.press('Control+End')
  expect(await left()).toBeGreaterThan(100)
  await sheet.keyboard.press('Control+Home')
  await expect(sheet.getByRole('rowheader', { name: '案件 0', exact: true })).toBeFocused()
  expect(await left()).toBe(0)
  await box(sheet).evaluate(n => { n.scrollLeft = 80 })
  await sheet.keyboard.press('ArrowDown')
  expect(await left()).toBe(80)
})

test('文字の大きさ・行の高さ・列の幅は、囲みの値だけで変わり、下の端まで見られる', async ({ sheet }) => {
  await bigTable(sheet, 1000)
  await sheet.addStyleTag({ content: '#app { --acb-text: 22px; --acb-row: 60px; --acb-col-month: 150px; }' })
  await sheet.evaluate(() => window.t.set(window.t.rows))
  await frames(sheet)
  const cell = drawnRows(sheet).nth(2).locator('[data-cell="m3"]')
  expect(await cell.evaluate(n => getComputedStyle(n).fontSize)).toBe('22px')
  const size = await cell.boundingBox()
  expect(Math.round(size!.height)).toBe(60)
  expect(Math.round(size!.width)).toBeGreaterThanOrEqual(150)
  await box(sheet).evaluate(n => { n.scrollTop = n.scrollHeight })
  await expect(sheet.getByRole('rowheader', { name: '案件 999', exact: true })).toBeInViewport()
  expect(await box(sheet).evaluate(n => Math.abs(n.scrollHeight - 60 * 1000))).toBeLessThan(200)
})

test('長い文を折り返す表（wrap）は全部の行を描き、空の表は文を出す', async ({ sheet }) => {
  await bigTable(sheet, 300, { wrap: true, empty: '案件がまだありません。' })
  await expect(drawnRows(sheet)).toHaveCount(300)
  await sheet.evaluate(() => window.t.set([]))
  await expect(sheet.getByText('案件がまだありません。')).toBeVisible()
})

test('id のない行・同じ id・同じ列の名前は、何を直すかを言って止まる', async ({ sheet }) => {
  const said = await sheet.evaluate(() => {
    const t = window.acbUi.table({ label: '表', columns: [{ key: 'a', label: 'A' }] })
    return [() => t.set([{}]), () => t.set([{ id: 1 }, { id: 1 }]), () => window.acbUi.table({ label: '表', columns: [{ key: 'a' }, { key: 'a' }] })].map(run => { try { run(); return '' } catch (e) { return (e as Error).message } })
  })
  expect(said[0]).toContain('id')
  expect(said[1]).toContain('id')
  expect(said[2]).toContain('key')
})

test('出たり消えたりする物があっても、隣の物と取り違えない（打った文・押したボタン）', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw } = window.acbUi
    window.again = more => draw(window.app,
      more?.on ? el('input', { 'aria-label': '理由' }) : null, el('input', { 'aria-label': 'メモ' }),
      [more?.on ? el('button', { onclick: () => { window.pressed.push('削除') } }, '削除') : null, el('button', { onclick: () => { window.pressed.push('開く') } }, '開く')])
    window.again()
  })
  await sheet.getByLabel('メモ').pressSequentially('あとで')
  await sheet.evaluate(() => window.again({ on: true }))
  await expect(sheet.getByLabel('メモ')).toHaveValue('あとで')
  await expect(sheet.getByLabel('メモ')).toBeFocused()
  await expect(sheet.getByLabel('理由')).toHaveValue('')
  await sheet.evaluate(() => window.again())
  await sheet.getByRole('button', { name: '開く' }).focus()
  await sheet.evaluate(() => window.again({ on: true }))
  await sheet.keyboard.press('Enter')
  expect(await sheet.evaluate(() => window.pressed)).toEqual(['開く'])
})

test('選択肢が増えても後から届いても、選んだ物と渡した値は変わらない', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw } = window.acbUi
    window.again = more => draw(window.app, ['触らない', '選ぶ'].map(name => el('select', { 'aria-label': name, value: 'b' }, (more?.options as string[]).map(v => el('option', { value: v }, v)))))
    window.again({ options: [] })
    window.again({ options: ['a', 'b', 'c'] })
  })
  await expect(sheet.getByLabel('触らない')).toHaveValue('b')
  await sheet.getByLabel('選ぶ').selectOption('c')
  await sheet.evaluate(() => window.again({ options: ['x', 'a', 'b', 'c'] }))
  await expect(sheet.getByLabel('触らない')).toHaveValue('b')
  await expect(sheet.getByLabel('選ぶ')).toHaveValue('c')
  // The choice is no longer there: back to what the screen gave.
  await sheet.evaluate(() => window.again({ options: ['a', 'b'] }))
  await expect(sheet.getByLabel('選ぶ')).toHaveValue('b')
})

test('日本語の変換の途中で行が動いても、文字が重ならず、欄を出た時の change も届く', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw, table } = window.acbUi
    window.t = table({ label: '表', columns: [{ key: 'memo', label: 'メモ', cell: (r: { id: string }) => el('input', { 'aria-label': r.id, value: '', onchange: (e: Event) => { window.pressed.push((e.target as HTMLInputElement).value) } }) }] })
    window.t.set(['a', 'b', 'c'].map(id => ({ id })))
    draw(window.app, window.t.el)
  })
  const keys = await sheet.context().newCDPSession(sheet)
  await sheet.getByLabel('c').focus()
  await keys.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 })
  await sheet.evaluate(() => window.t.set(['c', 'a', 'b'].map(id => ({ id }))))
  await sheet.evaluate(() => window.t.set(['a', 'b'].map(id => ({ id }))))
  await keys.send('Input.insertText', { text: '日本語' })
  await expect(sheet.getByLabel('c')).toHaveValue('日本語')
  await sheet.getByLabel('a', { exact: true }).focus()
  expect(await sheet.evaluate(() => window.pressed)).toEqual(['日本語'])
})

test('チェック・選択・途中の日付・書き込める欄も打ちかけ。巻いても、渡した値が変わっても残る', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw, table } = window.acbUi
    window.t = table({ label: '表', columns: [{ key: 'title', label: '名前', value: (r: { id: string }) => r.id }, { key: 'edit', label: '欄', cell: (r: { id: string; day?: string }) => [
      el('input', { type: 'checkbox', 'aria-label': `${r.id} 済み` }),
      el('select', { 'aria-label': `${r.id} 確度` }, ['30%', '50%'].map(v => el('option', {}, v))),
      el('input', { type: 'date', 'aria-label': `${r.id} 日`, value: r.day }),
      el('textarea', { 'aria-label': `${r.id} 文` }),
      el('div', { contenteditable: 'true', 'aria-label': `${r.id} 自由`, style: 'min-width:4em' }, 'もと'),
    ] }] })
    window.t.set(Array.from({ length: 2000 }, (_, i) => ({ id: `r${i}` })))
    draw(window.app, window.t.el)
  })
  await sheet.getByLabel('r1 済み').check()
  await sheet.getByLabel('r2 確度').selectOption('50%')
  await sheet.getByLabel('r3 日').focus()
  await sheet.keyboard.type('12')
  await sheet.getByLabel('r4 文').fill('長い文')
  await sheet.getByLabel('r5 自由').click()
  await sheet.getByLabel('r5 自由').selectText()
  await sheet.keyboard.press('ArrowRight')
  await sheet.keyboard.type('XYZ')
  await sheet.keyboard.press('ArrowLeft')
  await expect(sheet.getByLabel('r5 自由')).toBeFocused()
  await sheet.getByLabel('r0 済み').focus()
  await box(sheet).evaluate(n => { n.scrollTop = 40_000 })
  await frames(sheet)
  expect(await box(sheet).evaluate(n => n.scrollTop)).toBe(40_000)
  await sheet.evaluate(() => window.t.set(window.t.rows.map(r => ({ ...r, day: '2026-01-05' }))))
  await box(sheet).evaluate(n => { n.scrollTop = 0 })
  await frames(sheet)
  expect(await box(sheet).evaluate(n => n.scrollTop)).toBe(0)
  await expect(sheet.getByLabel('r1 済み')).toBeChecked()
  await expect(sheet.getByLabel('r2 確度')).toHaveValue('50%')
  expect(await sheet.getByLabel('r3 日').evaluate((n: HTMLInputElement) => [n.value, n.validity.badInput])).toEqual(['', true])
  await expect(sheet.getByLabel('r4 文')).toHaveValue('長い文')
  await expect(sheet.getByLabel('r5 自由')).toHaveText('もとXYZ')
  await expect(sheet.getByLabel('r6 日')).toHaveValue('2026-01-05')
})

test('改行の書き方が違うだけの文は打ちかけにしない。欄でない物の値（進み具合）はいつも新しくする', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw } = window.acbUi
    window.again = more => draw(window.app, el('textarea', { 'aria-label': '文', value: more?.text }), el('progress', { max: 100, value: more?.done }))
    window.again({ text: 'a\r\nb', done: 30 })
    window.again({ text: '直した', done: 60 })
  })
  await expect(sheet.getByLabel('文')).toHaveValue('直した')
  expect(await sheet.locator('progress').evaluate((n: HTMLProgressElement) => n.value)).toBe(60)
})

test('一覧から外れた打ちかけの行も、合計の行も、矢印と読み上げの行の番号に入る', async ({ sheet }) => {
  await bigTable(sheet, 4000)
  await sheet.evaluate(() => {
    const { table, draw, el } = window.acbUi
    const rows = window.t.rows
    window.t = table({ label: '合計つき', columns: [{ key: 'title', label: '案件', value: (r: { title: string }) => r.title }, { key: 'memo', label: 'メモ', cell: (r: { title: string }) => el('input', { 'aria-label': `${r.title}のメモ` }) }], foot: (all: unknown[]) => [{ key: 'sum', cells: { title: '合計', memo: `${all.length}件` } }] })
    window.t.set(rows)
    draw(window.app, window.t.el)
  })
  for (const n of [3, 4, 5]) await sheet.getByLabel(`案件 ${n}のメモ`).fill('x')
  await sheet.evaluate(() => window.t.set(window.t.rows.filter(r => !['d3', 'd4', 'd5'].includes(r.id))))
  // Focus stays in the kept row; the arrows go on from there.
  await sheet.keyboard.press('Escape')
  await sheet.keyboard.press('ArrowLeft')
  await expect(sheet.locator('tr[data-record="d5"] [data-cell="title"]')).toBeFocused()
  await sheet.keyboard.press('ArrowDown')
  await expect(sheet.locator('tr[data-record="d6"] [data-cell="title"]')).toBeFocused()
  await sheet.keyboard.press('ArrowUp')
  await sheet.keyboard.press('ArrowUp')
  await expect(sheet.locator('tr[data-record="d4"] [data-cell="title"]')).toBeFocused()
  // The kept rows' height counts: the row the keys come to is never under the totals.
  for (let i = 0; i < 4; i++) {
    await sheet.keyboard.press('PageDown')
    const [on, sum] = await Promise.all([sheet.locator(':focus').boundingBox(), sheet.locator('tfoot tr').boundingBox()])
    expect(on!.y + on!.height).toBeLessThanOrEqual(sum!.y + 2)
  }
  await sheet.keyboard.press('Control+End')
  await expect(sheet.getByRole('gridcell', { name: '3997件' })).toBeFocused()
  await sheet.keyboard.press('ArrowUp')
  const last = sheet.locator('tr[data-record="d3999"] [data-cell="memo"]')
  await expect(last).toBeFocused()
  const [cell, foot] = await Promise.all([last.boundingBox(), sheet.locator('tfoot tr').boundingBox()])
  expect(cell!.y + cell!.height).toBeLessThanOrEqual(foot!.y + 2)
  const numbers = await sheet.locator('.acb-ui-table tr[aria-rowindex]').evaluateAll(list => list.map(n => Number(n.getAttribute('aria-rowindex'))))
  expect(new Set(numbers).size).toBe(numbers.length)
  expect(Math.max(...numbers)).toBe(4002)
  await expect(sheet.getByRole('grid')).toHaveAttribute('aria-rowcount', '4002')
})

test('押したボタンがなくなっても、矢印はそのます目から続く', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw, table } = window.acbUi
    window.t = table({ label: '表', columns: [{ key: 'title', label: '名前', value: (r: { id: string }) => r.id }, { key: 'go', label: '次', cell: (r: { id: string; done?: boolean }) => (r.done ? null : el('button', { onclick: () => window.t.set(window.t.rows.map(x => (x.id === r.id ? { ...x, done: true } : x))) }, '終えた')) }] })
    window.t.set([{ id: 'a' }, { id: 'b' }])
    draw(window.app, window.t.el)
  })
  await sheet.locator('tr[data-record="a"] button').click()
  await expect(sheet.locator('tr[data-record="a"] [data-cell="go"]')).toBeFocused()
  await sheet.keyboard.press('ArrowDown')
  await expect(sheet.locator('tr[data-record="b"] button')).toBeFocused()
})

test('値が同じ選択肢が2つあっても、選ばれている方は変わらない', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw } = window.acbUi
    const options = () => [['a', '東京'], ['a', '大阪'], ['b', '福岡']].map(([value, name]) => el('option', { value }, name))
    window.again = () => draw(window.app, el('select', { 'aria-label': '触らない', value: 'a' }, options()), el('select', { 'aria-label': '選ぶ' }, options()), el('select', { 'aria-label': 'いくつも', multiple: true }, options()))
    window.again()
  })
  const at = (name: string) => sheet.getByLabel(name).evaluate((n: HTMLSelectElement) => Array.from(n.selectedOptions).map(o => o.text))
  await sheet.getByLabel('選ぶ').selectOption({ label: '大阪' })
  await sheet.getByLabel('いくつも').selectOption([{ label: '大阪' }, { label: '福岡' }])
  await sheet.evaluate(() => { window.again(); window.again() })
  expect(await at('触らない')).toEqual(['東京'])
  expect(await at('選ぶ')).toEqual(['大阪'])
  expect(await at('いくつも')).toEqual(['大阪', '福岡'])
})

test('書き込める欄の中に前からの要素を入れても、触るまでは打ちかけにしない', async ({ sheet }) => {
  const typing = await sheet.evaluate(() => {
    const ui = window.acbUi as Ui & { typing(root: Element): boolean }
    const { el, draw } = ui
    const name = el('b', {}, '佐藤')
    const said: boolean[] = []
    draw(window.app, name)
    for (const word of ['へ', '様へ', '様']) {
      draw(window.app, el('div', { contenteditable: 'true', class: 'free' }, name, word))
      said.push(ui.typing(window.app))
    }
    return said
  })
  expect(typing).toEqual([false, false, false])
  await expect(sheet.locator('.free')).toHaveText('佐藤様')
})

test('合計の行の key が記録の id と同じでも、残す行は1つだけ', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { el, draw, table } = window.acbUi
    window.t = table({ label: '表', columns: [{ key: 'memo', label: 'メモ', cell: (r: { id: string }) => el('input', { 'aria-label': r.id }) }], foot: () => [{ key: 'sum', cells: { memo: el('button', {}, '合計を写す') } }] })
    window.t.set([{ id: 'sum' }, { id: 'a' }])
    draw(window.app, window.t.el)
  })
  await sheet.getByLabel('sum').fill('x')
  await sheet.getByRole('button', { name: '合計を写す' }).focus()
  await sheet.evaluate(() => window.t.set([{ id: 'a' }]))
  await expect(sheet.getByText('いまの一覧にない行')).toHaveCount(1)
  await expect(sheet.getByRole('grid')).toHaveAttribute('aria-rowcount', '4')
  await expect(sheet.getByRole('button', { name: '合計を写す' })).toBeFocused()
})

/** A page with a button that asks, and what the answers were. */
async function askPage(page: Page, options: Record<string, unknown>, field = false): Promise<void> {
  await page.evaluate(({ options, field }) => {
    const { el, draw, ask } = window.acbUi
    draw(window.app, el('h1', {}, '案件'), el('button', { onclick: async () => {
      const why = el('textarea', { 'aria-label': '理由' }) as HTMLTextAreaElement
      const yes = await ask({ ...options, ...(field ? { check: () => (why.value.trim() ? '' : '理由を書いてください') } : {}) }, '見込みの表から消えます。', field ? why : null)
      window.pressed.push(`${yes} ${why.value}`.trim())
    } }, '失注にする'))
  }, { options, field })
}
const answers = (page: Page) => page.evaluate(() => window.pressed)

test('確かめる窓は、yes を押した時だけ true。閉じたら元のボタンに戻る', async ({ sheet }) => {
  await askPage(sheet, { title: '3件を失注にしますか？', yes: '失注にする', danger: true })
  const opener = sheet.locator('#app button')
  const box = sheet.getByRole('alertdialog', { name: '3件を失注にしますか？' })
  await opener.click()
  await expect(box).toBeVisible()
  await expect(box).toHaveAccessibleDescription('見込みの表から消えます。')
  // A dangerous one starts on the way out; a key still held down from the button that opened it does nothing.
  await expect(box.getByRole('button', { name: 'やめる' })).toBeFocused()
  await sheet.keyboard.press('Enter')
  await expect(box).toHaveCount(0)
  await expect(opener).toBeFocused()
  await opener.click()
  await sheet.keyboard.press('Escape')
  await opener.click()
  await box.getByRole('button', { name: '失注にする' }).click()
  await expect(box).toHaveCount(0)
  expect(await answers(sheet)).toEqual(['false', 'false', 'true'])
})

test('開いたボタンの押し過ぎ（二度押し・押しっぱなし）では決まらない', async ({ sheet }) => {
  await askPage(sheet, { title: '進めますか？', yes: '進める' })
  const box = sheet.getByRole('dialog')
  await sheet.locator('#app button').focus()
  await sheet.keyboard.down('Enter')
  await expect(box.getByRole('button', { name: '進める' })).toBeFocused()
  await sheet.keyboard.down('Enter')
  await expect(box).toBeVisible()
  await sheet.keyboard.up('Enter')
  await box.getByRole('button', { name: '進める' }).dispatchEvent('click', { detail: 2 })
  await expect(box).toBeVisible()
  expect(await answers(sheet)).toEqual([])
  await sheet.keyboard.press('Enter')
  expect(await answers(sheet)).toEqual(['true'])
})

test('窓に書いた物は、うっかりの Esc 1回では消えず、［やめる］なら1回で閉じる。変換中の Esc では閉じない。足りない時は文を出して閉じない', async ({ sheet }) => {
  await askPage(sheet, { title: '戻しますか？', yes: '戻す' }, true)
  const box = sheet.getByRole('dialog')
  await sheet.locator('#app button').click()
  await expect(sheet.getByLabel('理由')).toBeFocused()
  await box.getByRole('button', { name: '戻す' }).click()
  await expect(box.getByRole('alert')).toHaveText('理由を書いてください')
  await sheet.getByLabel('理由').pressSequentially('金額が違う')
  await expect(box.getByRole('alert')).toHaveCount(0)
  await sheet.getByLabel('理由').evaluate(n => n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })))
  await expect(box.getByRole('alert')).toHaveCount(0)
  await sheet.keyboard.press('Escape')
  await expect(box.getByRole('alert')).toContainText('書いた物があります')
  // Writing on takes the warning back.
  await sheet.keyboard.type('、')
  await sheet.keyboard.press('Escape')
  await expect(box).toBeVisible()
  await expect(sheet.getByLabel('理由')).toHaveValue('金額が違う、')
  await box.getByRole('button', { name: '戻す' }).click()
  await sheet.locator('#app button').click()
  await sheet.getByLabel('理由').fill('x')
  await sheet.keyboard.press('Escape')
  await sheet.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
  // The button is pressed on purpose: once is enough.
  await sheet.locator('#app button').click()
  await sheet.getByLabel('理由').fill('y')
  await box.getByRole('button', { name: 'やめる' }).click()
  await expect(box).toHaveCount(0)
  expect(await answers(sheet)).toEqual(['true 金額が違う、', 'false x', 'false y'])
})

test('窓が開いている間に画面を描き直しても窓は残り、開いたボタンが消えていたら見出しに戻る。2つ目は開かない', async ({ sheet }) => {
  await askPage(sheet, { title: '消しますか？', yes: '消す', danger: true })
  await sheet.locator('#app button').click()
  const said = await sheet.evaluate(() => {
    const { el, draw, ask } = window.acbUi
    draw(document.body, el('h1', {}, '描き直した画面'))
    try { void ask({ title: 'もう1つ', yes: 'する' }); return '' } catch (e) { return (e as Error).message }
  })
  expect(said).toContain('もう1つ開いています')
  await sheet.getByRole('alertdialog').getByRole('button', { name: '消す' }).click()
  expect(await answers(sheet)).toEqual(['true'])
  await expect(sheet.getByRole('heading', { name: '描き直した画面' })).toBeFocused()
})

test('Esc の押しっぱなしでも、el で作っていない欄でも、書いた物は1回では消えない', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const field = document.createElement('textarea')
    field.setAttribute('aria-label', '理由')
    void window.acbUi.ask({ title: '戻しますか？', yes: '戻す' }, field).then(yes => { window.pressed.push(String(yes)) })
  })
  await sheet.getByLabel('理由').pressSequentially('金額')
  await sheet.keyboard.down('Escape')
  await sheet.keyboard.down('Escape')
  await sheet.keyboard.down('Escape')
  await sheet.keyboard.up('Escape')
  await expect(sheet.getByLabel('理由')).toHaveValue('金額')
  await sheet.keyboard.press('Escape')
  expect(await answers(sheet)).toEqual(['false'])
})

test('窓ごと取り除かれたら「いいえ」とし、次の窓は開ける', async ({ sheet }) => {
  const first = await sheet.evaluate(async () => {
    const answer = window.acbUi.ask({ title: '消しますか？', yes: '消す' })
    document.querySelector('dialog')!.remove()
    return Promise.race([answer, new Promise(r => { setTimeout(r, 500, 'まだ') })])
  })
  expect(first).toBe(false)
  await sheet.evaluate(() => { void window.acbUi.ask({ title: '次', yes: 'する' }) })
  await expect(sheet.getByRole('dialog', { name: '次' })).toBeVisible()
})

test('窓は、プラグインの画面と同じ枠（allow-scripts だけ）の中で開く', async ({ page }) => {
  await page.setContent('<iframe sandbox="allow-scripts" style="width:600px;height:400px"></iframe>')
  const html = `${css(join(TOKENS, 'primitives.css'), join(TOKENS, 'theme.css'), join(PARTS, 'acb-parts.css'), join(PARTS, 'acb', 'parts.css'))}<main></main>${js('acb/base.js')}${js('acb/ask.js')}<script>acbUi.ask({ title: '消しますか？', yes: '消す' }).then(yes => { document.querySelector('main').textContent = String(yes) })</script>`
  await page.locator('iframe').evaluate((n, html) => { (n as HTMLIFrameElement).srcdoc = html }, html)
  const frame = page.frameLocator('iframe')
  await frame.getByRole('button', { name: '消す' }).click()
  await expect(frame.locator('main')).toHaveText('true')
})

/**
 * One value to put right in place. A save is noted as `version value`; `answer` decides what comes of it (by default it
 * is saved and the screen is drawn again with the next version).
 */
async function editPage(page: Page, options: Record<string, unknown>): Promise<void> {
  await page.evaluate(options => {
    const { el, draw, edit } = window.acbUi
    window.now = { version: 1, value: options.value ?? null }
    window.again = more => {
      Object.assign(window.now, more)
      const version = window.now.version as number
      draw(window.app, edit({ id: 'x', label: '値', ...options, value: window.now.value, save: (next: unknown) => { window.pressed.push(`v${version} ${JSON.stringify(next)}`); return window.answer(next) } }), el('p', {}, 'ほかの所'), el('button', {}, 'ほかのボタン'))
    }
    window.answer = next => { window.again({ version: (window.now.version as number) + 1, value: next }) }
    window.again()
  }, options)
}
const words = (page: Page) => page.locator('.acb-ui-edit-words')
const field = (page: Page) => page.locator('.acb-ui-edit :is(input, select, textarea)')
const sent = (page: Page) => page.evaluate(() => window.pressed)

test('その場で直す：押すと同じ所が欄になり、Enter で保存して元の所へ戻る。Esc ならそのまま', async ({ sheet }) => {
  await editPage(sheet, { value: '見積もりを送る' })
  await words(sheet).click()
  await expect(field(sheet)).toBeFocused()
  await sheet.keyboard.type('電話する')
  await sheet.keyboard.press('Escape')
  await expect(words(sheet)).toHaveText('見積もりを送る')
  await expect(words(sheet)).toBeFocused()
  await sheet.keyboard.press('Enter')
  await sheet.keyboard.type('電話する')
  await sheet.keyboard.press('Enter')
  await expect(words(sheet)).toHaveText('電話する')
  await expect(words(sheet)).toBeFocused()
  // Opened and closed as it was: nothing is sent.
  await sheet.keyboard.press('Enter')
  await sheet.keyboard.press('Enter')
  expect(await sent(sheet)).toEqual(['v1 "電話する"'])
})

test('その場で直す：ほかの所を押すと保存し、焦点は押した所に残る', async ({ sheet }) => {
  await editPage(sheet, { value: 'a' })
  await words(sheet).click()
  await field(sheet).fill('b')
  await sheet.getByRole('button', { name: 'ほかのボタン' }).click()
  await expect(sheet.getByRole('button', { name: 'ほかのボタン' })).toBeFocused()
  await words(sheet).click()
  await field(sheet).fill('')
  await sheet.getByText('ほかの所').click()
  expect(await sent(sheet)).toEqual(['v1 "b"', 'v2 null'])
})

test('その場で直す：変換を決める Enter では保存しない', async ({ sheet }) => {
  await editPage(sheet, { value: '' })
  await words(sheet).click()
  const keys = await sheet.context().newCDPSession(sheet)
  await keys.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 })
  await field(sheet).evaluate(n => { for (const key of ['Enter', 'Escape']) n.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true })) })
  await sheet.evaluate(() => window.again())
  await keys.send('Input.insertText', { text: '日本' })
  await expect(field(sheet)).toHaveValue('日本')
  expect(await sent(sheet)).toEqual([])
  await sheet.keyboard.press('Enter')
  expect(await sent(sheet)).toEqual(['v1 "日本"'])
})

test('金額と数：読み方', async ({ sheet }) => {
  const read = (kind: string, text: string, o = {}) => sheet.evaluate(([k, t, x]) => window.acbUi.edit.read(k as string, t as string, x as Record<string, unknown>), [kind, text, o] as const)
  for (const [text, unit, yen] of [['１２０万円', '円', 1_200_000], ['1,200,000', '円', 1_200_000], ['120', '万円', 1_200_000], ['12.5', '万円', 125_000], ['3000円', '万円', 3000], ['５千円', '円', 5000], ['-3', '円', -3], ['0', '円', 0]] as const) expect(await read('money', text, { unit }), text).toEqual({ value: yen })
  for (const text of ['百万', '12万3千', '1.5.2', '0.5', '1e5']) expect((await read('money', text)).error, text).toBeTruthy()
  expect(await read('money', ' ')).toEqual({ value: null })
  expect((await read('money', '', { required: true })).error).toContain('空のまま')
  expect(await read('number', '１，２００．５')).toEqual({ value: 1200.5 })
  expect((await read('number', '3万円')).error).toBeTruthy()
  // Never another number than the one written.
  for (const [kind, text] of [['number', '９００７１９９２５４７４０９９３'], ['number', '9'.repeat(400)], ['number', '1.2345678901234567'], ['money', '9'.repeat(310)], ['money', '0.00001円'], ['money', '1.00005万円'], ['money', '999999999999999万円'], ['number', `0.${'0'.repeat(400)}1`]] as const) expect((await read(kind, text)).error, text).toBeTruthy()
  expect(await read('money', '1.2300円', { unit: '万円' })).toHaveProperty('error')
  expect(await read('money', '0.29万円')).toEqual({ value: 2900 })
  expect(await read('number', '.05')).toEqual({ value: 0.05 })
  expect(await read('date', '2028-02-29')).toEqual({ value: '2028-02-29' })
  expect((await read('date', '2026-02-31')).error).toBeTruthy()
})

test('金額：読めない物は、打った文を残して何を書けばよいかを言う。丸めて見える金額は、直さなければ変わらない', async ({ sheet }) => {
  await editPage(sheet, { kind: 'money', unit: '万円', value: 1_234_567 })
  await expect(words(sheet)).toHaveText('123.5')
  await words(sheet).click()
  await expect(field(sheet)).toHaveValue('123.4567')
  await sheet.keyboard.press('Enter')
  // Written another way, but the same amount.
  await words(sheet).click()
  await field(sheet).fill('１２３．４５６７万円')
  await sheet.keyboard.press('Enter')
  expect(await sent(sheet)).toEqual([])
  await words(sheet).click()
  await field(sheet).fill('百二十')
  await sheet.getByText('ほかの所').click()
  await expect(sheet.getByRole('alert')).toContainText('120万円')
  await expect(field(sheet)).toHaveValue('百二十')
  expect(await sent(sheet)).toEqual([])
  await field(sheet).fill('130')
  await expect(sheet.getByRole('alert')).toHaveCount(0)
  await sheet.keyboard.press('Enter')
  expect(await sent(sheet)).toEqual(['v1 1300000'])
})

test('日付：1字ずつ打っている間は送らず、決めた時に1回だけ送る。途中の日付では閉じない', async ({ sheet }) => {
  await editPage(sheet, { kind: 'date', value: '2026-12-22' })
  await expect(words(sheet)).toHaveText('2026/12/22')
  await words(sheet).click()
  await field(sheet).evaluate((n: HTMLInputElement) => { n.value = '0002-12-22' })
  await sheet.keyboard.press('Enter')
  await expect(sheet.getByRole('alert')).toContainText('4桁')
  await field(sheet).focus()
  await sheet.keyboard.press('Delete')
  await sheet.keyboard.press('Enter')
  await expect(sheet.getByRole('alert')).toContainText('日まで')
  expect(await sent(sheet)).toEqual([])
  await sheet.keyboard.press('Escape')
  await words(sheet).click()
  // Digits go into the parts of the date one after the other, in the browser's own order.
  // The year takes four and no more (in the Japanese order, six would swallow the month).
  await sheet.keyboard.type('011512027')
  expect(await sent(sheet)).toEqual([])
  await sheet.keyboard.press('Enter')
  expect(await sent(sheet)).toEqual(['v1 "2027-01-15"'])
})

test('選ぶ欄：選んだら保存する。もう選べない値も、開いて閉じるだけでは消えない', async ({ sheet }) => {
  await editPage(sheet, { kind: 'person', value: 'u9', options: [{ value: 'u1', label: '担当 一' }, { value: 'u2', label: '担当 二' }] })
  await words(sheet).click()
  await sheet.getByRole('button', { name: 'ほかのボタン' }).focus()
  expect(await sent(sheet)).toEqual([])
  await words(sheet).click()
  await field(sheet).selectOption('u2')
  await expect(words(sheet)).toHaveText('担当 二')
  expect(await sent(sheet)).toEqual(['v1 "u2"'])
  // Two that read the same but are not.
  await editPage(sheet, { id: 'z', kind: 'choice', value: 1, options: [{ value: 1, label: '旧' }, { value: '1', label: '新' }] })
  await words(sheet).click()
  await field(sheet).selectOption({ label: '新' })
  expect(await sent(sheet)).toEqual(['v1 "u2"', 'v1 "1"'])
  await sheet.evaluate(() => { window.pressed.pop() })
  // What must be there cannot be emptied, and one that is still empty can be opened and left.
  await editPage(sheet, { id: 'r', kind: 'choice', required: true, value: null, options: ['a'] })
  await words(sheet).click()
  await sheet.keyboard.press('Enter')
  await expect(field(sheet)).toHaveCount(0)
  expect(await sent(sheet)).toEqual(['v1 "u2"'])
  await editPage(sheet, { id: 'y', kind: 'boolean', value: false })
  await expect(words(sheet)).toHaveText('いいえ')
  await words(sheet).click()
  await field(sheet).selectOption('はい')
  expect(await sent(sheet)).toEqual(['v1 "u2"', 'v1 true'])
})

test('キーボードで選ぶ間は送らず、Enter で決める', async ({ sheet }) => {
  await editPage(sheet, { kind: 'choice', value: 'a', options: ['a', 'b', 'c'] })
  await words(sheet).focus()
  await sheet.keyboard.press('Enter')
  await sheet.keyboard.press('b')
  await field(sheet).evaluate((n: HTMLSelectElement) => { n.value = 'c'; n.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(await sent(sheet)).toEqual([])
  await sheet.keyboard.press('Enter')
  expect(await sent(sheet)).toEqual(['v1 "c"'])
})

test('長い文：Enter は改行、⌘か Ctrl と Enter で保存', async ({ sheet }) => {
  await editPage(sheet, { kind: 'long_text', value: '' })
  await words(sheet).click()
  await sheet.keyboard.type('一行目')
  await sheet.keyboard.press('Enter')
  await sheet.keyboard.type('二行目')
  await sheet.keyboard.press('Control+Enter')
  await expect(field(sheet)).toHaveCount(0)
  expect(await sent(sheet)).toEqual(['v1 "一行目\\n二行目"'])
})

test('直している間に記録が新しくなっても、開いた時の版で送る。断られたら、打った文と、いまの値が見える', async ({ sheet }) => {
  await editPage(sheet, { value: 'もと' })
  await sheet.evaluate(() => { window.answer = () => 'ほかの人が先に直しました。' })
  await words(sheet).click()
  await field(sheet).fill('わたしの')
  await sheet.evaluate(() => window.again({ version: 2, value: 'ほかの人の' }))
  await expect(field(sheet)).toHaveValue('わたしの')
  await sheet.keyboard.press('Enter')
  await expect(sheet.getByRole('alert')).toContainText('いまは「ほかの人の」です')
  await expect(field(sheet)).toHaveValue('わたしの')
  await expect(field(sheet)).toBeFocused()
  await sheet.keyboard.press('Enter')
  expect(await sent(sheet)).toEqual(['v1 "わたしの"', 'v2 "わたしの"'])
})

test('保存している間は2回送らず、失敗しても打った文は残る。承認に回っただけなら、直ったようには見せない', async ({ sheet }) => {
  await editPage(sheet, { value: 'もと' })
  await sheet.evaluate(() => { window.answer = () => new Promise(done => { window.addEventListener('done', () => done('混み合っています。'), { once: true }) }) })
  await words(sheet).click()
  await field(sheet).fill('新しい')
  await sheet.keyboard.press('Enter')
  await expect(words(sheet)).toHaveAttribute('aria-busy', 'true')
  await words(sheet).click()
  await expect(field(sheet)).toHaveCount(0)
  // Somebody working elsewhere by then is not pulled back.
  await sheet.getByRole('button', { name: 'ほかのボタン' }).focus()
  await sheet.evaluate(() => window.dispatchEvent(new Event('done')))
  await expect(field(sheet)).toHaveValue('新しい')
  await expect(sheet.getByRole('button', { name: 'ほかのボタン' })).toBeFocused()
  await sheet.evaluate(() => { window.answer = () => ({ note: '承認をお願いしました' }) })
  await field(sheet).focus()
  await sheet.keyboard.press('Enter')
  await expect(words(sheet)).toHaveText('もと')
  await expect(sheet.getByRole('status')).toHaveText('承認をお願いしました')
  await sheet.evaluate(() => window.again({ value: '新しい' }))
  await expect(sheet.getByRole('status')).toHaveCount(0)
  expect(await sent(sheet)).toHaveLength(2)
})

/** A table sorted by an amount that is put right in place. */
async function editTable(page: Page, count: number): Promise<void> {
  await page.evaluate(count => {
    const { el, draw, table, edit } = window.acbUi
    let rows = Array.from({ length: count }, (_, i) => ({ id: `d${i}`, title: `案件 ${i}`, amount: (i + 1) * 100, version: 1 }))
    const save = (id: string, amount: unknown) => { rows = rows.map(r => (r.id === id ? { ...r, amount: amount as number, version: r.version + 1 } : r)); window.t.set(rows) }
    window.t = table({
      label: '案件', sort: { key: 'amount', dir: 'asc' },
      columns: [
        { key: 'title', label: '案件', value: (r: { title: string }) => r.title },
        { key: 'amount', label: '金額', kind: 'money', value: (r: { amount: number }) => r.amount, cell: (r: { id: string; title: string; amount: number }) => edit({ id: `${r.id} amount`, label: `${r.title}の金額`, kind: 'money', value: r.amount, save: (next: unknown) => save(r.id, next) }) },
        { key: 'go', label: '次', cell: (r: { id: string }) => el('button', { onclick: () => { window.pressed.push(r.id) } }, '進める') },
      ],
    })
    window.again = more => { save(more!.id as string, more!.amount) }
    window.t.set(rows)
    draw(window.app, window.t.el)
  }, count)
}
const titles = (page: Page) => page.locator('.acb-ui-table tbody tr[data-record] [data-cell="title"]').allTextContents()

test('打っている間は、その行を今の場所に置いたままにし、欄を出てから並べ替える', async ({ sheet }) => {
  await editTable(sheet, 4000)
  await sheet.getByRole('button', { name: /^案件 2の金額/ }).click()
  const input = sheet.getByLabel('案件 2の金額')
  const top = (await input.boundingBox())!.y
  const keys = await sheet.context().newCDPSession(sheet)
  await keys.send('Input.imeSetComposition', { text: '３', selectionStart: 1, selectionEnd: 1 })
  // The same record is changed elsewhere, so that it belongs at the other end.
  await sheet.evaluate(() => window.again({ id: 'd2', amount: 9_999_999 }))
  await frames(sheet)
  expect((await input.boundingBox())!.y).toBe(top)
  expect((await titles(sheet)).slice(0, 4)).toEqual(['案件 0', '案件 1', '案件 2', '案件 3'])
  await keys.send('Input.insertText', { text: '３０' })
  await expect(input).toHaveValue('３０')
  // Taken from the list: still where it was, and marked.
  await sheet.evaluate(() => window.t.set(window.t.rows.filter(r => r.id !== 'd2')))
  expect((await input.boundingBox())!.y).toBe(top)
  await expect(sheet.getByText('いまの一覧にない行')).toHaveCount(1)
  await sheet.evaluate(() => window.again({ id: 'd2', amount: 9_999_999 }))
  await sheet.keyboard.press('Escape')
  await frames(sheet)
  expect((await titles(sheet)).slice(0, 3)).toEqual(['案件 0', '案件 1', '案件 3'])
})

test('欄を出るために押したボタンは、並べ替えで逃げない', async ({ sheet }) => {
  await editTable(sheet, 20)
  const next = sheet.locator('tr[data-record="d3"] button', { hasText: '進める' })
  // Measured again with the field open (another width of the window): the field asks for no room of its own.
  const wide = (width: number) => sheet.setViewportSize({ width, height: 700 }).then(() => frames(sheet))
  await wide(860)
  const closed = (await next.boundingBox())!.x
  await wide(900)
  await sheet.getByRole('button', { name: /^案件 0の金額/ }).click()
  await sheet.getByLabel('案件 0の金額').fill('99999')
  await expect.poll(() => sheet.evaluate(() => document.querySelector<HTMLElement>('.acb-ui-table table')!.style.tableLayout)).toBe('')
  await wide(860)
  expect(Math.abs((await next.boundingBox())!.x - closed)).toBeLessThan(2)
  // The press that opened the field is let go late (a slow machine): that is not this press.
  await sheet.evaluate(() => { const real = window.setTimeout; window.setTimeout = ((run: () => void, ms = 0) => real(run, ms || 30)) as typeof window.setTimeout })
  await sheet.locator('th', { hasText: '案件 5' }).dispatchEvent('pointerdown', { button: 0 })
  await sheet.locator('th', { hasText: '案件 5' }).dispatchEvent('pointerup')
  const go = (await next.boundingBox())!
  await sheet.mouse.move(go.x + 5, go.y + 5)
  await sheet.mouse.down()
  await sheet.waitForTimeout(80)
  await sheet.mouse.up()
  expect(await sheet.evaluate(() => window.pressed)).toEqual(['d3'])
  await expect.poll(async () => (await titles(sheet)).at(-1)).toBe('案件 0')
})

test('欄を開いても列の幅は変わらず、押している間は、長い値で保存されても列が動かない', async ({ sheet }) => {
  for (const wrap of [false, true]) {
    await sheet.evaluate(wrap => {
      const { el, draw, table, edit } = window.acbUi
      window.now = { memo: 'あ' }
      window.pressed = []
      window.t = table({ label: '表', wrap, columns: [
        { key: 'memo', label: 'メモ', cell: () => edit({ id: `memo ${wrap}`, label: 'メモ', value: window.now.memo, save: (next: unknown) => { window.now.memo = next; window.t.set([{ id: 'a' }]) } }) },
        { key: 'go', label: '次', cell: () => el('button', { onclick: () => { window.pressed.push('go') } }, '進める') }, { key: 'rest', label: '残り', value: () => 'い'.repeat(12) },
      ] })
      window.t.set([{ id: 'a' }])
      draw(window.app, window.t.el)
    }, wrap)
    const next = sheet.getByRole('button', { name: '進める' })
    const x = async () => (await next.boundingBox())!.x
    const closed = await x()
    await words(sheet).click()
    // The press is over once the columns are free again.
    const free = () => expect.poll(() => sheet.evaluate(() => document.querySelector<HTMLElement>('.acb-ui-table table')!.style.tableLayout)).toBe('')
    await free()
    expect(Math.abs(await x() - closed)).toBeLessThan(2)
    await field(sheet).fill('とても長いメモを書いて、列が広がるようにする')
    const pressedAt = (await next.boundingBox())!
    await sheet.mouse.move(pressedAt.x + 4, pressedAt.y + 6)
    await sheet.mouse.down()
    await sheet.waitForTimeout(60)
    expect(Math.abs(await x() - pressedAt.x)).toBeLessThan(1)
    await sheet.mouse.up()
    expect(await sheet.evaluate(() => window.pressed)).toEqual(['go'])
    // Let go: the words have the room they need (where long words wrap, the field had it already).
    if (!wrap) await expect.poll(x).toBeGreaterThan(pressedAt.x + 40)
  }
})

test('画面が作れない名前の一覧（check の ui-names）は、ブラウザの作り直せない名前と同じ', async ({ sheet }) => {
  const fixed = await sheet.evaluate(() => Object.entries(Object.getOwnPropertyDescriptors(window)).filter(([, d]) => !d.configurable).map(([name]) => name))
  // The language's own three, which nobody makes a function of, are not in the list.
  expect(fixed.filter(n => !['Infinity', 'NaN', 'undefined'].includes(n)).sort()).toEqual([...WINDOW_NAMES].sort())
})

test('直せる所・直せない所・見出しで、同じ列の文字の端がそろう（数の列は右、ほかは左）', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { table, draw, edit, el } = window.acbUi as unknown as { table: Ui['table']; draw: Ui['draw']; el: Ui['el']; edit(o: Record<string, unknown>): HTMLElement }
    type Row = { id: string; mine: boolean; yen: number; next: string }
    const cell = (kind: string, key: 'yen' | 'next') => (r: Row, shown: unknown) => (r.mine ? el('span', {}, edit({ id: `${r.id} ${key}`, label: key, kind, value: r[key], save: async () => {} })) : shown)
    window.t = table({ label: '表', columns: [
      { key: 'yen', label: '金額', kind: 'money', value: (r: Row) => r.yen, cell: cell('money', 'yen') },
      { key: 'next', label: '次にやる事', value: (r: Row) => r.next, cell: cell('text', 'next') },
      { key: 'fixed', label: '計算', kind: 'number', sort: false, value: (r: Row) => r.yen },
    ] })
    window.t.set([{ id: 'a', mine: false, yen: 2_000_000, next: '参加人数を聞く' }, { id: 'b', mine: true, yen: 1_200_000, next: '日程を送る' }])
    draw(window.app, window.t.el)
  })
  // Where the words themselves end, whatever they stand in: [the heading, the row nobody may put right, the row that may be].
  const ends = (key: string, side: 'left' | 'right') => sheet.evaluate(({ key, side }) => Array.from(document.querySelectorAll(`.acb-ui-table [data-cell="${key}"]`)).map(cell => {
    const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    range.selectNodeContents(texts.nextNode()!)
    return Math.round(range.getBoundingClientRect()[side])
  }), { key, side })
  for (const pad of ['8px', '2px']) {
    await sheet.evaluate(p => { window.app.style.setProperty('--acb-pad', p) }, pad)
    for (const [key, side] of [['next', 'left'], ['yen', 'right'], ['fixed', 'right']] as const) {
      const [head, plain, mine] = await ends(key, side)
      expect(head, `${key} の見出し`).toBe(plain)
      if (pad === '8px') expect(mine, key).toBe(plain)
    }
  }
})

test('表の中では行の高さが変わらず、直し方の文は全部見える', async ({ sheet }) => {
  await editTable(sheet, 20)
  const row = sheet.locator('tr[data-record="d1"]')
  const before = (await row.boundingBox())!.height
  await sheet.getByRole('button', { name: /^案件 1の金額/ }).click()
  await sheet.keyboard.type('たくさん')
  await sheet.keyboard.press('Enter')
  const said = sheet.getByRole('alert')
  await expect(said).toBeVisible()
  expect((await row.boundingBox())!.height).toBe(before)
  const [cell, over] = await Promise.all([sheet.getByLabel('案件 1の金額').boundingBox(), sheet.locator('.acb-ui-edit-over').boundingBox()])
  expect(over!.y).toBeGreaterThanOrEqual(cell!.y + cell!.height - 1)
  expect(over!.y).toBeLessThan(cell!.y + cell!.height + 12)
  expect(over!.height).toBeGreaterThan(18)
  // Esc once: the words come back, and the arrow keys go on from them.
  await sheet.keyboard.press('Escape')
  await sheet.keyboard.press('ArrowDown')
  await expect(sheet.getByRole('button', { name: /^案件 2の金額/ })).toBeFocused()
})

test('その場で直す：まだ無い種類は、使える種類を言って止まる', async ({ sheet }) => {
  const said = await sheet.evaluate(() => { try { window.acbUi.edit({ id: 'x', label: 'x', kind: 'file', save: () => {} }); return '' } catch (e) { return (e as Error).message } })
  expect(said).toContain('まだありません（text・')
})

test('保存を待つ間に行が一覧から外れても、失敗したら打った文と理由が見える。済んだら行は残らない', async ({ sheet }) => {
  for (const said of ['混み合っています。', undefined]) {
    await sheet.evaluate(said => {
      const { draw, table, edit } = window.acbUi
      const rows = ['a', 'b'].map(id => ({ id }))
      window.t = table({ label: '表', columns: [{ key: 'memo', label: 'メモ', cell: (r: { id: string }) => edit({ id: `${said} ${r.id}`, label: r.id, value: 'もと', save: () => new Promise(done => { window.addEventListener('done', () => done(said), { once: true }) }) }) }] })
      window.t.set(rows)
      draw(window.app, window.t.el)
    }, said)
    await sheet.getByRole('button', { name: /^a:/ }).press('Enter')
    await field(sheet).fill('わたしの')
    await sheet.getByRole('button', { name: /^b:/ }).focus()
    await sheet.evaluate(() => { window.t.set([{ id: 'b' }]) })
    await frames(sheet)
    await sheet.evaluate(() => { window.dispatchEvent(new Event('done')) })
    await frames(sheet)
    if (said) {
      await expect(sheet.getByLabel('a', { exact: true })).toHaveValue('わたしの')
      await expect(sheet.getByRole('alert')).toHaveText(said)
    } else await expect(drawnRows(sheet)).toHaveCount(1)
  }
})

/** Proposals for a, b, c (c needs no change); each call is noted as `id vN {what differs}`. */
async function batchPage(page: Page, fate: Record<string, string> = {}): Promise<void> {
  await page.evaluate(fate => {
    const { el, draw, batch } = window.acbUi
    const company: Company = window.company = {
      records: { a: { version: 1, amount: 1_000_000, due: '2026-12-01' }, b: { version: 1, amount: null, due: null }, c: { version: 1, amount: 5, due: null }, d: { version: 1, amount: 10, due: null } },
      fate, propose: { a: { amount: 1_200_000, due: '2026-12-01' }, b: { amount: 300_000, due: '2027-01-15' }, c: { amount: 5, due: null }, d: { amount: 20, due: null } },
    }
    const proposals = () => Object.entries(company.records).filter(([id]) => company.propose[id]).map(([id, r]) => ({ id, version: r.version, title: `案件 ${id}`, before: { amount: r.amount, due: r.due }, after: company.propose[id], why: '前の月と同じ' }))
    window.plan = batch({
      label: '見込みの案', verb: '直す', fields: [{ key: 'amount', label: '見込み', kind: 'money', unit: '万円' }, { key: 'due', label: '決まる日', kind: 'date' }],
      send: async (p: { id: string; version: number; after: { amount: number; due: string }; changed: unknown }) => {
        window.pressed.push(`${p.id} v${p.version} ${JSON.stringify(p.changed)}`)
        // `held`: the answer waits until the test lets it come.
        await new Promise<void>(done => { if (company.fate.held) window.addEventListener('done', () => done(), { once: true }); else setTimeout(done, 20) })
        const r = company.records[p.id]
        const f = company.fate[p.id]
        if (f === 'refused') return { ok: false, error: { code: 'NOT_ALLOWED', message: 'この人は直せません' } }
        if (f === 'lost') return { ok: false, error: { code: 'OFFLINE', message: 'つながっていません' } }
        if (p.version !== r.version) return { ok: false, error: { code: 'VERSION_CONFLICT', message: 'ほかの人が先に変えました' } }
        Object.assign(r, p.after, { version: r.version + 1 })
        if (f === 'done but lost') throw new Error('timeout')
        return { ok: true, data: f === 'asked' ? { outcome: 'approval-requested' } : { record: {} } }
      },
      load: async () => { if (company.fate.load === 'never') await new Promise(() => {}); if (company.fate.load) throw new Error('offline'); window.plan.set(proposals()) },
    })
    window.again = () => { draw(window.app, el('h1', {}, '見込み'), window.plan.el); window.plan.set(proposals()) }
    window.again()
  }, fate)
}
const go = (page: Page) => page.locator('.acb-ui-batch > .acb-row button').first()
const result = async (page: Page) => Object.fromEntries(await page.locator('.acb-ui-batch tbody tr[data-record]').evaluateAll(list => list.map(n => [n.getAttribute('data-record')!, n.querySelector('[data-cell="acb-state"]')!.textContent!])))
const said = (page: Page) => page.locator('.acb-ui-batch-said')
const agree = async (page: Page) => { await go(page).click(); await page.getByRole('dialog').getByRole('button', { name: /直す$/ }).click(); await expect.poll(() => page.evaluate(() => window.plan.busy)).toBe(false) }

test('まとめて送る：違う物だけ直し、外し、前と後を確かめて1回の OK で送る。変わらない物は送らない', async ({ sheet }) => {
  await batchPage(sheet)
  await expect(go(sheet)).toHaveText('3件を直す')
  await sheet.getByRole('button', { name: /^案件 bの見込み/ }).click()
  await sheet.keyboard.type('４５万円')
  await sheet.keyboard.press('Enter')
  await sheet.getByLabel('案件 dを入れる').click()
  await expect(sheet.getByLabel('案件 cを入れる')).toBeDisabled()
  await expect(go(sheet)).toHaveText('2件を直す')
  // Before and after stand together, at the right end like every amount.
  const [before, now] = await Promise.all([sheet.locator('tr[data-record="a"] .acb-ui-batch-from').first().boundingBox(), sheet.getByRole('button', { name: /^案件 aの見込み/ }).boundingBox()])
  expect(now!.x - before!.x - before!.width).toBeLessThan(12)
  await go(sheet).click()
  const list = sheet.getByRole('dialog').getByRole('listitem')
  await expect(list).toHaveText(['案件 a見込み: 100 → 120', '案件 b見込み: なし → 45決まる日: なし → 2027/01/15'])
  // No: nothing is sent, and what was put right stays.
  await sheet.getByRole('button', { name: 'やめる' }).click()
  expect(await sent(sheet)).toEqual([])
  await agree(sheet)
  expect(await sent(sheet)).toEqual(['a v1 {"amount":1200000}', 'b v1 {"amount":450000,"due":"2027-01-15"}'])
  await expect(said(sheet)).toHaveText('済んだ物 2件・まだの物 1件')
  expect(await result(sheet)).toEqual({ a: '済みました', b: '済みました', c: '変わりません', d: '' })
})

test('まとめて送る：人が直して送った記録に、元の案がまだ残っていても、もう一度は送らない', async ({ sheet }) => {
  await batchPage(sheet)
  await sheet.getByRole('button', { name: /^案件 aの見込み/ }).click()
  await sheet.keyboard.type('110')
  await sheet.keyboard.press('Enter')
  await agree(sheet)
  await expect(go(sheet)).toBeDisabled()
  await sheet.getByRole('button', { name: '済んだ物を隠す' }).click()
  await sheet.evaluate(() => window.again())
  await expect(go(sheet)).toBeDisabled()
  expect(Object.keys(await result(sheet))).toEqual(['c'])
  // Another proposal for it is a new one, and is looked at before it goes.
  await sheet.evaluate(() => { window.company.propose.a.amount = 9_000_000; window.again() })
  expect((await result(sheet)).a).toContain('また案が出ました')
  await expect(sheet.getByLabel('案件 aを入れる')).not.toBeChecked()
})

test('まとめて送る：断られた物があっても残りは送り、断られた物だけをやり直せる', async ({ sheet }) => {
  await batchPage(sheet, { a: 'refused' })
  await agree(sheet)
  await expect(said(sheet)).toHaveText('済んだ物 2件・断られた物 1件')
  expect((await result(sheet)).a).toBe('この人は直せません')
  await expect(go(sheet)).toBeDisabled()
  await sheet.evaluate(() => { window.company.fate = {}; window.pressed = [] })
  await sheet.getByLabel('案件 aを入れる').click()
  await agree(sheet)
  expect(await sent(sheet)).toEqual(['a v1 {"amount":1200000}'])
  await expect(said(sheet)).toHaveText('済んだ物 3件')
})

test('まとめて送る：答えが来ない物で止まり、済んだかを読み直して確かめる。残りだけ送る', async ({ sheet }) => {
  await batchPage(sheet, { a: 'done but lost' })
  await sheet.evaluate(() => { console.error = () => {} })
  await agree(sheet)
  expect(await sent(sheet)).toHaveLength(1)
  // It was done all the same: the records say so.
  expect(await result(sheet)).toMatchObject({ a: '済みました', b: '' })
  await expect(said(sheet)).toHaveText('済んだ物 1件・まだの物 2件')
  await expect(sheet.getByRole('alert')).toContainText('答えが返ってきませんでした')
  await agree(sheet)
  expect((await sent(sheet)).map(s => s[0])).toEqual(['a', 'b', 'd'])
})

test('まとめて送る：読み直せない間は、届いたか分からない物を送り直さない', async ({ sheet }) => {
  await batchPage(sheet, { a: 'lost', load: 'offline' })
  await sheet.evaluate(() => { console.error = () => {} })
  await agree(sheet)
  await expect(said(sheet)).toHaveText('届いたか分からない物 1件・まだの物 2件')
  await expect(go(sheet)).toHaveText('2件を直す')
  await expect(sheet.getByLabel('案件 aを入れる')).toBeDisabled()
  await sheet.evaluate(() => { window.company.fate = {} })
  await sheet.getByRole('button', { name: '届いたか確かめる' }).click()
  await expect(go(sheet)).toHaveText('3件を直す')
})

test('まとめて送る：途中で止められ、送っている間の描き直しや二度押しで、同じ物は2回送らない', async ({ sheet }) => {
  await batchPage(sheet, { held: 'yes' })
  await go(sheet).click()
  await sheet.getByRole('dialog').getByRole('button', { name: /直す$/ }).click()
  await sheet.evaluate(() => { window.again(); window.again() })
  await expect(go(sheet)).toHaveText('ここで止める')
  await go(sheet).click()
  await sheet.evaluate(() => { window.company.fate = {}; window.dispatchEvent(new Event('done')) })
  await expect.poll(() => sheet.evaluate(() => window.plan.busy)).toBe(false)
  await expect(said(sheet)).toHaveText('済んだ物 1件・まだの物 2件')
  await agree(sheet)
  expect((await sent(sheet)).map(s => s[0])).toEqual(['a', 'b', 'd'])
})

test('まとめて送る：確かめた物だけを送る。確かめている間に変わった記録は、断られて見直しになる', async ({ sheet }) => {
  await batchPage(sheet)
  await go(sheet).click()
  await sheet.evaluate(() => { Object.assign(window.company.records.a, { version: 2, amount: 7_000_000 }); window.again() })
  await sheet.getByRole('dialog').getByRole('button', { name: /直す$/ }).click()
  await expect.poll(() => sheet.evaluate(() => window.plan.busy)).toBe(false)
  expect((await sent(sheet))[0]).toBe('a v1 {"amount":1200000}')
  expect((await result(sheet)).a).toContain('元の値が変わりました')
  await expect(sheet.getByLabel('案件 aを入れる')).not.toBeChecked()
  expect(await sheet.evaluate(() => window.company.records.a.amount)).toBe(7_000_000)
})

test('まとめて送る：打ちかけの所があれば送らない。直している間に案が読み直されても、直した値は残る', async ({ sheet }) => {
  await batchPage(sheet)
  await sheet.getByRole('button', { name: /^案件 aの見込み/ }).click()
  await sheet.keyboard.type('たくさん')
  await go(sheet).click()
  await expect(sheet.getByText('打ちかけの所があります')).toBeVisible()
  await expect(sheet.getByRole('dialog')).toHaveCount(0)
  await sheet.getByLabel('案件 aの見込み').fill('130')
  await sheet.evaluate(() => window.again())
  await sheet.getByLabel('案件 aの見込み').press('Enter')
  await sheet.evaluate(() => window.again())
  await agree(sheet)
  expect((await sent(sheet))[0]).toBe('a v1 {"amount":1300000}')
})

test('まとめて送る：窓には丸めない値を出し、確かめた後に案の中身が変わっても、確かめた物を送る', async ({ sheet }) => {
  await batchPage(sheet)
  await sheet.evaluate(() => {
    const r = { ...window.company.records.a, amount: 1_000_001 }
    const after = { amount: 1_000_499, due: '2026-12-01T09:00:00Z' }
    window.plan.set([{ id: 'a', version: 1, title: '案件 a', before: { amount: r.amount, due: r.due }, after }])
    window.now = after
  })
  await go(sheet).click()
  await expect(sheet.getByRole('dialog').getByRole('listitem')).toHaveText('案件 a見込み: 100.0001 → 100.0499')
  await sheet.evaluate(() => { window.now.amount = 5 })
  await sheet.getByRole('dialog').getByRole('button', { name: /直す$/ }).click()
  await expect.poll(() => sent(sheet)).toEqual(['a v1 {"amount":1000499}'])
})

test('まとめて送る：案から外れて戻っても、直した値と外した印は残る。断られた物は、案から外れても結果に残る', async ({ sheet }) => {
  await batchPage(sheet, { b: 'refused' })
  await sheet.getByRole('button', { name: /^案件 aの見込み/ }).click()
  await sheet.keyboard.type('110')
  await sheet.keyboard.press('Enter')
  await sheet.getByLabel('案件 aを入れる').click()
  await sheet.evaluate(() => { window.plan.set([]) })
  await expect(go(sheet)).toHaveText('0件を直す')
  await sheet.evaluate(() => { window.again() })
  await expect(sheet.getByLabel('案件 aを入れる')).not.toBeChecked()
  await expect(sheet.getByRole('button', { name: /^案件 aの見込み: 110/ })).toBeVisible()
  await agree(sheet)
  await sheet.evaluate(() => { delete window.company.propose.b; window.again() })
  await expect(said(sheet)).toHaveText('済んだ物 1件・断られた物 1件・まだの物 1件')
  await expect(sheet.getByLabel('案件 bを入れる')).toBeDisabled()
  await sheet.getByRole('button', { name: '済んだ物を隠す' }).click()
  expect(Object.keys(await result(sheet)).sort()).toEqual(['a', 'c'])
})

test('まとめて送る：必ず要る値が空の案は待たせ、残りは決められる。書けば入る', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { draw, batch } = window.acbUi
    window.pressed = []
    const waiting = new Set(['a', 'b', 'c'])
    const load = () => window.plan.set([...waiting].map(id => ({ id, version: 1, title: `案件 ${id}`, before: { kind: id === 'a' ? '前の値' : null }, after: { kind: id === 'a' ? ' 　' : `値 ${id}` } })))
    window.plan = batch({ label: '案', verb: '直す', fields: [{ key: 'kind', label: '分け方', required: true }], load, send: (p: { id: string }) => { window.pressed.push(p.id); waiting.delete(p.id); return { ok: true, data: {} } } })
    load()
    draw(window.app, window.plan.el)
  })
  await expect(go(sheet)).toHaveText('2件を直す（1件はまだ）')
  await expect(sheet.getByLabel('案件 aを入れる')).toBeDisabled()
  expect(await result(sheet)).toEqual({ a: '分け方がまだ空です', b: '', c: '' })
  await agree(sheet)
  expect(await sheet.evaluate(() => window.pressed)).toEqual(['b', 'c'])
  await expect(said(sheet)).toHaveText('済んだ物 2件・まだの物 1件')
  await expect(go(sheet)).toHaveText('0件を直す（1件はまだ）')
  await expect(go(sheet)).toBeDisabled()
  await sheet.getByRole('button', { name: /^案件 aの分け方/ }).click()
  await sheet.keyboard.type('書いた')
  await sheet.keyboard.press('Enter')
  await expect(go(sheet)).toHaveText('1件を直す')
  await agree(sheet)
  expect(await sheet.evaluate(() => window.pressed)).toEqual(['b', 'c', 'a'])
})

test('まとめて送る：閉じておく物も一緒に送り、窓には全部出る。断られた物と直した物は出てくる', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { draw, batch } = window.acbUi
    const left = new Set(['a', 'b', 'c', 'd'])
    const load = () => window.plan.set([...left].map(id => ({ id, version: 1, title: `案件 ${id}`, before: { n: 1 }, after: { n: 2 }, unclear: id === 'd' })))
    window.pressed = []
    window.plan = batch({ label: '案', verb: '直す', fields: [{ key: 'n', label: '数', kind: 'number' }], load, aside: { label: 'はっきりしている物', when: (p: { unclear: boolean }) => !p.unclear },
      send: (p: { id: string }) => { window.pressed.push(p.id); if (p.id === 'b') return { ok: false, error: { code: 'NOT_ALLOWED', message: 'できません' } }; left.delete(p.id); return { ok: true, data: {} } } })
    load()
    draw(window.app, window.plan.el)
  })
  await expect(drawnRows(sheet)).toHaveCount(1)
  await expect(go(sheet)).toHaveText('4件を直す')
  await sheet.getByRole('button', { name: 'はっきりしている物 3件を見る' }).click()
  await expect(drawnRows(sheet)).toHaveCount(4)
  await sheet.getByRole('button', { name: /^案件 cの数/ }).click()
  await sheet.keyboard.type('7')
  await sheet.keyboard.press('Enter')
  await sheet.getByRole('button', { name: 'はっきりしている物 2件を閉じる' }).click()
  await expect.poll(async () => Object.keys(await result(sheet)).sort()).toEqual(['c', 'd'])
  await go(sheet).click()
  await expect(sheet.getByRole('dialog').getByRole('listitem')).toHaveCount(4)
  await sheet.getByRole('dialog').getByRole('button', { name: /直す$/ }).click()
  await expect(said(sheet)).toHaveText('済んだ物 3件・断られた物 1件')
  expect((await sheet.evaluate(() => window.pressed)).sort()).toEqual(['a', 'b', 'c', 'd'])
  expect((await result(sheet)).b).toBe('できません')
  await expect(sheet.getByRole('button', { name: '済んだ物 1件を見る', exact: true })).toBeVisible()
})

test('まとめて送る：閉じた所のボタンは、これから決める物と済んだ物を分けて数える', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { draw, batch } = window.acbUi
    const left = new Set(['a', 'b', 'c', 'd'])
    const load = () => window.plan.set([...left].map(id => ({ id, version: 1, title: `案件 ${id}`, before: { n: 1 }, after: { n: 2 } })))
    window.plan = batch({ label: '案', verb: '直す', fields: [{ key: 'n', label: '数', kind: 'number' }], load, aside: { label: 'はっきりしている物', when: () => true },
      send: (p: { id: string }) => { if (p.id === 'd') return { ok: false, error: { code: 'NOT_ALLOWED', message: 'できません' } }; left.delete(p.id); return { ok: true, data: p.id === 'b' ? { outcome: 'approval-requested' } : {} } } })
    load()
    draw(window.app, window.plan.el)
  })
  const closed = sheet.locator('.acb-ui-batch-aside')
  await expect(closed).toHaveText('はっきりしている物 4件を見る')
  await closed.click()
  await sheet.getByLabel('案件 cを入れる').uncheck()
  await expect(closed).toHaveText('はっきりしている物 4件を閉じる')
  await closed.click()
  await agree(sheet)
  // The refused one stands outside; what is left to decide is counted apart from what is done.
  await expect(closed).toHaveText('はっきりしている物 1件・済んだ物 1件・承認をお願いした物 1件を見る')
  expect(await result(sheet)).toEqual({ d: 'できません' })
  await sheet.getByRole('button', { name: '済んだ物を隠す' }).click()
  await expect(closed).toHaveText('はっきりしている物 1件を見る')
})

test('まとめて送る：見てほしい物は、直すか印を付けるまで送らない。案が変われば、もう一度見てもらう', async ({ sheet }) => {
  await sheet.evaluate(() => {
    const { draw, batch } = window.acbUi
    const after: Record<string, number> = { a: 2, b: 2, c: 2, d: 2 }
    let version = 1
    let why = '前の月と同じ'
    const load = () => window.plan.set(Object.entries(after).map(([id, n]) => ({ id, version, title: `案件 ${id}`, before: { n: 1 }, after: { n }, unclear: id !== 'a', why })))
    window.pressed = []
    window.plan = batch({ label: '案', verb: '直す', fields: [{ key: 'n', label: '数', kind: 'number' }], load, hold: (p: { unclear: boolean }) => p.unclear,
      aside: { label: '見なくてよい物', when: () => true }, send: (p: { id: string }) => { window.pressed.push(p.id); delete after[p.id]; return { ok: true, data: {} } } })
    window.again = () => { if (version === 1) after.c = 9; else why = '別の訳'; version++; load() }
    load()
    draw(window.app, window.plan.el)
  })
  await expect(go(sheet)).toHaveText('1件を直す（3件はまだ）')
  // Those to be looked at are in sight, though `aside` would close them.
  expect(await result(sheet)).toEqual({ b: '見て、よければ印を入れてください', c: '見て、よければ印を入れてください', d: '見て、よければ印を入れてください' })
  await expect(sheet.getByLabel('案件 bを入れる')).not.toBeChecked()
  await sheet.getByRole('button', { name: '全部外す' }).click()
  await sheet.getByRole('button', { name: '全部入れる' }).click()
  await expect(go(sheet)).toHaveText('1件を直す（3件はまだ）')
  await sheet.getByLabel('案件 bを入れる').check()
  await sheet.getByLabel('案件 cを入れる').check()
  await expect(go(sheet)).toHaveText('3件を直す（1件はまだ）')
  await sheet.evaluate(() => { window.again() })
  await expect(go(sheet)).toHaveText('2件を直す（2件はまだ）')
  await sheet.getByRole('button', { name: /^案件 dの数/ }).click()
  await sheet.keyboard.type('5')
  await sheet.keyboard.press('Enter')
  await expect(go(sheet)).toHaveText('3件を直す（1件はまだ）')
  // The same value for another reason.
  await sheet.evaluate(() => { window.again() })
  await expect(go(sheet)).toHaveText('1件を直す（3件はまだ）')
  await sheet.getByLabel('案件 dを入れる').check()
  await sheet.getByLabel('案件 bを入れる').check()
  await sheet.getByLabel('案件 bを入れる').uncheck()
  await expect(go(sheet)).toHaveText('2件を直す（2件はまだ）')
  await agree(sheet)
  expect((await sheet.evaluate(() => window.pressed)).sort()).toEqual(['a', 'd'])
  await expect(said(sheet)).toHaveText('済んだ物 2件・まだの物 2件')
})

test('まとめて送る：読み直しが終わらなくても、1分で画面は戻る', async ({ sheet }) => {
  await sheet.clock.install()
  await batchPage(sheet, { load: 'never' })
  await sheet.evaluate(() => { console.error = () => {} })
  await go(sheet).click()
  await sheet.getByRole('dialog').getByRole('button', { name: /直す$/ }).click()
  await expect(said(sheet)).toHaveText('読み直しています')
  await sheet.clock.runFor(61_000)
  await expect(sheet.getByRole('alert')).toContainText('読み直せませんでした')
  await expect(said(sheet)).toHaveText('済んだ物 3件')
})

test('まとめて送る：初めは見る必要のある物が上。送っている間も送った後も、見ていた順のまま', async ({ sheet }) => {
  const shown = () => sheet.locator('.acb-ui-batch tbody tr[data-record]').evaluateAll(l => l.map(n => n.getAttribute('data-record')).join(''))
  await batchPage(sheet, { b: 'refused' })
  // What does not change is last, wherever it was given.
  expect(await shown()).toBe('abdc')
  // Sorted by a heading whose values the round itself changes; the records come back in another order.
  await sheet.getByRole('columnheader', { name: '結果' }).getByRole('button').click()
  await expect.poll(shown).toBe('cabd')
  await sheet.evaluate(() => { window.company.records = Object.fromEntries(Object.entries(window.company.records).reverse()) })
  await agree(sheet)
  expect(await shown()).toBe('cabd')
  // The writer's own order: refused, then unclear.
  await sheet.evaluate(() => {
    const { draw, batch } = window.acbUi
    const list = ['a', 'b', 'c', 'd'].map(id => ({ id, version: 1, title: id, unclear: id === 'c', before: { amount: 1 }, after: { amount: id === 'a' ? 1 : 2 } }))
    window.plan = batch({ label: '案', verb: '直す', fields: [{ key: 'amount', label: '見込み', kind: 'money' }],
      order: (p: { unclear: boolean }, r: { state: string; changes: number }) => (r.state === 'refused' ? 0 : p.unclear ? 1 : r.changes ? 2 : 3),
      send: async (p: { id: string }) => (p.id === 'd' ? { ok: false, error: { code: 'NO', message: 'だめ' } } : { ok: true, data: {} }), load: () => {} })
    window.plan.set(list)
    draw(window.app, window.plan.el)
  })
  expect(await shown()).toBe('cbda')
  await sheet.getByLabel('bを入れる').click()
  await agree(sheet)
  expect(await shown()).toBe('cbda')
  await sheet.getByRole('button', { name: '済んだ物を隠す' }).click()
  await expect.poll(shown).toBe('dba')
})

test('まとめて送る：承認に回っただけの物は、済んだとは言わない', async ({ sheet }) => {
  await batchPage(sheet, { a: 'asked' })
  await agree(sheet)
  expect((await result(sheet)).a).toBe('承認をお願いしました')
  await expect(said(sheet)).toHaveText('済んだ物 2件・承認をお願いした物 1件')
})

/** A copy button; what it hands over is read from the event, and the machine's own clipboard is left alone. */
async function copyPage(page: Page, options: { count?: number; works?: boolean } = {}): Promise<void> {
  await page.evaluate(({ count = 0, works = true }) => {
    const { draw, table, copy } = window.acbUi
    // The browser's part: it asks the page what to copy, and says whether it took it.
    document.execCommand = () => {
      const data = new DataTransfer()
      document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }))
      window.now = { text: data.getData('text/plain'), html: data.getData('text/html') }
      return works
    }
    const rows = [
      { id: 'a', name: '=1+1', note: '一行目\n"二行目"\tです', amount: 1_234_567, day: '2026-12-22', hours: -1.5 },
      { id: 'b', name: ' @x', note: '- 電話した', amount: null, day: null, hours: 1200.25 },
      { id: 'c', name: '０１２ <b>', note: '3-1=2', amount: 0, day: '2026-01-02', hours: 0 },
      ...Array.from({ length: count }, (_, i) => ({ id: `n${i}`, name: `行 ${i}`, note: '', amount: i, day: null, hours: 9999 })),
    ]
    type Row = typeof rows[number]
    window.t = table({ label: '表', columns: [
      { key: 'name', label: '案件', value: (r: Row) => r.name }, { key: 'note', label: 'メモ', value: (r: Row) => r.note, cell: () => '…' },
      { key: 'amount', label: '見込み', kind: 'money', unit: '万円', value: (r: Row) => r.amount }, { key: 'day', label: '日', kind: 'date', value: (r: Row) => r.day },
      { key: 'hours', label: '時間', kind: 'number', value: (r: Row) => r.hours }, { key: 'go', label: '次', cell: () => 'ボタン' }, { key: 'in', label: '内', value: () => '社内だけ', copy: false },
    ] })
    window.t.set(rows)
    draw(window.app, copy(window.t), window.t.el)
  }, options)
}
const copied = (page: Page) => page.evaluate(() => window.now as { text: string; html: string })
const press = (page: Page) => page.getByRole('button', { name: '表をコピー' }).click()

test('コピー：見えている並びと絞り込みで、数は計算できる形、式に見える文は文のまま渡す', async ({ sheet }) => {
  await copyPage(sheet)
  await press(sheet)
  expect((await copied(sheet)).text.split('\r\n')).toEqual([
    '案件\tメモ\t見込み（万円）\t日\t時間',
    `'=1+1\t"一行目\n""二行目""\tです"\t123.4567\t2026/12/22\t-1.5`,
    `' @x\t'- 電話した\t\t\t1200.25`,
    '０１２ <b>\t3-1=2\t0\t2026/01/02\t0',
  ])
  await expect(sheet.getByRole('status')).toHaveText("3行をコピーしました（式に見える文 3か所は、頭に ' を付けました）")
  const cells = await sheet.evaluate(() => [...Array.from(new DOMParser().parseFromString((window.now as { html: string }).html, 'text/html').querySelectorAll('tr'))].map(tr => [...Array.from(tr.cells)].map(c => c.innerHTML.replace(/<br[^>]*>/g, '|') + (c.hasAttribute('style') ? '' : '#'))))
  expect(cells[1]).toEqual(["'=1+1", '一行目|"二行目"\tです', '123.4567#', '2026/12/22', '-1.5#'])
  expect(cells[3][0]).toBe('０１２ &lt;b&gt;')
  // Sorted and filtered: what is seen.
  for (let i = 0; i < 2; i++) await sheet.getByRole('columnheader', { name: '時間' }).getByRole('button').click()
  await sheet.evaluate(() => { window.t.set(window.t.rows.filter(r => r.id !== 'c').reverse()) })
  await press(sheet)
  expect((await copied(sheet)).text.split('\r\n').slice(1).map(l => l.split('\t')[0])).toEqual(["' @x", "'=1+1"])
  // Less than a yen, and a heading that names another unit.
  await sheet.evaluate(() => {
    const columns = [{ key: 'a', label: '単価（万円）', kind: 'money', unit: '万円', value: () => 1.25 }, { key: 'b', label: '金額（万円）', kind: 'money', unit: '円', value: () => 10_000 }]
    window.acbUi.draw(window.app, window.acbUi.copy({ columns, rows: () => [{}] }))
  })
  await press(sheet)
  expect((await copied(sheet)).text).toBe('単価（万円）\t金額（万円）（円）\r\n0.000125\t10000')
  // A round that failed does not leave the words of the one before.
  await sheet.evaluate(() => {
    let broken = false
    console.error = () => {}
    window.acbUi.draw(window.app, window.acbUi.copy({ columns: [{ key: 'a', label: 'a', value: () => { if (broken) throw new Error('x'); broken = true; return 1 } }], rows: () => [{}] }))
  })
  await press(sheet)
  await expect(sheet.getByRole('status')).toHaveText('1行をコピーしました')
  await press(sheet)
  await expect(sheet.getByRole('status')).toHaveText('コピーする中身を作れませんでした')
})

/** Tab-separated text read back the way a spreadsheet does: a cell that starts with a quote goes on to its closing one. */
function readBack(text: string): string[][] {
  const rows: string[][] = [['']]
  for (let i = 0, quoted = false, fresh = true; i < text.length; i++) {
    const row = rows.at(-1)!
    const c = text[i]
    if (quoted) {
      if (c !== '"') row[row.length - 1] += c
      else if (text[i + 1] === '"') { row[row.length - 1] += '"'; i++ } else quoted = false
    } else if (c === '"' && fresh) { quoted = true; fresh = false } else if (c === '\t') { row.push(''); fresh = true } else if (c === '\r' && text[i + 1] === '\n') { rows.push(['']); fresh = true; i++ } else { row[row.length - 1] += c; fresh = false }
  }
  return rows
}

test('コピー：どんな文でも、表計算の読み方で元の行と列に戻り、式の印で始まる欄はどこにもない', async ({ sheet }) => {
  const words = ['a\tb', 'a\nb', 'a\r\nb', 'a\rb', '"', '""', '"a"', 'a"b', '"a\tb"', '\t', '\n', 'x\n=1+1', '"=1+1"', "'=1", '<td>x</td>', '&amp;', '</table><script>window.pressed.push(1)</script>', '0012', '1-2',
    ...['=', '+', '-', '@', '＝', '＋', '－', '＠', '−'].flatMap(sign => ['', ' ', '　', '\u00a0', '\t', '\n', '\u200b', '\ufeff', '\u0000', '\u202e'].map(before => `${before}${sign}A1`))]
  await copyPage(sheet)
  await sheet.evaluate(words => {
    window.pressed = []
    window.acbUi.draw(window.app, window.acbUi.copy({ rows: () => words, columns: [{ key: 'w', label: '=見出し', value: (w: string) => w }, { key: 'n', label: '数', kind: 'number', value: () => -1 }, { key: 'end', label: '終わり', value: () => '終' }] }))
  }, words)
  await press(sheet)
  const { text } = await copied(sheet)
  const back = readBack(text)
  expect(back[0]).toEqual(["'=見出し", '数', '終わり'])
  // 90 of them begin with a sign, whatever stands before it.
  expect(back.slice(1)).toEqual(words.map((w, i) => [i < words.length - 90 ? w : `'${w}`, '-1', '終']))
  const cells = await sheet.evaluate(() => [...Array.from(new DOMParser().parseFromString((window.now as { html: string }).html, 'text/html').querySelectorAll('tr'))].map(tr => [...Array.from(tr.cells)].map(c => c.textContent!)))
  expect(cells.map(r => r.length)).toEqual(back.map(() => 3))
  expect(cells.flatMap(r => [r[0], r[2]]).filter(t => /^[\s\p{C}]*[=+\-@＝＋－＠−]/u.test(t))).toEqual([])
  expect(await sheet.evaluate(() => window.pressed)).toEqual([])
})

test('コピー：数と日付の列は、負の数でもそのまま。印を付けるのは文だけ', async ({ sheet }) => {
  await copyPage(sheet)
  await sheet.evaluate(() => {
    const rows = [[-5, '-5', -50_000, '-50000', '2026-01-02', '-5'], [-0.5, ' -0.5 ', -1, '-1', null, '-5件'], [0, '=1+1', null, '+1', '-', '5']]
    const kinds: [string, Record<string, unknown>][] = [['数', { kind: 'number' }], ['数の字', { kind: 'number' }], ['金額', { kind: 'money', unit: '万円' }], ['金額の字', { kind: 'money', unit: '万円' }], ['日', { kind: 'date' }], ['文', {}]]
    window.acbUi.draw(window.app, window.acbUi.copy({ rows: () => rows, columns: kinds.map(([label, o], i) => ({ key: `k${i}`, label, ...o, value: (r: unknown[]) => r[i] })) }))
  })
  await press(sheet)
  expect((await copied(sheet)).text.split('\r\n').slice(1).map(l => l.split('\t'))).toEqual([
    ['-5', '-5', '-5', '-5', '2026/01/02', "'-5"],
    ['-0.5', '-0.5', '-0.0001', '-0.0001', '', "'-5件"],
    // What is no number or day there is words after all, and is marked as they are.
    ['0', "'=1+1", '', "'+1", "'-", '5'],
  ])
})

test('コピー：描いていない行も入る。できなかった時は、選べる文を出す', async ({ sheet }) => {
  await copyPage(sheet, { count: 4000 })
  await press(sheet)
  await expect(sheet.getByRole('status')).toContainText('4,003行をコピーしました')
  expect((await copied(sheet)).text.split('\r\n').at(-1)).toBe('行 3999\t\t0.3999\t\t9999')
  await copyPage(sheet, { works: false })
  await press(sheet)
  await expect(sheet.getByRole('status')).toContainText('コピーできませんでした')
  await expect(sheet.getByLabel('コピーする中身')).toBeFocused()
  await expect(sheet.getByLabel('コピーする中身')).toHaveValue(/^案件\tメモ/)
  await sheet.evaluate(() => { window.t.set([]) })
  await press(sheet)
  await expect(sheet.getByRole('status')).toHaveText('コピーする行がありません')
  await expect(sheet.getByLabel('コピーする中身')).toHaveCount(0)
})
