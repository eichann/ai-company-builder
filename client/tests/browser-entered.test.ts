// What the AI's actions entered in a page, and which of it a write carries though nobody was shown it
// (client/shared/browser-entered.ts), on two pages unlike each other: a form the browser sends, and a page whose script
// sends an object under names of its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_ENTERED_TOOK_SCRIPT, browserEnteredFromScript, browserEnteringScript, readBrowserEntered, readBrowserEntering, unseenFields, UNSEEN_WORDS, type EnteredField } from '../shared/browser-entered'

type Known = Array<{ label: string; value: string }>
/** A page with the operator's numbers on what `[data-n]` marks. */
function page(body: string) {
  const w = new JSDOM(`<!doctype html><body>${body}</body>`, { runScripts: 'dangerously', url: 'https://op.test/' }).window
  const run = (code: string) => w.eval(code) as unknown
  const el = (n: number) => w.document.querySelector(`[data-n="${n}"]`) as HTMLInputElement
  let entered: EnteredField[] = []
  const number = () => { (w as unknown as { __acbBrowse: unknown[] }).__acbBrowse = Array.from({ length: 30 }, (_, n) => el(n)) }
  const took = () => (entered = readBrowserEntered(run(BROWSER_ENTERED_TOOK_SCRIPT))!)
  const heard = (e: Element, type: string) => e.dispatchEvent(new w.Event(type, { bubbles: true }))
  return {
    w, took,
    type(ref: number, text: string) {
      number()
      assert.ok(readBrowserEntering(run(browserEnteringScript({ do: 'enter', ref, text }))))
      el(ref).value = text; heard(el(ref), 'input'); heard(el(ref), 'change'); took()
    },
    choose(ref: number, option: string) {
      number(); run(browserEnteringScript({ do: 'enter', ref, text: option }))
      const s = el(ref) as unknown as HTMLSelectElement
      s.value = Array.from(s.options).find(o => o.text === option)!.value; heard(s, 'change'); took()
    },
    press(ref: number) { number(); const said = readBrowserEntering(run(browserEnteringScript({ do: 'press', ref })))!; el(ref).click(); took(); return said.words },
    form: () => new Map([...new w.FormData(w.document.forms[0])].map(([k, v]) => [k, [String(v)]] as const)),
    unseen: (fields: ReadonlyMap<string, readonly string[]>, known: Known, more: { fixed?: Record<string, string>; settled?: Set<string> } = {}) =>
      unseenFields({ entered, shape: { fields }, known, fixed: more.fixed ?? {}, settled: more.settled ?? new Set() }),
    from: (words: string) => { entered = readBrowserEntered(run(browserEnteredFromScript(words)))! },
  }
}
const said = (u: ReturnType<typeof unseenFields>) => u.map(({ label, shown, value }) => [label, shown, value])

const CUSTOMER = `<form><input type="hidden" name="record" value="5512">
  <label>会社名<input name="name" data-n="1" value="前の会社"></label><label>電話<input name="tel" data-n="2" value="03-0000-0009"></label>
  <label>金額<input name="amount" data-n="3" value="100" onchange="this.value=Number(this.value.replace(/,/g,'')).toLocaleString('en-US')"></label>
  <label>部署<select name="dept" data-n="4"><option value="101">営業部</option><option value="102">総務部</option></select></label>
  <fieldset><legend>種別</legend><label><input type="radio" name="kind" value="1" data-n="5">通常</label><label><input type="radio" name="kind" value="2" data-n="6">特急</label></fieldset>
  <label><input type="checkbox" name="tell" value="1" data-n="7">知らせる</label>
  <label>郵便番号<input name="zip" data-n="8" oninput="document.forms[0].elements.address.value='架空県見本市'"></label><label>住所<input name="address"></label>
  <label>さがす言葉<input data-n="9"></label></form>`

