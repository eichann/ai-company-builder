/**
 * The site sample (見本の画面) and `acb-kit browser try` (browser design 12-22 §4). The site is fictional.
 *
 * Guards: no password field, no real host, no expired recording; a page's send must fit a write target of the Skill's
 * `browser.yaml` by the core's rule, and a target the person sends must have every field explained; the built pages hold
 * no form action and no outside address; in `try` nothing leaves for another host, a send the person did not press is
 * not sent, a target is not used past its max, a file field keeps the step from being called working.
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { buildReplica, heldCard, replicaPageProblem } from '../src/browser/replica'
import { readSiteShape, siteExpired, siteWords, type SiteSendPage, type SiteShape } from '../src/browser/site'
import { tryBrowserStep } from '../src/browser/try'

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'sample-browser', 'ringi')
const SITE_TEXT = readFileSync(join(DIR, 'site.yaml'), 'utf8')
const SKILL = readFileSync(join(DIR, 'browser.yaml'), 'utf8')
const VALUES = JSON.parse(readFileSync(join(DIR, 'values.sample.json'), 'utf8')) as Record<string, string>

/** The sample's pages all send. */
type Sending = Omit<SiteShape, 'pages'> & { pages: SiteSendPage[] }
const site = (text = SITE_TEXT): Sending => {
  const r = readSiteShape(text)
  if (!r.ok) throw new Error(r.problems.join('\n'))
  return r.site as Sending
}
const problemsOf = (text: string) => { const r = readSiteShape(text); return r.ok ? [] : r.problems }

test('the sample site is read and built: its pages fit the Skill, the person\'s send is marked, the words are listed', () => {
  const s = site()
  const b = buildReplica(s, SKILL)
  assert.ok(b.ok, b.ok ? '' : b.problems.join('\n'))
  assert.deepEqual(b.sends, [{ page: '/requests/new', frame: 1, confirm: true }])
  assert.deepEqual(b.pages.map(p => p.path), ['/', '/requests/new'])
  for (const p of b.pages) assert.equal(replicaPageProblem(p.html, s.host), null, p.path)
  assert.ok(siteWords(s).includes('承認経路'))
})

test('never a password field, never a real host, a recording\'s sample only with its end and not after it', () => {
  assert.match(problemsOf(SITE_TEXT.replace('kind: number', 'kind: password')).join(), /パスワード/)
  assert.match(problemsOf(SITE_TEXT.replace('{ name: amount,', '{ name: user_password,')).join(), /パスワード/)
  assert.match(problemsOf(SITE_TEXT.replace('ringi.acb-twin.test', 'ringi.example.com')).join(), /acb-twin\.test/)
  assert.match(problemsOf(SITE_TEXT.replace('from: hearing', 'from: recording')).join(), /expires/)
  const recorded = site(SITE_TEXT.replace('from: hearing', 'from: recording\nexpires: 2027-01-21'))
  assert.equal(siteExpired(recorded, '2027-01-21'), false)
  assert.equal(siteExpired(recorded, '2027-01-22'), true)
})

test('a page whose send fits no write target, or carries a field the card cannot explain, is not built', () => {
  const s = site()
  const elsewhere = buildReplica({ ...s, pages: [{ ...s.pages[0], submit: { ...s.pages[0].submit, path: '/requests/other' } }] }, SKILL)
  assert.ok(!elsewhere.ok && /どの書き込み先にも合いません/.test(elsewhere.problems.join()))
  const extra = buildReplica({ ...s, pages: [{ ...s.pages[0], fields: [...s.pages[0].fields, { name: 'cc', label: '写し', kind: 'text' }] }] }, SKILL)
  assert.ok(!extra.ok && /cc/.test(extra.problems.join()))
})

