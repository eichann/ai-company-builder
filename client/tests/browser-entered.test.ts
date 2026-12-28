// What the AI's actions entered in a page, and which of it a write carries though nobody was shown it
// (client/shared/browser-entered.ts), on two pages unlike each other: a form the browser sends, and a page whose script
// sends an object under names of its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_ENTERED_TOOK_SCRIPT, browserEnteredFromScript, browserEnteringScript, enteringOf, readBrowserEntered, readBrowserEntering, unseenFields, UNSEEN_WORDS, type EnteredField } from '../shared/browser-entered'
import type { BrowserBrowseAction } from '../shared/browser-browse'
import { readHeldWrite } from '../shared/browser-frame-writes'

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
    w, took, el,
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

test('a pick made in another window is told on the page it was left on; what the page changed by itself is asked about under no other name', () => {
  const p = page(BOOKING)
  p.w.eval(browserEnteringScript({ do: 'press', ref: 29 }))
  p.took()
  p.w.eval("shown.value='見本 次郎'")
  p.from('見本 次郎 選択')
  assert.deepEqual(said(p.unseen(booked(p), [])), [['相手', null, '見本 次郎']])
  const own = page(BOOKING)
  own.press(5)
  own.w.eval("shown.value='見本 三郎'")
  own.took()
  assert.deepEqual(own.unseen(booked(own, '1'), [{ label: '合計', value: '9' }]), [])
})

const MOVED = `<form><label>納期<input name="due" data-n="1" readonly></label><button type="button" data-n="2" onclick="this.form.elements.due.value='2027-01-21'">21</button>
  <label>数量<input name="qty" data-n="3" value="1"></label><button type="button" data-n="4" onclick="this.form.elements.qty.value=Number(this.form.elements.qty.value)+1">＋</button>
  <label>単価<input name="unit" data-n="5" onchange="this.value=this.value.slice(0,4)"></label><label>合計<input name="sum" data-n="6"></label>
  <label><input type="checkbox" name="tell" value="1" checked data-n="7">知らせる</label>
  <label>大きさ<select name="size" data-n="8"><option value="1">小</option><option value="2">大</option></select></label></form>`
test('what a field holds after an action counts where a value was shown under its heading: a day beside, a step, a cut, a choice moved on', () => {
  const p = page(MOVED)
  p.press(2); p.press(4); p.type(5, '12000')
  p.w.eval("document.forms[0].elements.sum.value='2400'"); p.took()
  const known = [{ label: '納期', value: '2027年1月20日' }, { label: '数量', value: '1' }, { label: '単価', value: '12,000' }]
  assert.deepEqual(said(p.unseen(p.form(), known)), [['納期', '2027年1月20日', '2027-01-21'], ['数量', '1', '2'], ['単価', '12,000', '1200']])
  assert.deepEqual(said(p.unseen(p.form(), [{ label: '納期', value: '2027/1/21' }, { label: '数量', value: '2' }, { label: '単価', value: '1200' }])), [], 'the total is the page\'s own')
  assert.deepEqual(said(p.unseen(p.form(), [{ label: 'メモ', value: '12000' }])), [], 'under no value\'s name, what was typed counts')
  const moved = page(MOVED)
  moved.choose(8, '大'); moved.press(4); moved.w.eval("document.forms[0].elements.size.value='1'"); moved.took()
  assert.deepEqual(said(moved.unseen(moved.form(), [{ label: '大きさ', value: '大' }])), [['大きさ', '大', '小']])
})

test('a tick: taken off is told as put on is; the plan\'s own word for it counts', () => {
  const p = page(MOVED)
  p.press(7)
  assert.deepEqual(said(p.unseen(p.form(), [])), [['知らせる', null, UNSEEN_WORDS.unticked]])
  assert.deepEqual(said(p.unseen(p.form(), [{ label: '知らせる', value: '付ける' }])), [['知らせる', '付ける', UNSEEN_WORDS.unticked]])
  assert.deepEqual(p.unseen(p.form(), [{ label: '知らせる', value: '外す' }]), [])
  p.press(7)
  assert.equal(p.unseen(p.form(), [{ label: '案内', value: '知らせる' }, { label: '知らせる', value: '外す' }]).length, 1, 'what was said of it by its name comes first')
  assert.deepEqual([p.unseen(p.form(), [{ label: '知らせる', value: 'オン' }]), said(p.unseen(p.form(), [{ label: '知らせる', value: '外す' }]))], [[], [['知らせる', '外す', UNSEEN_WORDS.ticked]]])
})