test('ordinary work asks nothing: values as given, whatever form the page puts them in, choices by their words, what the page fills in, and what was there before', () => {
  const p = page(CUSTOMER)
  p.type(1, '見本商事'); p.type(3, '1200000'); p.choose(4, '総務部'); p.press(6); p.type(8, '100-0001'); p.type(9, '見本')
  assert.deepEqual([p.form().get('amount'), p.form().get('dept'), p.form().get('address')], [['1,200,000'], ['102'], ['架空県見本市']])
  const known = [{ label: '会社名', value: '見本商事' }, { label: '金額（税抜）', value: '1200000' }, { label: '部署', value: '総務部' }, { label: '種別', value: '特急' }, { label: '郵便番号', value: '100-0001' }]
  assert.deepEqual(said(p.unseen(p.form(), known)), [])
})

test('a value nobody was shown is told, beside the one they saw under its heading; a field put right again is not', () => {
  const p = page(CUSTOMER)
  p.type(1, '見本商事'); p.type(3, '120000'); p.type(2, '03-0000-0001'); p.press(6); p.press(7)
  const known = [{ label: '会社名', value: '見本商事' }, { label: '金額', value: '12000' }]
  assert.deepEqual(said(p.unseen(p.form(), known)), [['金額', '12000', '120,000'], ['電話', null, '03-0000-0001'], ['種別', null, '特急'], ['知らせる', null, UNSEEN_WORDS.ticked]])
  p.type(3, '12000'); p.press(7); p.press(5)
  assert.deepEqual(said(p.unseen(p.form(), [...known, { label: '種別', value: '通常' }])), [['電話', null, '03-0000-0001']])
  const [tel] = p.unseen(p.form(), [...known, { label: '種別', value: '通常' }])
  assert.deepEqual(p.unseen(p.form(), [...known, { label: '種別', value: '通常' }], { settled: new Set([tel.id]) }), [], 'answered once')
  p.type(2, '03-0000-0002')
  assert.equal(p.unseen(p.form(), known, { settled: new Set([tel.id]) }).some(u => u.label === '電話'), true, 'another value is another question')
  assert.equal(p.unseen(p.form(), known, { fixed: { tel: '03-0000-0002' } }).some(u => u.label === '電話'), false, 'a field the plan fixed is on its card')
})

test('the number behind a choice is no given value of another field; under its own heading it is', () => {
  const p = page(CUSTOMER)
  p.choose(4, '総務部')
  assert.deepEqual(said(p.unseen(p.form(), [{ label: '数量', value: '102' }])), [['部署', null, '総務部']])
  assert.deepEqual(p.unseen(p.form(), [{ label: '部署', value: '102' }]), [])
})

test('a long table: its last row is seen too, each of the rows alike as itself', () => {
  const p = page(`<form>${Array.from({ length: 900 }, (_, i) => `<label>単価<input name="price"${i > 896 ? ` data-n="${i - 896}"` : ''}></label>`).join('')}</form>`)
  p.type(1, '10'); p.type(2, '20'); p.type(3, '99')
  assert.deepEqual(said(p.unseen(p.form(), [{ label: '単価', value: '10' }, { label: '単価', value: '20' }])), [['単価', null, '99']])
  assert.equal(new Set(p.took().map(e => e.key)).size, 3)
})

const DATES = '<form><label>開始日<input name="a" data-n="1"></label><label>終了日<input name="b" data-n="2"></label></form>'
test('two given values the other way round are told; under one heading twice, or a heading of no given value, any given one is', () => {
  const p = page(DATES)
  p.type(1, '2027-02-01'); p.type(2, '2027-01-10')
  const known = [{ label: '開始日', value: '2027-01-10' }, { label: '終了日', value: '2027-02-01' }]
  assert.deepEqual(said(p.unseen(p.form(), known)), [['開始日', '2027-01-10', '2027-02-01'], ['終了日', '2027-02-01', '2027-01-10']])
  const rows = page('<form><label>数量<input name="n1" data-n="1"></label><label>数量<input name="n2" data-n="2"></label></form>')
  rows.type(1, '3'); rows.type(2, '5')
  assert.deepEqual(rows.unseen(rows.form(), [{ label: '数量', value: '3' }, { label: '2つ目', value: '5' }]), [])
})