test('a `show: all` send with nothing the card can show as it is has no card, as the app sends none', () => {
  const frame = { method: 'POST' as const, path: '/requests/{n}', query: null, fields: {}, max: 1, confirm: 'person' as const, showAll: true as const }
  const page = { submit: { method: 'POST' as const, path: '/requests/42', label: '送る' }, fields: [{ name: 'to', label: '宛先', kind: 'text' as const }] }
  assert.deepEqual(heldCard(frame, new Map([['to', '見本商事']]), page)?.lines.map(l => l.value), ['42', '見本商事'], 'which record it writes to, too')
  assert.deepEqual(heldCard(frame, new Map([['to', '見本商事']]), page)?.lines.slice(1), [{ heading: '宛先', value: '見本商事' }])
  assert.equal(heldCard(frame, new Map([['to', '見本\u202E商事']]), page), null)
  assert.equal(heldCard({ ...frame, path: '/requests' }, new Map(), { ...page, submit: { ...page.submit, path: '/requests' } }), null)
})

test('a built page with a password field, a form action or an outside address is caught', () => {
  assert.ok(replicaPageProblem('<input type="password">', 'a.acb-twin.test'))
  assert.ok(replicaPageProblem('<form action="/x">', 'a.acb-twin.test'))
  assert.ok(replicaPageProblem('<img src="https://cdn.example.com/x.png">', 'a.acb-twin.test'))
  // The page's own script is named by a hash, and one in some 140 holds `//`: a right page is not refused for it, and an address beside it still is.
  const hashed = `<meta content="script-src 'sha256-33rE+CrFg0ARcPAv6bA0QnIRCWfngNx2QCy7x5//J6Q='">`
  assert.equal(replicaPageProblem(hashed, 'a.acb-twin.test'), null)
  assert.ok(replicaPageProblem(`${hashed}<img src="//cdn.example.com/x.png">`, 'a.acb-twin.test'))
  assert.ok(replicaPageProblem(`<meta content="img-src 'sha256-//cdn.example.com'">`, 'a.acb-twin.test'))
})

const today = '2026-12-22'
/** The sample without its file field (attachments are not sent by the app yet). */
const noFile = (): Sending => { const s = site(); return { ...s, pages: s.pages.map(p => ({ ...p, fields: p.fields.filter(f => f.kind !== 'file') })) } }

test('try: through the shared sign-in entry, the card shows every field, and only the press sends', { timeout: 60_000 }, async () => {
  const pressed = await tryBrowserStep({ site: noFile(), skillText: SKILL, values: VALUES, press: true, today })
  assert.ok(pressed.ok, pressed.log.join('\n'))
  assert.deepEqual(pressed.numbers, ['R-0001'])
  assert.deepEqual(pressed.cards, [{ page: '稟議を申請する', lines: [{ heading: '件名', value: VALUES['件名'] }, { heading: '金額', value: VALUES['金額'] }, { heading: '承認経路', value: '部長まで' }], fixed: 1 }])

  const notPressed = await tryBrowserStep({ site: noFile(), skillText: SKILL, values: VALUES, press: false, today })
  assert.equal(notPressed.ok, false)
  assert.deepEqual(notPressed.numbers, [])
  assert.match(notPressed.log.join(), /［申請する］を押していないので、送っていません/)
  // `show: all` (a form of many fields): every field the send carries, the Skill's fixed one too, as the app's own card has them.
  const all = await tryBrowserStep({ site: noFile(), skillText: SKILL.replace(/    body:[\s\S]*?承認経路 }\n/, '    show: all\n'), values: VALUES, press: true, today })
  assert.ok(all.ok, all.log.join('\n'))
  assert.deepEqual(all.cards, [{ page: '稟議を申請する', lines: [{ heading: '件名', value: VALUES['件名'] }, { heading: '金額', value: VALUES['金額'].replace(/\D/g, '') }, { heading: '承認経路', value: '部長まで' }, { heading: 'kind', value: 'ringi' }], fixed: 0 }])
  // A target that names its own button is told with that button, as the person's card names it.
  const named = await tryBrowserStep({ site: noFile(), skillText: SKILL.replace('confirm: person', 'confirm: person\n    button: 登録する'), values: VALUES, press: true, today })
  assert.ok(named.ok, named.log.join('\n'))
  assert.match(named.log.join(), /［登録する］を押した形で/)
  assert.doesNotMatch(named.log.join(), /［申請する］/)

  const otherLabel = await tryBrowserStep({ site: noFile(), skillText: SKILL.replace('amount: 金額', 'amount: 合計'), values: VALUES, press: true, today })
  assert.equal(otherLabel.ok, false)
  assert.match(otherLabel.log.join(), /値のファイルにありません/)
})

