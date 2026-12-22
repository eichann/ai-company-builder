/**
 * The site sample (見本の画面) and `acb-kit browser try` (browser design 12-22 §4). The site is fictional.
 *
 * Guards: no password field, no real host, no expired recording; a page's send must fit a write target of the Skill's
 * `browser.yaml` by the core's rule, and a target the person sends must have every field explained; the built pages hold
 * no form action and no outside address; in `try` nothing leaves for another host, a send the person did not press is
 * not sent, a bound field holding another value is not sent.
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { buildReplica, replicaPageProblem } from '../src/browser/replica'
import { readSiteShape, siteExpired, siteWords, type SiteShape } from '../src/browser/site'
import { tryBrowserStep } from '../src/browser/try'

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'sample-browser', 'ringi')
const SITE_TEXT = readFileSync(join(DIR, 'site.yaml'), 'utf8')
const SKILL = readFileSync(join(DIR, 'browser.yaml'), 'utf8')
const VALUES = JSON.parse(readFileSync(join(DIR, 'values.sample.json'), 'utf8')) as Record<string, string>

const site = (text = SITE_TEXT): SiteShape => {
  const r = readSiteShape(text)
  if (!r.ok) throw new Error(r.problems.join('\n'))
  return r.site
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

test('a built page with a password field, a form action or an outside address is caught', () => {
  assert.ok(replicaPageProblem('<input type="password">', 'a.acb-twin.test'))
  assert.ok(replicaPageProblem('<form action="/x">', 'a.acb-twin.test'))
  assert.ok(replicaPageProblem('<img src="https://cdn.example.com/x.png">', 'a.acb-twin.test'))
})

test('try: through the shared sign-in entry, the card shows every field, and only the press sends — nothing leaves the sample', { timeout: 60_000 }, async () => {
  const pressed = await tryBrowserStep({ site: site(), skillText: SKILL, values: VALUES, press: true, today: '2026-12-22' })
  assert.ok(pressed.ok, pressed.log.join('\n'))
  assert.deepEqual(pressed.numbers, ['R-0001'])
  assert.deepEqual(pressed.cards, [{ page: '稟議を申請する', lines: [{ heading: '件名', value: VALUES['件名'] }, { heading: '金額', value: VALUES['金額'] }, { heading: '承認経路', value: '部長まで' }], fixed: 1 }])
  assert.equal(pressed.outside, 0)

  const notPressed = await tryBrowserStep({ site: site(), skillText: SKILL, values: VALUES, press: false, today: '2026-12-22' })
  assert.equal(notPressed.ok, false)
  assert.deepEqual(notPressed.numbers, [])
  assert.match(notPressed.log.join(), /押していないので、送っていません/)

  const otherLabel = await tryBrowserStep({ site: site(), skillText: SKILL.replace('amount: 金額', 'amount: 合計'), values: VALUES, press: true, today: '2026-12-22' })
  assert.equal(otherLabel.ok, false)
  assert.match(otherLabel.log.join(), /約束にありません/)
})
