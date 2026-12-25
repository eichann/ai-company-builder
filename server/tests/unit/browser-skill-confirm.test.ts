/**
 * A write the person sends from ACB (`confirm: person` in `browser.yaml`, browser design 12-22 §2). The site is fictional.
 *
 * Guards: `confirm` takes only `person`; such a target declares `body` and every field of it is bound or shown, so the card
 * can explain everything sent; `show` only on such a target, only `body` fields that are not fixed, bound or a login field;
 * a target the person sends and one they do not never address one thing; the frames keep both keys; an AI-written plan
 * cannot ask for either; at a permit a held write carrying a field nobody can explain is refused (never asked), and no
 * 「書いてよい」 widens such a target.
 */
import { describe, expect, it } from 'vitest'
import { browserConfirmUnexplained, browserSkillFrames, browserSkillWriteLine, parseBrowserSkillDeclaration } from '../../../shared/core/browser-skill'
import { browserAdhocWritesProblem } from '../../../shared/core/browser-frame-match'
import {
  browserPromiseImplicitField, browserPromiseState, browserPromiseVerdict, readBrowserRunPromiseAddition, type BrowserPromiseFrame,
} from '../../../shared/core/browser-run-promise'

const SUBMIT = `
domain: forms.example.test
writes:
  - method: POST
    path: /requests/submit
    max: 1
    fields: { kind: expense }
    body: [title, amount, route]
    bind: { title: 件名, amount: 金額 }
    show: { route: 承認経路 }
    confirm: person
`

const problemOf = (text: string) => {
  const r = parseBrowserSkillDeclaration(text)
  return r.ok ? null : r.problem
}
const withWrite = (write: string, more = '') => `domain: forms.example.test\nwrites:\n  - ${write}\n${more}`