test('a tick with no words of its own is told by its row, and is theirs when the row holds a value of theirs; no name of the page\'s own is shown', () => {
  const p = page(`<form><table><tr><th></th><th>注文</th><th>会社</th><th>数</th></tr>
    <tr><td><input type="checkbox" name="ids[]" value="901" data-n="1"></td><td>A-1041</td><td>見本商事</td><td><input name="q_1" data-n="3"></td></tr></table><div><input name="x_77" data-n="4"></div></form>`)
  p.press(1)
  assert.deepEqual(said(p.unseen(p.form(), [{ label: '番号', value: '1041' }, { label: '数', value: '10' }])).map(u => u[0]), [], 'its number stands in the row')
  assert.deepEqual(said(p.unseen(p.form(), [{ label: '番号', value: '041' }])), [['A-1041 見本商事', null, UNSEEN_WORDS.ticked]])
  p.type(3, '7'); p.type(4, '8')
  assert.deepEqual(said(p.unseen(p.form(), [{ label: '番号', value: 'A-1041' }])), [['数', null, '7'], [UNSEEN_WORDS.unnamed, null, '8']])
})

const ROWS = (heads: string[], rows: string[][], more = '') => `<form>${more}<table><tr><th></th>${heads.map(h => `<th>${h}</th>`).join('')}</tr>
  ${rows.map((r, i) => `<tr><td><input type="checkbox" name="ids[]" value="${900 + i}" data-n="${i + 1}"></td>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table></form>`
/** How many rows are asked about when each is ticked alone. */
const asked = (html: string, known: Known, before: (p: ReturnType<typeof page>) => void = () => {}) =>
  Array.from({ length: html.split('ids[]').length - 1 }, (_, i) => { const p = page(html); before(p); p.press(i + 1); return p.unseen(p.form(), known).length })

test('of rows that share a value of theirs, only the one all their values tell is theirs; a value the list does not hold says nothing', () => {
  const sales = [['見本商事', '10月'], ['見本商事', '11月'], ['架空商店', '10月']]
  const known = [{ label: '会社', value: '見本商事' }, { label: '月', value: '10月' }, { label: '理由', value: '入力の誤り' }]
  assert.deepEqual(asked(ROWS(['会社', '月'], sales), known), [0, 1, 1])
  assert.deepEqual(asked(ROWS(['取引先', '対象'], sales), known), [0, 1, 1], 'columns called something else')
  assert.deepEqual(asked(ROWS(['会社', '月'], [['見本商事', '11月'], ['見本商事', '12月']]), known), [1, 1], 'no row of that month at all')
  assert.deepEqual(asked(ROWS(['No.', '品名', '数量'], [['3', '机', '5'], ['4', '机', '3']]), [{ label: '品名', value: '机' }, { label: '数量', value: '3' }]), [1, 0], 'a number of another column')
  assert.deepEqual(asked(ROWS(['会社', '月'], sales), [...known, { label: '月', value: '11月' }]), [0, 0, 1], 'two values under one name')
  assert.deepEqual(asked(ROWS(['会社', '月'], sales).replaceAll('type="checkbox"', 'type="checkbox" checked'), known), [0, 1, 1], 'taken off')
  const list = `<form><ul>${sales.map((r, i) => `<li><input type="checkbox" name="ids[]" value="${i}" data-n="${i + 1}"> ${r.join(' ')}</li>`).join('')}</ul></form>`
  assert.deepEqual(asked(list, known), [0, 1, 1], 'a list that is no table')
})

test('the right row is not asked about for what is yet to be entered: a cell to fill in, a value set for the ticked rows, a sum below, a number written another way', () => {
  const fill = ROWS(['No.', '品名', '数量'], [['3', '椅子', ''], ['4', '机', '<input name="q" data-n="9"> 個']])
  assert.deepEqual(asked(fill, [{ label: '品名', value: '机' }, { label: '数量', value: '3' }]), [1, 0])
  const states = ROWS(['会社', '状態'], [['見本商事', '未対応'], ['架空商店', '回答済み']], '<label>状態<select name="to" data-n="9"><option></option><option>回答済み</option></select></label>')
  assert.deepEqual(asked(states, [{ label: '会社', value: '見本商事' }, { label: '状態', value: '回答済み' }], p => p.choose(9, '回答済み'))[0], 0)
  const sums = ROWS(['会社', '金額'], [['見本商事', '1,200円']]).replace('</table>', '<tfoot><tr><td></td><td>計</td><td>5000</td></tr></tfoot></table>')
  assert.deepEqual(asked(sums, [{ label: '会社', value: '見本商事' }, { label: '予算', value: '5000' }, { label: '並べる順', value: '金額' }]), [0])
  assert.deepEqual(asked(ROWS(['会社', '金額'], [['見本商事', '1,200円'], ['見本商事', '1200']]), [{ label: '会社', value: '見本商事' }, { label: '請求', value: '1200' }]), [0, 0])
})

test('one value written another way is the same; another value, and a number with zeros before it, is not', () => {
  const one = (typed: string, given: string) => { const p = page('<form><label>値<input name="v" data-n="1"></label></form>'); p.type(1, typed); return p.unseen(p.form(), [{ label: '値', value: given }]).length }
  for (const [a, b] of [['120,000', '120000'], ['¥120,000', '120000円'], ['１２０００', '12000'], ['2027/1/5', '2027年1月5日（火）'], ['9:00', '9時'], ['2027.1.5', '2027.01.05'], ['ｶﾌﾞ見本', 'カブ見本']]) assert.equal(one(a, b), 0, `${a} ${b}`)
  for (const [a, b] of [['0012', '12'], ['1200', '12000'], ['2027/1/5', '2027/1/6'], ['-5', '5'], ['1.5', '15'], ['1234.05', '1234.5']]) assert.equal(one(a, b), 1, `${a} ${b}`)
})

test('the values of a body are looked at however deep they stand, under their own names', () => {
  const p = page('<form><label>金額<input name="amount" data-n="1"></label><label>品名<input data-n="2"></label></form>')
  p.type(1, '120000'); p.type(2, '机')
  const known = [{ label: '金額', value: '12000' }]
  const wants = [['金額', '12000', '120000'], ['品名', null, '机']]
  for (const body of [
    { order: { amount: 120000, item: '机' } },
    { operationName: 'Make', variables: { input: { lines: [{ item: '机' }, { cost: '120,000' }] } } },
    { payload: JSON.stringify({ amount: 120000, rows: [['机']] }) },
  ]) {
    const held = readHeldWrite({ method: 'POST', url: 'https://op.test/x', host: 'op.test', contentType: 'application/json', body: { kind: 'text', text: JSON.stringify(body) } })
    assert.ok(held.ok)
    assert.deepEqual(said(unseenFields({ entered: p.took(), shape: held.shape, known, fixed: {}, settled: new Set() })), wants, JSON.stringify(body))
  }
})

test('a field that hides what is typed is not read; one named as such is told without its value', () => {
  const p = page('<form><input type="password" name="k" aria-label="鍵" data-n="1"><label>暗証番号<input name="n" data-n="2"></label></form>')
  p.type(1, 'abc-1'); p.type(2, '4821')
  assert.equal(JSON.stringify(p.took()).includes('abc-1'), false)
  const told = p.unseen(p.form(), [{ label: '暗証番号', value: '1111' }])
  assert.deepEqual([told.length, told[0].secret, JSON.stringify(told).includes('1111')], [1, true, false])
  assert.equal(told[0].value.includes('4821'), false)
})

test('what a delete key or a drag leaves is the AI\'s own, nothing at all included: an emptied or cut field is told before it goes', () => {
  /** The action as the window sends it to the page, then what the page does of it. */
  const act = (p: ReturnType<typeof page>, action: object, focus: number, does: () => void) => {
    (p.el(focus) as HTMLInputElement).focus()
    assert.ok(readBrowserEntering(p.w.eval(browserEnteringScript(enteringOf(action as BrowserBrowseAction)!))))
    does(); p.took()
  }
  const known = [{ label: '納期', value: '2027-01-10' }]
  for (const [key, left] of [['Delete', ''], ['Backspace', '000'], ['Delete', '']] as const) {
    const p = page(CUSTOMER)
    act(p, { do: 'key', key }, 3, () => { p.el(3).value = left })
    assert.deepEqual(said(p.unseen(p.form(), known)), [['金額', null, left || UNSEEN_WORDS.empty]], key)
  }
  // Typed by the AI and then emptied: still told.
  const emptied = page(CUSTOMER)
  emptied.type(3, '1200000')
  act(emptied, { do: 'key', key: 'Delete' }, 3, () => { emptied.el(3).value = '' })
  assert.deepEqual(said(emptied.unseen(emptied.form(), known)), [['金額', null, UNSEEN_WORDS.empty]])
  // Words moved by a drag: where they left and where they came.
  const moved = page(CUSTOMER)
  act(moved, { do: 'drag', x: 1, y: 1, toX: 2, toY: 2 }, 1, () => { moved.el(1).value = ''; moved.el(2).value = '前の会社' })
  assert.deepEqual(said(moved.unseen(moved.form(), known)), [['会社名', null, UNSEEN_WORDS.empty], ['電話', null, '前の会社']])
  // What a delete key makes the page change elsewhere stays the page's, as after any press.
  const beside = page(CUSTOMER)
  act(beside, { do: 'key', key: 'Delete' }, 1, () => { beside.el(1).value = ''; beside.el(2).value = '0' })
  assert.deepEqual(said(beside.unseen(beside.form(), known)), [['会社名', null, UNSEEN_WORDS.empty]])
})

test('the card\'s line says 「違います」 only of values another was shown of', () => {
  const [a, b, c] = [{ label: '金額', shown: '1' }, { label: '数', shown: '2' }, { label: '理由', shown: null }]
  assert.deepEqual([[a], [a, b], [c], [c, c], [a, c]].map(UNSEEN_WORDS.title), ['金額が、見せた値と違います', '見せた値と違う所が2つあります', 'まだお見せしていない値があります', 'まだお見せしていない値があります', '見せた値と違う所が1つ、まだお見せしていない値が1つあります'])
})

test('read again it answers the same, and anything out of shape is nothing', () => {
  const p = page(DATES)
  p.type(1, 'x')
  assert.deepEqual(p.took(), p.took())
  for (const bad of [null, '', '{', '{}', '[{}]', '[{"key":"a","name":"","heading":"","how":"guessed","value":"","words":"","here":true}]']) assert.equal(readBrowserEntered(bad), null, String(bad))
  assert.equal(readBrowserEntering('{"fields":[]}'), null)
})

test('whatever the operator does is watched for what it changes, a way of doing it nobody listed too; only reading on is not', () => {
  const of = (a: object) => enteringOf(a as BrowserBrowseAction)
  for (const a of [{ do: 'go', path: '/a' }, { do: 'back' }, { do: 'wait', seconds: 1 }, { do: 'wait', text: '完了' }, { do: 'scroll', to: 'down', ref: 3 }, { do: 'scroll', text: '合計' }]) assert.equal(of(a), null)
  assert.deepEqual([
    { do: 'type', ref: 1, text: '見本' }, { do: 'type', text: '見本' }, { do: 'select', ref: 2, option: '総務部' }, { do: 'click', ref: 3 }, { do: 'click', x: 5, y: 6 }, { do: 'key', key: 'Enter' },
    { do: 'something-new', ref: 4, text: '見本' }, { do: 'something-new', x: 7, y: 8 }, { do: 'something-new' },
  ].map(of), [
    { do: 'enter', ref: 1, text: '見本' }, { do: 'enter', text: '見本' }, { do: 'enter', ref: 2, text: '総務部' }, { do: 'press', ref: 3 }, { do: 'press', x: 5, y: 6 }, { do: 'press' },
    { do: 'enter', ref: 4, text: '見本' }, { do: 'press', x: 7, y: 8 }, { do: 'press' },
  ])
})
