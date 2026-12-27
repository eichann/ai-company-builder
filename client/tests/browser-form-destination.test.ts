// A one-off write's plan says where it writes before anything is sent. A form says it itself, so the operator is told it
// beside the form's button instead of guessing an address that the write then does not meet.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'
import { pageMaterial, readBrowserPageSnapshot } from '../shared/browser-browse'
import { createFormSends } from '../shared/browser-form-sends'
import { parseWorkAnswer, pickFrame, readHeldWrite } from '../shared/browser-frame-writes'

const HOST = 'forms.example.test'
/** The window of a page of the site, read as the app reads it. */
function shown(body: string) {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'dangerously', url: `https://${HOST}/rooms/4/edit?from=list` })
  const w = dom.window as unknown as { Element: { prototype: { getClientRects(): unknown[]; getBoundingClientRect(): unknown } }; eval(s: string): unknown; document: Document }
  Object.defineProperty((w as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype, 'innerText', { get(this: Element) { return this.textContent } })
  // jsdom has no layout: every element a small box on screen.
  const box = { x: 10, y: 10, left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 }
  w.Element.prototype.getClientRects = () => [box]
  w.Element.prototype.getBoundingClientRect = () => box
  ;(w.document as unknown as { elementFromPoint(): null }).elementFromPoint = () => null
  return { window: dom.window, page: readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), HOST)! }
}
type Told = { method: string; path: string; query?: string; _method?: string }
/** Each button by its name, with where the operator is told it sends. */
function told(body: string): Record<string, Told> {
  const page = pageMaterial(shown(body).page) as { elements: Array<{ name: { outside: string }; sendsTo?: { method: string; path: { outside: string }; query?: { outside: string }; _method?: string } }> }
  return Object.fromEntries(page.elements.filter(e => e.sendsTo).map(e => [e.name.outside, { ...e.sendsTo!, path: e.sendsTo!.path.outside, ...(e.sendsTo!.query ? { query: e.sendsTo!.query.outside } : {}) } as Told]))
}

test('a form\'s button says where it sends: its form\'s address, its own when it has one, the page\'s when neither', () => {
  assert.deepEqual(told(`<form method="post" action="/rooms/4/draft"><input name="a"><button>残す</button><button formaction="/rooms/4/apply">申請する</button><input type="submit" value="送る"></form>
    <form method="POST"><button>この画面へ</button></form><form><button formmethod="post" formaction="../9/copy">写す</button></form>`), {
    残す: { method: 'POST', path: '/rooms/4/draft' }, 申請する: { method: 'POST', path: '/rooms/4/apply' }, 送る: { method: 'POST', path: '/rooms/4/draft' },
    この画面へ: { method: 'POST', path: '/rooms/4/edit', query: 'from=list' }, 写す: { method: 'POST', path: '/rooms/9/copy' },
  })
})

test('the method a form says it stands for goes with it however it is cased; a field named like the form\'s own words does not hide them', () => {
  assert.deepEqual(told(`<form method="post" action="/rooms/4"><input type="hidden" name="_method" value="PUT"><input name="action" value="/x"><input name="method" value="get"><input name="getAttribute"><input name="querySelector"><button>直す</button></form>
    <form id="f" method="post" action="/rooms/6?key=k-9"><input type="hidden" name="_method" value="DELETE" disabled><button>写す</button></form><form method="post" action="/rooms/7" id="g"><button>やめる</button></form><input type="hidden" name="_method" value="PATCH" form="g">
    <form method="post" action="/rooms/5"><input type="hidden" name="_method" value="delete"><button>消す</button></form>`), {
    直す: { method: 'POST', path: '/rooms/4', _method: 'PUT' }, 写す: { method: 'POST', path: '/rooms/6', query: 'key=k-9' }, やめる: { method: 'POST', path: '/rooms/7', _method: 'PATCH' }, 消す: { method: 'POST', path: '/rooms/5', _method: 'DELETE' },
  })
})

