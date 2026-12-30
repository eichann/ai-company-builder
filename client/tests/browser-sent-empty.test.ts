/**
 * A value the person gave and the run sent empty is named on the finished card, where nobody saw the send before it went.
 * What makes it say so wrongly is held here as well: a page that saves as it is typed into, a value that went in another
 * field, a choice sent as its code. Fictional pages.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { JSDOM } from 'jsdom'
import { browserPromiseState } from '../../shared/core/browser-run-promise'
import { BROWSER_FIELD_HEADINGS_SCRIPT } from '../shared/browser-browse-script'
import { readBrowserFieldHeadings } from '../shared/browser-browse'
import { BROWSER_WORK_CARD_WORDS, workResultCard, type HeldWritePage, type WorkFrame } from '../shared/browser-frame-writes'
import { cardChecks } from '../src/features/browser-plans/model'
import { createFrameWriter, type FrameWriterDeps } from '../electron/features/browser/frame-writes'

const HOST = 'shop.example.test'
const FORM = 'application/x-www-form-urlencoded'
type Given = Record<string, string>
const labels = (o: Record<string, string>) => Object.entries(o).map(([name, label]) => `<label>${label}<input name="${name}"></label>`).join('')

/** The names said after the page sent these bodies in order. */
async function said(html: string, given: Given, bodies: string[], over: Partial<FrameWriterDeps> & { status?: number; frame?: Partial<WorkFrame>; paths?: string[]; page?: Partial<HeldWritePage> } = {}) {
  const { status = 200, frame, paths, page, ...deps } = over
  const { window } = new JSDOM(`<form>${html}</form>`, { runScripts: 'outside-only' })
  let asked = 0
  let permits = 0
  const writer = createFrameWriter({
    companyId: 'company-1', runId: `bf_${'b'.repeat(32)}`, host: HOST, going: () => true, stopped: () => false, stepsSoFar: () => 0,
    frames: [{ frame: 1, method: 'POST', path: '/items', query: null, fields: {}, max: 9, left: 9, ...frame }],
    api: {
      framePermit: async (_c, _r, b) => ({ kind: 'ok', value: { write: ++permits, frame: b.frame, permittedAt: new Date().toISOString(), validMs: 5000 } }),
      frameReport: async () => ({ kind: 'ok', value: {} }),
    },
    given: Object.entries(given).map(([label, value]) => ({ label, value })), ...deps,
  })
  for (const [i, text] of bodies.entries()) {
    await writer.hold({
      method: 'POST', url: `https://${HOST}${paths?.[i] ?? '/items'}`, contentType: FORM, body: { kind: 'text', text },
      page: { headings: async () => { asked++; return readBrowserFieldHeadings(String(window.eval(BROWSER_FIELD_HEADINGS_SCRIPT))) }, ...page } as HeldWritePage,
      send: async (steps) => ((await steps.ready()) && steps.beforeSend() ? { sent: true, answer: { status, body: 'ok', headers: [], bytes: null } } : { sent: false }) as never,
    })
  }
  return { names: writer.sentEmpty(), asked, outcomes: writer.records().map(r => r.outcome) }
}
/** The same, of sends the site took. */
const names = async (...a: Parameters<typeof said>) => {
  const r = await said(...a)
  assert.deepEqual(r.outcomes, a[2].map(() => 'done'))
  return r.names
}

const ITEM = labels({ f1: '品名', f2: '備考 任意' })
const GIVEN = { 品名: '見本の継ぎ手', 備考: '急ぎ' }

test('a given value whose field went empty is named, by the page\'s own heading of the field; one that went in is not', async () => {
  assert.deepEqual(await said(ITEM, GIVEN, ['f1=見本の継ぎ手&f2=']), { names: ['備考'], asked: 1, outcomes: ['done'] })
  // Nothing empty: the page is not even asked.
  assert.deepEqual(await said(ITEM, GIVEN, ['f1=見本の継ぎ手&f2=急ぎ']), { names: [], asked: 0, outcomes: ['done'] })
  // An empty field nobody gave a value for says nothing, nor one asked to be emptied.
  assert.deepEqual(await names(ITEM, { 品名: '見本の継ぎ手' }, ['f1=見本の継ぎ手&f2=']), [])
  assert.deepEqual(await names(ITEM, { ...GIVEN, 備考: ' ' }, ['f1=見本の継ぎ手&f2=']), [])
  // A value only seen in the preview: emptying it may be the task.
  assert.deepEqual(await names(ITEM, { 品名: '見本の継ぎ手' }, ['f1=見本の継ぎ手&f2='], { known: [{ label: '備考', value: '急ぎ' }] }), [])
})

