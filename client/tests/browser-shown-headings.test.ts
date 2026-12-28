/**
 * The person's pre-send card of a page that names none of its fields (client/shared/browser-shown-headings.ts): beside each
 * value, the heading the same value stood under on screen — only when it is one field's and one heading's.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { headingShownBy, notePressed, noteShown, type ShownMemory } from '../shared/browser-shown-headings'
import { BROWSER_WORK_CARD_WORDS as CW, pressCardItems, type HeldWriteShape } from '../shared/browser-frame-writes'
import type { BrowserBrowseElement } from '../shared/browser-browse'

const el = (ref: number, role: BrowserBrowseElement['role'], name: string, more: Partial<BrowserBrowseElement> = {}): BrowserBrowseElement => ({ ref, role, name, logLabel: '', ...more })
const shown = (m: ShownMemory) => [...m.values()].map(s => `${s.heading}=${s.value}`)

test('a box is what it holds now, a single box one chooses from what it says, and of choices side by side the one pressed', () => {
  const m: ShownMemory = new Map()
  const radios = [el(3, 'item', '通常', { row: '緊急度' }), el(4, 'item', '至急', { row: '緊急度' })]
  noteShown(m, [el(1, 'textbox', '品名', { value: '旧い値' }), el(2, 'item', '選んでください', { row: '費用区分' }), ...radios])
  noteShown(m, [el(1, 'textbox', '品名', { value: '継ぎ手' }), el(2, 'item', '備品費', { row: '費用区分' }), ...radios])
  assert.deepEqual(shown(m), ['品名=継ぎ手', '費用区分=備品費'])
  notePressed(m, radios[0])
  notePressed(m, radios[1])
  notePressed(m, el(9, 'button', '次へ', { row: '下' }))
  assert.deepEqual(shown(m), ['品名=継ぎ手', '費用区分=備品費', '緊急度=至急'])
  // Gone from the screen (a check page): what was seen stays. Emptied: forgotten.
  noteShown(m, [el(1, 'textbox', '品名')])
  assert.deepEqual(shown(m), ['費用区分=備品費', '緊急度=至急'])
})

test('one heading only, and never for a single letter', () => {
  const s = [{ heading: '甲', value: '12' }, { heading: '乙', value: '12' }, { heading: '丙', value: 'はい' }, { heading: '丁', value: 'a' }]
  assert.deepEqual(['12', 'はい', 'a', 'ない'].map(v => headingShownBy(s, v)), [null, '丙', null, null])
})

const shape = (o: Record<string, string>): HeldWriteShape => ({ method: 'POST', path: '/items', query: null, fields: new Map(Object.entries(o).map(([k, v]) => [k, [v]])) })
const card = (fields: Record<string, string>, screen: Array<[string, string]>, known: Array<{ label: string; value: string }> = [], headings = new Map<string, { heading: string | null; secret: boolean }>()) =>
  pressCardItems({ path: '/items', showAll: true }, shape(fields), known, headings, screen.map(([heading, value]) => ({ heading, value })))!.map(i => [i.label, i.value])

test('the card says beside a field the page calls nothing where its value was on screen, and nothing when that is not one place', () => {
  assert.deepEqual(card({ f0: '継ぎ手', f1: '至急' }, [['品名', '継ぎ手'], ['緊急度', '至急']]), [[CW.pressOnScreen('f0', '品名'), '継ぎ手'], [CW.pressOnScreen('f1', '緊急度'), '至急']])
  // Two fields with one value, or one value under two headings: neither is said.
  assert.deepEqual(card({ f0: '12', f1: '12' }, [['数量', '12']]), [['f0', '12'], ['f1', '12']])
  assert.deepEqual(card({ f0: '12' }, [['数量', '12'], ['単価', '12']]), [['f0', '12']])
  // The person's own name for the value stays first; the screen's words stand beside the site's name.
  assert.deepEqual(card({ f0: '継ぎ手' }, [['商品', '継ぎ手']], [{ label: '品名', value: '継ぎ手' }]), [[CW.pressField('品名', CW.pressOnScreen('f0', '商品'), false), '継ぎ手']])
  // It warns of no wrong field on its own, and a field the page does name is left as the page names it.
  assert.deepEqual(card({ f0: '継ぎ手' }, [['備考', '継ぎ手']], [{ label: '品名', value: '継ぎ手' }, { label: '備考', value: 'x' }])[0][0], CW.pressField('品名', CW.pressOnScreen('f0', '備考'), false))
  assert.deepEqual(card({ f0: '継ぎ手' }, [['別の見出し', '継ぎ手']], [], new Map([['f0', { heading: '品名', secret: false }]])), [['品名', '継ぎ手']])
  // A heading that names a password hides the value; one that hides or turns text is not shown at all.
  assert.deepEqual(card({ f0: 'abc123' }, [['password', 'abc123']]).map(i => i[1]), [CW.pressSecret])
  assert.deepEqual(card({ f0: '継ぎ手' }, [['品‮名', '継ぎ手']]), [['f0', '継ぎ手']])
})