test('try: a file field is drawn but the step is not called working, since the app does not send attachments yet', { timeout: 60_000 }, async () => {
  const r = await tryBrowserStep({ site: site(), skillText: SKILL, values: VALUES, press: true, today })
  assert.equal(r.ok, false)
  assert.equal(r.notYet.length, 1)
  assert.match(r.notYet[0], /契約書/)
})

test('try: a request to anywhere but the sample is refused and counted', { timeout: 60_000 }, async () => {
  let refused = ''
  const r = await tryBrowserStep({
    site: noFile(), skillText: SKILL, values: VALUES, press: true, today,
    onPage: async tab => { await tab.goto('https://outside.example.com/x').catch((e: Error) => { refused = e.message }) },
  })
  assert.equal(r.outside, 1)
  assert.match(refused, /ERR_BLOCKED_BY_CLIENT/)
})

test('try: a target is used at most its max, and a page\'s own _method is checked as the app checks it', { timeout: 60_000 }, async () => {
  const s = noFile()
  const twice = await tryBrowserStep({ site: { ...s, pages: [s.pages[0], { ...s.pages[0], path: '/requests/again' }] }, skillText: SKILL, values: VALUES, press: true, today })
  assert.equal(twice.ok, false)
  assert.deepEqual(twice.numbers, ['R-0001'])
  assert.match(twice.log.join(), /1 回までなので/)
  const both = await tryBrowserStep({ site: { ...s, pages: [s.pages[0], { ...s.pages[0], path: '/requests/again', title: 'もう一件', done: { title: '受けました', number: 'Q-{n}' } }] }, skillText: SKILL.replace('max: 1', 'max: 2'), values: VALUES, press: true, today })
  assert.ok(both.ok, both.log.join('\n'))
  assert.deepEqual(both.numbers, ['R-0001', 'Q-0002'])
  const hidden = await tryBrowserStep({ site: s, skillText: SKILL.replace('writes:', 'never_read: [/requests/new]\nwrites:'), values: VALUES, press: true, today })
  assert.equal(hidden.ok, false)
  assert.match(hidden.log.join(), /開かない決まり/)
  // A target that only fixes its own field (no body, no person's press): any other field may go, but not a method override.
  const plain = SKILL.replace(/\n    (?:body|bind|show|confirm): .*/g, '')
  const r = await tryBrowserStep({
    site: s, skillText: plain, values: VALUES, press: true, today,
    onPage: async tab => { await tab.goto(`https://${s.host}${s.pages[0].path}`); await tab.evaluate(() => { const f = document.getElementById('f')!; f.insertAdjacentHTML('beforeend', '<input name="_method" value="DELETE">'); (f.querySelector('button') as HTMLButtonElement).click() }); await tab.waitForTimeout(500) },
  })
  assert.match(r.log.join(), /どの書き込み先にも合わない/)
})

test('a site field named like a secret or labelled as one, named _method, or clashing with a fixed field is refused', () => {
  assert.match(problemsOf(SITE_TEXT.replace('{ name: title, label: 件名', '{ name: pin, label: 暗証番号')).join(), /パスワード/)
  assert.match(problemsOf(SITE_TEXT.replace('{ name: title,', '{ name: _method,')).join(), /_method/)
  assert.match(problemsOf(SITE_TEXT.replace('path: /requests/new', 'path: /requests/{n}')).join(), /path/)
  const s = noFile()
  const clash = buildReplica({ ...s, pages: [{ ...s.pages[0], fields: [...s.pages[0].fields, { name: 'kind', label: '種類', kind: 'text' }] }] }, SKILL)
  assert.ok(!clash.ok && /決まった項目と同じ名前/.test(clash.problems.join()))
})