test('what follows the ? goes with the address when a plan can name it, never a key of the form\'s', () => {
  assert.deepEqual(told(`<form method="post" action="/rooms?id=4&amp;tab=2"><button>直す</button></form><form method="post" action="/rooms?token=k-9"><button>送る</button></form>
    <form method="post" action="/rooms?back=%2Flist"><button>戻す</button></form><form method="post" action="/rooms?_method=delete"><button>変える</button></form>`), {
    直す: { method: 'POST', path: '/rooms', query: 'id=4&tab=2' }, 送る: { method: 'POST', path: '/rooms' }, 戻す: { method: 'POST', path: '/rooms' }, 変える: { method: 'POST', path: '/rooms' },
  })
})

test('none is told where nothing is sent by the form, or it goes to another site', () => {
  assert.deepEqual(told(`<form action="/search"><button>探す</button></form><form method="post" action="/a"><button type="button">開く</button><button type="reset">消す</button></form>
    <button>外のボタン</button><form method="post" action="https://other.example.test/a"><button>よそへ</button></form><form method="dialog"><button>閉じる</button></form>`), {})
})

/** What the page itself sends when the button is pressed: the browser's own form rules, not the app's reading of them. */
function sent(body: string) {
  const { window } = shown(body)
  let out: { url: string; body: string } | null = null
  window.document.addEventListener('submit', (e) => {
    e.preventDefault()
    const form = e.target as HTMLFormElement, by = (e as SubmitEvent).submitter as HTMLButtonElement | null
    out = {
      url: new URL((by?.hasAttribute('formaction') ? by.getAttribute('formaction') : form.getAttribute('action')) || window.location.href, window.location.href).href,
      body: new URLSearchParams([...new window.FormData(form)].map(([k, v]) => [k, String(v)])).toString(),
    }
  })
  window.document.querySelector<HTMLElement>('button, input[type=image]')!.click()
  assert.ok(out, 'the page sends')
  return out as { url: string; body: string }
}
/** The write as the operator plans it from what it was told, and whether the app says at once that it cannot be sent. */
function planned(body: string) {
  const [to] = Object.values(told(body))
  const read = parseWorkAnswer(JSON.stringify({ do: 'plan', summary: 's', affects: '', values: [], unread: [], writes: [{ method: to.method, path: to.path, max: 1, ...(to.query ? { query: to.query } : {}), ...(to._method ? { fields: { _method: to._method } } : {}) }] }), { snapshot: null, items: 0, phase: 'preview', adhoc: true, domain: HOST })
  const writes = 'answer' in read && read.answer.do === 'plan' ? read.answer.writes : null
  const forms = createFormSends()
  forms.saw(shown(body).page)
  return { writes, cannot: writes !== null && forms.cannotSend(writes) }
}
const fits = (body: string) => {
  const { writes } = planned(body), { url, body: text } = sent(body)
  const held = readHeldWrite({ method: 'POST', url, host: HOST, contentType: 'application/x-www-form-urlencoded', body: { kind: 'text', text } })
  if (!held.ok || !writes) return false
  return 'frame' in pickFrame(writes.map((w, i) => ({ frame: i + 1, method: w.method, path: w.path, query: w.query ?? null, fields: w.fields, max: w.max, left: w.max })), held.shape)
}

test('a plan written as told is met by what the page really sends', () => {
  for (const body of [
    '<form method="post" action="/rooms/4/reply"><input name="a" value="1"><button>送る</button></form>', '<form method="post"><button>送る</button></form>',
    '<form method="post" action="/rooms?id=4&amp;tab=2"><button>送る</button></form>', '<form method="post" action="/rooms/4"><input type="hidden" name="_method" value="patch"><button>送る</button></form>',
    '<form method="post" action="/rooms/4?tab=2"><input type="hidden" name="_method" value="delete"><button formaction="/rooms/5?tab=3">送る</button></form>',
    '<form method="post" action="/rooms/4"><input type="hidden" name="_method" value="put" disabled><input type="image" alt="送る" src="/a.png"></form>',
    '<form method="post" action="/rooms/4"><input type="radio" name="_method" value="put" checked><input type="radio" name="_method" value="delete"><button>送る</button></form>',
  ]) assert.deepEqual([body, fits(body), planned(body).cannot], [body, true, false])
})