// Its script sends the chosen one's number alone; a word is typed into a box to look for it.
const BOOKING = `<label>相手<input id="shown" readonly></label><input id="look" aria-label="名前の一部" data-n="1">
  <ul id="hits"><li data-n="2" onclick="pick(this,'c-7')">見本 花子 <b>営業</b></li><li data-n="3" onclick="pick(this,'c-9')">見本 次郎 <b>総務</b></li></ul>
  <label>人数<input id="heads" data-n="4"></label><button type="button" data-n="5" onclick="heads.value=Number(heads.value||0)+1">増やす</button>
  <script>let id='';function pick(el,to){id=to;shown.value=el.firstChild.textContent.trim()}</script>`
const booked = (p: ReturnType<typeof page>, people = '4') => new Map([['partner', [String(p.w.eval('id'))]], ['count', [people]], ['by', ['88']]])

test('a candidate picked is told by the words it left on the page, though only its number goes; the word looked for is not', () => {
  const known = [{ label: '相手', value: '見本 花子' }, { label: '人数', value: '4' }]
  const right = page(BOOKING)
  right.type(1, '見本'); right.press(2); right.type(4, '4')
  assert.deepEqual([booked(right).get('partner'), said(right.unseen(booked(right), known))], [['c-7'], []])
  const wrong = page(BOOKING)
  wrong.type(1, '見本'); wrong.press(3); wrong.type(4, '4')
  assert.deepEqual([booked(wrong).get('partner'), said(wrong.unseen(booked(wrong), known))], [['c-9'], [['相手', '見本 花子', '見本 次郎']]])
  const whole = page(BOOKING)
  whole.type(1, '見本 次郎'); whole.press(3)
  assert.deepEqual(said(whole.unseen(new Map([['partner', ['見本 次郎']]]), known)), [['相手', '見本 花子', '見本 次郎']], 'one row, not one for the search box too')
  const many = page(BOOKING)
  many.type(4, '40')
  assert.deepEqual(said(many.unseen(booked(many, '40'), known)), [['人数', '4', '40']], 'found by its value where the name sent is another')
})

test('a choice ticked and then taken by a button of its own is told by what it left', () => {
  const p = page(`<label>届け先<input id="to" readonly></label><label><input type="radio" name="d" value="西支社 倉庫課" data-n="1">倉庫課</label>
    <button type="button" data-n="2" onclick="to.value=document.querySelector('[name=d]:checked').value">決める</button>`)
  p.press(1); p.press(2)
  const sent = new Map([['dept', ['西支社 倉庫課']]])
  assert.deepEqual(said(p.unseen(sent, [{ label: '届け先', value: '西支社 営業一課' }])), [['届け先', '西支社 営業一課', '西支社 倉庫課']])
  assert.deepEqual(p.unseen(sent, [{ label: '届け先', value: '西支社 倉庫課' }]), [])
})

test('a pick made in another window is told on the page it was left on; what the page changed by itself never is', () => {
  const p = page(BOOKING)
  p.w.eval(browserEnteringScript({ do: 'press', ref: 29 }))
  p.took()
  p.w.eval("shown.value='見本 次郎'")
  p.from('見本 次郎 選択')
  assert.deepEqual(said(p.unseen(booked(p), [])), [['相手', null, '見本 次郎']])
  const own = page(BOOKING)
  own.press(5)
  own.w.eval("shown.value='見本 三郎'")
  assert.deepEqual(own.took(), [])
})

test('read again it answers the same, and anything out of shape is nothing', () => {
  const p = page(DATES)
  p.type(1, 'x')
  assert.deepEqual(p.took(), p.took())
  for (const bad of [null, '', '{', '{}', '[{}]', '[{"key":"a","name":"","heading":"","how":"guessed","value":"","words":"","here":true}]']) assert.equal(readBrowserEntered(bad), null, String(bad))
  assert.equal(readBrowserEntering('{"fields":[]}'), null)
})