describe('confirm: person in browser.yaml', () => {
  it('a target the person sends is read with its shown fields, and the frames keep both', () => {
    const r = parseBrowserSkillDeclaration(SUBMIT)
    if (!r.ok) throw new Error(r.problem)
    const w = r.declaration.writes[0]
    expect(w.confirm).toBe('person')
    expect(w.show).toEqual({ route: '承認経路' })
    const frames = browserSkillFrames(r.declaration)
    expect(frames.writes[0].confirm).toBe('person')
    expect(frames.writes[0].show).toEqual({ route: '承認経路' })
    expect(Object.isFrozen(frames.writes[0].show)).toBe(true)
  })

  it('takes only person', () => {
    expect(problemOf(SUBMIT.replace('confirm: person', 'confirm: ai'))).toBe('bad-confirm')
    expect(problemOf(SUBMIT.replace('confirm: person', 'confirm: true'))).toBe('bad-confirm')
  })

  it('must declare body, and every body field must be bound or shown (the card explains all that is sent)', () => {
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, confirm: person }'))).toBe('bad-confirm')
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, body: [title, note], bind: { title: 件名 }, confirm: person }'))).toBe('bad-confirm')
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, body: [title, note], bind: { title: 件名 }, show: { note: 備考 }, confirm: person }'))).toBeNull()
  })

  it('show only on a target the person sends, only body fields, never fixed, bound or a login field', () => {
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, body: [note], show: { note: 備考 } }'))).toBe('bad-show')
    // `show: all` stands in for every list of fields, and only on a write the person sends.
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, confirm: person, show: all }'))).toBeNull()
    for (const more of ['show: all', 'confirm: person, show: all, body: [note]', 'confirm: person, show: all, money: [note]', 'confirm: person, show: every']) {
      expect(problemOf(withWrite(`{ method: POST, path: /requests/submit, max: 1, ${more} }`)), more).toBe('bad-show')
    }
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, body: [title], bind: { title: 件名 }, show: { title: 件名 }, confirm: person }'))).toBe('bad-show')
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, body: [title], bind: { title: 件名 }, show: { other: 別 }, confirm: person }'))).toBe('bad-show')
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, fields: { kind: a }, body: [title], bind: { title: 件名 }, show: { kind: 種類 }, confirm: person }'))).toBe('bad-show')
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, body: [password], show: { password: 合言葉 }, confirm: person }'))).toBe('bad-show')
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, body: [note], show: { note: "" }, confirm: person }'))).toBe('bad-show')
  })

  it('a target the person sends and one they do not never address one thing', () => {
    const both = `domain: forms.example.test
writes:
  - { method: POST, path: /requests/submit, max: 1, body: [title], bind: { title: 件名 }, confirm: person }
  - { method: POST, path: "/requests/{x}", max: 1 }
`
    expect(problemOf(both)).toBe('confirm-overlap')
    const apart = both.replace('"/requests/{x}"', '"/drafts/{x}"')
    expect(problemOf(apart)).toBeNull()
    // The method the site acts on, and a path the site may read as the same (A–Z, a trailing slash).
    const confirmPut = '{ method: PUT, path: /requests/submit, max: 1, body: [title], bind: { title: 件名 }, confirm: person }'
    expect(problemOf(`domain: forms.example.test\nwrites:\n  - ${confirmPut}\n  - { method: POST, path: /requests/submit, max: 1, fields: { _method: PUT } }\n`)).toBe('confirm-overlap')
    expect(problemOf(`domain: forms.example.test\nwrites:\n  - ${confirmPut}\n  - { method: PUT, path: /Requests/submit/, max: 1 }\n`)).toBe('confirm-overlap')
    // Two targets the person sends may overlap: each still waits for its own press.
    expect(problemOf(both.replace('{ method: POST, path: "/requests/{x}", max: 1 }', '{ method: POST, path: "/requests/{x}", max: 1, body: [title], bind: { title: 件名 }, confirm: person }'))).toBeNull()
  })

  it('says in plain words that the person presses in ACB, and what is shown', () => {
    const r = parseBrowserSkillDeclaration(SUBMIT)
    if (!r.ok) throw new Error(r.problem)
    const line = browserSkillWriteLine(r.declaration.writes[0])
    expect(line).toContain('ACB で人が中身を見て［申請する］を押す形です')
    expect(line).toContain('route＝「承認経路」')
    const named = parseBrowserSkillDeclaration(withWrite('{ method: POST, path: /requests/submit, max: 1, body: [title, price], bind: { title: 件名 }, show: { price: 単価 }, money: [price], button: 注文する, confirm: person }'))
    if (!named.ok) throw new Error(named.problem)
    expect(browserSkillWriteLine(named.declaration.writes[0])).toContain('［注文する］を押す形です。金額として見せる項目：price')
  })

  it('button: the words on the press, only on a target the person sends, one short line', () => {
    const w = (extra: string, confirm = ', confirm: person') => withWrite(`{ method: POST, path: /requests/submit, max: 1, body: [title], bind: { title: 件名 }${extra}${confirm} }`)
    expect(problemOf(w(', button: 注文する'))).toBeNull()
    expect(problemOf(w(', button: 注文する', ''))).toBe('bad-button')
    expect(problemOf(w(', button: 九文字の長いボタンだ'))).toBe('bad-button')
    expect(problemOf(w(', button: ""'))).toBe('bad-button')
    expect(problemOf(w(', button: " 押す"'))).toBe('bad-button')
  })

  it('money: only bound or shown fields of a target the person sends, each once', () => {
    const w = (extra: string, confirm = ', confirm: person') => withWrite(`{ method: POST, path: /requests/submit, max: 1, fields: { kind: a }, body: [title, price], bind: { title: 件名 }, show: { price: 単価 }${extra}${confirm} }`)
    expect(problemOf(w(', money: [price, title]'))).toBeNull()
    expect(problemOf(w(', money: [kind]'))).toBe('bad-money')
    expect(problemOf(w(', money: [other]'))).toBe('bad-money')
    expect(problemOf(w(', money: [price, price]'))).toBe('bad-money')
    expect(problemOf(w(', money: []'))).toBe('bad-money')
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, body: [title], bind: { title: 件名 }, money: [title] }'))).toBe('bad-money')
  })

  it('files: the file fields of a target the person sends, each under a heading, never a text field or a login one; the frames keep them', () => {
    const w = (extra: string, confirm = ', confirm: person') => withWrite(`{ method: POST, path: /requests/submit, max: 1, fields: { kind: a }, body: [title, note], bind: { title: 件名 }, show: { note: 備考 }${extra}${confirm} }`)
    const r = parseBrowserSkillDeclaration(w(', files: { contract: 契約書, estimate: 見積書 }'))
    if (!r.ok) throw new Error(r.problem)
    expect(r.declaration.writes[0].files).toEqual({ contract: '契約書', estimate: '見積書' })
    expect(browserSkillFrames(r.declaration).writes[0].files).toEqual({ contract: '契約書', estimate: '見積書' })
    expect(browserSkillWriteLine(r.declaration.writes[0])).toContain('添付するファイルの欄：contract＝「契約書」、estimate＝「見積書」')
    // Only on a target the person sends (they see the file on the card before it goes).
    expect(problemOf(withWrite('{ method: POST, path: /requests/submit, max: 1, body: [title], bind: { title: 件名 }, files: { contract: 契約書 } }'))).toBe('bad-files')
    // Never a field the target sends as text, nor a login one; a heading each; one to four.
    for (const f of ['kind', 'title', 'note', 'password']) expect(problemOf(w(`, files: { ${f}: ファイル }`))).toBe('bad-files')
    expect(problemOf(w(', files: { contract: "" }'))).toBe('bad-files')
    expect(problemOf(w(', files: {}'))).toBe('bad-files')
    expect(problemOf(w(', files: [contract]'))).toBe('bad-files')
    expect(problemOf(w(', files: { a: 一, b: 二, c: 三, d: 四, e: 五 }'))).toBe('bad-files')
  })

  it('an AI-written plan cannot ask for it', () => {
    const r = parseBrowserSkillDeclaration(SUBMIT)
    if (!r.ok) throw new Error(r.problem)
    expect(browserAdhocWritesProblem(r.declaration.writes)).toBe('confirm')
  })
})