const TRAINING = join(DIR, '..', 'training')
const training = (name: string) => readFileSync(join(TRAINING, name), 'utf8')
const SEATS = 'label: 席の表\nhost: seats.acb-twin.test\nfrom: hearing\npages:\n  - path: /seats\n    title: 空き\n    shows: [{ name: seats, label: 残りの席 }]\n'

test('a page that is only read: labels only, nothing to send with, never beside a send in one page', () => {
  const r = readSiteShape(SEATS)
  assert.ok(r.ok, r.ok ? '' : r.problems.join())
  const b = buildReplica(r.site, null, { 残りの席: '<b>4</b>' })
  assert.ok(b.ok)
  assert.doesNotMatch(b.pages[0].html, /<form|<button|<script|<b>/)
  assert.match(b.pages[0].html, /&lt;b&gt;4/)
  assert.ok(siteWords(r.site).includes('残りの席'))
  assert.match(problemsOf(`${SEATS}    submit: { label: 送る, method: POST, path: /x }\n`).join(), /submit は書けません/)
  assert.match(problemsOf(SEATS.replace('label: 残りの席', 'label: 残りの席, value: "4"')).join(), /値は書きません/)
  assert.match(problemsOf(SEATS.replace('残りの席', '合言葉')).join(), /合言葉は出しません/)
  assert.match(problemsOf(`${SEATS}  - path: /seats\n    title: 二つめ\n    shows: [{ name: a, label: あ }]\n`).join(), /同じ path/)
})

test('a sample with a page that sends still needs its browser.yaml, and no page may be one the Skill never opens', () => {
  const none = buildReplica(site(), null)
  assert.ok(!none.ok && /browser\.yaml が要ります/.test(none.problems.join()))
  const r = readSiteShape(training('site.yaml'))
  assert.ok(r.ok)
  const never = buildReplica(r.site, training('browser.yaml').replace('writes:', 'never_read: ["/courses/{x}"]\nwrites:'))
  assert.ok(!never.ok && /開かない決まり/.test(never.problems.join()))
})

test('try: a second, unlike sample passes by its declaration alone — read first, two pages in a row, no press', { timeout: 60_000 }, async () => {
  const r = readSiteShape(training('site.yaml'))
  assert.ok(r.ok, r.ok ? '' : r.problems.join())
  const values = JSON.parse(training('values.sample.json')) as Record<string, string>
  const t = await tryBrowserStep({ site: r.site, skillText: training('browser.yaml'), values, press: false, today })
  assert.ok(t.ok, t.log.join('\n'))
  assert.deepEqual(t.reads, [{ page: '講座の空き', lines: [{ heading: '残りの席', value: 'あと 4 席' }] }])
  assert.deepEqual(t.numbers, ['T-0001'])
  assert.deepEqual(t.cards, [])
  const { 残りの席: _seats, ...without } = values
  const missing = await tryBrowserStep({ site: r.site, skillText: training('browser.yaml'), values: without, press: false, today })
  assert.equal(missing.ok, false)
  assert.match(missing.log.join(), /「残りの席」の値が値のファイルにありません/)
})

