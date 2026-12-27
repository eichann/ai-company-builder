// A one-off write's plan says where it writes before anything is sent. A form says it itself, so the operator is told it
// beside the form's button instead of guessing an address that the write then does not meet.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'
import { pageMaterial, readBrowserPageSnapshot } from '../shared/browser-browse'

const HOST = 'forms.example.test'
/** Each button by its name, with where the operator is told it sends. */
function told(body: string): Record<string, unknown> {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'dangerously', url: `https://${HOST}/rooms/4/edit?from=list` })
  const w = dom.window as unknown as { Element: { prototype: { getClientRects(): unknown[]; getBoundingClientRect(): unknown } }; eval(s: string): unknown; document: Document }
  Object.defineProperty((w as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype, 'innerText', { get(this: Element) { return this.textContent } })
  // jsdom has no layout: every element a small box on screen.
  const box = { x: 10, y: 10, left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 }
  w.Element.prototype.getClientRects = () => [box]
  w.Element.prototype.getBoundingClientRect = () => box
  ;(w.document as unknown as { elementFromPoint(): null }).elementFromPoint = () => null
  const page = pageMaterial(readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), HOST)!) as { elements: Array<{ name: { outside: string }; sendsTo?: { path: { outside: string } } }> }
  return Object.fromEntries(page.elements.filter(e => e.sendsTo).map(e => [e.name.outside, { ...e.sendsTo, path: e.sendsTo!.path.outside }]))
}

test('a form\'s button says where it sends: its form\'s address, its own when it has one, the page\'s when neither', () => {
  assert.deepEqual(told(`<form method="post" action="/rooms/4/draft"><input name="a"><button>残す</button><button formaction="/rooms/4/apply">申請する</button><input type="submit" value="送る"></form>
    <form method="POST"><button>この画面へ</button></form><form><button formmethod="post" formaction="../9/copy">写す</button></form>`), {
    残す: { method: 'POST', path: '/rooms/4/draft' }, 申請する: { method: 'POST', path: '/rooms/4/apply' }, 送る: { method: 'POST', path: '/rooms/4/draft' },
    この画面へ: { method: 'POST', path: '/rooms/4/edit' }, 写す: { method: 'POST', path: '/rooms/9/copy' },
  })
})

test('the method a form says it stands for goes with it when a plan can name it; a field named like the form\'s own words does not hide them', () => {
  assert.deepEqual(told(`<form method="post" action="/rooms/4"><input type="hidden" name="_method" value="PUT"><input name="action" value="/x"><input name="method" value="get"><input name="getAttribute"><input name="querySelector"><button>直す</button></form>
    <form id="f" method="post" action="/rooms/6?key=k-9"><input type="hidden" name="_method" value="DELETE" disabled><button>写す</button></form><form method="post" action="/rooms/7" id="g"><button>やめる</button></form><input type="hidden" name="_method" value="PATCH" form="g">
    <form method="post" action="/rooms/5"><input type="hidden" name="_method" value="put"><button>消す</button></form>`), {
    直す: { method: 'POST', path: '/rooms/4', _method: 'PUT' }, 写す: { method: 'POST', path: '/rooms/6' }, やめる: { method: 'POST', path: '/rooms/7', _method: 'PATCH' }, 消す: { method: 'POST', path: '/rooms/5' },
  })
})

test('none is told where nothing is sent by the form, or it goes to another site', () => {
  assert.deepEqual(told(`<form action="/search"><button>探す</button></form><form method="post" action="/a"><button type="button">開く</button><button type="reset">消す</button></form>
    <button>外のボタン</button><form method="post" action="https://other.example.test/a"><button>よそへ</button></form><form method="dialog"><button>閉じる</button></form>`), {})
})