describe('a held write to a target the person sends', () => {
  const frame: BrowserPromiseFrame = {
    path: '/requests/submit', fields: { kind: 'expense' }, body: ['title', 'route'], bind: { title: '件名' }, show: { route: '承認経路' }, confirm: 'person',
  }
  const d = (c: string) => `hmac:${c.repeat(64)}`
  const promise = browserPromiseState({ values: [{ digest: d('a'), source: 'person' }], binds: [{ frame: 1, field: 'title', digest: d('a') }], decisions: [] }, [])
  const verdict = (fields: Record<string, string>) => browserPromiseVerdict({ frameIdx: 1, frame, path: '/requests/submit', check: { fields, segments: [null, null] }, promise, made: new Set() })

  it('every field explained (fixed, bound, shown, anti-forgery): kept', () => {
    expect(verdict({ kind: d('b'), title: d('a'), route: d('c'), authenticity_token: d('d') })).toEqual({ kind: 'kept' })
  })

  it('a field nobody can explain is refused, never asked', () => {
    expect(verdict({ kind: d('b'), title: d('a'), route: d('c'), cc: d('e') })).toEqual({ kind: 'broken', reason: 'unexplained', field: 'cc' })
    expect(browserConfirmUnexplained(frame as never, ['title', 'cc', 'cc', 'bcc'], browserPromiseImplicitField)).toEqual(['bcc', 'cc'])
  })

  it('a target without confirm keeps asking as before', () => {
    const plain: BrowserPromiseFrame = { path: '/requests/submit', fields: {}, body: ['title'] }
    const v = browserPromiseVerdict({ frameIdx: 1, frame: plain, path: '/requests/submit', check: { fields: { cc: d('e') }, segments: [null, null] }, promise, made: new Set() })
    expect(v).toEqual({ kind: 'ask', fields: ['cc'], targets: [], values: [] })
  })

  it('no 「書いてよい」 adds a field to it', () => {
    expect(readBrowserRunPromiseAddition({ frame: 1, fields: ['cc'], targets: [], binds: [] }, [frame])).toBeNull()
    expect(readBrowserRunPromiseAddition({ frame: 1, fields: ['cc'], targets: [], binds: [] }, [{ path: '/x', fields: {}, body: ['a'] }])).not.toBeNull()
  })
})