// ── A table of rows: two unlike fictional sites by their declarations alone ──
const TABLES = {
  orders: {
    site: 'label: 発注の管理\nhost: orders.acb-twin.test\nfrom: hearing\npages:\n  - path: /orders\n    title: 発注の一覧\n    shows:\n      - { name: orders, label: 発注の一覧, columns: [発注番号, 品名, 状況] }\n      - { name: note, label: お知らせ }\n',
    values: { 発注の一覧: [['P-101', '机 <2台>', '一部入荷'], ['P-102', '椅子', '発注済み']], お知らせ: '月末は 15 時まで' },
    read: '発注番号 | 品名 | 状況\nP-101 | 机 <2台> | 一部入荷\nP-102 | 椅子 | 発注済み',
  },
  rooms: {
    site: 'label: 施設の予約\nhost: rooms.acb-twin.test\nfrom: hearing\npages:\n  - path: /rooms\n    title: 空き状況\n    shows: [{ name: free, label: 空きの表, columns: [部屋], across: true }]\n',
    values: { 空きの表: [['部屋', '2月12日', '2月13日'], ['和室', '○', '休'], ['音楽室', '△', '×']] },
    read: '部屋 | 2月12日 | 2月13日\n和室 | ○ | 休\n音楽室 | △ | ×',
  },
}
const tableSite = (name: keyof typeof TABLES) => { const r = readSiteShape(TABLES[name].site); assert.ok(r.ok, r.ok ? '' : r.problems.join('\n')); return r.site }

test('try: a table of rows and a table of rooms by day are both read by declaration alone', { timeout: 60_000 }, async () => {
  for (const name of ['orders', 'rooms'] as const) {
    const { values, read } = TABLES[name]
    const t = await tryBrowserStep({ site: tableSite(name), skillText: null, values, press: false, today })
    assert.ok(t.ok, t.log.join('\n'))
    assert.equal(t.reads[0].lines[0].value, read)
    const missing = await tryBrowserStep({ site: tableSite(name), skillText: null, values: {}, press: false, today })
    assert.ok(!missing.ok && /の値が値のファイルにありません/.test(missing.log.join()))
  }
})

test('a table\'s headings are in the words the FDE looks through; its rows are values and never in site.yaml', () => {
  assert.ok(['発注番号', '品名', '状況'].every(w => siteWords(tableSite('orders')).includes(w)))
  const { site: text } = TABLES.orders
  for (const [from, to] of [['状況]', '状況], rows: [[a, b, c]]'], ['[発注番号, 品名, 状況]', '[]'], ['[発注番号, 品名, 状況]', '[状況, 状況]'], [', columns: [発注番号, 品名, 状況]', ', across: true'], ['状況]', '状況], across: 日付']]) {
    assert.match(problemsOf(text.replace(from, to)).join(), /shows/, to)
  }
  assert.match(problemsOf(text.replace('品名', '合言葉')).join(), /合言葉は出しません/)
})

test('a value that does not fit its table is refused in words, never drawn as if it were empty', () => {
  const told = (name: keyof typeof TABLES, values: Record<string, string | string[][]>) => { const b = buildReplica(tableSite(name), null, values); return b.ok ? '' : b.problems.join('\n') }
  assert.match(told('orders', { 発注の一覧: [['P-101', '机']] }), /1 行目は、値の数（2）が見出しの数（3）と違います/)
  assert.match(told('orders', { 発注の一覧: 'P-101' }), /表なので、値は行の並び/)
  assert.match(told('orders', { お知らせ: [['a']] }), /「お知らせ」は表ではない/)
  assert.match(told('orders', { 発注の一覧: Array.from({ length: 21 }, () => ['a', 'b', 'c']) }), /20 行まで/)
  assert.match(told('rooms', { 空きの表: [['会場', '2月12日'], ['和室', '○']] }), /左から 部屋/)
  assert.match(told('rooms', { 空きの表: [['部屋'], ['和室']] }), /続けて変わる見出し/)
})

test('a page without a table is drawn exactly as before tables came', () => {
  const r = readSiteShape(SEATS)
  assert.ok(r.ok)
  const b = buildReplica(r.site, null, { 残りの席: '4' })
  assert.ok(b.ok)
  assert.match(b.pages[0].html, /<main><h1>空き<\/h1><dl><div><dt>残りの席<\/dt><dd data-shows="seats">4<\/dd><\/div><\/dl><\/main>/)
  assert.doesNotMatch(b.pages[0].html, /table|860px/)
})