test('a form no plan can name is said before the member is asked, not after they pressed', () => {
  const two = '<form method="post" action="/rooms/4"><input type="hidden" name="_method" value="put"><input type="hidden" name="_method" value="patch"><button>送る</button></form>'
  for (const body of [
    two, '<form method="post" action="/rooms?back=%2Flist"><button>送る</button></form>', '<form method="post" action="/rooms?tab="><button>送る</button></form>',
    '<form method="post" action="/rooms?_method=delete"><button>送る</button></form>', '<form method="post" action="/rooms/4"><input type="hidden" name="_method" value="GET"><button>送る</button></form>',
  ]) assert.deepEqual([body, fits(body), planned(body).cannot], [body, false, true])
  // A segment no plan spells out may still stand under {x}: the plan writes it so.
  const named = createFormSends()
  named.saw(shown('<form method="post" action="/users/a@b"><button>送る</button></form>').page)
  assert.equal(named.cannotSend([{ method: 'POST', path: '/users/{x}', max: 1, fields: {} }]), false)
  // Another form seen makes the same write as planned: that one is asked about as ever.
  const forms = createFormSends()
  forms.saw(shown(two).page)
  forms.saw(shown('<form method="post" action="/rooms/4"><button>写す</button></form>').page)
  const write = { method: 'POST' as const, path: '/rooms/{n}', max: 1, fields: {} }
  assert.deepEqual([forms.cannotSend([write]), forms.cannotSend([{ ...write, fields: { _method: 'PUT' } }]), forms.cannotSend([{ ...write, path: '/halls/{n}' }])], [false, true, false])
})

/** A form that says by a hidden field which ticket it answers, with a token that is new each time. */
const answers = (id: string, token = 'k-1') => `<form method="post" action="/tickets/reply"><input type="hidden" name="ticket_id" value="${id}"><input type="hidden" name="authenticity_token" value="s-1">
  <input type="hidden" name="visit" value="${token}"><input type="hidden" name="both" value="x"><input name="both"><textarea name="body"></textarea><button>返信する</button></form>`
const REPLY = { method: 'POST' as const, path: '/tickets/reply', max: 1, fields: {} }
function shapeSent(body: string) {
  const { url, body: text } = sent(body)
  const held = readHeldWrite({ method: 'POST', url, host: HOST, contentType: 'application/x-www-form-urlencoded', body: { kind: 'text', text } })
  assert.ok(held.ok)
  return held.shape
}

test('the operator is told the names of what a form sends unseen, never a value of it nor a secret\'s name', () => {
  const material = pageMaterial(shown(answers('T-4471', 'k-secret')).page)
  const [button] = (material as { elements: Array<{ sendsTo?: { hidden?: Array<{ outside: string }> } }> }).elements.filter(e => e.sendsTo)
  assert.deepEqual(button.sendsTo!.hidden!.map(h => h.outside), ['ticket_id', 'visit'])
  for (const word of ['T-4471', 'k-secret', 's-1', 'authenticity_token']) assert.equal(JSON.stringify(material).includes(word), false, word)
})

