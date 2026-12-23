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

// ［答える］ (`runs.open`): the run's own consultation opens in the chat; the screen never learns which one.
const CONV = '0b6f3c1e-1a2b-4c3d-8e9f-0123456789ab'
void test('runs.open: the consultation main named opens, and the screen gets { opened } only — never its id', () => {
  const opened: ConfirmSheet[] = []
  const open = (s: ConfirmSheet) => { opened.push(s); return true }
  const answer = confirmSheetAnswer('runs.open', { ok: true, data: { opened: true, consultation: { id: CONV } } }, open)
  assert.deepEqual(answer, { ok: true, data: { opened: true } })
  assert.ok(!JSON.stringify(answer).includes(CONV))
  assert.deepEqual(opened, [{ kind: 'consultation', id: CONV }])
  // Nothing named, a malformed id, or a mail sheet under this op: nothing opens.
  for (const data of [{ opened: false }, { opened: true }, { opened: true, consultation: { id: '../x' } }, { opened: true, sheet: { kind: 'mail', id: MAIL } }]) {
    assert.deepEqual(confirmSheetAnswer('runs.open', { ok: true, data }, open), { ok: true, data: { opened: false } }, JSON.stringify(data))
  }
  assert.equal(opened.length, 1)
  // The frame went away meanwhile (PluginFrame's guard in `open`): not opened.
  assert.deepEqual(confirmSheetAnswer('runs.open', { ok: true, data: { opened: true, consultation: { id: CONV } } }, () => false), { ok: true, data: { opened: false } })
})