test('a page that saves as it is typed into: a field empty at first and filled later is not named, also when it goes as a code; one empty to the end is', async () => {
  const form = labels({ a: '品名', b: '数量', k: '区分' })
  const given = { 品名: '見本の継ぎ手', 数量: '12', 区分: '継続' }
  assert.deepEqual(await names(form, given, ['a=見本の継ぎ手&b=&k=', 'a=見本の継ぎ手&b=12&k=', 'a=見本の継ぎ手&b=12&k=2']), [])
  assert.deepEqual(await names(form, given, ['a=見本の継ぎ手&b=&k=', 'a=見本の継ぎ手&b=&k=2']), ['数量'])
  // The first save makes the thing, the next ones go to its own address.
  assert.deepEqual(await names(form, given, ['a=見本の継ぎ手&b=12&k=', 'a=見本の継ぎ手&b=12&k=2'], { frame: { path: '/items/{n}' }, paths: ['/items/7', '/items/8'] }), [])
})

test('a value that went in another field is not named: the same heading twice, a text kept in a hidden field, two items in one run; a short value inside a longer one does not count as sent', async () => {
  assert.deepEqual(await names(labels({ a: '氏名', b: '氏名' }), { 氏名: '見本太郎' }, ['a=見本太郎&b=']), [])
  assert.deepEqual(await names(labels({ body: '本文' }), { 本文: '明日 届きます' }, [`body=&html=${encodeURIComponent('<p>明日届きます</p>')}`]), [])
  assert.deepEqual(await names(ITEM, GIVEN, ['f1=見本の継ぎ手&f2=急ぎ', 'f1=見本の継ぎ手&f2=']), [])
  assert.deepEqual(await names(labels({ n: '数量' }), { 数量: '12' }, ['n=&year=2012']), ['数量'])
  // A field sent several times: one of its values is the given one; all of them empty is empty.
  assert.deepEqual(await names(labels({ m: 'タグ' }), { タグ: '急ぎ' }, ['m=&tags=急ぎ&tags=重要']), [])
  assert.deepEqual(await names(labels({ m: 'タグ' }), { タグ: '急ぎ' }, ['m=&m=']), ['タグ'])
})

test('a send the site did not take is not counted, a password field is never named, and a page that does not answer changes nothing of the send', async () => {
  assert.deepEqual(await said(ITEM, GIVEN, ['f1=見本の継ぎ手&f2='], { status: 422 }), { names: [], asked: 1, outcomes: ['site-refused'] })
  assert.deepEqual(await names('<label>合い言葉<input type="password" name="p9"></label>', { 合い言葉: 'x' }, ['p9=']), [])
  const silent = await said(ITEM, GIVEN, ['f1=見本の継ぎ手&f2='], { page: { headings: async () => { throw new Error('gone') } } })
  assert.deepEqual([silent.names, silent.outcomes], [[], ['done']])
})

test('a send the person pressed for names nothing afterwards: they saw the empty field on its card', async () => {
  const digest = (v: string) => createHash('sha256').update(v).digest('hex')
  let shown = ''
  const over: Parameters<typeof said>[3] = {
    frame: { confirm: 'person', showAll: true }, known: Object.entries(GIVEN).map(([label, value]) => ({ label, value })),
    promise: () => ({ state: () => browserPromiseState({ values: [], binds: [], decisions: [] }, []), digest, ask: async () => 'denied' }),
    press: () => ({ ask: async (a) => { shown = JSON.stringify(a.items); return { kind: 'pressed', seq: 1 } }, sha256Hex: digest }),
  }
  assert.deepEqual(await names(ITEM, GIVEN, ['f1=見本の継ぎ手&f2='], over), [])
  assert.match(shown, /"leftOut":true/)
})

test('the finished card names every one of them in sight and is not all green, whatever reading back found', () => {
  const sent = Array.from({ length: 5 }, (_, i) => `寸法${i + 1}`)
  const card = (sentEmpty: string[]) => workResultCard({
    end: { kind: 'done', business: 'matched' } as never, summary: null, writes: [], inDoubt: [], afterReads: [], checks: [], comparedName: null, sentEmpty,
  })
  assert.deepEqual([card([]).state, cardChecks(card([])).alerts], ['all_ok', []])
  assert.deepEqual([card(sent).state, cardChecks(card(sent)).alerts], ['ng', [`${BROWSER_WORK_CARD_WORDS.sentEmpty}（${sent.join('、')}）`]])
})