test('a write whose hidden field is not as the preview held it is found; one that says nothing of the item, by the operator\'s word, is not', () => {
  const forms = createFormSends()
  forms.saw(shown(answers('4')).page)
  assert.deepEqual(forms.elsewhere(shapeSent(answers('4', 'k-2')), ['visit']), [])
  assert.deepEqual(forms.elsewhere(shapeSent(answers('7', 'k-2')), ['visit']), [{ name: 'ticket_id', was: '4', now: '7', brief: true }])
  // Not said to vary: compared.
  assert.deepEqual(forms.elsewhere(shapeSent(answers('4', 'k-2')), []).map(c => c.name), ['visit'])
  assert.equal(forms.elsewhere(shapeSent(answers('4'.repeat(60))), ['visit'])[0].brief, false)
  // However the page cases the method it stands for.
  const patch = (id: string) => answers(id).replace('<textarea', '<input type="hidden" name="_method" value="patch"><textarea')
  const cased = createFormSends()
  cased.saw(shown(patch('4')).page)
  assert.deepEqual(cased.elsewhere(shapeSent(patch('7')), ['visit']).map(c => c.name), ['ticket_id'])
  // Two forms' values together say the item: a mix of them is neither's. Line breaks are as a form sends them.
  const pair = (shop: string, id: string) => answers(id).replace('<textarea', `<input type="hidden" name="shop" value="${shop}"><input type="hidden" name="memo" value="1\n2"><textarea`)
  const two = createFormSends()
  for (const [shop, id] of [['A', '1'], ['B', '2']]) two.saw(shown(pair(shop, id)).page)
  const crlf = (shop: string, id: string) => { const s = shapeSent(pair(shop, id)); return { ...s, fields: new Map([...s.fields, ['memo', ['1\r\n2']]]) } }
  assert.deepEqual([two.elsewhere(crlf('A', '1'), ['visit']), two.elsewhere(crlf('A', '2'), ['visit']).length], [[], 1])
  // One it held empty: asked about only where another item the site showed fills it — on a page of the work itself too.
  const none = createFormSends()
  none.saw(shown(answers('')).page)
  const filled = (id: string) => none.elsewhere(shapeSent(answers(id)), ['visit']).map(c => c.name)
  assert.deepEqual([filled('7'), filled('4'), filled('-540')], [[], [], []])
  none.passed({ address: '/rooms/7/edit', elements: [] })
  assert.deepEqual([filled('7'), filled('4'), filled('-540')], [['ticket_id'], [], []])
  // Another address of the same page is another form.
  assert.deepEqual(forms.elsewhere(shapeSent(answers('7').replace('/tickets/reply', '/tickets/close')), ['visit']), [])
})

test('what a page\'s program puts in at the send is told with its value; what the preview showed or held, a token and an empty one are not', () => {
  const forms = createFormSends()
  const empty = answers('').replace('/tickets/reply', '/tickets/late')
  forms.saw(shown(empty).page)
  const shape = shapeSent(empty)
  const late = (more: Array<[string, string]>, path = shape.path) => forms.late({ ...shape, path, fields: new Map([...shape.fields, ...more.map(([k, v]) => [k, [v]] as [string, string[]])]) })
  assert.deepEqual(late([]), [])
  assert.deepEqual(late([['ticket_id', '7'], ['target', 'x'.repeat(90)], ['body', '書いた文'], ['visit', 'k-9'], ['csrf_token', 's-9'], ['api_key', 's-9'], ['blank', '']]),
    ['画面に出ていない項目も送りました：ticket_id＝7', `画面に出ていない項目も送りました：target＝${'x'.repeat(80)}…`])
  // No form of it was seen: the card has said already that it is not known.
  assert.deepEqual(late([['ticket_id', '7']], '/tickets/other'), [])
})

test('the card says it is not known which item is written to: no form seen for an address that does not say it, or forms that held different ones', () => {
  const forms = createFormSends()
  assert.deepEqual([forms.unsure([REPLY], []), forms.unsure([{ ...REPLY, path: '/tickets/{n}/reply' }], [])], [true, false])
  forms.saw(shown(answers('4')).page)
  assert.equal(forms.unsure([REPLY], []), false)
  forms.saw(shown(answers('4', 'k-2')).page)
  assert.deepEqual([forms.unsure([REPLY], []), forms.unsure([REPLY], ['visit'])], [true, false])
  forms.saw(shown(answers('7')).page)
  assert.equal(forms.unsure([REPLY], ['visit']), true)
  // Two items' own addresses each hold their own value.
  const own = createFormSends()
  for (const id of ['4', '7']) own.saw(shown(answers(id).replace('/tickets/reply', `/tickets/${id}/reply`)).page)
  assert.equal(own.unsure([{ ...REPLY, path: '/tickets/{n}/reply' }], ['visit']), false)
})
