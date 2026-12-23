// `ui.confirm`'s last step in the screen's frame (confirm-sheet.ts): ACB's own card opens for the draft main named, and the
// screen hears only the contract's `{ opened }` — never which draft, never anything main did not say to open.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { confirmSheetAnswer, type ConfirmSheet } from './confirm-sheet'

const MAIL = 'outbound_message-abc123'

void test('main\'s sheet opens the card and the screen gets { opened: true } only', () => {
  const opened: ConfirmSheet[] = []
  const answer = confirmSheetAnswer('ui.confirm', { ok: true, data: { opened: true, sheet: { kind: 'mail', id: MAIL } } }, s => { opened.push(s); return true })
  assert.deepEqual(answer, { ok: true, data: { opened: true } })
  assert.deepEqual(opened, [{ kind: 'mail', id: MAIL }])
})

void test('nothing to open (closed, not the open one, a malformed sheet) opens nothing; a refusal and other ops pass as they are', () => {
  const opened: ConfirmSheet[] = []
  const open = (s: ConfirmSheet) => { opened.push(s); return true }
  for (const data of [{ opened: false }, { opened: true }, { opened: true, sheet: { kind: 'approval', id: 'a1' } }, { opened: true, sheet: { kind: 'mail', id: '../x' } }, null]) {
    assert.deepEqual(confirmSheetAnswer('ui.confirm', { ok: true, data }, open), { ok: true, data: { opened: false } }, JSON.stringify(data))
  }
  const refused = { ok: false as const, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: 'x' } }
  assert.equal(confirmSheetAnswer('ui.confirm', refused, open), refused)
  // A server op's answer that looks like a sheet opens nothing.
  const other = { ok: true as const, data: { opened: true, sheet: { kind: 'mail', id: MAIL } } }
  assert.equal(confirmSheetAnswer('records.get', other, open), other)
  assert.deepEqual(opened, [])
})

void test('a sheet that could not be opened (the frame went away meanwhile) is told as not opened', () => {
  assert.deepEqual(confirmSheetAnswer('ui.confirm', { ok: true, data: { opened: true, sheet: { kind: 'mail', id: MAIL } } }, () => false), { ok: true, data: { opened: false } })
})
